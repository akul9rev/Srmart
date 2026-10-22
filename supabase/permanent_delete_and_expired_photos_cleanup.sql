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
      -- Listing was deleted or dissociated; keep the conversation and all messages intact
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
  v_image_urls TEXT[];
BEGIN
  IF p_listing_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, seller_id INTO v_target_id, v_seller_id FROM public.listings WHERE id = p_listing_id::UUID;
  ELSE
    SELECT id, seller_id INTO v_target_id, v_seller_id FROM public.listings WHERE slug = p_listing_id LIMIT 1;
  END IF;

  IF v_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Security check: caller must be listing owner or service_role/postgres
  IF auth.uid() IS NOT NULL AND auth.uid() <> v_seller_id AND current_user NOT IN ('postgres', 'service_role') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs before deletion
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = v_target_id;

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
  SELECT id, seller_id, status, sold_at, auto_delete_at, specifications
  INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id;

  IF v_listing.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- 1. Collect image URLs
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  -- 2. Delete database records from listing_images
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  -- 3. Delete from saved_items
  DELETE FROM public.saved_items WHERE listing_id = p_listing_id;

  -- 4. Strip photos from specifications, mark photos_purged = true, keep listing row with status = 'sold'
  UPDATE public.listings
  SET status = 'sold',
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
-- Step 10: Automatic Database Trigger for Expired Sold Listings
-- Automatically deletes photos from storage.objects, listing_images & saved_items
-- whenever an expired sold item is updated (either in the app or via mock query)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_purge_expired_sold_trigger_fn()
RETURNS TRIGGER AS $$
DECLARE
  v_storage_names TEXT[];
BEGIN
  IF NEW.status = 'sold' AND (
    (NEW.auto_delete_at IS NOT NULL AND NEW.auto_delete_at <= NOW())
    OR (NEW.sold_at IS NOT NULL AND NEW.sold_at <= NOW() - INTERVAL '7 days')
    OR (NEW.specifications->>'photos_purged' = 'true')
  ) THEN
    -- 1. Collect storage object paths from listing_images BEFORE deleting rows
    SELECT array_agg(DISTINCT 
      COALESCE(
        storage_path,
        split_part(substring(image_url from position('/listing-images/' in image_url) + 16), '?', 1)
      )
    )
    INTO v_storage_names
    FROM public.listing_images
    WHERE listing_id = NEW.id;

    -- Also check coverImage in OLD specifications
    IF OLD.specifications->>'coverImage' LIKE '%/listing-images/%' THEN
      v_storage_names := array_append(
        v_storage_names, 
        split_part(substring((OLD.specifications->>'coverImage') from position('/listing-images/' in (OLD.specifications->>'coverImage')) + 16), '?', 1)
      );
    END IF;

    -- 2. Permanently delete physical files from Supabase Storage (storage.objects table)
    IF v_storage_names IS NOT NULL AND array_length(v_storage_names, 1) > 0 THEN
      DELETE FROM storage.objects
      WHERE bucket_id = 'listing-images'
        AND name = ANY(v_storage_names)
        AND name NOT LIKE '%/chat_%';
    END IF;

    -- 3. Delete photos from listing_images table
    DELETE FROM public.listing_images WHERE listing_id = NEW.id;

    -- 4. Delete from saved_items table
    DELETE FROM public.saved_items WHERE listing_id = NEW.id;

    -- 5. Clean specifications photo keys
    NEW.specifications := (
      COALESCE(NEW.specifications, '{}'::jsonb)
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
    );
    NEW.auto_delete_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, storage, pg_temp;

DROP TRIGGER IF EXISTS trg_auto_purge_expired_sold ON public.listings;
CREATE TRIGGER trg_auto_purge_expired_sold
  BEFORE UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_purge_expired_sold_trigger_fn();

