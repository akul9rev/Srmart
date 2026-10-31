-- =========================================================================
-- SRMART: Strip Embedded Base64 Data URLs from listings.specifications
-- Run this once in your Supabase SQL Editor
-- This eliminates raw image binary blobs trapped inside PostgreSQL rows
-- =========================================================================

-- 1. Strip base64 originalImages array if any entry is base64 or present
UPDATE public.listings
SET specifications = specifications - 'originalImages'
WHERE specifications::text LIKE '%data:image%'
  AND specifications ? 'originalImages';

-- 2. Strip base64 coverViewImages from specifications
UPDATE public.listings
SET specifications = specifications - 'coverViewImages'
WHERE specifications::text LIKE '%data:image%'
  AND specifications ? 'coverViewImages';

-- 3. Strip base64 coverImage from specifications
UPDATE public.listings
SET specifications = specifications - 'coverImage'
WHERE specifications::text LIKE '%data:image%'
  AND specifications ? 'coverImage';

-- 4. Strip base64 cover_image from specifications
UPDATE public.listings
SET specifications = specifications - 'cover_image'
WHERE specifications::text LIKE '%data:image%'
  AND specifications ? 'cover_image';

-- 5. Automated Database Firewall Trigger
-- Automatically prevents any future client from inserting raw base64 data into specifications
CREATE OR REPLACE FUNCTION public.fn_prevent_base64_in_listings()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.specifications IS NOT NULL AND NEW.specifications::text LIKE '%data:image%' THEN
    NEW.specifications := ((NEW.specifications - 'coverViewImages') - 'coverImage') - 'originalImages';
    NEW.specifications := NEW.specifications - 'cover_image';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_base64_in_listings ON public.listings;
CREATE TRIGGER trg_prevent_base64_in_listings
  BEFORE INSERT OR UPDATE OF specifications ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_base64_in_listings();

-- 6. Verification: Count remaining listings with data:image in specifications
SELECT 
  count(*) as remaining_base64_listings,
  CASE 
    WHEN count(*) = 0 THEN 'CLEAN: All raw base64 data eliminated and future prevention trigger active!'
    ELSE 'WARNING: Some base64 rows remain'
  END as status
FROM public.listings
WHERE specifications::text LIKE '%data:image%';
