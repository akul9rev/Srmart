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
  paid_at TIMESTAMPTZ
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
