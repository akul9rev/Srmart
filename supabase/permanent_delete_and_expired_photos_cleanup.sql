-- =========================================================================
-- SRMART: Permanent Listing Deletion & 7-Day Expired Sold Photos Purge
-- =========================================================================
-- 1. For Deleted Items:
--    - Total data (A to Z) deleted from public.listings, listing_images,
--      saved_items, and reports.
--    - Chat conversations & messages are 100% PRESERVED via ON DELETE SET NULL.
--    - Validation trigger is updated to allow listing dissociation on delete.
-- 2. For Sold Items Past 7 Days:
--    - All photos deleted from listing_images and specifications.
--    - Listing row remains with status = 'sold' and photos_purged = true.
--    - Chat conversations & messages are 100% PRESERVED.
-- =========================================================================

BEGIN;

-- -------------------------------------------------------------------------
-- Step 1: Ensure conversations.listing_id is nullable and has ON DELETE SET NULL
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
-- Step 2: Update conversation validation trigger to allow ON DELETE SET NULL
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Allow listing dissociation (ON DELETE SET NULL)
  IF TG_OP = 'UPDATE' THEN
    IF NEW.listing_id IS NULL AND OLD.listing_id IS NOT NULL THEN
      -- Listing was deleted; keep the conversation and all messages intact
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
-- Step 3: Ensure child tables CASCADE delete when listing is deleted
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
-- Step 4: Stored procedure: delete_listing_permanently
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_listing_permanently(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_seller_id UUID;
  v_image_urls TEXT[];
BEGIN
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id;
  IF v_seller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  -- Security check: caller must be listing owner or service_role/postgres
  IF current_user IN ('authenticated') AND auth.uid() IS NOT NULL AND auth.uid() <> v_seller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Collect image URLs before deletion so client can purge from Storage
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  -- 2. Preserve conversations: dissociate from listing so chats & messages remain intact
  UPDATE public.conversations
  SET listing_id = NULL
  WHERE listing_id = p_listing_id;

  -- 3. Delete child records
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  DELETE FROM public.saved_items WHERE listing_id = p_listing_id;
  DELETE FROM public.reports WHERE listing_id = p_listing_id;

  -- 4. Total A-to-Z deletion from public.listings table
  DELETE FROM public.listings WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_listing_permanently(UUID) TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 5: Stored procedure: purge_expired_sold_listing_images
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

  IF v_listing.status <> 'sold' AND v_listing.status <> 'archived' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing is not sold');
  END IF;

  -- 1. Collect image URLs
  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  -- 2. Delete database records from listing_images
  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  -- 3. Strip photos from specifications, mark photos_purged = true, keep listing row
  UPDATE public.listings
  SET specifications = jsonb_set(
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs',
        '{photos_purged}', 'true'::jsonb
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
-- Step 6: Stored procedure: cleanup_all_expired_sold_images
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
        OR (specifications->>'photos_purged' = 'true')
      )
  LOOP
    v_res := public.purge_expired_sold_listing_images(v_rec.id);
    IF (v_res->>'success')::BOOLEAN THEN
      v_purged_count := v_purged_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.cleanup_all_expired_sold_images() TO authenticated, service_role, postgres;

-- -------------------------------------------------------------------------
-- Step 7: Immediate Database Cleanup of Stale Data
-- -------------------------------------------------------------------------
-- A. Permanently wipe any legacy listings marked status = 'deleted' from A to Z
-- Preserve conversations by setting listing_id = NULL
UPDATE public.conversations
SET listing_id = NULL
WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'deleted');

DELETE FROM public.listing_images
WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'deleted');

DELETE FROM public.saved_items
WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'deleted');

DELETE FROM public.reports
WHERE listing_id IN (SELECT id FROM public.listings WHERE status = 'deleted');

DELETE FROM public.listings
WHERE status = 'deleted';

-- B. Permanently wipe photos for any listings sold more than 7 days ago
DELETE FROM public.listing_images
WHERE listing_id IN (
  SELECT id FROM public.listings
  WHERE (status = 'sold' OR status = 'archived')
    AND (
      (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
      OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
      OR (specifications->>'photos_purged' = 'true')
    )
);

UPDATE public.listings
SET specifications = jsonb_set(
      COALESCE(specifications, '{}'::jsonb)
      - 'coverImage'
      - 'cover_image'
      - 'originalImages'
      - 'coverViewImages'
      - 'coverViewConfigs'
      - 'savedCropConfigs',
      '{photos_purged}', 'true'::jsonb
    ),
    auto_delete_at = NULL,
    updated_at = NOW()
WHERE (status = 'sold' OR status = 'archived')
  AND (
    (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
    OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
  );

COMMIT;
