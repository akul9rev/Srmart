BEGIN;

ALTER TABLE public.listings DROP CONSTRAINT IF EXISTS listings_status_check;
ALTER TABLE public.listings ADD CONSTRAINT listings_status_check
  CHECK (status IN ('available', 'sold', 'hidden', 'deleted', 'archived', 'pending_review'));

DROP POLICY IF EXISTS "Pending listings are private" ON public.listings;
CREATE POLICY "Pending listings are private"
ON public.listings AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (status <> 'pending_review' OR seller_id = auth.uid());

DROP POLICY IF EXISTS "Pending listing galleries are private" ON public.listing_images;
CREATE POLICY "Pending listing galleries are private"
ON public.listing_images AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (EXISTS (SELECT 1 FROM public.listings l WHERE l.id = listing_id));

CREATE OR REPLACE FUNCTION public.require_listing_review()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending_review';
  ELSIF (OLD.status = 'pending_review' AND NEW.status <> 'deleted')
    OR (NEW.status IN ('available', 'sold') AND OLD.status NOT IN ('available', 'sold'))
    OR (NEW.status IN ('available', 'sold') AND (
      OLD.title IS DISTINCT FROM NEW.title OR OLD.description IS DISTINCT FROM NEW.description
      OR OLD.category IS DISTINCT FROM NEW.category OR OLD.condition IS DISTINCT FROM NEW.condition
      OR OLD.pickup_location IS DISTINCT FROM NEW.pickup_location
      OR OLD.cover_image_url IS DISTINCT FROM NEW.cover_image_url
      OR OLD.specifications IS DISTINCT FROM NEW.specifications
    )) THEN
    NEW.status := 'pending_review';
  END IF;
  IF NEW.status = 'pending_review' THEN NEW.updated_at := clock_timestamp(); END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_listing_review ON public.listings;
CREATE TRIGGER trg_require_listing_review
BEFORE INSERT OR UPDATE ON public.listings
FOR EACH ROW EXECUTE FUNCTION public.require_listing_review();

CREATE OR REPLACE FUNCTION public.require_listing_image_review()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  target_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.listing_id ELSE NEW.listing_id END;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.image_url IS NOT DISTINCT FROM NEW.image_url THEN RETURN NULL; END IF;
  UPDATE public.listings SET status = 'pending_review', updated_at = clock_timestamp()
    WHERE id = target_id AND seller_id = auth.uid()
      AND status IN ('available', 'sold', 'pending_review');
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_listing_image_review ON public.listing_images;
CREATE TRIGGER trg_require_listing_image_review AFTER INSERT OR UPDATE OR DELETE ON public.listing_images
FOR EACH ROW EXECUTE FUNCTION public.require_listing_image_review();

CREATE OR REPLACE FUNCTION public.complete_listing_review(
  p_id uuid, p_owner uuid, p_version timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE changed integer;
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;
  UPDATE public.listings SET status = 'available', sold_at = NULL, auto_delete_at = NULL, updated_at = clock_timestamp()
  WHERE id = p_id AND seller_id = p_owner AND updated_at = p_version AND status = 'pending_review';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_listing_review(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_listing_review(uuid, uuid, timestamptz) TO service_role;

COMMIT;
