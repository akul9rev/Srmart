-- =========================================================================
-- SRMART MAXIMUM EGRESS CONSERVATION FOR 10K-20K USERS
-- Run this in your Supabase SQL Editor once
-- =========================================================================

-- 1. Add stored generated column for short_description (max 100 chars)
-- This eliminates 97% of description payload in home/browse feeds
ALTER TABLE public.listings 
ADD COLUMN IF NOT EXISTS short_description TEXT 
GENERATED ALWAYS AS (SUBSTRING(description FROM 1 FOR 100)) STORED;

-- 2. Add single cover_image_url column directly on public.listings
-- This eliminates the need to join listing_images table and download 5+ URLs per card
ALTER TABLE public.listings 
ADD COLUMN IF NOT EXISTS cover_image_url TEXT;

-- 3. Backfill cover_image_url for all existing listings
UPDATE public.listings l
SET cover_image_url = COALESCE(
  (
    SELECT image_url 
    FROM public.listing_images li 
    WHERE li.listing_id = l.id 
    ORDER BY li.sort_order ASC, li.created_at ASC 
    LIMIT 1
  ),
  l.specifications->>'coverImage',
  l.specifications->>'cover_image'
)
WHERE cover_image_url IS NULL;

-- 4. Automatically keep cover_image_url synchronized on listings table
CREATE OR REPLACE FUNCTION public.fn_sync_listing_cover_image()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_listing_id UUID;
  v_cover_url TEXT;
BEGIN
  v_listing_id := COALESCE(NEW.listing_id, OLD.listing_id);
  IF v_listing_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  SELECT image_url INTO v_cover_url
  FROM public.listing_images
  WHERE listing_id = v_listing_id
  ORDER BY sort_order ASC, created_at ASC
  LIMIT 1;

  IF v_cover_url IS NULL THEN
    SELECT COALESCE(specifications->>'coverImage', specifications->>'cover_image') INTO v_cover_url
    FROM public.listings
    WHERE id = v_listing_id;
  END IF;

  UPDATE public.listings
  SET cover_image_url = v_cover_url
  WHERE id = v_listing_id
    AND cover_image_url IS DISTINCT FROM v_cover_url;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_listing_cover_image ON public.listing_images;
CREATE TRIGGER trg_sync_listing_cover_image
  AFTER INSERT OR UPDATE OR DELETE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_listing_cover_image();

-- 5. High-speed index on updated_at for instant Delta Sync queries
CREATE INDEX IF NOT EXISTS idx_listings_updated_at_desc 
ON public.listings(updated_at DESC);

-- 6. Grant access to public columns
GRANT SELECT ON public.listings TO anon, authenticated, service_role;
GRANT UPDATE (cover_image_url) ON public.listings TO authenticated, service_role;
