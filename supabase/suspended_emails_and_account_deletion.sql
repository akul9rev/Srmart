-- =========================================================================
-- SUSPENDED EMAILS TABLE & TRIGGERS
-- Permanently blocks suspended emails from creating new accounts
-- while allowing cleanly deleted users to be treated as fresh accounts.
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.suspended_emails (
  email TEXT PRIMARY KEY,
  reason TEXT DEFAULT 'Violation of community guidelines',
  suspended_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.suspended_emails ENABLE ROW LEVEL SECURITY;

-- Revoke blanket public / client read access to protect student privacy
DROP POLICY IF EXISTS "Allow read on suspended_emails" ON public.suspended_emails;
REVOKE ALL ON public.suspended_emails FROM anon, authenticated, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suspended_emails TO service_role;

-- Function: Auto-sync suspended emails from profiles.is_suspended
CREATE OR REPLACE FUNCTION public.sync_suspended_email()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.is_suspended = true AND (OLD IS NULL OR OLD.is_suspended IS DISTINCT FROM true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      INSERT INTO public.suspended_emails (email, suspended_at)
      VALUES (lower(trim(NEW.email)), now())
      ON CONFLICT (email) DO NOTHING;
    END IF;
  ELSIF NEW.is_suspended = false AND (OLD IS NOT NULL AND OLD.is_suspended = true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      DELETE FROM public.suspended_emails WHERE email = lower(trim(NEW.email));
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_sync_suspended_email ON public.profiles;
CREATE TRIGGER trg_sync_suspended_email
  AFTER INSERT OR UPDATE OF is_suspended ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_suspended_email();

-- Also populate any existing suspended accounts in profiles
INSERT INTO public.suspended_emails (email, suspended_at)
SELECT lower(trim(email)), COALESCE(suspended_at, now())
FROM public.profiles
WHERE is_suspended = true AND email IS NOT NULL AND trim(email) <> ''
ON CONFLICT (email) DO NOTHING;

-- Lightweight RPC check_email_suspended (conserves egress, returns boolean)
CREATE OR REPLACE FUNCTION public.is_email_suspended(p_email TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  IF p_email IS NULL OR trim(p_email) = '' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.suspended_emails 
    WHERE email = lower(trim(p_email))
  ) OR EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE lower(trim(email)) = lower(trim(p_email)) AND is_suspended = true
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.is_email_suspended(TEXT) TO anon, authenticated;
