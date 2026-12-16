BEGIN;

-- Keep activation and refund serialized on the order, then the listing.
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

  IF NULLIF(p_payment_id, '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Missing payment');
  END IF;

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

  IF v_order.status = 'refunded' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'refunded', true, 'error', 'Payment refunded');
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

CREATE OR REPLACE FUNCTION public.refund_listing_boost_atomically(p_order_id text, p_payment_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target public.boost_orders%ROWTYPE;
  listing public.listings%ROWTYPE;
  remaining record;
  effective_until timestamptz;
  effective_tier text;
  base_time timestamptz;
  duration_hours integer;
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;
  IF NULLIF(p_payment_id, '') IS NULL THEN RAISE EXCEPTION 'Missing payment'; END IF;

  SELECT * INTO target FROM public.boost_orders
    WHERE razorpay_order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'refunded', false);
  END IF;

  IF target.razorpay_payment_id IS NOT NULL AND target.razorpay_payment_id <> p_payment_id THEN
    RAISE EXCEPTION 'Payment does not match order';
  END IF;
  IF target.status = 'refunded' THEN
    RETURN jsonb_build_object('ok', true, 'refunded', true, 'listing_id', target.listing_id,
      'slug', (SELECT slug FROM public.listings WHERE id = target.listing_id));
  END IF;
  SELECT * INTO listing FROM public.listings WHERE id = target.listing_id FOR UPDATE;

  UPDATE public.boost_orders
    SET status = 'refunded', razorpay_payment_id = p_payment_id
    WHERE id = target.id;

  -- A refund can arrive before the capture event. In that case there is
  -- no grant to recompute, but the order still has to stay refunded.
  IF listing.id IS NULL OR COALESCE(target.boost_applied_at, target.paid_at) IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'refunded', true, 'listing_id', target.listing_id, 'slug', listing.slug);
  END IF;

  -- Replay surviving paid grants at their original activation times.
  FOR remaining IN
    SELECT plan_id, COALESCE(boost_applied_at, paid_at) AS applied_at
    FROM public.boost_orders
    WHERE listing_id = target.listing_id AND status = 'paid'
      AND COALESCE(boost_applied_at, paid_at) IS NOT NULL
    ORDER BY COALESCE(boost_applied_at, paid_at), id
  LOOP
    duration_hours := CASE remaining.plan_id
      WHEN 'urgent' THEN 168 WHEN 'spotlight' THEN 72
      WHEN 'spotlight_ext' THEN 120 WHEN 'quick' THEN 48 ELSE 0 END;
    IF duration_hours = 0 THEN CONTINUE; END IF;
    base_time := remaining.applied_at;
    IF effective_until > base_time AND (
      effective_tier = remaining.plan_id OR
      (effective_tier IN ('spotlight', 'spotlight_ext') AND remaining.plan_id IN ('spotlight', 'spotlight_ext'))
    ) THEN
      base_time := LEAST(effective_until, base_time + INTERVAL '23 days');
    END IF;
    effective_until := base_time + make_interval(hours => duration_hours);
    effective_tier := remaining.plan_id;
  END LOOP;

  UPDATE public.listings SET
    boost_tier = CASE WHEN effective_until > now() THEN effective_tier END,
    boosted_until = CASE WHEN effective_until > now() THEN effective_until END,
    updated_at = now()
  WHERE id = target.listing_id;
  RETURN jsonb_build_object('ok', true, 'refunded', true, 'listing_id', listing.id, 'slug', listing.slug);
END;
$$;

CREATE OR REPLACE FUNCTION public.boost_payments_ready()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $$ SELECT true $$;

REVOKE ALL ON FUNCTION public.refund_listing_boost_atomically(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_listing_boost_atomically(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.boost_payments_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.boost_payments_ready() TO service_role;

CREATE OR REPLACE FUNCTION public.record_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := lower(trim(p_email));
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_latest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 OR char_length(v_clean_email) > 254 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Valid email is required.');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || v_clean_email || ':' || v_type));

  SELECT count(*), min(requested_at), max(requested_at)
  INTO v_count, v_oldest, v_latest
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

  IF v_type = 'recovery' AND v_latest > now() - INTERVAL '60 seconds' THEN
    RETURN jsonb_build_object(
      'allowed', false, 'count', v_count, 'max', 3, 'remaining_attempts', 3 - v_count,
      'message', 'Please wait 60 seconds before requesting another recovery email.'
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
    RETURN jsonb_build_object(
      'allowed', true,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', GREATEST(0, 3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

-- Hide only the two identified disposable fixtures. Keep their data recoverable.
UPDATE public.listings SET status = 'hidden', updated_at = now()
WHERE status = 'available' AND (
  (slug = 'srmart-qa-electronics-draft-065746-jrue' AND title = 'SRMART QA Electronics Draft'
    AND description LIKE '%Disposable QA fixture%')
  OR
  (slug = 'srmart-qa-submit-guard-december-3-821335-fsn5' AND title = 'SRMART QA Submit Guard December 3'
    AND description LIKE '%Disposable QA fixture to verify the publish and update buttons%')
);

COMMIT;
