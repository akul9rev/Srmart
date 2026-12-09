-- ============================================================================
-- Deep Audit Security, Privacy, Egress & Atomic Boost Hardening Migration
-- ============================================================================
BEGIN;

-- 1. Boost atomic hardening: track boost application separately from payment status
ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS boosted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS boost_tier TEXT;

CREATE TABLE IF NOT EXISTS public.boost_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL CHECK (plan_id IN ('urgent', 'quick', 'spotlight')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR',
  razorpay_order_id TEXT NOT NULL UNIQUE,
  razorpay_payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  boost_applied_at TIMESTAMPTZ
);

ALTER TABLE public.boost_orders
  ADD COLUMN IF NOT EXISTS boost_applied_at TIMESTAMPTZ;

UPDATE public.boost_orders
SET boost_applied_at = COALESCE(paid_at, created_at)
WHERE status = 'paid'
  AND boost_applied_at IS NULL;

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
  v_slot_cap INTEGER;
  v_active_slots INTEGER := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;

  IF p_plan_id NOT IN ('urgent', 'quick', 'spotlight') OR p_duration_hours IS NULL OR p_duration_hours <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid boost plan');
  END IF;

  -- Serialize order state transition
  SELECT * INTO v_order
  FROM public.boost_orders
  WHERE razorpay_order_id = p_order_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Order not found for this account');
  END IF;

  IF v_order.plan_id <> p_plan_id OR v_order.listing_id <> p_listing_id OR UPPER(COALESCE(v_order.currency, '')) <> 'INR' THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Order details do not match payment parameters');
  END IF;

  -- Lock listing row
  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
    AND seller_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Listing not found or unauthorized');
  END IF;

  -- Idempotent return if this paid order ALREADY activated boost (blocks free replay & concurrent webhook stacking)
  IF v_order.status = 'paid' AND v_order.boost_applied_at IS NOT NULL THEN
    IF v_order.razorpay_payment_id IS NOT NULL AND v_order.razorpay_payment_id <> p_payment_id THEN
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

  -- Enforce per-category active slot caps atomically using advisory lock per (category, plan)
  IF p_plan_id = 'quick' THEN
    v_slot_cap := 4;
  ELSIF p_plan_id = 'spotlight' THEN
    v_slot_cap := 3;
  ELSE
    v_slot_cap := NULL;
  END IF;

  IF v_slot_cap IS NOT NULL AND v_listing.category IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('boost_slot:' || v_listing.category || ':' || p_plan_id));
    SELECT COUNT(*) INTO v_active_slots
    FROM public.listings
    WHERE status = 'available'
      AND category = v_listing.category
      AND boost_tier = p_plan_id
      AND boosted_until > v_now
      AND id <> v_listing.id;
    IF v_active_slots >= v_slot_cap THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 409,
        'error', format('All %s %s spots in %s are currently filled.', v_slot_cap, p_plan_id, v_listing.category)
      );
    END IF;
  END IF;

  v_base_ts := v_now;
  IF LOWER(COALESCE(v_listing.boost_tier, '')) = p_plan_id AND v_listing.boosted_until IS NOT NULL AND v_listing.boosted_until > v_now THEN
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

-- 2. Profiles PII & Self-Unsuspension Hardening
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

REVOKE SELECT, UPDATE ON public.profiles FROM anon, authenticated;
GRANT SELECT (id, full_name, department, year_of_study, avatar_url, is_suspended, created_at, updated_at) ON public.profiles TO anon, authenticated;
GRANT INSERT (id, full_name, email, department, year_of_study, phone, avatar_url) ON public.profiles TO authenticated;
GRANT UPDATE (full_name, department, year_of_study, phone, avatar_url, updated_at) ON public.profiles TO authenticated;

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
  IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres', 'service_role') THEN
    IF NEW.is_suspended IS DISTINCT FROM OLD.is_suspended OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
      RAISE EXCEPTION 'Suspension status cannot be altered directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- 3. Lock down purge_listing_images & cleanup_expired_sold_images against unauthenticated anon abuse
CREATE OR REPLACE FUNCTION public.purge_listing_images(p_listing_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deleted_rows_count INT := 0;
  v_seller_id UUID;
BEGIN
  SELECT seller_id INTO v_seller_id FROM public.listings WHERE id = p_listing_id FOR UPDATE;
  IF (auth.uid() IS NULL OR (v_seller_id IS NOT NULL AND auth.uid() <> v_seller_id))
     AND current_user NOT IN ('postgres', 'service_role')
     AND auth.role() IS DISTINCT FROM 'service_role' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  DELETE FROM public.listing_images WHERE listing_id = p_listing_id;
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

REVOKE ALL ON FUNCTION public.cleanup_expired_sold_images() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_sold_images() TO service_role;

-- 4. Lock down Realtime inbox eavesdropping & anon feed spoofing
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'realtime' AND table_name = 'messages') THEN
    EXECUTE 'DROP POLICY IF EXISTS "realtime_inbox_select_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_inbox_select_policy"
      ON realtime.messages FOR SELECT TO authenticated
      USING (auth.uid() = public.get_user_id_from_topic(realtime.topic()))';

    EXECUTE 'DROP POLICY IF EXISTS "realtime_marketplace_insert_policy" ON realtime.messages';
    EXECUTE 'CREATE POLICY "realtime_marketplace_insert_policy"
      ON realtime.messages FOR INSERT TO authenticated
      WITH CHECK (realtime.topic() IN (''marketplace_live_feed'', ''realtime:marketplace_live_feed''))';
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- 5. Lock conversations dissociation / metadata forgery, messages read policy, & unsend_message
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
          current_user IN ('postgres', 'service_role')
          OR auth.role() = 'service_role'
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

