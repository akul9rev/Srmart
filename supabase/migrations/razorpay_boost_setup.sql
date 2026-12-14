-- ============================================================================
-- Razorpay Listing Boost Migration (Run in Supabase SQL Editor)
-- ============================================================================

-- 1. Add boost metadata columns to listings (zero extra egress)
ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS boosted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS boost_tier TEXT;

CREATE INDEX IF NOT EXISTS idx_listings_boosted_until
  ON public.listings (boosted_until DESC)
  WHERE boosted_until IS NOT NULL;

-- 2. Create boost_orders audit table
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

ALTER TABLE public.boost_orders ENABLE ROW LEVEL SECURITY;

-- Sellers can only view their own boost orders; only server-side service_role can insert/update
DROP POLICY IF EXISTS "Users can read own boost orders" ON public.boost_orders;
CREATE POLICY "Users can read own boost orders"
  ON public.boost_orders
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE ON public.boost_orders FROM anon, authenticated;

-- 3. Protect boosted_until and boost_tier from direct client tampering (server service_role only)
CREATE OR REPLACE FUNCTION public.guard_listing_boost_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres', 'service_role') THEN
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

DROP TRIGGER IF EXISTS trg_guard_listing_boost_fields ON public.listings;
CREATE TRIGGER trg_guard_listing_boost_fields
  BEFORE INSERT OR UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_listing_boost_fields();
-- ============================================================================
-- Razorpay Listing Boost Migration (Run in Supabase SQL Editor)
-- ============================================================================

-- 1. Add boost metadata columns to listings (zero extra egress)
ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS boosted_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS boost_tier TEXT;

CREATE INDEX IF NOT EXISTS idx_listings_boosted_until
  ON public.listings (boosted_until DESC)
  WHERE boosted_until IS NOT NULL;

-- 2. Create boost_orders audit table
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

ALTER TABLE public.boost_orders ENABLE ROW LEVEL SECURITY;

-- Sellers can only view their own boost orders; only server-side service_role can insert/update
DROP POLICY IF EXISTS "Users can read own boost orders" ON public.boost_orders;
CREATE POLICY "Users can read own boost orders"
  ON public.boost_orders
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE ON public.boost_orders FROM anon, authenticated;

-- 3. Protect boosted_until and boost_tier from direct client tampering (server service_role only)
CREATE OR REPLACE FUNCTION public.guard_listing_boost_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND current_user NOT IN ('postgres', 'service_role') THEN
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

DROP TRIGGER IF EXISTS trg_guard_listing_boost_fields ON public.listings;
CREATE TRIGGER trg_guard_listing_boost_fields
  BEFORE INSERT OR UPDATE ON public.listings
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_listing_boost_fields();
