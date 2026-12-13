-- ============================================================================
-- Server-validated meetup revision rollback
-- Preserves mutual confirmation state when reverting a changed proposal
-- without allowing either participant to forge counterparty acceptance.
-- ============================================================================

ALTER TABLE public.chat_meetups
  ADD COLUMN IF NOT EXISTS previous_state JSONB DEFAULT NULL;

CREATE OR REPLACE FUNCTION public.enforce_chat_meetup_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_buyer_id UUID;
  v_seller_id UUID;
  v_is_buyer BOOLEAN;
  v_is_seller BOOLEAN;
  v_terms_changed BOOLEAN;
  v_is_reproposal BOOLEAN;
BEGIN
  NEW.updated_at := NOW();

  -- Allow trusted server-side RPCs (e.g. restore_previous_meetup) and service_role
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     OR pg_trigger_depth() > 1
     OR current_setting('srmart.restoring_meetup', true) = '1' THEN
    RETURN NEW;
  END IF;

  SELECT buyer_id, seller_id INTO v_buyer_id, v_seller_id
  FROM public.conversations
  WHERE id = COALESCE(NEW.conversation_id, OLD.conversation_id);

  v_is_buyer := (auth.uid() IS NOT NULL AND auth.uid() = v_buyer_id);
  v_is_seller := (auth.uid() IS NOT NULL AND auth.uid() = v_seller_id);

  IF NOT (v_is_buyer OR v_is_seller) THEN
    RAISE EXCEPTION 'Only conversation participants can create or update this meetup.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.proposed_by := auth.uid();
    NEW.status := 'proposed';
    NEW.accepted_by_seller := v_is_seller;
    NEW.accepted_by_buyer := (NOT v_is_seller AND v_is_buyer);
    NEW.previous_state := NULL;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.listing_id IS DISTINCT FROM OLD.listing_id AND NOT (NEW.listing_id IS NULL AND pg_trigger_depth() > 1)) THEN
    RAISE EXCEPTION 'Meetup identity fields cannot be altered.';
  END IF;

  IF OLD.status = 'cancelled' AND NEW.status = 'confirmed' THEN
    RAISE EXCEPTION 'Cancelled meetup must be re-proposed before confirmation.';
  END IF;

  v_terms_changed := (
    NEW.agreed_price IS DISTINCT FROM OLD.agreed_price
    OR NEW.meetup_time IS DISTINCT FROM OLD.meetup_time
    OR NEW.pickup_point IS DISTINCT FROM OLD.pickup_point
    OR NEW.item_title IS DISTINCT FROM OLD.item_title
  );
  v_is_reproposal := (OLD.status IN ('confirmed', 'cancelled') AND NEW.status = 'proposed');

  IF v_terms_changed OR v_is_reproposal THEN
    -- Capture genuine server-verified previous state before overwriting
    NEW.previous_state := jsonb_build_object(
      'item_title', OLD.item_title,
      'agreed_price', OLD.agreed_price,
      'meetup_time', OLD.meetup_time,
      'pickup_point', OLD.pickup_point,
      'proposed_by', OLD.proposed_by,
      'accepted_by_buyer', OLD.accepted_by_buyer,
      'accepted_by_seller', OLD.accepted_by_seller,
      'status', OLD.status
    );
    NEW.proposed_by := auth.uid();
    IF v_is_seller THEN
      NEW.accepted_by_seller := true;
      NEW.accepted_by_buyer := false;
    ELSE
      NEW.accepted_by_buyer := true;
      NEW.accepted_by_seller := false;
    END IF;
    IF NEW.status <> 'cancelled' THEN
      NEW.status := 'proposed';
    END IF;
  ELSE
    -- Prevent client from forging previous_state when confirming/declining
    NEW.previous_state := OLD.previous_state;
    IF NEW.proposed_by IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'Meetup proposer cannot be altered without changing terms.';
    END IF;
    IF v_is_buyer AND NOT v_is_seller AND NEW.accepted_by_seller IS DISTINCT FROM OLD.accepted_by_seller THEN
      RAISE EXCEPTION 'Buyer cannot alter seller confirmation state.';
    END IF;
    IF v_is_seller AND NOT v_is_buyer AND NEW.accepted_by_buyer IS DISTINCT FROM OLD.accepted_by_buyer THEN
      RAISE EXCEPTION 'Seller cannot alter buyer confirmation state.';
    END IF;
  END IF;

  IF NEW.status = 'confirmed' AND NOT (NEW.accepted_by_buyer AND NEW.accepted_by_seller) THEN
    RAISE EXCEPTION 'Meetup can only be confirmed when both buyer and seller accept.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_previous_meetup(p_conversation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.chat_meetups%ROWTYPE;
  v_updated public.chat_meetups%ROWTYPE;
  v_prev JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_row
  FROM public.chat_meetups
  WHERE conversation_id = p_conversation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('restored', true, 'deleted', true, 'meetup', NULL);
  END IF;

  IF v_row.proposed_by IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Only the sender can unsend this meetup proposal.';
  END IF;

  v_prev := v_row.previous_state;
  IF v_prev IS NULL THEN
    DELETE FROM public.chat_meetups WHERE id = v_row.id;
    RETURN jsonb_build_object('restored', true, 'deleted', true, 'meetup', NULL);
  END IF;

  PERFORM set_config('srmart.restoring_meetup', '1', true);

  UPDATE public.chat_meetups
  SET
    item_title = COALESCE(NULLIF(v_prev->>'item_title', ''), item_title),
    agreed_price = COALESCE((v_prev->>'agreed_price')::INTEGER, agreed_price),
    meetup_time = COALESCE(NULLIF(v_prev->>'meetup_time', ''), meetup_time),
    pickup_point = COALESCE(NULLIF(v_prev->>'pickup_point', ''), pickup_point),
    proposed_by = COALESCE((v_prev->>'proposed_by')::UUID, proposed_by),
    accepted_by_buyer = COALESCE((v_prev->>'accepted_by_buyer')::BOOLEAN, false),
    accepted_by_seller = COALESCE((v_prev->>'accepted_by_seller')::BOOLEAN, false),
    status = COALESCE(NULLIF(v_prev->>'status', ''), 'proposed'),
    previous_state = NULL,
    updated_at = NOW()
  WHERE id = v_row.id
  RETURNING * INTO v_updated;

  RETURN jsonb_build_object(
    'restored', true,
    'deleted', false,
    'meetup', to_jsonb(v_updated)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_previous_meetup(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_previous_meetup(UUID) TO authenticated;