-- -------------------------------------------------------------------------
-- Step 11: Helper function to test/simulate expiring any listing by Title or UUID
-- -------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.test_expire_sold_listing(UUID);
DROP FUNCTION IF EXISTS public.test_expire_sold_listing(TEXT);
CREATE OR REPLACE FUNCTION public.test_expire_sold_listing(p_title_or_id TEXT)
RETURNS TABLE (
  action TEXT,
  listing_id UUID,
  title TEXT,
  status TEXT,
  photos_purged BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage, extensions
AS $$
DECLARE
  v_id UUID;
  v_title TEXT;
  v_storage_names TEXT[];
BEGIN
  -- Try finding by UUID or Title
  IF p_title_or_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, l.title INTO v_id, v_title FROM public.listings l WHERE id = p_title_or_id::UUID;
  ELSE
    SELECT id, l.title INTO v_id, v_title FROM public.listings l WHERE l.title ILIKE '%' || p_title_or_id || '%' LIMIT 1;
  END IF;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'No listing found matching "%"', p_title_or_id;
  END IF;

  -- 1. Collect storage paths before deleting listing_images
  SELECT array_agg(DISTINCT 
    COALESCE(
      storage_path,
      split_part(substring(image_url from position('/listing-images/' in image_url) + 16), '?', 1)
    )
  )
  INTO v_storage_names
  FROM public.listing_images
  WHERE listing_id = v_id;

  -- 2. Delete physical files from Supabase Storage (storage.objects)
  IF v_storage_names IS NOT NULL AND array_length(v_storage_names, 1) > 0 THEN
    DELETE FROM storage.objects
    WHERE bucket_id = 'listing-images'
      AND name = ANY(v_storage_names)
      AND name NOT LIKE '%/chat_%';
  END IF;

  -- 3. Purge photos from listing_images
  DELETE FROM public.listing_images WHERE listing_id = v_id;

  -- 4. Delete from saved_items
  DELETE FROM public.saved_items WHERE listing_id = v_id;

  -- 5. Mark sold 8 days ago and purge specifications
  UPDATE public.listings
  SET status = 'sold',
      sold_at = NOW() - INTERVAL '8 days',
      auto_delete_at = NULL,
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'image'
        - 'images'
        - 'photos'
        || jsonb_build_object('photos_purged', true)
      ),
      updated_at = NOW()
  WHERE id = v_id;

  RETURN QUERY
  SELECT 
    'Listing marked sold past 7 days & photos purged'::TEXT,
    v_id,
    v_title,
    'sold'::TEXT,
    true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.test_expire_sold_listing(TEXT) TO postgres, authenticated, service_role;

-- -------------------------------------------------------------------------
-- Step 12: IMMEDIATE DATABASE PURGE OF EXISTING SOLD & DELETED ITEMS
-- -------------------------------------------------------------------------
DO $$
DECLARE
  v_del_ids UUID[];
  v_sold_ids UUID[];
  v_del_count INT := 0;
  v_sold_count INT := 0;
BEGIN
  -- 12A. Delete legacy deleted/hidden listings (Total data A-to-Z removed)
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

  -- 12B. Purge photos & saved items for ALL sold listings in the database
  SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
  INTO v_sold_ids
  FROM public.listings
  WHERE status IN ('sold', 'archived');

  IF array_length(v_sold_ids, 1) > 0 THEN
    -- Delete all photos from listing_images table
    DELETE FROM public.listing_images WHERE listing_id = ANY(v_sold_ids);

    -- Delete from saved_items
    DELETE FROM public.saved_items WHERE listing_id = ANY(v_sold_ids);

    -- Strip image specifications, mark photos_purged = true, keep listing row with status = 'sold'
    UPDATE public.listings
    SET status = 'sold',
        sold_at = COALESCE(sold_at, NOW() - INTERVAL '8 days'),
        auto_delete_at = NULL,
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
        updated_at = NOW()
    WHERE id = ANY(v_sold_ids);

    GET DIAGNOSTICS v_sold_count = ROW_COUNT;
    RAISE NOTICE 'Sold listings photos purged: %', v_sold_count;
  END IF;

  -- 12C. Purge any orphan photos from listing_images where listing no longer exists
  DELETE FROM public.listing_images WHERE listing_id NOT IN (SELECT id FROM public.listings);

  -- 12D. PERMANENTLY PURGE PHYSICAL FILES FROM SUPABASE STORAGE (storage.objects)
  -- Deletes all unreferenced files to immediately free storage quota and conserve egress
  DELETE FROM storage.objects
  WHERE bucket_id = 'listing-images'
    AND name NOT LIKE '%/chat_%'
    AND name NOT IN (
      SELECT DISTINCT 
        COALESCE(
          li.storage_path,
          split_part(substring(li.image_url from position('/listing-images/' in li.image_url) + 16), '?', 1)
        )
      FROM public.listing_images li
      JOIN public.listings l ON l.id = li.listing_id
      WHERE l.status = 'available'

      UNION

      SELECT DISTINCT
        split_part(substring(p.avatar_url from position('/listing-images/' in p.avatar_url) + 16), '?', 1)
      FROM public.profiles p
      WHERE p.avatar_url IS NOT NULL 
        AND p.avatar_url LIKE '%/listing-images/%'

      UNION

      SELECT DISTINCT
        split_part(substring((l.specifications->>'coverImage') from position('/listing-images/' in (l.specifications->>'coverImage')) + 16), '?', 1)
      FROM public.listings l
      WHERE l.status = 'available' 
        AND l.specifications->>'coverImage' LIKE '%/listing-images/%'
    );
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
