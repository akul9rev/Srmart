-- =========================================================================
-- SRMART: Direct Storage Quota Purge & Egress Optimization
-- =========================================================================
-- This script permanently removes all unneeded files from Supabase Storage
-- bucket 'listing-images' (storage.objects table) to:
--   1. Free up your Free Tier 1 GB Storage Quota immediately.
--   2. Reduce network egress to 0 for deleted and expired sold listings.
--   3. 100% preserve active available listing photos, avatars, and chat images.
-- =========================================================================

-- 1. Wipe database records for all sold listings
DELETE FROM public.listing_images
WHERE listing_id IN (SELECT id FROM public.listings WHERE status IN ('sold', 'archived'));

DELETE FROM public.saved_items
WHERE listing_id IN (SELECT id FROM public.listings WHERE status IN ('sold', 'archived'));

UPDATE public.listings
SET specifications = (
  COALESCE(specifications, '{}'::jsonb)
  - 'coverImage'
  - 'cover_image'
  - 'originalImages'
  - 'coverViewImages'
  - 'coverViewConfigs'
  - 'savedCropConfigs'
  - 'image'
  - 'images'
  - 'photos'
  || jsonb_build_object('photos_purged', true)
),
auto_delete_at = NULL,
sold_at = COALESCE(sold_at, NOW() - INTERVAL '8 days')
WHERE status IN ('sold', 'archived');

-- 2. Wipe any orphaned rows from listing_images where parent listing was deleted
DELETE FROM public.listing_images
WHERE listing_id NOT IN (SELECT id FROM public.listings);

-- 3. PERMANENTLY PURGE PHYSICAL FILES FROM SUPABASE STORAGE (storage.objects)
-- Deletes all files in 'listing-images' bucket EXCEPT active available listings, avatars, and chats
DELETE FROM storage.objects
WHERE bucket_id = 'listing-images'
  AND name NOT LIKE '%/chat_%'
  AND name NOT IN (
    -- A. Active Available Listing Images from listing_images table
    SELECT DISTINCT 
      COALESCE(
        li.storage_path,
        split_part(substring(li.image_url from position('/listing-images/' in li.image_url) + 16), '?', 1)
      )
    FROM public.listing_images li
    JOIN public.listings l ON l.id = li.listing_id
    WHERE l.status = 'available'

    UNION

    -- B. Active Profile Avatars
    SELECT DISTINCT
      split_part(substring(p.avatar_url from position('/listing-images/' in p.avatar_url) + 16), '?', 1)
    FROM public.profiles p
    WHERE p.avatar_url IS NOT NULL 
      AND p.avatar_url LIKE '%/listing-images/%'

    UNION

    -- C. Active Cover Images in available listings specifications
    SELECT DISTINCT
      split_part(substring((l.specifications->>'coverImage') from position('/listing-images/' in (l.specifications->>'coverImage')) + 16), '?', 1)
    FROM public.listings l
    WHERE l.status = 'available' 
      AND l.specifications->>'coverImage' LIKE '%/listing-images/%'
  );

-- 4. Verification Check: View remaining files in Storage bucket
SELECT 
  'Remaining files in listing-images storage bucket' AS check_name,
  count(*)::int AS count_in_storage
FROM storage.objects
WHERE bucket_id = 'listing-images';
