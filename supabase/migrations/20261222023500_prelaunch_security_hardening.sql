BEGIN;

-- 1. Lock down SECURITY DEFINER email rate-limit RPCs so anon/authenticated
--    cannot invoke record_email_rate_limit() directly to lock out victims.
REVOKE ALL ON FUNCTION public.record_email_rate_limit(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_email_rate_limit(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.check_email_rate_limit(text, text) FROM PUBLIC, anon;

-- 2. Block suspended users from submitting listing reports.
ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Suspended users cannot insert reports" ON public.reports;
CREATE POLICY "Suspended users cannot insert reports"
  ON public.reports
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

-- 3. Re-flag OLD.listing_id as well when a listing_images row is moved between listings.
CREATE OR REPLACE FUNCTION public.require_listing_image_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.listings
    SET status = 'pending_review', updated_at = now()
    WHERE id = OLD.listing_id AND status IN ('available', 'sold');
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.listing_id IS DISTINCT FROM NEW.listing_id THEN
    UPDATE public.listings
    SET status = 'pending_review', updated_at = now()
    WHERE id = OLD.listing_id AND status IN ('available', 'sold');
  END IF;

  UPDATE public.listings
  SET status = 'pending_review', updated_at = now()
  WHERE id = NEW.listing_id AND status IN ('available', 'sold');
  RETURN NEW;
END;
$$;

COMMIT;
