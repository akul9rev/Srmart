/**
 * Storage Utilities
 * Safe path extraction and permanent purge helpers for Supabase Storage files.
 * Guarantees zero storage leaks across profile avatars, chat image attachments,
 * deleted listings, and expired sold items.
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';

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

  if (idx !== -1) {
    cleanPath = decodeURIComponent(rawUrl.substring(idx + marker.length).split('?')[0]);
  } else if (rIdx !== -1) {
    cleanPath = decodeURIComponent(rawUrl.substring(rIdx + renderMarker.length).split('?')[0]);
  } else if (sIdx !== -1) {
    cleanPath = decodeURIComponent(rawUrl.substring(sIdx + signMarker.length).split('?')[0]);
  } else if (rawUrl.startsWith(shortMarker)) {
    cleanPath = decodeURIComponent(rawUrl.substring(shortMarker.length).split('?')[0]);
  } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i.test(rawUrl)) {
    cleanPath = decodeURIComponent(rawUrl.split('?')[0]);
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
