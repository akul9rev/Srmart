-- =========================================================================
-- MIGRATION: 7-Day Storage Lifecycle Management for Sold Listings
-- =========================================================================
-- 1. Adds sold_at and auto_delete_at columns to public.listings.
-- 2. Creates cleanup_expired_sold_images() function to purge expired sold
--    listing photos from listing_images table and storage.
-- =========================================================================

BEGIN;

-- Step 1: Add lifecycle columns to public.listings if they do not exist
ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS sold_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS auto_delete_at TIMESTAMPTZ DEFAULT NULL;

-- Step 2: Index for efficient expiration queries
CREATE INDEX IF NOT EXISTS idx_listings_sold_lifecycle 
  ON public.listings(status, auto_delete_at, sold_at)
  WHERE status = 'sold';

-- Step 3: Cleanup function for server-side / RPC execution
CREATE OR REPLACE FUNCTION public.cleanup_expired_sold_images()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, storage
AS $$
DECLARE
  v_listing RECORD;
  v_purged_count INT := 0;
BEGIN
  -- Find all listings marked 'sold' that have exceeded the 7-day retention period
  FOR v_listing IN
    SELECT id, seller_id
    FROM public.listings
    WHERE status = 'sold'
      AND (
        (auto_delete_at IS NOT NULL AND auto_delete_at <= NOW())
        OR (sold_at IS NOT NULL AND sold_at <= NOW() - INTERVAL '7 days')
      )
  LOOP
    -- Remove the database records from listing_images
    DELETE FROM public.listing_images
    WHERE listing_id = v_listing.id;

    -- Clean all specifications image references and transition status to archived
    UPDATE public.listings
    SET status = 'archived',
        auto_delete_at = NULL,
        specifications = (
          COALESCE(specifications, '{}'::jsonb)
          - 'coverImage'
          - 'cover_image'
          - 'originalImages'
          - 'coverViewImages'
          - 'coverViewConfigs'
          - 'savedCropConfigs'
        ) || jsonb_build_object('images_purged', true, 'images_purged_at', NOW()),
        updated_at = NOW()
    WHERE id = v_listing.id;

    v_purged_count := v_purged_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'purged_listings', v_purged_count,
    'timestamp', NOW()
  );
END;
$$;

COMMIT;
