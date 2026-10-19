-- =========================================================================
-- SRMART PROMPT 2 SECURITY FIXES
-- Paste this script into your Supabase Dashboard SQL Editor & click Run
-- 1. Message Immutability & Participant Read Status Only
-- 2. Profile PII Protection (email/phone hidden from public/other users)
-- 3. Conversation Cleanup Authorization (Empty conversation deletion)
-- =========================================================================

-- -------------------------------------------------------------------------
-- 1. MESSAGE INTEGRITY & IMMUTABILITY (public.messages)
-- -------------------------------------------------------------------------

-- Trigger to strictly enforce immutability of message content and identity
CREATE OR REPLACE FUNCTION public.enforce_message_immutability()
RETURNS TRIGGER AS $$
BEGIN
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

DROP TRIGGER IF EXISTS trg_enforce_message_immutability ON public.messages;
CREATE TRIGGER trg_enforce_message_immutability
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_message_immutability();

-- RLS Policy: Participants can update messages (read status only, protected by trigger and check)
DROP POLICY IF EXISTS "Participants can mark messages read" ON public.messages;
DROP POLICY IF EXISTS "Participants can update messages" ON public.messages;
CREATE POLICY "Participants can update messages"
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

-- -------------------------------------------------------------------------
-- 2. PROFILE PII RESTRICTION (public.profiles)
-- -------------------------------------------------------------------------

-- Revoke direct SELECT on sensitive columns (email, phone) from anon and authenticated
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, full_name, department, year_of_study, avatar_url, created_at, updated_at) ON public.profiles TO anon, authenticated;

-- Allow authenticated users to insert & update their own profile fields
GRANT INSERT (id, full_name, email, department, year_of_study, phone, avatar_url) ON public.profiles TO authenticated;
GRANT UPDATE (full_name, email, department, year_of_study, phone, avatar_url, updated_at) ON public.profiles TO authenticated;

-- Secure function allowing only the authenticated user to read their own private profile information (email, phone)
CREATE OR REPLACE FUNCTION public.get_my_private_profile()
RETURNS TABLE (
  id UUID,
  email TEXT,
  phone TEXT
) AS $$
BEGIN
  RETURN QUERY
  SELECT p.id, p.email, p.phone
  FROM public.profiles p
  WHERE p.id = auth.uid();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.get_my_private_profile() TO authenticated;

-- -------------------------------------------------------------------------
-- 3. CONVERSATION CLEANUP AUTHORIZATION (public.conversations)
-- -------------------------------------------------------------------------

-- Allow conversation participants to delete ONLY empty conversations
DROP POLICY IF EXISTS "Participants can delete empty conversations" ON public.conversations;
CREATE POLICY "Participants can delete empty conversations"
  ON public.conversations FOR DELETE TO authenticated
  USING (
    (auth.uid() = buyer_id OR auth.uid() = seller_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.conversation_id = conversations.id
    )
  );
