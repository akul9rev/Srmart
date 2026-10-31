-- =========================================================================
-- SRMART SECURITY HARDENING MIGRATION V2
-- Fixes NULL comparison bypasses, unsend authorization, suspended email privacy,
-- and reports read permissions.
-- =========================================================================

-- 1. HARDEN PROFILE IMMUTABILITY TRIGGER (Prevent NULL comparison bypass)
CREATE OR REPLACE FUNCTION public.enforce_profile_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Profile ID cannot be altered.';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Profile email must be updated through authentication provider.';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Profile creation timestamp cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_profile_immutability ON public.profiles;
CREATE TRIGGER trg_enforce_profile_immutability
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_profile_immutability();


-- 2. HARDEN LISTING IMMUTABILITY TRIGGER (Prevent NULL comparison bypass)
CREATE OR REPLACE FUNCTION public.enforce_listing_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Listing ID cannot be altered.';
  END IF;
  IF NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
    RAISE EXCEPTION 'Listing ownership cannot be transferred.';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Listing creation timestamp cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_listing_immutability ON public.listings;
CREATE TRIGGER trg_enforce_listing_immutability
  BEFORE UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_listing_immutability();


-- 3. HARDEN MESSAGE IMMUTABILITY TRIGGER (Prevent NULL comparison bypass on text)
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
  -- Prevent altering message identity, conversation, or sender provenance
  IF NEW.id IS DISTINCT FROM OLD.id 
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id 
     OR NEW.sender_id IS DISTINCT FROM OLD.sender_id 
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Message identity, sender, and conversation provenance cannot be altered.';
  END IF;

  -- Prevent altering message content/text
  IF NEW.text IS DISTINCT FROM OLD.text THEN
    RAISE EXCEPTION 'Message text is immutable once sent.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_message_immutability ON public.messages;
CREATE TRIGGER trg_enforce_message_immutability
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_message_immutability();


-- 4. HARDEN NOTIFICATION IMMUTABILITY TRIGGER (Include listing_id and IS DISTINCT FROM)
CREATE OR REPLACE FUNCTION public.enforce_notification_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id 
     OR NEW.user_id IS DISTINCT FROM OLD.user_id 
     OR NEW.type IS DISTINCT FROM OLD.type 
     OR NEW.title IS DISTINCT FROM OLD.title 
     OR NEW.body IS DISTINCT FROM OLD.body 
     OR NEW.listing_id IS DISTINCT FROM OLD.listing_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Notification content, listing association, and recipient cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_notification_immutability ON public.notifications;
CREATE TRIGGER trg_enforce_notification_immutability
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_notification_immutability();


-- 5. HARDEN UNSEND_MESSAGE RPC (Strict caller authentication, no NULL bypasses)
CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID DEFAULT NULL,
  p_conversation_id UUID DEFAULT NULL,
  p_text TEXT DEFAULT NULL
)
RETURNS boolean AS $$
DECLARE
  v_conv_id UUID := p_conversation_id;
  v_found_conv_id UUID;
  v_sender_id UUID;
  v_last_text TEXT;
  v_last_time TIMESTAMPTZ;
  v_count INT;
BEGIN
  -- Strictly require authenticated user session
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to unsend messages.';
  END IF;

  -- 1. Hard delete by message ID if provided, enforcing sender authorization
  IF p_message_id IS NOT NULL THEN
    SELECT conversation_id, sender_id INTO v_found_conv_id, v_sender_id
    FROM public.messages
    WHERE id = p_message_id;

    IF NOT FOUND OR v_sender_id IS NULL THEN
      RETURN false;
    END IF;

    -- Enforce that an authenticated user can only unsend their own messages
    IF v_sender_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized: only the original sender can unsend this message.';
    END IF;

    IF v_found_conv_id IS NOT NULL THEN
      v_conv_id := v_found_conv_id;
    END IF;

    DELETE FROM public.messages WHERE id = p_message_id;
  END IF;

  -- 2. Hard delete by text content if provided, scoped strictly to the caller's messages
  IF v_conv_id IS NOT NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    DELETE FROM public.messages
    WHERE conversation_id = v_conv_id
      AND sender_id = auth.uid()
      AND (
        text = p_text 
        OR TRIM(text) = TRIM(p_text)
        OR text = ('[IMAGE: ' || p_text || ']')
      );
  ELSIF v_conv_id IS NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    SELECT conversation_id INTO v_conv_id
    FROM public.messages
    WHERE sender_id = auth.uid()
      AND (text = p_text OR TRIM(text) = TRIM(p_text))
    LIMIT 1;

    DELETE FROM public.messages
    WHERE sender_id = auth.uid()
      AND (text = p_text OR TRIM(text) = TRIM(p_text));
  END IF;

  -- 3. Safely update conversation last_message snippet
  BEGIN
    IF v_conv_id IS NOT NULL THEN
      SELECT count(*) INTO v_count
      FROM public.messages
      WHERE conversation_id = v_conv_id;

      IF v_count = 0 THEN
        UPDATE public.conversations
        SET last_message = '',
            last_message_at = NULL
        WHERE id = v_conv_id;
      ELSE
        SELECT text, created_at INTO v_last_text, v_last_time
        FROM public.messages
        WHERE conversation_id = v_conv_id
        ORDER BY created_at DESC
        LIMIT 1;

        UPDATE public.conversations
        SET last_message = COALESCE(v_last_text, ''),
            last_message_at = v_last_time
        WHERE id = v_conv_id;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- Fallback non-fatal
  END;

  RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- 6. ALLOW USERS TO READ THEIR OWN SUBMITTED REPORTS FOR CROSS-DEVICE SYNC
