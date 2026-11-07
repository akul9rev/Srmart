-- =========================================================================
-- SRMART: Permanent Listing Deletion & 7-Day Expired Sold Photos Purge
-- =========================================================================
-- 1. For Deleted Items:
--    - Total data (A to Z) deleted from public.listings, listing_images,
--      saved_items, and reports.
--    - Chat conversations & messages are 100% PRESERVED via ON DELETE SET NULL.
-- 2. For Sold Items Past 7 Days:
--    - All photos permanently deleted from listing_images and specifications.
--    - Listing row remains with status = 'sold' and photos_purged = true.
--    - Listing data is ONLY accessible/visible by the seller when opened.
--    - Expired sold listing is completely removed from public.saved_items.
--    - Chat conversations & messages are 100% PRESERVED.
-- 3. Output:
--    - Detailed diagnostic summary showing remaining photos count across tables.
-- =========================================================================

-- -------------------------------------------------------------------------
-- Step 1: Ensure listings status constraint allows 'deleted'
-- -------------------------------------------------------------------------
DO $$
BEGIN
  ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_status_check;
  ALTER TABLE public.listings ADD CONSTRAINT listings_status_check 
    CHECK (status IN ('available', 'sold', 'hidden', 'archived', 'deleted'));
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- -------------------------------------------------------------------------
-- Step 2: RLS: Only seller can see listings sold past 7 days when opened
-- -------------------------------------------------------------------------
DROP POLICY IF EXISTS "Active and sold listings viewable by public, hidden only by owner" ON public.listings;
CREATE POLICY "Active and sold listings viewable by public, hidden only by owner"
  ON public.listings FOR SELECT TO anon, authenticated
  USING (
    status = 'available' OR 
    (status = 'sold' AND (sold_at IS NULL OR sold_at > NOW() - INTERVAL '7 days') AND (specifications->>'photos_purged' IS NULL OR specifications->>'photos_purged' <> 'true')) OR 
    (auth.uid() = seller_id)
  );

