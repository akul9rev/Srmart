/**
 * SRMART 7-Day Sold Listing Storage Cleanup Runner
 * Secure ₹0 Server-Side Script
 * 
 * - Finds listings marked SOLD whose auto_delete_at has elapsed (7 days).
 * - Verifies listing is still SOLD immediately before cleanup.
 * - Deletes physical photo files from Supabase Storage 'listing-images' bucket.
 * - Deletes corresponding listing_images table records.
 * - Sets listing status to 'deleted'.
 * - Preserves the listing row and all conversation/chat message history.
 * - Never touches active or relisted listings.
 */

import { createClient } from '@supabase/supabase-js';

export async function runSoldListingCleanup(supabaseClient = null) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (serviceRoleKey && !supabaseClient) {
    try {
      const parts = serviceRoleKey.split('.');
      if (parts.length === 3) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
        if (payload?.role === 'anon') {
          console.error('[CLEANUP CONFIG ERROR] SUPABASE_SERVICE_ROLE_KEY contains an "anon" key! You must set the "service_role" key in GitHub Actions Secrets (Supabase Dashboard -> Project Settings -> API -> service_role secret).');
        } else if (payload?.role === 'service_role') {
          console.log('[CLEANUP] Authenticated with valid service_role credentials.');
        }
      }
    } catch (e) {}
  }

  const client = supabaseClient || (supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
      })
    : null);

  if (!client) {
    throw new Error('Supabase client or SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY is required.');
  }

  const nowIso = new Date().toISOString();
  console.log(`[CLEANUP] Starting 7-day sold listing cleanup run at ${nowIso}...`);

  // 1. Fetch expired sold listings with their image references
  const { data: expiredListings, error: fetchErr } = await client
    .from('listings')
    .select(`
      id,
      seller_id,
      title,
      status,
      sold_at,
      updated_at,
      auto_delete_at,
      cover_image_url,
      specifications,
      images:listing_images (
        id,
        image_url
      )
    `)
    .eq('status', 'sold')
    .not('auto_delete_at', 'is', null)
    .lte('auto_delete_at', nowIso).order('id').limit(100);

  if (fetchErr) {
    console.error('[CLEANUP] Failed to query expired sold listings:', fetchErr);
    throw fetchErr;
  }

  if (!expiredListings || expiredListings.length === 0) {
    console.log('[CLEANUP] Zero expired sold listings found. Everything is clean.');
    return { cleanedCount: 0, photosRemoved: 0 };
  }

  console.log(`[CLEANUP] Found ${expiredListings.length} expired sold listing(s) eligible for photo cleanup.`);

  const failures = [];
  let cleanedCount = 0;
  let totalPhotosRemoved = 0;

  for (const listing of expiredListings) {
    try {
      // 2. SAFETY INVARIANT RE-CHECK: Ensure listing is still SOLD
      if (listing.status !== 'sold') {
        console.warn(`[CLEANUP] Skipping listing ${listing.id} (${listing.title}): Status is '${listing.status}' (relisted/active).`);
        continue;
      }

      // Re-verify auto_delete_at deadline
      if (!listing.auto_delete_at || new Date(listing.auto_delete_at).getTime() > Date.now()) {
        console.warn(`[CLEANUP] Skipping listing ${listing.id}: auto_delete_at has not elapsed.`);
        continue;
      }

      console.log(`[CLEANUP] Processing expired listing: ${listing.id} ("${listing.title}")`);

      const claimTime = new Date().toISOString();
      if (Date.parse(listing.specifications?._cleanup_claim) > Date.now() - 3600000) continue;
      const { data: claimed, error: claimError } = await client.from('listings')
        .update({ specifications: { ...listing.specifications, _cleanup_claim: claimTime } })
        .eq('id', listing.id).eq('status', 'sold')
        .eq('updated_at', listing.updated_at)
        .eq('auto_delete_at', listing.auto_delete_at).select('id').maybeSingle();
      if (claimError) throw claimError;
      if (!claimed) continue;

      // 3. Collect storage paths from image_url and specifications (Strictly isolated to seller_id folder)
      const storagePaths = [];
      const marker = '/storage/v1/object/public/listing-images/';
      const renderMarker = '/storage/v1/render/image/public/listing-images/';
      const signMarker = '/storage/v1/object/sign/listing-images/';
      const expectedPrefix = listing.seller_id ? `${listing.seller_id}/` : null;
      if (!expectedPrefix) throw new Error('Seller identity required for cleanup');

      const candidateUrls = [];
      if (Array.isArray(listing.images)) {
        for (const img of listing.images) {
          if (img?.image_url) candidateUrls.push(img.image_url);
        }
      }

      if (listing.cover_image_url && typeof listing.cover_image_url === 'string') {
        candidateUrls.push(listing.cover_image_url);
      }

      const specs = listing.specifications;
      if (specs && typeof specs === 'object') {
        if (specs.coverImage && typeof specs.coverImage === 'string') candidateUrls.push(specs.coverImage);
        if (specs.cover_image && typeof specs.cover_image === 'string') candidateUrls.push(specs.cover_image);
        if (Array.isArray(specs.originalImages)) {
          specs.originalImages.forEach((u) => { if (typeof u === 'string') candidateUrls.push(u); });
        }
        if (specs.coverViewImages && typeof specs.coverViewImages === 'object') {
          Object.values(specs.coverViewImages).forEach((u) => { if (typeof u === 'string') candidateUrls.push(u); });
        }
      }

      for (const url of candidateUrls) {
        if (typeof url === 'string') {
          let clean = null;
          const idx = url.indexOf(marker);
          const rIdx = url.indexOf(renderMarker);
          const sIdx = url.indexOf(signMarker);

          if (idx !== -1) {
            clean = decodeURIComponent(url.substring(idx + marker.length).split('?')[0]);
          } else if (rIdx !== -1) {
            clean = decodeURIComponent(url.substring(rIdx + renderMarker.length).split('?')[0]);
          } else if (sIdx !== -1) {
            clean = decodeURIComponent(url.substring(sIdx + signMarker.length).split('?')[0]);
          } else if (url.startsWith('listing-images/')) {
            clean = decodeURIComponent(url.substring('listing-images/'.length).split('?')[0]);
          } else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//i.test(url)) {
            clean = decodeURIComponent(url.split('?')[0]);
          }

          // Security: Prevent path traversal and verify path is strictly inside seller's folder
          if (clean && !clean.includes('..') && clean.trim().length > 0) {
            clean = clean.trim();
            if (expectedPrefix && !clean.startsWith(expectedPrefix)) {
              console.warn(`[CLEANUP SECURITY] Skipping unauthorized storage path "${clean}" for listing ${listing.id}: does not match seller ${listing.seller_id}`);
            } else if (!storagePaths.includes(clean)) {
              storagePaths.push(clean);
            }
          }
        }
      }

      // 4. Remove physical image files from Supabase Storage
      if (storagePaths.length > 0) {
        console.log(`[CLEANUP] Deleting ${storagePaths.length} storage object(s) for listing ${listing.id}...`);
        const { error: storageErr } = await client.storage
          .from('listing-images')
          .remove(storagePaths);

        if (storageErr) {
          throw storageErr;
        } else {
          totalPhotosRemoved += storagePaths.length;
          console.log(`[CLEANUP] Successfully deleted storage files:`, storagePaths);
        }
      }

      // 5. Delete metadata records from listing_images table
      const { error: dbImgErr } = await client
        .from('listing_images')
        .delete()
        .eq('listing_id', listing.id);

      if (dbImgErr) {
        throw dbImgErr;
      }

      // 6. Purge image fields from specifications and clear auto_delete_at (leaves status as 'sold' in seller's My Space)
      const rawSpecs = specs && typeof specs === 'object' ? specs : {};
      const cleanedSpecs = { ...rawSpecs };
      delete cleanedSpecs._cleanup_claim;
      delete cleanedSpecs.coverImage;
      delete cleanedSpecs.cover_image;
      delete cleanedSpecs.originalImages;
      delete cleanedSpecs.coverViewImages;
      delete cleanedSpecs.coverViewConfigs;
      delete cleanedSpecs.savedCropConfigs;

      const { error: updateErr } = await client
        .from('listings')
        .update({
          status: 'sold',
          cover_image_url: null,
          auto_delete_at: null,
          specifications: {
            ...cleanedSpecs,
            photos_purged: true,
          },
          updated_at: new Date().toISOString()
        })
        .eq('id', listing.id).eq('specifications->>_cleanup_claim', claimTime).select('id').single();

      if (updateErr) {
        throw updateErr;
      } else {
        cleanedCount++;
        console.log(`[CLEANUP] Successfully purged storage photos for listing ${listing.id}. Chat history preserved.`);
      }
    } catch (itemErr) {
      failures.push(itemErr);
      console.error(`[CLEANUP] Error cleaning listing ${listing.id}:`, itemErr);
    }
  }

  console.log(`[CLEANUP] Finished run. Deleted ${cleanedCount} listing(s) and removed ${totalPhotosRemoved} photo(s).`);
  if (failures.length) throw new AggregateError(failures, 'Sold photo cleanup incomplete');
  return { cleanedCount, photosRemoved: totalPhotosRemoved };
}

import { pathToFileURL } from 'url';

// Direct CLI invocation
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSoldListingCleanup()
    .then((res) => {
      console.log('[CLEANUP] Success:', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[CLEANUP] Execution failed:', err);
      process.exit(1);
    });
}
