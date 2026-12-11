-- ============================================================================
-- Update Boost Plans: Urgent Tag (₹9/7d), Spotlight (₹19/3d), Spotlight Extended (₹29/5d)
-- ============================================================================
BEGIN;

ALTER TABLE public.boost_orders
  DROP CONSTRAINT IF EXISTS boost_orders_plan_id_check;

ALTER TABLE public.boost_orders
  ADD CONSTRAINT boost_orders_plan_id_check
  CHECK (plan_id IN ('urgent', 'quick', 'spotlight', 'spotlight_ext'));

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
  v_same_family BOOLEAN := FALSE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;

  IF p_plan_id NOT IN ('urgent', 'quick', 'spotlight', 'spotlight_ext') OR p_duration_hours IS NULL OR p_duration_hours <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Invalid boost plan');
  END IF;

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

  SELECT * INTO v_listing
  FROM public.listings
  WHERE id = p_listing_id
    AND seller_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'Listing not found or unauthorized');
  END IF;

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

COMMIT;
