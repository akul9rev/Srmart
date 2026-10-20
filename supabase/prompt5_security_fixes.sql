-- =========================================================================
-- PROMPT 5 — SRMART FINAL DEEP PRODUCTION SECURITY HARDENING
-- =========================================================================
-- Fixes Identified During Prompt 5 Comprehensive Security Audit:
-- 1. listing_images: Add WITH CHECK clause on UPDATE and prevent cross-listing image hijacking
-- 2. listings: Add immutability trigger preventing id, seller_id, created_at alteration
-- 3. profiles: Add immutability trigger preventing id, email, created_at alteration & revoke UPDATE(email)
-- 4. notifications: Add immutability trigger preventing tampering with notification content/recipient
-- =========================================================================

-- 1. LISTING IMAGES: ADD WITH CHECK & PREVENT IMAGE REASSIGNMENT / HIJACKING
DROP POLICY IF EXISTS "Listing owners can update images" ON public.listing_images;
CREATE POLICY "Listing owners can update images"
  ON public.listing_images FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.listings l
      WHERE l.id = listing_images.listing_id
      AND l.seller_id = auth.uid()
    )
  );

CREATE OR REPLACE FUNCTION public.validate_listing_image_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.listing_id <> OLD.listing_id THEN
      RAISE EXCEPTION 'Listing image identity and associated listing cannot be altered.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_listing_image_immutability ON public.listing_images;
CREATE TRIGGER trg_validate_listing_image_immutability
  BEFORE UPDATE ON public.listing_images
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_listing_image_immutability();


-- 2. LISTINGS: ENFORCE IMMUTABILITY OF ID, SELLER_ID, AND CREATED_AT ON UPDATE
CREATE OR REPLACE FUNCTION public.enforce_listing_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'Listing ID cannot be altered.';
  END IF;
  IF NEW.seller_id <> OLD.seller_id THEN
    RAISE EXCEPTION 'Listing ownership cannot be transferred.';
  END IF;
  IF NEW.created_at <> OLD.created_at THEN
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


-- 3. PROFILES: ENFORCE IMMUTABILITY OF ID, EMAIL, AND CREATED_AT ON DIRECT CLIENT UPDATE
CREATE OR REPLACE FUNCTION public.enforce_profile_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'Profile ID cannot be altered.';
  END IF;
  IF NEW.email <> OLD.email THEN
    RAISE EXCEPTION 'Profile email must be updated through authentication provider.';
  END IF;
  IF NEW.created_at <> OLD.created_at THEN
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

-- Revoke direct client update on email column in profiles table
REVOKE UPDATE (email) ON public.profiles FROM authenticated;


-- 4. NOTIFICATIONS: ENFORCE IMMUTABILITY OF CONTENT AND RECIPIENT ON UPDATE
CREATE OR REPLACE FUNCTION public.enforce_notification_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.type <> OLD.type OR NEW.title <> OLD.title OR NEW.body <> OLD.body OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Notification content and recipient cannot be altered.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_enforce_notification_immutability ON public.notifications;
CREATE TRIGGER trg_enforce_notification_immutability
  BEFORE UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_notification_immutability();


-- 5. MESSAGES: ENSURE AUTHENTICATED SENDERS CAN DELETE THEIR OWN MESSAGES (UNSEND)
DROP POLICY IF EXISTS "Senders can delete their own messages" ON public.messages;
CREATE POLICY "Senders can delete their own messages"
  ON public.messages FOR DELETE TO authenticated
  USING (auth.uid() = sender_id);


-- 6. MESSAGES: SERVER-SIDE SECURE UNSEND RPC (SECURITY DEFINER)
DROP FUNCTION IF EXISTS public.unsend_message(UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID, TEXT);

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
  -- 1. Hard delete by message ID if provided, enforcing sender authorization
  IF p_message_id IS NOT NULL THEN
    SELECT conversation_id, sender_id INTO v_found_conv_id, v_sender_id
    FROM public.messages
    WHERE id = p_message_id;

    IF v_found_conv_id IS NOT NULL THEN
      v_conv_id := v_found_conv_id;
    END IF;

    -- Enforce that an authenticated user can only unsend their own messages
    IF auth.uid() IS NOT NULL AND v_sender_id IS NOT NULL AND v_sender_id <> auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized: only the original sender can unsend this message.';
    END IF;

    DELETE FROM public.messages WHERE id = p_message_id;
  END IF;

  -- 2. Hard delete by text content if provided, scoped to the caller's messages
  IF v_conv_id IS NOT NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    DELETE FROM public.messages
    WHERE conversation_id = v_conv_id
      AND (auth.uid() IS NULL OR sender_id = auth.uid())
      AND (
        text = p_text 
        OR TRIM(text) = TRIM(p_text)
        OR text = ('[IMAGE: ' || p_text || ']')
      );
  ELSIF v_conv_id IS NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    SELECT conversation_id INTO v_conv_id
    FROM public.messages
    WHERE (auth.uid() IS NULL OR sender_id = auth.uid())
      AND (text = p_text OR TRIM(text) = TRIM(p_text))
    LIMIT 1;

    DELETE FROM public.messages
    WHERE (auth.uid() IS NULL OR sender_id = auth.uid())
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
        ORDER BY created_at DESC, id DESC
        LIMIT 1;

        UPDATE public.conversations
        SET last_message = COALESCE(v_last_text, ''),
            last_message_at = v_last_time
        WHERE id = v_conv_id;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 4. Clean up any orphaned or matching message notifications
  BEGIN
    IF p_message_id IS NOT NULL THEN
      DELETE FROM public.notifications WHERE message_id = p_message_id;
    END IF;

    IF v_conv_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.messages
        WHERE conversation_id = v_conv_id
          AND read = false
      ) THEN
        DELETE FROM public.notifications
        WHERE conversation_id = v_conv_id
          AND type = 'message'
          AND read = false;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID,
  p_conversation_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, p_conversation_id, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, NULL, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID) TO authenticated, service_role;


-- 7. MESSAGES: ALLOW SENDER TO MARK AS [UNSENT] IN IMMUTABILITY TRIGGER
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
  -- Allow marking as [UNSENT] by sender
  IF NEW.text = '[UNSENT]' AND (auth.uid() = OLD.sender_id OR auth.uid() IS NULL) THEN
    RETURN NEW;
  END IF;

  -- Prevent altering message identity, conversation, or sender provenance
  IF NEW.id <> OLD.id OR NEW.conversation_id <> OLD.conversation_id OR NEW.sender_id <> OLD.sender_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Message identity, sender, and conversation provenance cannot be altered.';
  END IF;

  -- Prevent altering message content/text
  IF NEW.text <> OLD.text THEN
    RAISE EXCEPTION 'Message text is immutable once sent.';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