DROP POLICY IF EXISTS "Users can read own submitted reports" ON public.reports;
CREATE POLICY "Users can read own submitted reports"
  ON public.reports FOR SELECT TO authenticated
  USING (reporter_id = auth.uid());


-- 7. SUSPENDED EMAILS: PREVENT DATA HARVESTING / PRIVACY LEAK
ALTER TABLE public.suspended_emails ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow read on suspended_emails" ON public.suspended_emails;
REVOKE ALL ON public.suspended_emails FROM anon, authenticated, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suspended_emails TO service_role;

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

GRANT EXECUTE ON FUNCTION public.is_email_suspended(TEXT) TO anon, authenticated, service_role;


-- 8. REVOKE CANCEL_EMAIL_RATE_LIMIT FROM ANON & AUTHENTICATED (Prevent Rate Limit Erasure)
REVOKE EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.cancel_email_rate_limit(TEXT, TEXT) TO service_role;


-- 9. PREVENT NULL COMPARISON BYPASSES IN CONVERSATION IMMUTABILITY
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Allow listing dissociation (ON DELETE SET NULL)
  IF TG_OP = 'UPDATE' THEN
    IF NEW.listing_id IS NULL THEN
      -- Listing was deleted or dissociated; preserve conversations and messages
      IF NEW.id IS DISTINCT FROM OLD.id 
         OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id 
         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
        RAISE EXCEPTION 'Conversation identity, buyer, and seller cannot be altered.';
      END IF;
      RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id 
       OR (NEW.listing_id IS DISTINCT FROM OLD.listing_id)
       OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id 
       OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
      RAISE EXCEPTION 'Conversation identity, listing, buyer, and seller cannot be altered.';
    END IF;
    RETURN NEW;
  END IF;

  -- Validation on INSERT
  IF NEW.buyer_id = NEW.seller_id THEN
    RAISE EXCEPTION 'Buyer and seller cannot be the same user.';
  END IF;

  SELECT seller_id INTO actual_seller_id FROM public.listings WHERE id = NEW.listing_id;
  IF actual_seller_id IS NULL THEN
    RAISE EXCEPTION 'Listing does not exist.';
  END IF;

  IF NEW.seller_id <> actual_seller_id THEN
    RAISE EXCEPTION 'Seller ID must match the actual owner of the listing.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- 10. ENFORCE AUTHENTICATION IN REPORT SUBMISSION TRIGGER
CREATE OR REPLACE FUNCTION public.validate_report_submission()
RETURNS TRIGGER AS $$
DECLARE
  v_seller_id UUID;
  v_recent_count INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to submit reports.';
  END IF;

  IF NEW.reporter_id IS NULL OR NEW.reporter_id <> auth.uid() THEN
    NEW.reporter_id := auth.uid();
  END IF;

  IF NEW.listing_id IS NULL THEN
    RAISE EXCEPTION 'A report must reference a valid listing.';
  END IF;

  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = NEW.listing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reported listing does not exist.';
  END IF;

  IF v_seller_id IS NOT NULL AND v_seller_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot report your own listing.';
  END IF;

  SELECT count(*) INTO v_recent_count
  FROM public.reports
  WHERE reporter_id = auth.uid() AND created_at > (now() - interval '10 minutes');

  IF v_recent_count >= 10 THEN
    RAISE EXCEPTION 'Too many reports submitted recently. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;


-- 11. REVOKE UPDATE PERMISSIONS ON SAVED_ITEMS (Immutable Association Table)
REVOKE UPDATE ON public.saved_items FROM anon, authenticated, public;


-- 12. HARDEN LOGIN RATE LIMITS (Prevent Anonymous Brute-Force Reset)
CREATE OR REPLACE FUNCTION public.check_login_rate_limit(p_email text)
RETURNS jsonb AS $$
DECLARE
  v_headers jsonb;
  v_ip text;
  v_rec record;
  v_clean_email text := lower(trim(p_email));
  v_wait_seconds int;
BEGIN
  IF v_clean_email IS NULL OR v_clean_email = '' THEN
    RETURN jsonb_build_object('allowed', false, 'message', 'Email address is required.');
  END IF;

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

  DELETE FROM public.auth_rate_limits WHERE updated_at < (now() - interval '24 hours');

  IF p_success THEN
    -- Only allow deleting rate limit row if caller is genuinely authenticated with that email
    -- Prevents anonymous brute-force callers from passing p_success = true to reset lockout
    IF auth.uid() IS NOT NULL AND lower(trim(COALESCE(auth.jwt()->>'email', ''))) = v_clean_email THEN
      DELETE FROM public.auth_rate_limits
      WHERE ip_address = v_ip AND email = v_clean_email;
    END IF;
  ELSE
    SELECT * INTO v_rec
    FROM public.auth_rate_limits
    WHERE ip_address = v_ip AND email = v_clean_email;

    IF FOUND THEN
      v_count := v_rec.failed_attempts + 1;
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


