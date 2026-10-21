-- =========================================================================
-- PASSWORD RECOVERY PER-EMAIL HOURLY RATE LIMITING
-- Ensures max 3 recovery emails can be sent per email address per hour
-- (Protects Brevo transactional email quota without locking browsers or other users)
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.password_recovery_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Index for speedy lookups by email & timestamp
CREATE INDEX IF NOT EXISTS idx_pw_recovery_rate_email_time 
  ON public.password_recovery_rate_limits (lower(trim(email)), requested_at DESC);

-- Enable Row Level Security
ALTER TABLE public.password_recovery_rate_limits ENABLE ROW LEVEL SECURITY;

-- Deny direct client queries to prevent leaking email addresses
REVOKE ALL ON public.password_recovery_rate_limits FROM anon, authenticated, public;
GRANT ALL ON public.password_recovery_rate_limits TO service_role;

-- RPC: Check if email is allowed to send recovery email (max 3 per hour)
CREATE OR REPLACE FUNCTION public.check_recovery_rate_limit(p_email TEXT)
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 THEN
    RETURN jsonb_build_object('allowed', false, 'message', 'Email is required.');
  END IF;

  -- Count requests for this email in the last 1 hour
  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.password_recovery_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'count', v_count,
      'max', 3,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 password reset links have already been sent to this email in the last hour.'
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'count', v_count,
    'max', 3,
    'remaining_attempts', (3 - v_count)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- RPC: Record a recovery email request for this email
CREATE OR REPLACE FUNCTION public.record_recovery_attempt(p_email TEXT)
RETURNS void AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
BEGIN
  IF v_clean_email IS NOT NULL AND length(v_clean_email) > 0 THEN
    INSERT INTO public.password_recovery_rate_limits (email, requested_at)
    VALUES (v_clean_email, now());
  END IF;

  -- Auto-cleanup records older than 24 hours
  DELETE FROM public.password_recovery_rate_limits
  WHERE requested_at < now() - INTERVAL '24 hours';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Grant execution to client roles
GRANT EXECUTE ON FUNCTION public.check_recovery_rate_limit(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recovery_attempt(TEXT) TO anon, authenticated;
