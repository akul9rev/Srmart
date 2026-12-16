BEGIN;

-- Keep payment records when the related listing is removed during checkout.
ALTER TABLE public.boost_orders ADD COLUMN IF NOT EXISTS checkout_listing_id uuid;
UPDATE public.boost_orders SET checkout_listing_id = listing_id
WHERE checkout_listing_id IS NULL AND listing_id IS NOT NULL;
ALTER TABLE public.boost_orders ALTER COLUMN listing_id DROP NOT NULL;
ALTER TABLE public.boost_orders DROP CONSTRAINT IF EXISTS boost_orders_listing_id_fkey;
ALTER TABLE public.boost_orders ADD CONSTRAINT boost_orders_listing_id_fkey
  FOREIGN KEY (listing_id) REFERENCES public.listings(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.retain_boost_checkout_listing()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $retain_listing$
BEGIN
  NEW.checkout_listing_id := NEW.listing_id;
  RETURN NEW;
END;
$retain_listing$;
DROP TRIGGER IF EXISTS trg_retain_boost_checkout_listing ON public.boost_orders;
CREATE TRIGGER trg_retain_boost_checkout_listing
BEFORE INSERT ON public.boost_orders FOR EACH ROW
EXECUTE FUNCTION public.retain_boost_checkout_listing();

CREATE TABLE IF NOT EXISTS public.boost_payment_refunds (
  payment_id text PRIMARY KEY,
  order_id text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  reason text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'submitted', 'refunded')),
  refund_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.boost_payment_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.boost_payment_refunds FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.boost_payment_refunds TO service_role;
CREATE INDEX IF NOT EXISTS boost_payment_refunds_order_idx ON public.boost_payment_refunds(order_id);

CREATE OR REPLACE FUNCTION public.boost_refunds_ready()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp
AS $refunds_ready$ SELECT true $refunds_ready$;
REVOKE ALL ON FUNCTION public.boost_refunds_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.boost_refunds_ready() TO service_role;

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
AS $boost_activation$
DECLARE
  v_order public.boost_orders%ROWTYPE;
  v_listing public.listings%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_base_ts TIMESTAMPTZ;
  v_boosted_until TIMESTAMPTZ;
  v_cur_tier TEXT;
  v_same_family BOOLEAN := false;
  v_expected_paise INTEGER;
  v_refund_state text;
  v_refund_reason text;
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
     OR COALESCE(v_order.checkout_listing_id, v_order.listing_id) IS DISTINCT FROM p_listing_id
     OR UPPER(COALESCE(v_order.currency, '')) <> 'INR'
     OR v_expected_paise IS NULL
     OR v_order.amount_paise < v_expected_paise THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'Order details do not match payment parameters');
  END IF;

  SELECT q.state INTO v_refund_state
  FROM public.boost_payment_refunds q
  WHERE q.payment_id = p_payment_id AND q.order_id = p_order_id;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'refund_state', v_refund_state);
  END IF;

  SELECT * INTO v_listing FROM public.listings
  WHERE id = p_listing_id AND seller_id = p_user_id FOR UPDATE;

  IF v_order.status = 'refunded' AND v_order.razorpay_payment_id = p_payment_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'refunded', true);
  END IF;
  IF v_order.status = 'paid' AND v_order.boost_applied_at IS NOT NULL
     AND (v_order.razorpay_payment_id IS NULL OR v_order.razorpay_payment_id = p_payment_id) THEN
    RETURN jsonb_build_object(
      'ok', true, 'already_verified', true, 'listing_id', v_order.listing_id,
      'slug', v_listing.slug, 'boost_tier', v_order.plan_id, 'boosted_until', v_listing.boosted_until
    );
  END IF;

  v_cur_tier := LOWER(COALESCE(v_listing.boost_tier, ''));
  v_same_family := (v_cur_tier = p_plan_id) OR (v_cur_tier IN ('spotlight', 'spotlight_ext') AND p_plan_id IN ('spotlight', 'spotlight_ext'));

  IF v_order.razorpay_payment_id IS NOT NULL AND v_order.razorpay_payment_id <> p_payment_id THEN
    v_refund_reason := 'duplicate_payment';
  ELSIF v_order.status NOT IN ('pending', 'paid') THEN
    v_refund_reason := 'order_ineligible';
  ELSIF v_listing.id IS NULL OR v_listing.status <> 'available' THEN
    v_refund_reason := 'listing_unavailable';
  ELSIF EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND is_suspended) THEN
    v_refund_reason := 'seller_suspended';
  ELSIF v_listing.boosted_until > v_now AND v_cur_tier <> '' AND NOT v_same_family THEN
    v_refund_reason := 'incompatible_active_boost';
  END IF;

  IF v_refund_reason IS NOT NULL THEN
    INSERT INTO public.boost_payment_refunds (payment_id, order_id, amount_paise, reason)
    VALUES (p_payment_id, p_order_id, v_order.amount_paise, v_refund_reason)
    ON CONFLICT (payment_id) DO NOTHING;
    SELECT q.state INTO v_refund_state FROM public.boost_payment_refunds q
    WHERE q.payment_id = p_payment_id AND q.order_id = p_order_id;
    RETURN jsonb_build_object('ok', false, 'status', 409, 'refund_state', v_refund_state);
  END IF;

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
$boost_activation$;

REVOKE ALL ON FUNCTION public.activate_listing_boost_atomically(TEXT, TEXT, UUID, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_listing_boost_atomically(TEXT, TEXT, UUID, UUID, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.refund_listing_boost_atomically(p_order_id text, p_payment_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $boost_refund$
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
  UPDATE public.boost_payment_refunds
  SET state = 'refunded', updated_at = now()
  WHERE payment_id = p_payment_id AND order_id = p_order_id;
  IF FOUND AND target.razorpay_payment_id IS DISTINCT FROM p_payment_id
    AND target.boost_applied_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'refunded', true);
  END IF;

  IF target.razorpay_payment_id IS NOT NULL AND target.razorpay_payment_id <> p_payment_id THEN
    RETURN jsonb_build_object('ok', true, 'refunded', false);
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
$boost_refund$;

ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS review_price_baseline numeric(10,2);

CREATE OR REPLACE FUNCTION public.track_price_drop_during_review()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $price_review$
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.review_price_baseline := NULL;
  ELSIF OLD.status = 'available' AND NEW.status = 'pending_review' THEN
    NEW.review_price_baseline := GREATEST(OLD.review_price_baseline, OLD.price);
  ELSE
    NEW.review_price_baseline := OLD.review_price_baseline;
  END IF;
  RETURN NEW;
END;
$price_review$;
DROP TRIGGER IF EXISTS trg_track_price_drop_during_review ON public.listings;
CREATE TRIGGER trg_track_price_drop_during_review
BEFORE INSERT OR UPDATE ON public.listings FOR EACH ROW
EXECUTE FUNCTION public.track_price_drop_during_review();

COMMIT;
