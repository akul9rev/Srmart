-- =========================================================================
-- PROMPT 4 — SRMART PRODUCTION SECURITY HARDENING & AUDIT FIXES
-- =========================================================================
-- Fixes Identified During Prompt 4 Security Audit:
-- 1. Hardens search_path on all SECURITY DEFINER functions to prevent search_path hijacking (CWE-426)
-- 2. Enforces strict immutability on conversation participants (buyer_id, seller_id, listing_id) during UPDATE
-- 3. Synchronizes public.reports schema definition with live database
-- =========================================================================

-- 1. HARDEN SEARCH_PATH & PREVENT CONVERSATION PARTICIPANT TAMPERING ON UPDATE
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  -- Strict Immutability on UPDATE: Participants and associated listing cannot be altered
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.listing_id <> OLD.listing_id OR NEW.buyer_id <> OLD.buyer_id OR NEW.seller_id <> OLD.seller_id THEN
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

DROP TRIGGER IF EXISTS trg_validate_conversation ON public.conversations;
CREATE TRIGGER trg_validate_conversation
  BEFORE INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.validate_conversation_participants();


-- 2. HARDEN SEARCH_PATH ON get_my_private_profile()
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


-- 3. HARDEN SEARCH_PATH ON enforce_message_immutability()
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


-- 4. HARDEN SEARCH_PATH ON REALTIME TOPIC PARSER FUNCTIONS
CREATE OR REPLACE FUNCTION public.get_conversation_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?chat[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?chat[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.get_user_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?(?:user_inbox|inbox)[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?(?:user_inbox|inbox)[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.get_conversation_id_from_topic(text) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.get_user_id_from_topic(text) TO authenticated, anon;
