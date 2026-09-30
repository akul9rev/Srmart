-- =========================================================================
-- SRMART PROMPT 3 AUDITED PRODUCTION SECURITY FIXES
-- Safe to execute on existing database. Paste into Supabase SQL Editor & Run.
-- 
-- 1. Server-side Login Rate Limiting (Cloudflare/PostgREST IP detection + Lockout)
-- 2. Anti-Report Spam (Matches existing public.reports schema: reporter_id, listing_id)
-- 3. Database-Level Enforcement of Maximum 5 Images per Listing (Parent row lock)
-- 4. Restrict Listing Image URLs to Trusted Origins & Path Verification
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. SERVER-SIDE LOGIN RATE LIMITING (public.auth_rate_limits)
-- -------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address TEXT NOT NULL,
  email TEXT NOT NULL,
  failed_attempts INT DEFAULT 1 CHECK (failed_attempts >= 0),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT uq_ip_email UNIQUE (ip_address, email)
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_lookup ON public.auth_rate_limits(ip_address, email);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated ON public.auth_rate_limits(updated_at);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;

-- Revoke direct table access from client roles
REVOKE ALL ON public.auth_rate_limits FROM anon, authenticated;

-- RPC: Check if client IP + email is currently locked out
CREATE OR REPLACE FUNCTION public.check_login_rate_limit(p_email text)
RETURNS jsonb AS $$
DECLARE
  v_headers jsonb;
  v_ip text;
  v_rec record;
  v_clean_email text := lower(trim(p_email));
  v_wait_seconds int;
BEGIN
  -- Extract caller IP from Cloudflare/PostgREST headers or PostgreSQL socket
  BEGIN
    IF NULLIF(current_setting('request.headers', true), '') IS NOT NULL THEN
      v_headers := current_setting('request.headers', true)::jsonb;
      v_ip := COALESCE(
        NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
        NULLIF(trim(v_headers->>'x-real-ip'), ''),
        NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '')
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  IF v_ip IS NULL THEN
    BEGIN
      v_ip := inet_client_addr()::text;
    EXCEPTION WHEN OTHERS THEN
      v_ip := NULL;
    END;
  END IF;

  v_ip := COALESCE(NULLIF(trim(v_ip), ''), 'unknown');

  SELECT * INTO v_rec
  FROM public.auth_rate_limits
  WHERE ip_address = v_ip AND email = v_clean_email;

  IF FOUND AND v_rec.locked_until IS NOT NULL AND v_rec.locked_until > now() THEN
    v_wait_seconds := EXTRACT(EPOCH FROM (v_rec.locked_until - now()))::int;
    RETURN jsonb_build_object(
      'allowed', false,
      'wait_seconds', v_wait_seconds,
      'message', 'Too many failed login attempts. Please wait ' || v_wait_seconds || 's before trying again.'
    );
  END IF;

  RETURN jsonb_build_object('allowed', true);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Record failed attempt or clear on successful login
CREATE OR REPLACE FUNCTION public.record_login_attempt(p_email text, p_success boolean)
RETURNS void AS $$
DECLARE
  v_headers jsonb;
  v_ip text;
  v_clean_email text := lower(trim(p_email));
  v_rec record;
  v_count int;
  v_lock_until timestamptz := NULL;
