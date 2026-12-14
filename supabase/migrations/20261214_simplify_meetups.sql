-- ============================================================================
-- Simplify Meetup Feature
-- States: pending, confirmed, declined, cancelled
-- One active meetup per conversation; no counterproposals or revision rollback.
-- ============================================================================

-- 1. Update status check constraint to allow the 4 simplified states
ALTER TABLE public.chat_meetups
  DROP CONSTRAINT IF EXISTS chat_meetups_status_check;

-- 2. Migrate legacy 'proposed' rows to 'pending'
UPDATE public.chat_meetups
SET status = 'pending'
WHERE status = 'proposed';

ALTER TABLE public.chat_meetups
  ADD CONSTRAINT chat_meetups_status_check
  CHECK (status IN ('pending', 'confirmed', 'declined', 'cancelled'));

ALTER TABLE public.chat_meetups
  ALTER COLUMN status SET DEFAULT 'pending';

-- 2. Drop legacy revision rollback RPC
DROP FUNCTION IF EXISTS public.restore_previous_meetup(UUID);

-- 3. Enforce simplified meetup state machine and strict RLS participant rules
CREATE OR REPLACE FUNCTION public.enforce_chat_meetup_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_buyer_id UUID;
  v_seller_id UUID;
  v_conv_listing_id UUID;
  v_listing_status TEXT;
  v_is_buyer BOOLEAN;
  v_is_seller BOOLEAN;
  v_effective_listing_id UUID;
BEGIN
  NEW.updated_at := NOW();

  -- Allow trusted service_role or internal trigger cascades
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  SELECT buyer_id, seller_id, listing_id
  INTO v_buyer_id, v_seller_id, v_conv_listing_id
  FROM public.conversations
  WHERE id = COALESCE(NEW.conversation_id, OLD.conversation_id);

  v_is_buyer := (auth.uid() IS NOT NULL AND auth.uid() = v_buyer_id);
  v_is_seller := (auth.uid() IS NOT NULL AND auth.uid() = v_seller_id);

  IF NOT (v_is_buyer OR v_is_seller) THEN
    RAISE EXCEPTION 'Only conversation participants can create or update this meetup.';
  END IF;

  -- Check listing availability when creating or re-inviting
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.status IN ('declined', 'cancelled') AND NEW.status = 'pending') THEN
    v_effective_listing_id := COALESCE(NEW.listing_id, v_conv_listing_id);
    IF v_effective_listing_id IS NOT NULL THEN
      SELECT status INTO v_listing_status
      FROM public.listings
      WHERE id = v_effective_listing_id;

      IF NOT FOUND OR v_listing_status IN ('sold', 'archived') THEN
        RAISE EXCEPTION 'Cannot arrange a meetup for a sold or unavailable listing.';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.proposed_by := auth.uid();
    NEW.status := 'pending';
    NEW.accepted_by_seller := v_is_seller;
    NEW.accepted_by_buyer := (NOT v_is_seller AND v_is_buyer);
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.status NOT IN ('declined', 'cancelled') AND NEW.listing_id IS DISTINCT FROM OLD.listing_id AND NOT (NEW.listing_id IS NULL AND pg_trigger_depth() > 1)) THEN
    RAISE EXCEPTION 'Meetup identity fields cannot be altered.';
  END IF;

  -- Re-inviting after declined/cancelled overwrites the single row as a fresh pending invite
  IF OLD.status IN ('declined', 'cancelled') THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'A declined or cancelled meetup requires sending a new invite.';
    END IF;
    NEW.proposed_by := auth.uid();
    NEW.created_at := NOW();
    NEW.accepted_by_seller := v_is_seller;
    NEW.accepted_by_buyer := (NOT v_is_seller AND v_is_buyer);
    RETURN NEW;
  END IF;

  -- Active meetup (pending or confirmed): terms cannot be edited in place
  IF NEW.agreed_price IS DISTINCT FROM OLD.agreed_price
     OR NEW.meetup_time IS DISTINCT FROM OLD.meetup_time
     OR NEW.pickup_point IS DISTINCT FROM OLD.pickup_point
     OR NEW.item_title IS DISTINCT FROM OLD.item_title
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by THEN
    RAISE EXCEPTION 'Cancel or decline the current meetup before sending a new invite.';
  END IF;

  IF OLD.status = 'pending' THEN
    IF NEW.status = 'confirmed' THEN
      IF auth.uid() IS NOT DISTINCT FROM OLD.proposed_by THEN
        RAISE EXCEPTION 'Only the recipient can accept this meetup invite.';
      END IF;
      NEW.accepted_by_buyer := true;
      NEW.accepted_by_seller := true;
      RETURN NEW;
    ELSIF NEW.status = 'declined' THEN
      IF auth.uid() IS NOT DISTINCT FROM OLD.proposed_by THEN
        RAISE EXCEPTION 'Only the recipient can decline this meetup invite.';
      END IF;
      RETURN NEW;
    ELSIF NEW.status = 'cancelled' THEN
      IF auth.uid() IS DISTINCT FROM OLD.proposed_by THEN
        RAISE EXCEPTION 'Only the sender can cancel a pending meetup invite.';
      END IF;
      RETURN NEW;
    ELSE
      RAISE EXCEPTION 'Invalid meetup status transition from pending.';
    END IF;
  END IF;

  IF OLD.status = 'confirmed' THEN
    IF NEW.status = 'cancelled' THEN
      RETURN NEW;
    ELSE
      RAISE EXCEPTION 'A confirmed meetup can only be cancelled.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
