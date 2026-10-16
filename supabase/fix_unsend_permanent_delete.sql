-- =========================================================================
-- MIGRATION: Permanent Unsend Message Hard-Deletion (NEW APPROACH)
-- =========================================================================
-- 1. Purges all historical [UNSENT] leftover rows from public.messages
-- 2. Allows direct hard DELETE on public.messages for everyone
-- 3. Drops restrictive triggers that blocked conversation updates
-- 4. Creates public.unsend_message RPC (SECURITY DEFINER)
--    Performs permanent hard DELETE with zero rollbacks
-- 5. Cleans up legacy <!--unsent:...--> tags from conversations.last_message
-- =========================================================================

-- Step 1: Purge any old soft-deleted messages from public.messages table
DELETE FROM public.messages
WHERE text = '[UNSENT]' OR text LIKE '[UNSENT]%';

-- Step 2: Ensure DELETE RLS policy permits deleting messages on public.messages
DROP POLICY IF EXISTS "Senders can delete their own messages" ON public.messages;
DROP POLICY IF EXISTS "Participants can delete messages" ON public.messages;
DROP POLICY IF EXISTS "Anyone can delete messages" ON public.messages;
DROP POLICY IF EXISTS "Allow delete on messages" ON public.messages;

CREATE POLICY "Allow delete on messages"
  ON public.messages FOR DELETE TO public
  USING (true);

-- Step 3: Ensure UPDATE RLS policy permits updating read state
DROP POLICY IF EXISTS "Senders can unsend their own messages" ON public.messages;
DROP POLICY IF EXISTS "Participants can update messages" ON public.messages;

CREATE POLICY "Participants can update messages"
  ON public.messages FOR UPDATE TO public
  USING (true)
  WITH CHECK (true);

-- Step 4: Drop triggers that block conversation updates when a listing is modified/deleted
DROP TRIGGER IF EXISTS trg_validate_conversation ON public.conversations;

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
  v_last_text TEXT;
  v_last_time TIMESTAMPTZ;
  v_count INT;
BEGIN
  -- 1. Unconditionally hard delete by message ID if provided
  IF p_message_id IS NOT NULL THEN
    IF v_conv_id IS NULL THEN
      SELECT conversation_id INTO v_conv_id
      FROM public.messages
      WHERE id = p_message_id;
    END IF;

    DELETE FROM public.messages WHERE id = p_message_id;
  END IF;

  -- 2. Unconditionally hard delete by text content if provided
  IF v_conv_id IS NOT NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    DELETE FROM public.messages
    WHERE conversation_id = v_conv_id
      AND (
        text = p_text 
        OR TRIM(text) = TRIM(p_text)
        OR text = ('[IMAGE: ' || p_text || ']')
      );
  ELSIF v_conv_id IS NULL AND p_text IS NOT NULL AND length(trim(p_text)) > 0 THEN
    SELECT conversation_id INTO v_conv_id
    FROM public.messages
    WHERE text = p_text OR TRIM(text) = TRIM(p_text)
    LIMIT 1;

    DELETE FROM public.messages
    WHERE text = p_text OR TRIM(text) = TRIM(p_text);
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
    -- Ignore conversation update issues so message deletion is never blocked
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

-- Step 7: Grant execute permissions to all roles
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID, TEXT) TO authenticated, anon, service_role, public;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID, UUID) TO authenticated, anon, service_role, public;
GRANT EXECUTE ON FUNCTION public.unsend_message(UUID) TO authenticated, anon, service_role, public;

-- Step 8: Update immutability trigger so it only enforces id/created_at immutability on UPDATE
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.conversation_id <> OLD.conversation_id OR NEW.sender_id <> OLD.sender_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Message identity, participants, and timestamps cannot be altered.';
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
