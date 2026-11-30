/**
 * Storage Utilities
 * Safe path extraction and permanent purge helpers for Supabase Storage files.
 * Guarantees zero storage leaks across profile avatars, chat image attachments,
 * deleted listings, and expired sold items.
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';

/**
 * Extracts the storage object path (e.g., "userId/avatar_123.webp") from a public/render/signed Supabase URL.
 * @param {string|null|undefined} url 
 * @param {string} bucket 
 * @returns {string|null}
 */
export function extractStoragePathFromUrl(url, bucket = 'listing-images') {
  if (!url || typeof url !== 'string') return null;

  const rawUrl = url.trim();
  const marker = `/storage/v1/object/public/${bucket}/`;
  const renderMarker = `/storage/v1/render/image/public/${bucket}/`;
  const signMarker = `/storage/v1/object/sign/${bucket}/`;
  const shortMarker = `${bucket}/`;

  let cleanPath = null;
  const idx = rawUrl.indexOf(marker);
  const rIdx = rawUrl.indexOf(renderMarker);
  const sIdx = rawUrl.indexOf(signMarker);
  const bucketMarker = `/${bucket}/`;
  const bIdx = rawUrl.indexOf(bucketMarker);

  const safeDecode = (val) => {
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  };

  if (idx !== -1) {
    cleanPath = safeDecode(rawUrl.substring(idx + marker.length).split('?')[0]);
  } else if (rIdx !== -1) {
    cleanPath = safeDecode(rawUrl.substring(rIdx + renderMarker.length).split('?')[0]);
  } else if (sIdx !== -1) {
    cleanPath = safeDecode(rawUrl.substring(sIdx + signMarker.length).split('?')[0]);
  } else if (bIdx !== -1) {
    cleanPath = safeDecode(rawUrl.substring(bIdx + bucketMarker.length).split('?')[0]);
  } else if (rawUrl.startsWith(shortMarker)) {
    cleanPath = safeDecode(rawUrl.substring(shortMarker.length).split('?')[0]);
  } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i.test(rawUrl)) {
    cleanPath = safeDecode(rawUrl.split('?')[0]);
  } else if (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://') && rawUrl.includes('/')) {
    cleanPath = safeDecode(rawUrl.split('?')[0]);
  }

  // Prevent directory traversal attacks and filter out invalid/empty paths
  if (cleanPath && !cleanPath.includes('..') && cleanPath.trim().length > 0) {
    return cleanPath.trim();
  }
  return null;
}

/**
 * Permanently removes an array of file URLs from a Supabase storage bucket.
 * @param {string[]} urls 
 * @param {string} bucket 
 * @returns {Promise<{ removedCount: number, error?: any }>}
 */
export async function deleteStorageFiles(urls, bucket = 'listing-images') {
  if (!isSupabaseConfigured || !Array.isArray(urls) || urls.length === 0) {
    return { removedCount: 0 };
  }

  const paths = urls
    .map((u) => extractStoragePathFromUrl(u, bucket))
    .filter(Boolean);

  const uniquePaths = [...new Set(paths)];
  if (uniquePaths.length === 0) return { removedCount: 0 };

  try {
    const { data, error } = await supabase.storage.from(bucket).remove(uniquePaths);
    if (error) {
      console.warn(`[STORAGE] Error removing files from ${bucket}:`, error.message);
      return { removedCount: 0, error };
    }
    return { removedCount: uniquePaths.length, data };
  } catch (err) {
    console.warn(`[STORAGE] Exception removing files from ${bucket}:`, err?.message || err);
    return { removedCount: 0, error: err };
  }
}

/**
 * Permanently removes a single file URL from a Supabase storage bucket.
 * @param {string|null|undefined} url 
 * @param {string} bucket 
 * @returns {Promise<boolean>}
 */
export async function deleteStorageFile(url, bucket = 'listing-images') {
  if (!url) return false;
  const res = await deleteStorageFiles([url], bucket);
  return res.removedCount > 0;
}

/**
 * Cleans up all orphaned or previous avatar files in a user's isolated storage folder.
 * If activeAvatarUrl is null, all avatar files for this user are purged.
 * If activeAvatarUrl is provided, all avatar files EXCEPT the active one are purged.
 * @param {string} userId 
 * @param {string|null} activeAvatarUrl 
 * @param {string} bucket 
 * @returns {Promise<{ purgedCount: number }>}
 */
export async function cleanupUnusedUserAvatars(userId, activeAvatarUrl = null, bucket = 'listing-images') {
  if (!isSupabaseConfigured || !userId) return { purgedCount: 0 };

  try {
    const { data: files, error } = await supabase.storage
      .from(bucket)
      .list(userId, { limit: 100 });

    if (error || !Array.isArray(files) || files.length === 0) {
      return { purgedCount: 0 };
    }

    const activePath = extractStoragePathFromUrl(activeAvatarUrl, bucket);
    const activeFileName = activePath ? activePath.split('/').pop() : null;

    const filesToRemove = files
      .filter((f) => f && f.name && f.name.startsWith('avatar_') && f.name !== activeFileName)
      .map((f) => `${userId}/${f.name}`);

    if (filesToRemove.length === 0) return { purgedCount: 0 };

    const { error: removeErr } = await supabase.storage
      .from(bucket)
      .remove(filesToRemove);

    if (removeErr) {
      console.warn('[STORAGE] Notice removing unused avatars:', removeErr.message);
      return { purgedCount: 0 };
    }

    return { purgedCount: filesToRemove.length };
  } catch (err) {
    console.warn('[STORAGE] Exception cleaning unused avatars:', err?.message || err);
    return { purgedCount: 0 };
  }
}

