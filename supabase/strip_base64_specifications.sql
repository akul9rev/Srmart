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

-- 4. Automated Database Firewall Trigger
-- Automatically prevents any future client from inserting raw base64 data into specifications
CREATE OR REPLACE FUNCTION public.fn_prevent_base64_in_listings()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.specifications IS NOT NULL AND NEW.specifications::text LIKE '%data:image%' THEN
    NEW.specifications := NEW.specifications - 'coverViewImages' - 'coverImage' - 'originalImages';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_base64_in_listings ON public.listings;
CREATE TRIGGER trg_prevent_base64_in_listings
  BEFORE INSERT OR UPDATE OF specifications ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_prevent_base64_in_listings();

-- 5. Verification: Count remaining listings with data:image in specifications
SELECT 
  count(*) as remaining_base64_listings,
  CASE 
    WHEN count(*) = 0 THEN 'CLEAN: All raw base64 data eliminated and future prevention trigger active!'
    ELSE 'WARNING: Some base64 rows remain'
  END as status
FROM public.listings
WHERE specifications::text LIKE '%data:image%';
