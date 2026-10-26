-- =========================================================================
-- SRMART: Strip Embedded Base64 Data URLs from listings.specifications
-- Run this once in your Supabase SQL Editor
-- This eliminates 223+ KB of raw image data trapped inside PostgreSQL rows
-- =========================================================================

-- 1. Strip base64 coverViewImages from specifications
UPDATE public.listings
SET specifications = specifications - 'coverViewImages'
WHERE specifications->>'coverViewImages' LIKE '%data:image%';

-- 2. Strip base64 coverImage from specifications
UPDATE public.listings
SET specifications = specifications - 'coverImage'
WHERE specifications->>'coverImage' LIKE '%data:image%';

-- 3. Strip base64 originalImages array if any entry is base64
UPDATE public.listings
SET specifications = specifications - 'originalImages'
WHERE specifications->>'originalImages' LIKE '%data:image%';

-- 4. Verification: Count remaining listings with data:image in specifications
SELECT 
  count(*) as remaining_base64_listings,
  CASE 
    WHEN count(*) = 0 THEN 'CLEAN: All raw base64 data eliminated from database!'
    ELSE 'WARNING: Some base64 rows remain'
  END as status
FROM public.listings
WHERE specifications::text LIKE '%data:image%';
