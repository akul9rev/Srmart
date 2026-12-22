BEGIN;

-- 1. CRITICAL FIX: Restore service_role bypass, seller_id ownership check, and
--    unchanged image_url short-circuit in require_listing_image_review() while
--    keeping OLD.listing_id re-flagging when moving an image across listings.
--    Without this, publish_checked_listing() ALWAYS rolls back on INSERT!
CREATE OR REPLACE FUNCTION public.require_listing_image_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  is_privileged boolean :=
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin');
BEGIN
  IF is_privileged THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.image_url IS NOT DISTINCT FROM NEW.image_url
     AND OLD.listing_id IS NOT DISTINCT FROM NEW.listing_id THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    UPDATE public.listings
    SET status = 'pending_review', updated_at = clock_timestamp()
    WHERE id = OLD.listing_id
      AND seller_id = auth.uid()
      AND status IN ('available', 'sold', 'pending_review');
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.listing_id IS DISTINCT FROM NEW.listing_id THEN
    UPDATE public.listings
    SET status = 'pending_review', updated_at = clock_timestamp()
    WHERE id = OLD.listing_id
      AND seller_id = auth.uid()
      AND status IN ('available', 'sold', 'pending_review');
  END IF;

  UPDATE public.listings
  SET status = 'pending_review', updated_at = clock_timestamp()
  WHERE id = NEW.listing_id
    AND seller_id = auth.uid()
    AND status IN ('available', 'sold', 'pending_review');
  RETURN NULL;
END;
$$;

-- 2. Enforce suspension on push_subscriptions (INSERT/UPDATE), profiles (UPDATE),
--    and storage.objects (INSERT/UPDATE) so blocked users with stale JWTs cannot
--    re-register push tokens, edit profiles, or upload files.
DROP POLICY IF EXISTS "Suspended users cannot insert push subscriptions" ON public.push_subscriptions;
CREATE POLICY "Suspended users cannot insert push subscriptions"
  ON public.push_subscriptions
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Suspended users cannot update push subscriptions" ON public.push_subscriptions;
CREATE POLICY "Suspended users cannot update push subscriptions"
  ON public.push_subscriptions
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.is_caller_not_suspended()))
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Suspended users cannot update profiles" ON public.profiles;
CREATE POLICY "Suspended users cannot update profiles"
  ON public.profiles
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.is_caller_not_suspended()))
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Suspended users cannot upload storage objects" ON storage.objects;
CREATE POLICY "Suspended users cannot upload storage objects"
  ON storage.objects
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

DROP POLICY IF EXISTS "Suspended users cannot update storage objects" ON storage.objects;
CREATE POLICY "Suspended users cannot update storage objects"
  ON storage.objects
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING ((SELECT public.is_caller_not_suspended()))
  WITH CHECK ((SELECT public.is_caller_not_suspended()));

-- 3. Serialize competing checkouts within the API's 15-minute reuse window.
-- Older pending rows must remain eligible for late payment reconciliation.
DROP INDEX IF EXISTS public.idx_boost_orders_unique_pending;
CREATE INDEX IF NOT EXISTS idx_boost_orders_pending_lookup
  ON public.boost_orders (user_id, listing_id, plan_id, amount_paise, created_at DESC)
  WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.guard_recent_boost_checkout()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $checkout$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(
    concat_ws(':', NEW.user_id, NEW.listing_id, NEW.plan_id, NEW.amount_paise), 0));
  IF EXISTS (
    SELECT 1 FROM public.boost_orders
    WHERE user_id = NEW.user_id AND listing_id = NEW.listing_id
      AND plan_id = NEW.plan_id AND amount_paise = NEW.amount_paise
      AND status = 'pending' AND created_at >= now() - interval '15 minutes'
  ) THEN
    RAISE EXCEPTION 'A recent checkout already exists' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$checkout$;
DROP TRIGGER IF EXISTS trg_guard_recent_boost_checkout ON public.boost_orders;
CREATE TRIGGER trg_guard_recent_boost_checkout
BEFORE INSERT ON public.boost_orders FOR EACH ROW
WHEN (NEW.status = 'pending') EXECUTE FUNCTION public.guard_recent_boost_checkout();

COMMIT;
