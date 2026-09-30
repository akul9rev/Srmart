-- =========================================================================
-- PASSWORD RESET OTP TABLE
-- Run this in your Supabase SQL Editor to add OTP functionality
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.password_reset_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  otp_code TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Index for fast lookups
CREATE INDEX IF NOT EXISTS idx_password_reset_otps_email ON public.password_reset_otps(email);
CREATE INDEX IF NOT EXISTS idx_password_reset_otps_expires ON public.password_reset_otps(expires_at);

-- Enable RLS
ALTER TABLE public.password_reset_otps ENABLE ROW LEVEL SECURITY;

-- Block all direct client SELECT queries (OTPs must never be read directly by clients)
DROP POLICY IF EXISTS "Users can read OTPs for their email" ON public.password_reset_otps;
DROP POLICY IF EXISTS "Anyone can request password reset" ON public.password_reset_otps;
DROP POLICY IF EXISTS "Anyone can update OTPs" ON public.password_reset_otps;

-- Only service_role can directly manage OTP table
CREATE POLICY "Service role full access on OTPs"
  ON public.password_reset_otps
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- Atomic verification & consumption function (Prevents reuse, unauthorized reads, and expired OTPs)
CREATE OR REPLACE FUNCTION public.verify_and_consume_otp(p_email TEXT, p_otp_code TEXT)
RETURNS BOOLEAN AS $$
DECLARE
  v_otp_id UUID;
BEGIN
  IF p_email IS NULL OR p_otp_code IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Lock and find matching valid, unexpired, unused OTP record
  SELECT id INTO v_otp_id
  FROM public.password_reset_otps
  WHERE lower(trim(email)) = lower(trim(p_email))
    AND trim(otp_code) = trim(p_otp_code)
    AND used = FALSE
    AND expires_at > now()
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_otp_id IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Atomically consume the OTP to strictly prevent token reuse
  UPDATE public.password_reset_otps
  SET used = TRUE
  WHERE id = v_otp_id;

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Function to cleanup expired OTPs (run periodically)
CREATE OR REPLACE FUNCTION public.cleanup_expired_otps()
RETURNS void AS $$
BEGIN
  DELETE FROM public.password_reset_otps
  WHERE expires_at < now() - INTERVAL '1 hour' OR used = TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Revoke direct table read permissions from public/anon/authenticated roles
REVOKE ALL ON TABLE public.password_reset_otps FROM anon, authenticated, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.password_reset_otps TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_and_consume_otp(TEXT, TEXT) TO anon, authenticated;

-- =========================================================================
-- NOTE: SRMART's production application natively uses Supabase Auth's built-in
-- resetPasswordForEmail() and verifyOtp() flow (handled internally by Supabase Auth).
-- =========================================================================
