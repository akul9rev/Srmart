-- =========================================================================
-- SRMART DATABASE CLEANUP FUNCTIONS
-- =========================================================================
-- In Supabase, direct SQL 'DELETE FROM storage.objects' is blocked by design
-- (protect_delete trigger) to prevent metadata desync with the S3 file store.
-- Physical storage deletion must be handled via the Supabase Storage API:
--   supabase.storage.from('listing-images').remove(paths)
-- which is what our application code (src/utils/storageUtils.js) does.
--
-- This script safely cleans up the database tables:
--   1. Removes expired rows from public.listing_images
--   2. Strips image URLs from public.listings specifications
--   3. Sets status to 'archived' for sold items past 7 days
-- =========================================================================

BEGIN;

-- 1. Helper function: Extract clean storage object path from image URL
CREATE OR REPLACE FUNCTION public.extract_storage_path(p_url TEXT, p_bucket TEXT DEFAULT 'listing-images')
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_marker TEXT := '/storage/v1/object/public/' || p_bucket || '/';
  v_render_marker TEXT := '/storage/v1/render/image/public/' || p_bucket || '/';
  v_sign_marker TEXT := '/storage/v1/object/sign/' || p_bucket || '/';
  v_short_marker TEXT := p_bucket || '/';
  v_path TEXT := NULL;
  v_idx INT;
BEGIN
  IF p_url IS NULL OR length(trim(p_url)) = 0 THEN
    RETURN NULL;
  END IF;

  v_idx := position(v_marker in p_url);
  IF v_idx > 0 THEN
    v_path := split_part(substring(p_url from v_idx + length(v_marker)), '?', 1);
  ELSE
    v_idx := position(v_render_marker in p_url);
    IF v_idx > 0 THEN
      v_path := split_part(substring(p_url from v_idx + length(v_render_marker)), '?', 1);
    ELSE
      v_idx := position(v_sign_marker in p_url);
      IF v_idx > 0 THEN
        v_path := split_part(substring(p_url from v_idx + length(v_sign_marker)), '?', 1);
      ELSE
        IF starts_with(p_url, v_short_marker) THEN
          v_path := split_part(substring(p_url from length(v_short_marker) + 1), '?', 1);
        ELSIF p_url ~ '^[0-9a-fA-F-]{36}/' THEN
          v_path := split_part(p_url, '?', 1);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_path IS NOT NULL AND position('..' in v_path) = 0 THEN
    RETURN trim(v_path);
  END IF;

  RETURN NULL;
END;
$$;

-- 2. Procedure / Function: Purge database image records for a given listing
CREATE OR REPLACE FUNCTION public.purge_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_deleted_rows_count INT := 0;
  v_seller_id UUID;
BEGIN
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id FOR UPDATE;
  IF (auth.uid() IS NULL OR (v_seller_id IS NOT NULL AND auth.uid() <> v_seller_id))
     AND current_user NOT IN ('postgres', 'service_role')
     AND auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- Remove records from listing_images table
  DELETE FROM public.listing_images
  WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_rows_count = ROW_COUNT;

  -- Clear all specifications image references and transition status to deleted
  UPDATE public.listings
  SET status = 'deleted',
      auto_delete_at = NULL,
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs'
      ),
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'rows_deleted', v_deleted_rows_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_listing_images(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_listing_images(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.purge_listing_images(UUID) TO service_role;

-- 3. Comprehensive 7-Day Sold Listing Purge Function
CREATE OR REPLACE FUNCTION public.cleanup_expired_sold_images()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_listing RECORD;
  v_purged_listings_count INT := 0;
  v_total_rows INT := 0;
  v_res JSONB;
BEGIN
  FOR v_listing IN
    SELECT id
    FROM public.listings
    WHERE status = 'sold'
      AND (
        (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
        OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
      )
  LOOP
    v_res := public.purge_listing_images(v_listing.id);
    IF (v_res->>'success')::BOOLEAN THEN
      v_purged_listings_count := v_purged_listings_count + 1;
      v_total_rows := v_total_rows + COALESCE((v_res->>'rows_deleted')::INT, 0);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_listings_count,
    'total_image_rows_deleted', v_total_rows,
    'timestamp', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_sold_images() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_sold_images() TO service_role;

COMMIT;

-- Test run the database cleanup function:
SELECT public.cleanup_expired_sold_images();
