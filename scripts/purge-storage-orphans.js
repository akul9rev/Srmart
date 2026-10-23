/**
 * SRMART Storage Orphan Purge Runner
 * Scans 'listing-images' bucket using the Supabase Storage API
 * and permanently deletes files not referenced in any active
 * profile, listing, or message.
 */

import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
dotenv?.config?.();

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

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

  if (cleanPath && !cleanPath.includes('..') && cleanPath.trim().length > 0) {
    return cleanPath.trim();
  }
  return null;
}

async function purgeOrphanedFiles() {
  console.log('[STORAGE PURGE] Fetching active references from database...');

  const activePaths = new Set();

  // 1. Profiles
  const { data: profiles } = await supabase.from('profiles').select('avatar_url').not('avatar_url', 'is', null);
  (profiles || []).forEach((p) => {
    const pth = extractStoragePath(p.avatar_url);
    if (pth) activePaths.add(pth);
  });

  // 2. Listing images
  const { data: listingImages } = await supabase.from('listing_images').select('image_url, storage_path');
  (listingImages || []).forEach((img) => {
    const pth = img.storage_path || extractStoragePath(img.image_url);
    if (pth) activePaths.add(pth);
  });

  // 3. Listings cover_image_url and specifications
  const { data: listings } = await supabase.from('listings').select('cover_image_url, specifications');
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

  // 4. List folders in bucket 'listing-images'
  const { data: topFolders, error: listErr } = await supabase.storage.from('listing-images').list('', { limit: 1000 });
  if (listErr) {
    console.error('[STORAGE PURGE] Failed to list root of listing-images bucket:', listErr.message);
    return;
  }

  let totalScanned = 0;
  let totalPurged = 0;

  for (const item of topFolders || []) {
    // If it's a folder (user ID)
    if (!item.id && item.name) {
      const folderName = item.name;
      const { data: files } = await supabase.storage.from('listing-images').list(folderName, { limit: 1000 });
      
      const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
      const now = Date.now();

      const orphanedInFolder = [];
      for (const f of files || []) {
        totalScanned++;
        const fullPath = `${folderName}/${f.name}`;
        const fileCreatedAt = f.created_at ? new Date(f.created_at).getTime() : null;
        const isRecent = fileCreatedAt && (now - fileCreatedAt < TWENTY_FOUR_HOURS_MS);

        if (!isRecent && !activePaths.has(fullPath)) {
          orphanedInFolder.push(fullPath);
        }
      }

      // Also check subfolders like `chat/`
      const chatSub = (files || []).find((f) => f.name === 'chat');
      if (chatSub && !chatSub.id) {
        const { data: chatFiles } = await supabase.storage.from('listing-images').list(`${folderName}/chat`, { limit: 1000 });
        for (const cf of chatFiles || []) {
          totalScanned++;
          const chatPath = `${folderName}/chat/${cf.name}`;
          const chatCreatedAt = cf.created_at ? new Date(cf.created_at).getTime() : null;
          const isChatRecent = chatCreatedAt && (now - chatCreatedAt < TWENTY_FOUR_HOURS_MS);

          if (!isChatRecent) {
            // Check if referenced in messages
            const { count } = await supabase.from('messages').select('id', { count: 'exact', head: true }).like('text', `%${cf.name}%`);
            if (!count || count === 0) {
              orphanedInFolder.push(chatPath);
            }
          }
        }
      }

      if (orphanedInFolder.length > 0) {
        console.log(`[STORAGE PURGE] Deleting ${orphanedInFolder.length} orphaned files in ${folderName}...`);
        const { error: removeErr } = await supabase.storage.from('listing-images').remove(orphanedInFolder);
        if (removeErr) {
          console.warn(`[STORAGE PURGE] Notice removing files:`, removeErr.message);
        } else {
          totalPurged += orphanedInFolder.length;
        }
      }
    }
  }

  console.log(`[STORAGE PURGE] Complete. Scanned ${totalScanned} files. Successfully purged ${totalPurged} orphaned files via Storage API.`);
}

purgeOrphanedFiles().catch((err) => {
  console.error('[STORAGE PURGE] Error:', err);
});