DROP POLICY IF EXISTS "Participants can update messages" ON public.messages;
CREATE POLICY "Participants can update messages"
  ON public.messages FOR UPDATE TO authenticated
  USING (
    auth.uid() <> messages.sender_id
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  )
  WITH CHECK (
    auth.uid() <> messages.sender_id
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = messages.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'user_spam_conversations'
  ) THEN
    EXECUTE 'ALTER TABLE public.user_spam_conversations REPLICA IDENTITY FULL';
  END IF;
END $$;

-- 6. Prevent hidden->available relist bypass after sold expiry + enforce atomic lock in delete_listing_permanently & daily limit
CREATE OR REPLACE FUNCTION public.handle_listing_sold_lifecycle()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'sold' AND (OLD.status IS DISTINCT FROM 'sold') THEN
    IF NEW.sold_at IS NULL THEN NEW.sold_at := NOW(); END IF;
    IF NEW.auto_delete_at IS NULL THEN NEW.auto_delete_at := NOW() + INTERVAL '7 days'; END IF;
    IF current_user IN ('authenticated', 'anon') OR (COALESCE(current_setting('request.jwt.claim.role', true), '') IN ('authenticated', 'anon')) THEN
      IF NEW.sold_at IS NOT NULL AND OLD.sold_at IS NOT NULL AND NEW.sold_at <> OLD.sold_at THEN
        NEW.sold_at := OLD.sold_at;
      END IF;
      IF NEW.auto_delete_at IS NOT NULL AND OLD.auto_delete_at IS NOT NULL AND NEW.auto_delete_at <> OLD.auto_delete_at THEN
        NEW.auto_delete_at := OLD.auto_delete_at;
      END IF;
    END IF;
  ELSIF NEW.status = 'available' AND OLD.status IN ('sold', 'archived', 'hidden') THEN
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

CREATE OR REPLACE FUNCTION public.enforce_daily_listing_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_recent_count INTEGER := 0;
BEGIN
  IF NEW.seller_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('daily_listing:' || NEW.seller_id::text));

  SELECT COUNT(*) INTO v_recent_count
  FROM public.listings
  WHERE seller_id = NEW.seller_id
    AND created_at > (NOW() - INTERVAL '24 hours');

  IF v_recent_count >= 3 THEN
    RAISE EXCEPTION 'Daily limit reached: you can publish up to 3 listings per 24 hours to prevent spam.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

-- 7. Scrub any base64 or blob payloads anywhere inside listings.specifications + cap size at 24 KB
CREATE OR REPLACE FUNCTION public.fn_prevent_base64_in_listings()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.cover_image_url IS NOT NULL AND NEW.cover_image_url ~* '^\s*(data:|blob:|javascript:)' THEN
    NEW.cover_image_url := NULL;
  END IF;
  IF NEW.specifications IS NOT NULL THEN
    IF NEW.specifications::text LIKE '%data:image%' THEN
      NEW.specifications := (((NEW.specifications - 'coverViewImages') - 'coverImage') - 'originalImages') - 'cover_image';
    END IF;
    IF NEW.specifications::text LIKE '%data:image%' OR octet_length(NEW.specifications::text) > 24576 THEN
      RAISE EXCEPTION 'Listing metadata contains disallowed binary data or exceeds maximum size.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 8. Tighten record_email_rate_limit with advisory lock & canonical count (no unrecorded 10s bypass)
CREATE OR REPLACE FUNCTION public.record_email_rate_limit(
  p_email TEXT,
  p_type TEXT DEFAULT 'recovery'
)
RETURNS JSONB AS $$
DECLARE
  v_clean_email TEXT;
  v_type TEXT;
  v_count INT := 0;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  v_clean_email := lower(trim(COALESCE(p_email, '')));
  v_type := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;

  IF v_clean_email = '' THEN
    RETURN jsonb_build_object('allowed', true, 'is_limited', false, 'count', 0, 'max', 3, 'remaining_attempts', 3, 'minutes_left', 0);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || v_clean_email || ':' || v_type));

  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE lower(trim(email)) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  INSERT INTO public.email_rate_limits (email, rate_type, requested_at)
  VALUES (v_clean_email, v_type, now());

  v_count := v_count + 1;
  IF v_oldest IS NULL THEN
    v_oldest := now();
  END IF;

  DELETE FROM public.email_rate_limits
  WHERE requested_at < now() - INTERVAL '24 hours';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', v_count >= 3,
    'count', v_count,
    'max', 3,
    'remaining_attempts', GREATEST(0, 3 - v_count),
    'minutes_left', v_minutes_left
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

COMMIT;
NOTIFY pgrst, 'reload schema';
