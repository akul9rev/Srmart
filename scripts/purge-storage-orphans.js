/**
 * SRMART Storage Orphan Purge Runner
 * Scans 'listing-images' bucket using the Supabase Storage API
 * and permanently deletes files not referenced in any active
 * profile, listing, or message.
 */

import { createClient } from '@supabase/supabase-js';
try { process.loadEnvFile?.('.env'); } catch (error) { if (error.code !== 'ENOENT') throw error; }

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !key) {
  console.error('[STORAGE PURGE] Missing SUPABASE_URL or API key in environment.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, key);

function extractStoragePath(url, bucket = 'listing-images') {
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
  } else if (rawUrl.startsWith(shortMarker)) {
    cleanPath = safeDecode(rawUrl.substring(shortMarker.length).split('?')[0]);
  } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i.test(rawUrl)) {
    cleanPath = safeDecode(rawUrl.split('?')[0]);
  }

  if (cleanPath && !cleanPath.includes('..') && cleanPath.trim().length > 0) {
    return cleanPath.trim();
  }
  return null;
}

async function listAll(path) {
  const result = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.storage.from('listing-images').list(path, { limit: 500, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error || !Array.isArray(data)) throw error || new Error('Incomplete storage read');
    result.push(...data);
    if (data.length < 500) return result;
  }
}

async function readAll(table, columns) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from(table).select(columns).order('id').range(offset, offset + 499);
    if (error || !Array.isArray(data)) throw error || new Error('Incomplete reference read');
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}

async function purgeOrphanedFiles() {
  console.log('[STORAGE PURGE] Fetching active references from database...');

  const activePaths = new Set();

  // 1. Profiles
  const profiles = await readAll('profiles', 'id, avatar_url');
  (profiles || []).forEach((p) => {
    const pth = extractStoragePath(p.avatar_url);
    if (pth) activePaths.add(pth);
  });

  // 2. Listing images
  const listingImages = await readAll('listing_images', 'id, image_url, storage_path');
  (listingImages || []).forEach((img) => {
    if (img.storage_path) activePaths.add(img.storage_path);
    const pth = extractStoragePath(img.image_url);
    if (pth) activePaths.add(pth);
  });

  // 3. Listings cover_image_url and specifications
  const listings = await readAll('listings', 'id, cover_image_url, specifications');
  (listings || []).forEach((l) => {
    if (l.cover_image_url) {
      const pth = extractStoragePath(l.cover_image_url);
      if (pth) activePaths.add(pth);
    }
    const s = l.specifications;
    if (s && typeof s === 'object') {
      if (s.coverImage) {
        const cp = extractStoragePath(s.coverImage);
        if (cp) activePaths.add(cp);
      }
      if (s.cover_image) {
        const cp = extractStoragePath(s.cover_image);
        if (cp) activePaths.add(cp);
      }
      if (Array.isArray(s.originalImages)) {
        s.originalImages.forEach((u) => {
          const op = extractStoragePath(u);
          if (op) activePaths.add(op);
        });
      }
      if (s.coverViewImages && typeof s.coverViewImages === 'object') {
        Object.values(s.coverViewImages).forEach((u) => {
          const cp = extractStoragePath(u);
          if (cp) activePaths.add(cp);
        });
      }
    }
  });

  console.log(`[STORAGE PURGE] Found ${activePaths.size} active referenced storage paths.`);

  // Collect referenced chat filenames once in paginated chunks instead of N+1 per-file LIKE scans
  const referencedChatTexts = [];
  for (let offset = 0; ; offset += 500) {
    const { data: msgRows, error: msgErr } = await supabase
      .from('messages')
      .select('id, text')
      .like('text', '%/chat/%')
      .order('id')
      .range(offset, offset + 499);
    if (msgErr || !Array.isArray(msgRows)) throw msgErr || new Error('Incomplete chat reference read');
    for (const m of msgRows) {
      if (m?.text) referencedChatTexts.push(m.text);
    }
    if (msgRows.length < 500) break;
  }

  // 4. List folders in bucket 'listing-images'
  const topFolders = await listAll('');

  let totalScanned = 0;
  let totalPurged = 0;

  for (const item of topFolders || []) {
    // If it's a folder (user ID)
    if (!item.id && item.name) {
      const folderName = item.name;
      const files = await listAll(folderName);
      const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
      const now = Date.now();

      const orphanedInFolder = [];
      for (const f of files || []) {
        totalScanned++;
        const fullPath = `${folderName}/${f.name}`;
        const fileCreatedAt = f.created_at ? new Date(f.created_at).getTime() : null;
        const isRecent = fileCreatedAt && (now - fileCreatedAt < TWENTY_FOUR_HOURS_MS);

        if (f.id && fileCreatedAt && !isRecent && !activePaths.has(fullPath)) {
          orphanedInFolder.push(fullPath);
        }
      }

      // Also check subfolders like `chat/`
      const chatSub = (files || []).find((f) => f.name === 'chat');
      if (chatSub && !chatSub.id) {
        const chatFiles = await listAll(`${folderName}/chat`);
        for (const cf of chatFiles || []) {
          totalScanned++;
          const chatPath = `${folderName}/chat/${cf.name}`;
          const chatCreatedAt = cf.created_at ? new Date(cf.created_at).getTime() : null;
          const isChatRecent = chatCreatedAt && (now - chatCreatedAt < TWENTY_FOUR_HOURS_MS);

          if (cf.id && chatCreatedAt && !isChatRecent) {
            const isReferenced = referencedChatTexts.some((txt) => txt.includes(cf.name));
            if (!isReferenced) {
              orphanedInFolder.push(chatPath);
            }
          }
        }
      }

      if (orphanedInFolder.length > 0) {
        console.log(`[STORAGE PURGE] Deleting ${orphanedInFolder.length} orphaned files in ${folderName}...`);
        for (let i = 0; i < orphanedInFolder.length; i += 100) {
          const chunk = orphanedInFolder.slice(i, i + 100);
          const { error: removeErr } = await supabase.storage.from('listing-images').remove(chunk);
          if (removeErr) {
            console.warn(`[STORAGE PURGE] Notice removing files:`, removeErr.message);
          } else {
            totalPurged += chunk.length;
          }
        }
      }
    }
  }

  console.log(`[STORAGE PURGE] Complete. Scanned ${totalScanned} files. Successfully purged ${totalPurged} orphaned files via Storage API.`);
}

purgeOrphanedFiles().catch((err) => {
  console.error('[STORAGE PURGE] Error:', err);
  process.exitCode = 1;
});
