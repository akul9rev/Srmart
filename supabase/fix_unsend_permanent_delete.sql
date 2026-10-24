-- =========================================================================
-- MIGRATION: Permanent Unsend Message Hard-Deletion (NEW APPROACH)
-- =========================================================================
-- 1. Purges all historical [UNSENT] leftover rows from public.messages
-- 2. Allows direct hard DELETE on public.messages for sender auth.uid() = sender_id
-- 3. Drops restrictive triggers that blocked conversation updates
-- 4. Creates public.unsend_message RPC (SECURITY DEFINER)
--    Performs permanent hard DELETE with zero rollbacks
-- 5. Cleans up legacy <!--unsent:...--> tags from conversations.last_message
-- =========================================================================

-- Step 1: Purge any old soft-deleted messages from public.messages table
DELETE FROM public.messages
WHERE text = '[UNSENT]' OR text LIKE '[UNSENT]%';

-- Step 2: Ensure DELETE RLS policy permits deleting messages only to the original sender
DROP POLICY IF EXISTS "Senders can delete their own messages" ON public.messages;
DROP POLICY IF EXISTS "Participants can delete messages" ON public.messages;
DROP POLICY IF EXISTS "Anyone can delete messages" ON public.messages;
DROP POLICY IF EXISTS "Allow delete on messages" ON public.messages;

CREATE POLICY "Senders can delete their own messages"
  ON public.messages FOR DELETE TO authenticated
  USING (auth.uid() = sender_id);

-- Step 3: Ensure UPDATE RLS policy permits updating read state only to conversation participants
DROP POLICY IF EXISTS "Senders can unsend their own messages" ON public.messages;
DROP POLICY IF EXISTS "Participants can mark messages read" ON public.messages;
DROP POLICY IF EXISTS "Participants can update messages" ON public.messages;

CREATE POLICY "Participants can mark messages read"
  ON public.messages FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

-- Step 4: Ensure conversation validation trigger enforces participant immutability on UPDATE without blocking message updates
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Allow listing dissociation (ON DELETE SET NULL)
  IF TG_OP = 'UPDATE' THEN
    IF NEW.listing_id IS NULL THEN
      -- Listing was deleted or dissociated; preserve conversations and messages
      IF NEW.id <> OLD.id OR NEW.buyer_id <> OLD.buyer_id OR NEW.seller_id <> OLD.seller_id THEN
        RAISE EXCEPTION 'Conversation identity, buyer, and seller cannot be altered.';
      END IF;
      RETURN NEW;
    END IF;

    IF NEW.id <> OLD.id 
       OR (NEW.listing_id IS DISTINCT FROM OLD.listing_id)
       OR NEW.buyer_id <> OLD.buyer_id 
       OR NEW.seller_id <> OLD.seller_id THEN
      RAISE EXCEPTION 'Conversation identity, listing, buyer, and seller cannot be altered.';
    END IF;
    RETURN NEW;
  END IF;

  -- Validation on INSERT
  IF NEW.buyer_id = NEW.seller_id THEN
    RAISE EXCEPTION 'Buyer and seller cannot be the same user.';
  END IF;

  IF NEW.listing_id IS NOT NULL THEN
    SELECT seller_id INTO actual_seller_id FROM public.listings WHERE id = NEW.listing_id;
    IF actual_seller_id IS NOT NULL AND NEW.seller_id <> actual_seller_id THEN
      RAISE EXCEPTION 'Seller ID must match the actual owner of the listing.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_conversation ON public.conversations;
CREATE TRIGGER trg_validate_conversation
  BEFORE INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.validate_conversation_participants();

-- Step 5: Drop all older unsend_message signatures to prevent parameter mismatch
DROP FUNCTION IF EXISTS public.unsend_message(UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID);
DROP FUNCTION IF EXISTS public.unsend_message(UUID, UUID, TEXT);

-- Step 6: Create public.unsend_message RPC (SECURITY DEFINER)
-- Hard deletes message by ID and cleans conversation last_message snippet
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
    -- Ignore conversation update issues so message deletion is never blocked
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
          AND type = 'message';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 2-parameter signature overload
CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID,
  p_conversation_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, p_conversation_id, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 1-parameter signature overload
CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id UUID
)
RETURNS boolean AS $$
BEGIN
  RETURN public.unsend_message(p_message_id, NULL, NULL);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Step 7: Grant execute permissions securely
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) FROM public, anon;
REVOKE EXECUTE ON FUNCTION public.unsend_message(UUID) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID) TO authenticated, service_role;

-- Step 8: Ensure immutability trigger enforces identity, timestamps, and text immutability on UPDATE
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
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

