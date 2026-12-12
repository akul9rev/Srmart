-- ============================================================================
-- Comprehensive Security & Integrity Hardening Migration (2026-12-12)
-- Run in Supabase Dashboard SQL Editor after deploying application code.
--
-- Fixes covered:
--   1. Replace broken `current_user` checks inside SECURITY DEFINER functions
--      (inside SECURITY DEFINER owned by postgres, current_user is ALWAYS
--      'postgres') with session_user + request.jwt.claim.role checks.
--   2. Harden activate_listing_boost_atomically() to validate order amount,
--      allow spotlight_ext + Spotlight-family stacking without slot caps, and
--      preserve strict service_role enforcement.
--   3. Prevent moderation-hidden listings from being self-relisted to available
--      and prevent client tampering of sold_at / auto_delete_at on transition.
--   4. Revoke excessive EXECUTE/table privileges from PUBLIC/anon/authenticated
--      on internal maintenance/test/admin RPCs and boost_orders.
--   5. Harden chat_meetups with BEFORE UPDATE state-machine trigger, DELETE
--      RLS policy, REPLICA IDENTITY FULL, and supabase_realtime publication.
--   6. Drop legacy permissive UPDATE policy on public.messages if present.
--   7. Enforce HTTPS endpoint check on public.push_subscriptions.
--   8. Allow bundled /images/ paths in save_listing_atomically().
-- ============================================================================

BEGIN;

-- 1. Profile immutability trigger (fix SECURITY DEFINER current_user bypass)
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
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    IF NEW.is_suspended IS DISTINCT FROM OLD.is_suspended OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
      RAISE EXCEPTION 'Suspension status cannot be altered directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Boost field tamper guard (fix SECURITY DEFINER current_user bypass)
CREATE OR REPLACE FUNCTION public.guard_listing_boost_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '') IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.boosted_until IS NOT NULL OR NEW.boost_tier IS NOT NULL THEN
        RAISE EXCEPTION 'Boost fields can only be set through verified server payment.';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.boosted_until IS DISTINCT FROM OLD.boosted_until OR NEW.boost_tier IS DISTINCT FROM OLD.boost_tier THEN
        RAISE EXCEPTION 'Boost fields can only be modified through verified server payment.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 3. Conversation participant validator (fix SECURITY DEFINER current_user bypass)
CREATE OR REPLACE FUNCTION public.validate_conversation_participants()
RETURNS TRIGGER AS $$
DECLARE
  actual_seller_id UUID;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
         OR NEW.seller_id IS DISTINCT FROM OLD.seller_id THEN
      RAISE EXCEPTION 'Conversation identity, buyer, and seller cannot be altered.';
    END IF;
    IF NEW.listing_id IS DISTINCT FROM OLD.listing_id THEN
      IF NOT (
        NEW.listing_id IS NULL
        AND (
          COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
          OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
          OR pg_trigger_depth() > 1
        )
      ) THEN
        RAISE EXCEPTION 'Conversation listing reference cannot be altered.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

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

