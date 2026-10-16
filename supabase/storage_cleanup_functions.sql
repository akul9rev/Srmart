-- =========================================================================
-- SRMART STORAGE CLEANUP & PERMANENT IMAGE DELETION FUNCTIONS
-- =========================================================================
-- This script provides database-level procedures and functions to ensure
-- that all photos associated with:
--   1. Profile picture changes or removals
--   2. Chat unsent messages
--   3. Deleted listings
--   4. Sold listings past the 7-day retention period
-- are permanently removed from both the database and Supabase Storage (storage.objects),
-- preserving free tier quota and avoiding storage leaks.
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

  -- Filter out directory traversal
  IF v_path IS NOT NULL AND position('..' in v_path) = 0 THEN
    RETURN trim(v_path);
  END IF;

  RETURN NULL;
END;
$$;

-- 2. Procedure / Function: Purge storage objects and records for a given listing
CREATE OR REPLACE FUNCTION public.purge_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, storage
AS $$
DECLARE
  v_img RECORD;
  v_path TEXT;
  v_deleted_storage_count INT := 0;
  v_deleted_rows_count INT := 0;
  v_seller_id UUID;
BEGIN
  -- Verify caller authorization: listing owner or service_role
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id;
  IF v_seller_id IS NOT NULL AND auth.uid() IS NOT NULL AND auth.uid() <> v_seller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- Remove storage objects from storage.objects
  FOR v_img IN
    SELECT image_url, storage_path
    FROM public.listing_images
    WHERE listing_id = p_listing_id
  LOOP
    v_path := COALESCE(v_img.storage_path, public.extract_storage_path(v_img.image_url, 'listing-images'));
    IF v_path IS NOT NULL THEN
      DELETE FROM storage.objects
      WHERE bucket_id = 'listing-images'
        AND name = v_path;
      IF FOUND THEN
        v_deleted_storage_count := v_deleted_storage_count + 1;
      END IF;
    END IF;
  END LOOP;

  -- Remove records from listing_images table
  DELETE FROM public.listing_images
  WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_rows_count = ROW_COUNT;

  -- Clear any specifications image references on the listing row
  UPDATE public.listings
  SET specifications = specifications - 'coverImage' - 'originalImages' - 'coverViewImages' || jsonb_build_object('images_purged', true, 'images_purged_at', NOW())
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'storage_files_deleted', v_deleted_storage_count,
    'rows_deleted', v_deleted_rows_count
  );
END;
$$;

-- Grant execution to authenticated users
GRANT EXECUTE ON FUNCTION public.purge_listing_images(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.purge_listing_images(UUID) TO service_role;

-- 3. Comprehensive 7-Day Sold Listing Purge Function
CREATE OR REPLACE FUNCTION public.cleanup_expired_sold_images()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, storage
AS $$
DECLARE
  v_listing RECORD;
  v_purged_listings_count INT := 0;
  v_total_storage_files INT := 0;
  v_res JSONB;
BEGIN
  -- Find all listings marked 'sold' that have exceeded the 7-day retention period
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
      v_total_storage_files := v_total_storage_files + COALESCE((v_res->>'storage_files_deleted')::INT, 0);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_listings_count,
    'total_storage_files_deleted', v_total_storage_files,
    'timestamp', NOW()
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.cleanup_expired_sold_images() TO authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_sold_images() TO anon;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_sold_images() TO service_role;

-- 4. Immediate one-click orphan cleanup: removes ANY storage files not referenced anywhere
CREATE OR REPLACE FUNCTION public.purge_orphaned_storage_files()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, storage
AS $$
DECLARE
  v_deleted_count INT := 0;
BEGIN
  -- Create temporary table of all active valid file paths
  CREATE TEMP TABLE IF NOT EXISTS active_paths (path TEXT PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE active_paths;

  -- 1. Active profile avatars
  INSERT INTO active_paths (path)
  SELECT DISTINCT public.extract_storage_path(avatar_url, 'listing-images')
  FROM public.profiles
  WHERE avatar_url IS NOT NULL
    AND public.extract_storage_path(avatar_url, 'listing-images') IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- 2. Active listing photos from listing_images
  INSERT INTO active_paths (path)
  SELECT DISTINCT COALESCE(storage_path, public.extract_storage_path(image_url, 'listing-images'))
  FROM public.listing_images
  WHERE image_url IS NOT NULL
    AND COALESCE(storage_path, public.extract_storage_path(image_url, 'listing-images')) IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- 3. Active cover images in specifications
  INSERT INTO active_paths (path)
  SELECT DISTINCT public.extract_storage_path(specifications->>'coverImage', 'listing-images')
  FROM public.listings
  WHERE specifications->>'coverImage' IS NOT NULL
    AND public.extract_storage_path(specifications->>'coverImage', 'listing-images') IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- Delete all unreferenced files in storage.objects that are older than 1 hour (giving ongoing uploads time to finish)
  WITH deleted AS (
    DELETE FROM storage.objects o
    WHERE o.bucket_id = 'listing-images'
      AND o.created_at < NOW() - INTERVAL '1 hour'
      AND NOT EXISTS (
        SELECT 1 FROM active_paths ap WHERE ap.path = o.name
      )
      AND NOT EXISTS (
        -- Protect any chat images still referenced in messages
        SELECT 1 FROM public.messages m
        WHERE m.text LIKE '%[IMAGE:%'
          AND m.text LIKE '%' || o.name || '%'
      )
    RETURNING o.id
  )
  SELECT count(*) INTO v_deleted_count FROM deleted;

  RETURN jsonb_build_object(
    'success', true,
    'orphaned_storage_files_purged', v_deleted_count,
    'timestamp', NOW()
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.purge_orphaned_storage_files() TO authenticated;
GRANT EXECUTE ON FUNCTION public.purge_orphaned_storage_files() TO service_role;

COMMIT;