DROP TRIGGER IF EXISTS trg_enforce_message_immutability ON public.messages;
CREATE TRIGGER trg_enforce_message_immutability
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_message_immutability();

-- Step 9: Clean up any legacy encoded tags or [UNSENT] in conversations table
UPDATE public.conversations
SET last_message = regexp_replace(last_message, '\s*<!--unsent:[^>]*-->', '', 'g')
WHERE last_message LIKE '%<!--unsent:%';

UPDATE public.conversations
SET last_message = '', last_message_at = NULL
WHERE last_message = '[UNSENT]' OR last_message LIKE '[UNSENT]%';

UPDATE public.conversations
SET last_message = '', last_message_at = NULL
WHERE trim(last_message) = '' AND last_message_at IS NOT NULL;

-- Step 10: Notification synchronization and cascading unsend cleanup
-- 10.1 Ensure notifications table has message_id column with CASCADE delete
ALTER TABLE public.notifications 
  ADD COLUMN IF NOT EXISTS message_id UUID REFERENCES public.messages(id) ON DELETE CASCADE;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type IN ('message', 'listing_removed', 'system', 'chat'));

CREATE INDEX IF NOT EXISTS idx_notifications_message_id ON public.notifications(message_id);
ALTER TABLE public.notifications REPLICA IDENTITY FULL;

-- 10.2 Ensure new message notifications track message_id
CREATE OR REPLACE FUNCTION public.handle_new_message_notification()
RETURNS TRIGGER AS $$
DECLARE
  v_buyer_id UUID;
  v_seller_id UUID;
  v_listing_id UUID;
  v_recipient_id UUID;
  v_sender_name TEXT;
  v_listing_title TEXT;
  v_body TEXT;
BEGIN
  SELECT buyer_id, seller_id, listing_id
  INTO v_buyer_id, v_seller_id, v_listing_id
  FROM public.conversations
  WHERE id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF NEW.sender_id = v_buyer_id THEN
    v_recipient_id := v_seller_id;
  ELSIF NEW.sender_id = v_seller_id THEN
    v_recipient_id := v_buyer_id;
  ELSE
    RETURN NEW;
  END IF;

  IF v_recipient_id IS NULL OR v_recipient_id = NEW.sender_id THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO v_sender_name
  FROM public.profiles
  WHERE id = NEW.sender_id;

  IF v_sender_name IS NULL OR v_sender_name = '' THEN
    v_sender_name := 'A student';
  ELSE
    v_sender_name := split_part(v_sender_name, ' ', 1);
  END IF;

  IF v_listing_id IS NOT NULL THEN
    SELECT title INTO v_listing_title
    FROM public.listings
    WHERE id = v_listing_id;
  END IF;

  IF v_listing_title IS NOT NULL AND v_listing_title <> '' THEN
    v_body := v_sender_name || ' sent you a message about ' || v_listing_title;
  ELSE
    v_body := v_sender_name || ' sent you a message';
  END IF;

  INSERT INTO public.notifications (
    user_id,
    type,
    title,
    body,
    conversation_id,
    listing_id,
    message_id,
    read,
    created_at
  ) VALUES (
    v_recipient_id,
    'message',
    'New message',
    v_body,
    NEW.conversation_id,
    v_listing_id,
    NEW.id,
    false,
    now()
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS tr_on_new_message_notification ON public.messages;
CREATE TRIGGER tr_on_new_message_notification
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_message_notification();

-- 10.3 Automatic trigger to remove notifications when messages are unsent/deleted
CREATE OR REPLACE FUNCTION public.handle_deleted_message_notification()
RETURNS TRIGGER AS $$
BEGIN
  -- Cascade delete any notifications referencing this message ID
  DELETE FROM public.notifications
  WHERE message_id = OLD.id;

  -- If no unread messages remain in this conversation, clean up unread notifications
  IF OLD.conversation_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.messages
      WHERE conversation_id = OLD.conversation_id
        AND read = false
    ) THEN
      DELETE FROM public.notifications
      WHERE conversation_id = OLD.conversation_id
        AND type = 'message'
        AND read = false;
    END IF;
  END IF;

  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS tr_on_deleted_message_notification ON public.messages;
CREATE TRIGGER tr_on_deleted_message_notification
  AFTER DELETE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_deleted_message_notification();

-- 10.4 Purge historical orphaned notifications for already-deleted messages or clean conversations
DELETE FROM public.notifications n
WHERE n.type = 'message'
  AND (
    (n.message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.id = n.message_id))
    OR
    (n.read = false AND n.conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.conversation_id = n.conversation_id AND m.read = false))
  );