-- 4. Permanent deletion & expired image cleanup RPCs (fix SECURITY DEFINER current_user bypass)
CREATE OR REPLACE FUNCTION public.delete_listing_permanently(p_listing_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_target_id UUID;
  v_seller_id UUID;
  v_cover_url TEXT;
  v_image_urls TEXT[];
  v_is_service BOOLEAN;
BEGIN
  v_is_service := (
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  );

  IF p_listing_id ~ '^[0-9a-fA-F-]{36}$' THEN
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE id = p_listing_id::UUID FOR UPDATE;
  ELSE
    SELECT id, seller_id, cover_image_url INTO v_target_id, v_seller_id, v_cover_url FROM public.listings WHERE slug = p_listing_id LIMIT 1 FOR UPDATE;
  END IF;

  IF v_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  IF NOT v_is_service AND (auth.uid() IS NULL OR auth.uid() <> v_seller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = v_target_id;

  IF v_cover_url IS NOT NULL THEN
    v_image_urls := array_append(COALESCE(v_image_urls, ARRAY[]::TEXT[]), v_cover_url);
  END IF;

  UPDATE public.conversations SET listing_id = NULL WHERE listing_id = v_target_id;
  UPDATE public.notifications SET listing_id = NULL WHERE listing_id = v_target_id;

  DELETE FROM public.listing_images WHERE listing_id = v_target_id;
  DELETE FROM public.saved_items WHERE listing_id = v_target_id;
  DELETE FROM public.reports WHERE listing_id = v_target_id;
  DELETE FROM public.listings WHERE id = v_target_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', v_target_id,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_listing_permanently(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_listing_permanently(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.purge_expired_sold_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_listing RECORD;
  v_image_urls TEXT[];
  v_deleted_count INT := 0;
  v_is_service BOOLEAN;
BEGIN
  v_is_service := (
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  );

  SELECT id, seller_id, status, sold_at, auto_delete_at, specifications, cover_image_url
  INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
  FOR UPDATE;

  IF v_listing.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Listing not found');
  END IF;

  IF NOT v_is_service
     AND (auth.uid() IS NULL OR auth.uid() <> v_listing.seller_id)
     AND NOT (v_listing.status IN ('sold', 'archived') AND (
       (v_listing.auto_delete_at IS NOT NULL AND v_listing.auto_delete_at <= NOW())
       OR (v_listing.sold_at IS NOT NULL AND v_listing.sold_at <= NOW() - INTERVAL '7 days')
     )) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  SELECT array_agg(image_url) INTO v_image_urls
  FROM public.listing_images
  WHERE listing_id = p_listing_id;

  IF v_listing.cover_image_url IS NOT NULL THEN
    v_image_urls := array_append(COALESCE(v_image_urls, ARRAY[]::TEXT[]), v_listing.cover_image_url);
  END IF;

  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  DELETE FROM public.saved_items WHERE listing_id = p_listing_id;

  UPDATE public.listings
  SET status = 'sold',
      cover_image_url = NULL,
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs'
        - 'image'
        - 'images'
        - 'photos'
        || jsonb_build_object('photos_purged', true)
      ),
      auto_delete_at = NULL,
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'rows_deleted', v_deleted_count,
    'image_urls', COALESCE(v_image_urls, ARRAY[]::TEXT[])
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_sold_listing_images(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_expired_sold_listing_images(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.purge_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_deleted_rows_count INT := 0;
  v_seller_id UUID;
  v_is_service BOOLEAN;
BEGIN
  v_is_service := (
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  );

  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id FOR UPDATE;
  IF NOT v_is_service AND (auth.uid() IS NULL OR (v_seller_id IS NOT NULL AND auth.uid() <> v_seller_id)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  DELETE FROM public.listing_images
  WHERE listing_id = p_listing_id;
  GET DIAGNOSTICS v_deleted_rows_count = ROW_COUNT;

  UPDATE public.listings
  SET status = 'deleted',
      auto_delete_at = NULL,
      specifications = (
        COALESCE(specifications, '{}'::jsonb)
        - 'coverImage'
        - 'cover_image'
        - 'originalImages'
        - 'coverViewImages'
        - 'coverViewConfigs'
        - 'savedCropConfigs'
      ),
      updated_at = NOW()
  WHERE id = p_listing_id;

  RETURN jsonb_build_object(
    'success', true,
    'listing_id', p_listing_id,
    'rows_deleted', v_deleted_rows_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_listing_images(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.purge_listing_images(UUID) TO authenticated, service_role;

-- 5. Hardened boost activation RPC (session_user/service_role + amount_paise validation + spotlight_ext family)
CREATE OR REPLACE FUNCTION public.activate_listing_boost_atomically(
  p_order_id TEXT,
  p_payment_id TEXT,
  p_user_id UUID,
  p_listing_id UUID,
  p_plan_id TEXT,
  p_duration_hours INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.boost_orders%ROWTYPE;
  v_listing public.listings%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_base_ts TIMESTAMPTZ;
  v_boosted_until TIMESTAMPTZ;
  v_cur_tier TEXT;
  v_same_family BOOLEAN := false;
  v_expected_paise INTEGER;
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;

  IF p_plan_id NOT IN ('urgent', 'quick', 'spotlight', 'spotlight_ext')
     OR p_duration_hours IS NULL OR p_duration_hours <= 0 OR p_duration_hours > 720 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid boost plan');
  END IF;

  v_expected_paise := CASE p_plan_id
    WHEN 'urgent' THEN 900
    WHEN 'quick' THEN 1900
    WHEN 'spotlight' THEN 1900
    WHEN 'spotlight_ext' THEN 2900
    ELSE NULL
  END;

  SELECT * INTO v_order
  FROM public.boost_orders
  WHERE razorpay_order_id = p_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Order not found for this account');
  END IF;

  IF v_order.plan_id <> p_plan_id
     OR v_order.listing_id <> p_listing_id
     OR UPPER(COALESCE(v_order.currency, '')) <> 'INR'
     OR v_expected_paise IS NULL
     OR v_order.amount_paise < v_expected_paise THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Order details do not match payment parameters');
  END IF;

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
    AND seller_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Listing not found or unauthorized');
  END IF;

  IF v_order.status = 'paid' AND v_order.boost_applied_at IS NOT NULL THEN
    IF v_order.razorpay_payment_id IS NOT NULL AND p_payment_id IS NOT NULL AND v_order.razorpay_payment_id <> p_payment_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'error', 'Order has already been paid');
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'already_verified', true,
      'listing_id', v_listing.id,
      'slug', v_listing.slug,
      'boost_tier', v_order.plan_id,
      'boosted_until', v_listing.boosted_until
    );
  END IF;

  IF v_order.status NOT IN ('pending', 'paid') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', 'Order is not eligible for verification');
  END IF;

  IF v_listing.status <> 'available' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'error', 'Only available listings can be boosted');
  END IF;

  v_cur_tier := LOWER(COALESCE(v_listing.boost_tier, ''));
  v_same_family := (v_cur_tier = p_plan_id) OR (v_cur_tier IN ('spotlight', 'spotlight_ext') AND p_plan_id IN ('spotlight', 'spotlight_ext'));

  v_base_ts := v_now;
  IF v_same_family AND v_listing.boosted_until IS NOT NULL AND v_listing.boosted_until > v_now THEN
    v_base_ts := LEAST(v_listing.boosted_until, v_now + INTERVAL '23 days');
  END IF;
  v_boosted_until := v_base_ts + make_interval(hours => p_duration_hours);

  UPDATE public.boost_orders
  SET status = 'paid',
      razorpay_payment_id = COALESCE(razorpay_payment_id, p_payment_id),
      paid_at = COALESCE(paid_at, v_now),
      boost_applied_at = v_now
  WHERE id = v_order.id;

  UPDATE public.listings
  SET boosted_until = v_boosted_until,
      boost_tier = p_plan_id,
      updated_at = v_now
  WHERE id = v_listing.id;

  RETURN jsonb_build_object(
    'ok', true,
    'already_verified', false,
    'listing_id', v_listing.id,
    'slug', v_listing.slug,
    'boost_tier', p_plan_id,
    'boosted_until', v_boosted_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.activate_listing_boost_atomically(TEXT, TEXT, UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_listing_boost_atomically(TEXT, TEXT, UUID, UUID, TEXT, INTEGER) TO service_role;

-- 6. Listing sold lifecycle & moderation-hidden protection
CREATE OR REPLACE FUNCTION public.handle_listing_sold_lifecycle()
RETURNS TRIGGER AS $$
DECLARE
  v_is_service BOOLEAN;
BEGIN
  v_is_service := (
    COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  );

  IF NEW.status = 'sold' AND (OLD.status IS DISTINCT FROM 'sold') THEN
    IF NOT v_is_service THEN
      NEW.sold_at := COALESCE(OLD.sold_at, NOW());
      NEW.auto_delete_at := COALESCE(OLD.auto_delete_at, NEW.sold_at + INTERVAL '7 days');
    ELSE
      IF NEW.sold_at IS NULL THEN NEW.sold_at := NOW(); END IF;
      IF NEW.auto_delete_at IS NULL THEN NEW.auto_delete_at := NEW.sold_at + INTERVAL '7 days'; END IF;
    END IF;
  ELSIF NEW.status = 'available' AND OLD.status IN ('sold', 'archived', 'hidden') THEN
    IF OLD.status = 'hidden' AND NOT v_is_service THEN
      RAISE EXCEPTION 'Listings hidden for moderation review cannot be self-relisted.';
    END IF;
    IF (OLD.auto_delete_at IS NOT NULL AND OLD.auto_delete_at <= NOW())
       OR (OLD.sold_at IS NOT NULL AND OLD.sold_at <= NOW() - INTERVAL '7 days')
       OR (OLD.specifications->>'photos_purged' = 'true') THEN
      RAISE EXCEPTION 'Cannot relist expired listing after 7-day retention period. Photos have been permanently deleted.';
    END IF;
    NEW.sold_at := NULL;
    NEW.auto_delete_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 7. Revoke internal/admin/maintenance EXECUTE grants from PUBLIC, anon, authenticated
DO $$
DECLARE
  fn_sig TEXT;
BEGIN
  FOREACH fn_sig IN ARRAY ARRAY[
    'public.test_expire_sold_listing(text)',
    'public.test_expire_sold_listing(uuid)',
    'public.cleanup_all_expired_sold_images()',
    'public.cleanup_stale_read_notifications()',
    'public.get_orphan_storage_paths()',
    'public.get_listings_cleanup_summary()',
    'public.cleanup_expired_otps()'
  ]
  LOOP
    IF to_regprocedure(fn_sig) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn_sig);
    END IF;
  END LOOP;
END $$;

-- Harden boost_orders table privileges explicitly
REVOKE ALL ON public.boost_orders FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.boost_orders FROM anon, authenticated;

-- 8. Drop legacy permissive messages read/update policy if still present
DROP POLICY IF EXISTS "Participants can mark messages read" ON public.messages;

-- 9. chat_meetups realtime + DELETE policy + state-machine enforcement trigger
ALTER TABLE public.chat_meetups REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'chat_meetups'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_meetups;
  END IF;
END $$;

DROP POLICY IF EXISTS "Participants can delete chat meetups" ON public.chat_meetups;
CREATE POLICY "Participants can delete chat meetups"
  ON public.chat_meetups
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = chat_meetups.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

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
BEGIN
  NEW.updated_at := NOW();

  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Meetup identity fields cannot be altered.';
  END IF;

  SELECT buyer_id, seller_id INTO v_buyer_id, v_seller_id
  FROM public.conversations
  WHERE id = OLD.conversation_id;

  v_is_buyer := (auth.uid() IS NOT NULL AND auth.uid() = v_buyer_id);
  v_is_seller := (auth.uid() IS NOT NULL AND auth.uid() = v_seller_id);

  IF NOT (v_is_buyer OR v_is_seller) THEN
    RAISE EXCEPTION 'Only conversation participants can update this meetup.';
  END IF;

  v_terms_changed := (
    NEW.agreed_price IS DISTINCT FROM OLD.agreed_price
    OR NEW.meetup_time IS DISTINCT FROM OLD.meetup_time
    OR NEW.pickup_point IS DISTINCT FROM OLD.pickup_point
    OR NEW.item_title IS DISTINCT FROM OLD.item_title
  );

  IF v_terms_changed THEN
    -- Proposing new terms requires resetting counterparty acceptance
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
    -- Without changing terms, neither party can forge the other party's acceptance flag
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

DROP TRIGGER IF EXISTS trg_enforce_chat_meetup_rules ON public.chat_meetups;
CREATE TRIGGER trg_enforce_chat_meetup_rules
  BEFORE UPDATE ON public.chat_meetups
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_chat_meetup_rules();

-- 10. Save listing RPC: allow safe bundled /images/ paths as well as https:// URLs
CREATE OR REPLACE FUNCTION public.save_listing_atomically(p_id uuid, p_patch jsonb, p_images text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE current_row public.listings; patched public.listings; image text;
BEGIN
  SELECT * INTO current_row FROM public.listings WHERE id=p_id FOR UPDATE;
  IF current_row.id IS NULL OR current_row.seller_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Listing is unavailable or caller is not its owner';
  END IF;
  IF current_row.specifications ? '_cleanup_claim' THEN RAISE EXCEPTION 'Photo cleanup is in progress. Please retry shortly.'; END IF;
  IF p_images IS NOT NULL THEN
    IF cardinality(p_images)>5 OR cardinality(p_images)<1 THEN RAISE EXCEPTION 'One to five photos required'; END IF;
    FOREACH image IN ARRAY p_images LOOP
      IF image IS NULL OR image !~ '^(/images/|https?://)' OR image ~* '(data:|blob:|javascript:|\\.\\.)' THEN
        RAISE EXCEPTION 'Permanent photo URL required';
      END IF;
    END LOOP;
    DELETE FROM public.listing_images WHERE listing_id=p_id;
    INSERT INTO public.listing_images(listing_id,image_url,sort_order)
      SELECT p_id, url, ordinality-1 FROM unnest(p_images) WITH ORDINALITY AS photos(url,ordinality);
  END IF;
  SELECT * INTO patched FROM jsonb_populate_record(current_row,p_patch);
  UPDATE public.listings SET title=patched.title, price=patched.price, category=patched.category,
  condition=patched.condition, description=patched.description, pickup_location=patched.pickup_location,
  negotiable=patched.negotiable,status=patched.status,sold_at=patched.sold_at,auto_delete_at=patched.auto_delete_at,
  cover_image_url=patched.cover_image_url,specifications=patched.specifications,updated_at=now() WHERE id=p_id;
  RETURN jsonb_build_object('success',true);
END; $$;
REVOKE ALL ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_listing_atomically(uuid,jsonb,text[]) TO authenticated;

-- 11. push_subscriptions HTTPS endpoint enforcement
DELETE FROM public.push_subscriptions WHERE endpoint IS NULL OR endpoint !~ '^https://';
ALTER TABLE public.push_subscriptions DROP CONSTRAINT IF EXISTS chk_push_subscriptions_https_endpoint;
ALTER TABLE public.push_subscriptions ADD CONSTRAINT chk_push_subscriptions_https_endpoint CHECK (endpoint ~ '^https://');

COMMIT;