-- -------------------------------------------------------------------------
-- Step 3: Ensure conversations.listing_id is nullable and has ON DELETE SET NULL
-- -------------------------------------------------------------------------
ALTER TABLE public.conversations 
  ALTER COLUMN listing_id DROP NOT NULL;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT constraint_name 
    FROM information_schema.table_constraints 
    WHERE table_schema = 'public' 
      AND table_name = 'conversations' 
      AND constraint_type = 'FOREIGN KEY'
      AND constraint_name LIKE '%listing%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.conversations DROP CONSTRAINT ' || quote_ident(r.constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE SET NULL;

-- -------------------------------------------------------------------------
-- Step 4: Ensure notifications.listing_id is nullable and has ON DELETE SET NULL
-- -------------------------------------------------------------------------
DO $$
BEGIN
  ALTER TABLE public.notifications ALTER COLUMN listing_id DROP NOT NULL;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT constraint_name 
    FROM information_schema.table_constraints 
    WHERE table_schema = 'public' 
      AND table_name = 'notifications' 
      AND constraint_type = 'FOREIGN KEY'
      AND constraint_name LIKE '%listing%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.notifications DROP CONSTRAINT ' || quote_ident(r.constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE SET NULL;

-- -------------------------------------------------------------------------
-- Step 5: Update conversation validation trigger to allow ON DELETE SET NULL
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Allow listing dissociation (ON DELETE SET NULL)
  IF TG_OP = 'UPDATE' THEN
    IF NEW.listing_id IS NULL THEN
      -- Listing was deleted or dissociated; preserve conversations and messages
      IF NEW.id <> OLD.id OR NEW.buyer_id <> OLD.buyer_id OR NEW.seller_id <> OLD.seller_id THEN
        RAISE EXCEPTION 'Conversation identity, buyer, and seller cannot be altered.';
      END IF;
      RETURN NEW;
    END IF;

    IF NEW.id <> OLD.id 
       OR (NEW.listing_id IS DISTINCT FROM OLD.listing_id)
       OR NEW.buyer_id <> OLD.buyer_id 
       OR NEW.seller_id <> OLD.seller_id THEN
      RAISE EXCEPTION 'Conversation identity, listing, buyer, and seller cannot be altered.';
    END IF;
    RETURN NEW;
  END IF;

  -- Validation on INSERT
  IF NEW.buyer_id = NEW.seller_id THEN
    RAISE EXCEPTION 'Buyer and seller cannot be the same user.';
  END IF;

  IF NEW.listing_id IS NOT NULL THEN
    SELECT seller_id INTO actual_seller_id FROM public.listings WHERE id = NEW.listing_id;
    IF actual_seller_id IS NOT NULL AND NEW.seller_id <> actual_seller_id THEN
      RAISE EXCEPTION 'Seller ID must match the actual owner of the listing.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_conversation ON public.conversations;
CREATE TRIGGER trg_validate_conversation
  BEFORE INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.validate_conversation_participants();

-- -------------------------------------------------------------------------
-- Step 6: Ensure child tables CASCADE delete when listing is deleted
-- -------------------------------------------------------------------------
-- A. listing_images
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT constraint_name 
    FROM information_schema.table_constraints 
    WHERE table_schema = 'public' 
      AND table_name = 'listing_images' 
      AND constraint_type = 'FOREIGN KEY'
      AND constraint_name LIKE '%listing%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.listing_images DROP CONSTRAINT ' || quote_ident(r.constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.listing_images
  ADD CONSTRAINT listing_images_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE CASCADE;

-- B. saved_items
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT constraint_name 
    FROM information_schema.table_constraints 
    WHERE table_schema = 'public' 
      AND table_name = 'saved_items' 
      AND constraint_type = 'FOREIGN KEY'
      AND constraint_name LIKE '%listing%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.saved_items DROP CONSTRAINT ' || quote_ident(r.constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.saved_items
  ADD CONSTRAINT saved_items_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE CASCADE;

-- C. reports
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN (
    SELECT constraint_name 
    FROM information_schema.table_constraints 
    WHERE table_schema = 'public' 
      AND table_name = 'reports' 
      AND constraint_type = 'FOREIGN KEY'
      AND constraint_name LIKE '%listing%'
  ) LOOP
    EXECUTE 'ALTER TABLE public.reports DROP CONSTRAINT ' || quote_ident(r.constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.reports
  ADD CONSTRAINT reports_listing_id_fkey
  FOREIGN KEY (listing_id)
  REFERENCES public.listings(id)
  ON DELETE CASCADE;

-- -------------------------------------------------------------------------
-- Step 7: Stored procedure: delete_listing_permanently
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.delete_listing_permanently(UUID);
DROP FUNCTION IF EXISTS public.delete_listing_permanently(TEXT);
CREATE OR REPLACE FUNCTION public.delete_listing_permanently(p_listing_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_target_id UUID;
  v_seller_id UUID;
  v_cover_url TEXT;
  v_image_urls TEXT[];
BEGIN
  IF p_listing_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE id = p_listing_id::UUID;
  ELSE
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE slug = p_listing_id LIMIT 1;
  END IF;

  IF v_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Security check: caller must be listing owner or service_role/postgres
  IF (auth.uid() IS NULL OR auth.uid() <> v_seller_id) AND current_user NOT IN ('postgres', 'service_role') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs before deletion
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = v_target_id;

  IF v_cover_url IS NOT NULL THEN
    v_image_urls := array_append(COALESCE(v_image_urls, ARRAY[]::TEXT[]), v_cover_url);
  END IF;

  -- 2. Preserve conversations: dissociate from listing so chats & messages remain intact
  UPDATE public.conversations
  SET listing_id = NULL
  WHERE listing_id = v_target_id;

  -- 3. Dissociate notifications
  UPDATE public.notifications
  SET listing_id = NULL
  WHERE listing_id = v_target_id;

  -- 4. Delete child records
  DELETE FROM public.listing_images WHERE listing_id = v_target_id;
  DELETE FROM public.saved_items WHERE listing_id = v_target_id;
  DELETE FROM public.reports WHERE listing_id = v_target_id;

  -- 5. Total A-to-Z deletion from public.listings table
  DELETE FROM public.listings WHERE id = v_target_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', v_target_id,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_listing_permanently(TEXT) TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 8: Stored procedure: purge_expired_sold_listing_images
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_expired_sold_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_listing RECORD;
  v_image_urls TEXT[];
  v_deleted_count INT := 0;
BEGIN
  SELECT id, seller_id, status, sold_at, auto_delete_at, specifications, cover_image_url
  INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id;

  IF v_listing.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Authorization check: caller must be listing owner, admin/postgres, OR the listing is genuinely sold and expired
  IF current_user NOT IN ('postgres', 'service_role') 
     AND (auth.uid() IS NULL OR auth.uid() <> v_listing.seller_id)
     AND NOT (v_listing.status IN ('sold', 'archived') AND (
       (v_listing.auto_delete_at IS NOT NULL AND v_listing.auto_delete_at <= NOW())
       OR (v_listing.sold_at IS NOT NULL AND v_listing.sold_at <= NOW() - INTERVAL '7 days')
     )) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  IF v_listing.cover_image_url IS NOT NULL THEN
    v_image_urls := array_append(COALESCE(v_image_urls, ARRAY[]::TEXT[]), v_listing.cover_image_url);
  END IF;

  -- 2. Delete database records from listing_images
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  -- 3. Delete from saved_items
  DELETE FROM public.saved_items WHERE listing_id = p_listing_id;

  -- 4. Strip photos from specifications, mark photos_purged = true, keep listing row with status = 'sold'
  UPDATE public.listings
  SET status = 'sold',
      cover_image_url = NULL,
      specifications = (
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
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'rows_deleted', v_deleted_count,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.purge_expired_sold_listing_images(UUID) TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 9: Stored procedure: cleanup_all_expired_sold_images
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_all_expired_sold_images()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_rec RECORD;
  v_purged_count INT := 0;
  v_res JSONB;
BEGIN
  FOR v_rec IN
    SELECT id
    FROM public.listings
    WHERE (status = 'sold' OR status = 'archived')
      AND (
        (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
        OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
        OR (sold_at IS NULL AND created_at <= NOW() - INTERVAL '7 days')
        OR (specifications->>'photos_purged' = 'true')
      )
  LOOP
    v_res := public.purge_expired_sold_listing_images(v_rec.id);
    IF (v_res->>'success')::BOOLEAN THEN
      v_purged_count := v_purged_count + 1;
    END IF;
  END LOOP;

  -- Also purge orphaned records from listing_images where listing no longer exists
  DELETE FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings);

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.cleanup_all_expired_sold_images() TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 10: Drop any legacy triggers attempting direct SQL deletion on storage.objects
-- NOTE: In Supabase, direct SQL 'DELETE FROM storage.objects' is blocked by
-- storage.protect_delete() to prevent metadata desync with the S3 file store.
-- Physical deletion from Supabase Storage must be performed via the Storage API:
--   await supabase.storage.from('listing-images').remove(paths);
-- -------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_auto_purge_expired_sold ON public.listings;
DROP FUNCTION IF EXISTS public.auto_purge_expired_sold_trigger_fn();

-- -------------------------------------------------------------------------
-- Step 10B: RPC helper to retrieve orphan & expired storage paths for Storage API
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_orphan_storage_paths()
RETURNS TABLE (storage_path TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, storage
AS $$
  SELECT so.name AS storage_path
  FROM storage.objects so
  WHERE so.bucket_id = 'listing-images'
    AND so.created_at < NOW() - INTERVAL '24 hours'
    AND so.name NOT LIKE '%/chat_%'
    AND so.name NOT IN (
      -- Active or unexpired sold listing images
      SELECT DISTINCT 
        COALESCE(
          li.storage_path,
          split_part(substring(li.image_url from position('/listing-images/' in image_url) + 16), '?', 1)
        )
      FROM public.listing_images li
      JOIN public.listings l ON l.id = li.listing_id
      WHERE l.status = 'available'
         OR (
           l.status IN ('sold', 'archived')
           AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
           AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
           AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
         )

      UNION

      -- Active profile avatars
      SELECT DISTINCT
        split_part(substring(p.avatar_url from position('/listing-images/' in p.avatar_url) + 16), '?', 1)
      FROM public.profiles p
      WHERE p.avatar_url IS NOT NULL 
        AND p.avatar_url LIKE '%/listing-images/%'

      UNION

      -- Active or unexpired sold cover images in cover_image_url column
      SELECT DISTINCT
        split_part(substring(l.cover_image_url from position('/listing-images/' in l.cover_image_url) + 16), '?', 1)
      FROM public.listings l
      WHERE (
        l.status = 'available'
        OR (
          l.status IN ('sold', 'archived')
          AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
          AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
          AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
        )
      ) 
        AND l.cover_image_url LIKE '%/listing-images/%'

      UNION

      -- Active or unexpired sold cover images in specifications
      SELECT DISTINCT
        split_part(substring((l.specifications->>'coverImage') from position('/listing-images/' in (l.specifications->>'coverImage')) + 16), '?', 1)
      FROM public.listings l
      WHERE (
        l.status = 'available'
        OR (
          l.status IN ('sold', 'archived')
          AND COALESCE(l.specifications->>'photos_purged', 'false') <> 'true'
          AND (l.auto_delete_at IS NULL OR l.auto_delete_at > NOW())
          AND (l.sold_at IS NULL OR l.sold_at > NOW() - INTERVAL '7 days')
        )
      ) 
        AND l.specifications->>'coverImage' LIKE '%/listing-images/%'
    )
  LIMIT 50;
$$;

GRANT EXECUTE ON FUNCTION public.get_orphan_storage_paths() TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 10C: Trigger to automatically unlink expired sold or deleted listings
-- from buyers' saved_items so they vanish immediately without clicking
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_auto_unlink_expired_saved_items()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  -- When listing is marked sold past 7 days, or auto_delete_at passes, or photos_purged, or status becomes deleted/hidden
  IF (NEW.status IN ('sold', 'archived') AND (
        (NEW.sold_at IS NOT NULL AND NEW.sold_at <= NOW() - INTERVAL '7 days')
        OR (NEW.auto_delete_at IS NOT NULL AND NEW.auto_delete_at <= NOW())
        OR (NEW.specifications->>'photos_purged' IN ('true', 'TRUE', 't'))
     ))
     OR NEW.status IN ('deleted', 'hidden')
  THEN
    DELETE FROM public.saved_items WHERE listing_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_unlink_expired_saved_items ON public.listings;
CREATE TRIGGER trg_auto_unlink_expired_saved_items
  AFTER INSERT OR UPDATE OF status, sold_at, auto_delete_at, specifications
  ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_auto_unlink_expired_saved_items();

-- 10E. Ensure REPLICA IDENTITY FULL on saved_items & listings so Realtime CDC carries full row columns
ALTER TABLE public.saved_items REPLICA IDENTITY FULL;
ALTER TABLE public.listings REPLICA IDENTITY FULL;

-- 10D. RLS policy to allow buyers or listing sellers to delete saved items
DROP POLICY IF EXISTS "Users can remove their own saved items" ON public.saved_items;
CREATE POLICY "Users can remove their own saved items"
  ON public.saved_items FOR DELETE TO authenticated
  USING (
    auth.uid() = user_id
    OR
    EXISTS (
      SELECT 1 FROM public.listings l 
      WHERE l.id = saved_items.listing_id 
        AND l.seller_id = auth.uid()
    )
  );

-- -------------------------------------------------------------------------
-- Step 11: Helper function to test/simulate expiring any listing by Title or UUID
-- Sets listing status to sold 8 days ago so the application immediately triggers
-- physical Storage API deletion and database photo purge on next load.
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.test_expire_sold_listing(UUID);
DROP FUNCTION IF EXISTS public.test_expire_sold_listing(TEXT);
CREATE OR REPLACE FUNCTION public.test_expire_sold_listing(p_title_or_id TEXT)
RETURNS TABLE (
  action TEXT,
  listing_id UUID,
  title TEXT,
  status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_id UUID;
  v_title TEXT;
  v_seller_id UUID;
BEGIN
  -- Try finding by UUID or Title
  IF p_title_or_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, l.title, l.seller_id INTO v_id, v_title, v_seller_id FROM public.listings l WHERE id = p_title_or_id::UUID;
  ELSE
    SELECT id, l.title, l.seller_id INTO v_id, v_title, v_seller_id FROM public.listings l WHERE l.title ILIKE '%' || p_title_or_id || '%' LIMIT 1;
  END IF;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'No listing found matching "%"', p_title_or_id;
  END IF;

  -- Security check: only the seller of the listing or admin/postgres can test-expire it
  IF (auth.uid() IS NULL OR auth.uid() <> v_seller_id) AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Unauthorized: You can only test-expire your own listings.';
  END IF;

  -- Mock listing sold 8 days ago and expired 1 day ago.
  -- Photo records in listing_images are PRESERVED so the application Storage API
  -- reads the exact paths and removes them from Supabase Storage without leaving orphans!
  UPDATE public.listings
  SET status = 'sold',
      sold_at = NOW() - INTERVAL '8 days',
      auto_delete_at = NOW() - INTERVAL '1 day',
      updated_at = NOW()
  WHERE id = v_id;

  -- Delete from saved_items for this listing so buyers don't have it lingering!
  DELETE FROM public.saved_items WHERE listing_id = v_id;

  RETURN QUERY
  SELECT 
    'Listing marked sold 8 days ago (expired). When app is opened, Storage API automatically purges photos!'::TEXT,
    v_id,
    v_title,
    'sold'::TEXT;
END;
$$;

GRANT EXECUTE ON FUNCTION public.test_expire_sold_listing(TEXT) TO postgres, authenticated, service_role;

-- -------------------------------------------------------------------------
-- Step 12: STORAGE RLS & DATABASE PURGE OF LEGACY DELETED LISTINGS
-- -------------------------------------------------------------------------

-- 12A. Strict Storage API delete policy: authenticated users can only delete objects in their own user folder
DROP POLICY IF EXISTS "Users Delete Own listing-images" ON storage.objects;
CREATE POLICY "Users Delete Own listing-images"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'listing-images' AND
    (storage.foldername(name))[1] = auth.uid()::text
  );

-- 12B. Clean legacy deleted listings and unreferenced records from database tables
DO $$
DECLARE
  v_del_ids UUID[];
  v_del_count INT := 0;
BEGIN
  -- Total data (A to Z) deleted from public.listings for deleted/hidden items
  SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
  INTO v_del_ids
  FROM public.listings
  WHERE status IN ('deleted', 'hidden')
     OR specifications->>'deleted' = 'true'
     OR specifications->>'is_deleted' = 'true';

  IF array_length(v_del_ids, 1) > 0 THEN
    -- Unlink conversations (Preserve 100% of chats and messages!)
    UPDATE public.conversations SET listing_id = NULL WHERE listing_id = ANY(v_del_ids);
    UPDATE public.notifications SET listing_id = NULL WHERE listing_id = ANY(v_del_ids);

    -- Delete child records
    DELETE FROM public.listing_images WHERE listing_id = ANY(v_del_ids);
    DELETE FROM public.saved_items WHERE listing_id = ANY(v_del_ids);
    DELETE FROM public.reports WHERE listing_id = ANY(v_del_ids);

    -- Delete listing rows
    DELETE FROM public.listings WHERE id = ANY(v_del_ids);
    GET DIAGNOSTICS v_del_count = ROW_COUNT;
    RAISE NOTICE 'Deleted/Hidden listings permanently removed: %', v_del_count;
  END IF;

  -- Delete from saved_items for sold listings past 7 days
  DELETE FROM public.saved_items 
  WHERE listing_id IN (
    SELECT id FROM public.listings
    WHERE status IN ('sold', 'archived')
      AND (
        (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
        OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
        OR (specifications->>'photos_purged' = 'true')
      )
  );

  -- Purge orphan photos from listing_images where listing no longer exists
  DELETE FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings);
END $$;

-- -------------------------------------------------------------------------
-- Step 13: Summary & Verification Function
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_listings_cleanup_summary();
CREATE OR REPLACE FUNCTION public.get_listings_cleanup_summary()
RETURNS TABLE (
  verification_check TEXT,
  count_in_database INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, storage, pg_temp
AS $$
  SELECT 
    'Remaining Photos in listing_images for Sold Listings' AS verification_check,
    (SELECT count(*)::int FROM public.listing_images WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'sold')) AS count_in_database
  UNION ALL
  SELECT 
    'Orphan Photos in listing_images (No listing exists)',
    (SELECT count(*)::int FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings))
  UNION ALL
  SELECT 
    'Remaining Sold Items in saved_items table',
    (SELECT count(*)::int FROM public.saved_items WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'sold'))
  UNION ALL
  SELECT 
    'Sold Listings with Photos Purged = true (Data Kept For Seller Only)',
    (SELECT count(*)::int FROM public.listings WHERE status = 'sold' AND specifications->>'photos_purged' = 'true')
  UNION ALL
  SELECT 
    'Active Available Listings in Database',
    (SELECT count(*)::int FROM public.listings WHERE status = 'available')
  UNION ALL
  SELECT 
    'Remaining Files in Storage Bucket listing-images',
    (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'listing-images');
$$;

-- Run verification
SELECT * FROM public.get_listings_cleanup_summary();
