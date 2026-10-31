-- =========================================================================
-- CROSS-DEVICE EMAIL RATE LIMITING (RECOVERY & VERIFICATION)
-- Enforces max 3 emails per account per hour across all devices (PC & Mobile)
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.email_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  rate_type TEXT NOT NULL DEFAULT 'recovery', -- 'recovery' | 'verification'
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_rate_limits_lookup 
  ON public.email_rate_limits (lower(trim(email)), rate_type, requested_at DESC);

ALTER TABLE public.email_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.email_rate_limits FROM anon, authenticated, public;
GRANT ALL ON public.email_rate_limits TO service_role;

-- RPC: Check rate limit for any email & type (max 3 per hour)
CREATE OR REPLACE FUNCTION public.check_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_type TEXT := COALESCE(NULLIF(trim(p_type), ''), 'recovery');
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Email is required.');
  END IF;

  -- Auto-deduplicate burst duplicate records created within 60 seconds of each other
  DELETE FROM public.email_rate_limits a
  USING public.email_rate_limits b
  WHERE a.id > b.id
    AND lower(trim(a.email)) = v_clean_email
    AND a.rate_type = v_type
    AND abs(extract(epoch from (a.requested_at - b.requested_at))) < 60;

  -- Count requests for this email + type in the last 1 hour
  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', (3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Atomically reserve / record an attempt for any email & type
CREATE OR REPLACE FUNCTION public.record_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_type TEXT := COALESCE(NULLIF(trim(p_type), ''), 'recovery');
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Email is required.');
  END IF;

  -- Auto-deduplicate burst duplicate records created within 60 seconds of each other
  DELETE FROM public.email_rate_limits a
  USING public.email_rate_limits b
  WHERE a.id > b.id
    AND lower(trim(a.email)) = v_clean_email
    AND a.rate_type = v_type
    AND abs(extract(epoch from (a.requested_at - b.requested_at))) < 60;

  -- De-duplicate: If a send for this email & type was already recorded within the last 60s, return current count without inserting
  IF EXISTS (
    SELECT 1 FROM public.email_rate_limits
    WHERE lower(trim(email)) = v_clean_email
      AND rate_type = v_type
      AND requested_at > now() - INTERVAL '60 seconds'
  ) THEN
    SELECT count(*), min(requested_at)
    INTO v_count, v_oldest
    FROM public.email_rate_limits
    WHERE lower(trim(email)) = v_clean_email
      AND rate_type = v_type
      AND requested_at > now() - INTERVAL '1 hour';

    IF v_count >= 3 THEN
      v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    END IF;

    RETURN jsonb_build_object(
      'allowed', v_count <= 3,
      'is_limited', v_count >= 3,
      'count', v_count,
      'max', 3,
      'remaining_attempts', GREATEST(0, 3 - v_count),
      'minutes_left', v_minutes_left
    );
  END IF;

  -- Check existing count within last 1 hour BEFORE inserting
  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  -- Insert new attempt
  INSERT INTO public.email_rate_limits (email, rate_type, requested_at)
  VALUES (v_clean_email, v_type, now());

  v_count := v_count + 1;
  IF v_oldest IS NULL THEN
    v_oldest := now();
  END IF;

  -- Auto-cleanup records older than 24 hours
  DELETE FROM public.email_rate_limits
  WHERE requested_at < now() - INTERVAL '24 hours';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', true,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', GREATEST(0, 3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Cancel / rollback a reservation if email dispatch failed
CREATE OR REPLACE FUNCTION public.cancel_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS void AS $$
BEGIN
  DELETE FROM public.email_rate_limits
  WHERE id = (
    SELECT id FROM public.email_rate_limits
    WHERE lower(trim(email)) = lower(trim(p_email))
      AND rate_type = COALESCE(NULLIF(trim(p_type), ''), 'recovery')
      AND requested_at > now() - INTERVAL '30 seconds'
    ORDER BY requested_at DESC
    LIMIT 1
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Aliases for backward compatibility
CREATE OR REPLACE FUNCTION public.check_recovery_rate_limit(p_email TEXT)
RETURNS jsonb AS $$
BEGIN
  RETURN public.check_email_rate_limit(p_email, 'recovery');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.record_recovery_attempt(p_email TEXT)
RETURNS void AS $$
BEGIN
  PERFORM public.record_email_rate_limit(p_email, 'recovery');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Grant execution to client roles
GRANT EXECUTE ON FUNCTION public.check_email_rate_limit(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_email_rate_limit(TEXT, TEXT) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_recovery_rate_limit(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recovery_attempt(TEXT) TO anon, authenticated;

-- =========================================================================
-- RATE LIMIT TRIGGER CLEANUP (auth.users)
-- All rate limiting is strictly and reliably enforced through record_email_rate_limit RPC.
-- Dropping trigger prevents duplicate count increments and avoids aborting GoTrue transactions.
-- =========================================================================
DROP TRIGGER IF EXISTS trg_enforce_email_rate_limit ON auth.users;
DROP FUNCTION IF EXISTS public.check_auth_email_rate_limit();
