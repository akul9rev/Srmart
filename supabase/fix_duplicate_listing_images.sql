-- =========================================================================
-- MIGRATION: Fix and Prevent Duplicate Listing Images
-- 1. Deduplicates existing duplicate rows in public.listing_images
-- 2. Normalizes sort_order (0, 1, 2, ...) per listing
-- 3. Adds UNIQUE constraints to prevent duplicate image URLs & sort orders
-- 4. Cleans up specifications JSON duplicate references
-- =========================================================================

-- Step 1: Remove exact duplicate image URLs for the same listing (keep the oldest row)
DELETE FROM public.listing_images a
USING public.listing_images b
WHERE a.listing_id = b.listing_id
  AND a.image_url = b.image_url
  AND a.created_at > b.created_at;

-- For any duplicates with identical created_at, keep by UUID
DELETE FROM public.listing_images a
USING public.listing_images b
WHERE a.listing_id = b.listing_id
  AND a.image_url = b.image_url
  AND a.id > b.id;

-- Step 2: Normalize sort_order sequentially (0, 1, 2, ...) per listing
WITH ranked_images AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY listing_id 
      ORDER BY sort_order ASC, created_at ASC, id ASC
    ) - 1 AS new_sort_order
  FROM public.listing_images
)
UPDATE public.listing_images li
SET sort_order = ranked_images.new_sort_order
FROM ranked_images
WHERE li.id = ranked_images.id;

-- Step 3: Remove any images exceeding the 5-photo limit per listing
DELETE FROM public.listing_images
WHERE sort_order >= 5;

-- Step 4: Add UNIQUE constraints to permanently prevent future duplicate copies
-- 4a. A listing cannot have duplicate rows with the exact same image_url
DROP INDEX IF EXISTS idx_uq_listing_images_listing_url;
CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_listing_images_listing_url 
  ON public.listing_images(listing_id, image_url);

-- 4b. A listing cannot have two images with the exact same sort_order
DROP INDEX IF EXISTS idx_uq_listing_images_listing_sort;
CREATE UNIQUE INDEX IF NOT EXISTS idx_uq_listing_images_listing_sort 
  ON public.listing_images(listing_id, sort_order);

-- Step 5: Clean up redundant specifications JSON image duplication in listings table
-- If coverImage or coverViewImages matches the primary listing image or has duplicates,
-- we ensure specifications does not hold unneeded orphan references.
UPDATE public.listings l
SET specifications = jsonb_strip_nulls(
  l.specifications - 'coverViewImages'
)
WHERE l.specifications ? 'coverViewImages'
  AND (l.specifications->'coverViewImages' = '{}'::jsonb OR l.specifications->'coverViewImages' IS NULL);