BEGIN
  -- Extract caller IP from Cloudflare/PostgREST headers or PostgreSQL socket
  BEGIN
    IF NULLIF(current_setting('request.headers', true), '') IS NOT NULL THEN
      v_headers := current_setting('request.headers', true)::jsonb;
      v_ip := COALESCE(
        NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
        NULLIF(trim(v_headers->>'x-real-ip'), ''),
        NULLIF(trim(split_part(v_headers->>'x-forwarded-for', ',', 1)), '')
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_ip := NULL;
  END;

  IF v_ip IS NULL THEN
    BEGIN
      v_ip := inet_client_addr()::text;
    EXCEPTION WHEN OTHERS THEN
      v_ip := NULL;
    END;
  END IF;

  v_ip := COALESCE(NULLIF(trim(v_ip), ''), 'unknown');

  -- Periodic prune of stale records older than 24 hours
  DELETE FROM public.auth_rate_limits WHERE updated_at < (now() - interval '24 hours');

  IF p_success THEN
    -- Clear record on successful authentication
    DELETE FROM public.auth_rate_limits
    WHERE ip_address = v_ip AND email = v_clean_email;
  ELSE
    SELECT * INTO v_rec
    FROM public.auth_rate_limits
    WHERE ip_address = v_ip AND email = v_clean_email;

    IF FOUND THEN
      v_count := v_rec.failed_attempts + 1;
      -- Progressive lockout: 5 attempts -> 30s, 8 attempts -> 60s, 10+ attempts -> 120s
      IF v_count >= 10 THEN
        v_lock_until := now() + interval '120 seconds';
      ELSIF v_count >= 8 THEN
        v_lock_until := now() + interval '60 seconds';
      ELSIF v_count >= 5 THEN
        v_lock_until := now() + interval '30 seconds';
      END IF;

      UPDATE public.auth_rate_limits
      SET failed_attempts = v_count,
          locked_until = v_lock_until,
          updated_at = now()
      WHERE id = v_rec.id;
    ELSE
      INSERT INTO public.auth_rate_limits (ip_address, email, failed_attempts, updated_at)
      VALUES (v_ip, v_clean_email, 1, now())
      ON CONFLICT (ip_address, email) DO UPDATE
      SET failed_attempts = public.auth_rate_limits.failed_attempts + 1,
          updated_at = now();
    END IF;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.check_login_rate_limit(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_login_attempt(text, boolean) TO anon, authenticated;


-- -------------------------------------------------------------------------
-- 2. PREVENT DUPLICATE REPORT SPAM & SELF-REPORTING (public.reports)
-- Uses exact existing schema: reporter_id, listing_id, reason, description
-- -------------------------------------------------------------------------

-- 1. Unique constraint: A user can only report a given listing once
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_report_listing 
  ON public.reports (reporter_id, listing_id);

-- 2. Validation Trigger: Prevent self-reporting, check existence, and throttle flooding
CREATE OR REPLACE FUNCTION public.validate_report_submission()
RETURNS TRIGGER AS $$
DECLARE
  v_seller_id UUID;
  v_recent_count INT;
BEGIN
  -- Force reporter_id to match the authenticated caller
  IF NEW.reporter_id IS NULL OR NEW.reporter_id <> auth.uid() THEN
    NEW.reporter_id := auth.uid();
  END IF;

  -- Ensure listing_id is provided
  IF NEW.listing_id IS NULL THEN
    RAISE EXCEPTION 'A report must reference a valid listing.';
  END IF;

  -- Verify listing existence and prevent reporting own listing
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = NEW.listing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reported listing does not exist.';
  END IF;

  IF v_seller_id IS NOT NULL AND v_seller_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot report your own listing.';
  END IF;

  -- Rate limit: Maximum 10 reports per user within 10 minutes
  SELECT count(*) INTO v_recent_count
  FROM public.reports
  WHERE reporter_id = auth.uid() AND created_at > (now() - interval '10 minutes');

  IF v_recent_count >= 10 THEN
    RAISE EXCEPTION 'Too many reports submitted recently. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_report_submission ON public.reports;
CREATE TRIGGER trg_validate_report_submission
  BEFORE INSERT ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_report_submission();


-- -------------------------------------------------------------------------
-- 3. ENFORCE 5-IMAGE LIMIT PER LISTING (With Row Lock to Prevent Race Conditions)
-- -------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_max_listing_images()
RETURNS TRIGGER AS $$
DECLARE
  v_current_count INT;
BEGIN
  -- Lock the parent listing row to serialize concurrent image uploads and eliminate race conditions
  PERFORM 1 FROM public.listings WHERE id = NEW.listing_id FOR UPDATE;

  SELECT count(*) INTO v_current_count
  FROM public.listing_images
  WHERE listing_id = NEW.listing_id;

  IF v_current_count >= 5 THEN
    RAISE EXCEPTION 'Maximum limit of 5 images per listing exceeded.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_max_listing_images ON public.listing_images;
CREATE TRIGGER trg_enforce_max_listing_images
  BEFORE INSERT ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_max_listing_images();


-- -------------------------------------------------------------------------
-- 4. RESTRICT LISTING IMAGE URLS TO TRUSTED STORAGE PATHS
-- -------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_listing_image_url()
RETURNS TRIGGER AS $$
BEGIN
  -- Enforce that image_url points strictly to trusted storage domains and expected paths
  IF NOT (
    NEW.image_url ~* '^https://[a-zA-Z0-9-]+\.supabase\.co/storage/v1/object/public/listing-images/'
    OR NEW.image_url ~* '^https://images\.unsplash\.com/'
    OR NEW.image_url ~* '^https://res\.cloudinary\.com/'
    OR NEW.image_url ~* '^/images/'
  ) THEN
    RAISE EXCEPTION 'Invalid image URL domain or path. Images must be hosted on trusted storage.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_listing_image_url ON public.listing_images;
CREATE TRIGGER trg_validate_listing_image_url
  BEFORE INSERT OR UPDATE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_listing_image_url();
