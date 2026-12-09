-- ============================================================================
-- Anti-Spam Daily Listing Limit (Max 3 new listings per 24 hours per user)
-- Community report auto-moderation remains at 10 unique reports.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.enforce_daily_listing_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_recent_count INTEGER := 0;
BEGIN
  IF NEW.seller_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('daily_listing:' || NEW.seller_id::text));

  SELECT COUNT(*) INTO v_recent_count
  FROM public.listings
  WHERE seller_id = NEW.seller_id
    AND created_at > (NOW() - INTERVAL '24 hours');

  IF v_recent_count >= 3 THEN
    RAISE EXCEPTION 'Daily limit reached: you can publish up to 3 listings per 24 hours to prevent spam.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_daily_listing_limit ON public.listings;
CREATE TRIGGER trg_enforce_daily_listing_limit
  BEFORE INSERT ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_daily_listing_limit();
