-- ============================================================================
-- SRMART Marketplace Features Migration (Run in Supabase SQL Editor)
-- Covers:
--   1. Price-Drop Budget Alerts (saved_price_alerts)
--   2. Saved Searches ("Find another like this") (saved_searches)
--   3. Pinned Chat Meetup Cards (chat_meetups)
-- Strict per-user/participant RLS & minimal projections for zero egress waste.
-- ============================================================================

-- 1. Price-Drop Alerts Table
CREATE TABLE IF NOT EXISTS public.saved_price_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES public.listings(id) ON DELETE CASCADE,
  target_price INTEGER NOT NULL CHECK (target_price > 0),
  last_notified_price INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, listing_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_price_alerts_listing
  ON public.saved_price_alerts (listing_id, target_price);

CREATE INDEX IF NOT EXISTS idx_saved_price_alerts_user
  ON public.saved_price_alerts (user_id);

ALTER TABLE public.saved_price_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.saved_price_alerts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.saved_price_alerts TO authenticated;

DROP POLICY IF EXISTS "Users read own price alerts" ON public.saved_price_alerts;
CREATE POLICY "Users read own price alerts"
  ON public.saved_price_alerts
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own price alerts" ON public.saved_price_alerts;
CREATE POLICY "Users insert own price alerts"
  ON public.saved_price_alerts
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own price alerts" ON public.saved_price_alerts;
CREATE POLICY "Users update own price alerts"
  ON public.saved_price_alerts
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own price alerts" ON public.saved_price_alerts;
CREATE POLICY "Users delete own price alerts"
  ON public.saved_price_alerts
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- 2. Saved Searches Table
CREATE TABLE IF NOT EXISTS public.saved_searches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  query TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'All',
  max_price INTEGER CHECK (max_price IS NULL OR max_price > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, query, category)
);

CREATE INDEX IF NOT EXISTS idx_saved_searches_category
  ON public.saved_searches (category);

CREATE INDEX IF NOT EXISTS idx_saved_searches_user
  ON public.saved_searches (user_id);

ALTER TABLE public.saved_searches ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.saved_searches FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.saved_searches TO authenticated;

DROP POLICY IF EXISTS "Users read own saved searches" ON public.saved_searches;
CREATE POLICY "Users read own saved searches"
  ON public.saved_searches
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own saved searches" ON public.saved_searches;
CREATE POLICY "Users insert own saved searches"
  ON public.saved_searches
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own saved searches" ON public.saved_searches;
CREATE POLICY "Users update own saved searches"
  ON public.saved_searches
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users delete own saved searches" ON public.saved_searches;
CREATE POLICY "Users delete own saved searches"
  ON public.saved_searches
  FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- 3. Chat Meetup Cards Table
CREATE TABLE IF NOT EXISTS public.chat_meetups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  listing_id UUID REFERENCES public.listings(id) ON DELETE SET NULL,
  item_title TEXT NOT NULL CHECK (char_length(item_title) BETWEEN 1 AND 160),
  agreed_price INTEGER NOT NULL CHECK (agreed_price >= 0),
  meetup_time TEXT NOT NULL CHECK (char_length(meetup_time) BETWEEN 1 AND 80),
  pickup_point TEXT NOT NULL CHECK (char_length(pickup_point) BETWEEN 1 AND 120),
  proposed_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  accepted_by_buyer BOOLEAN NOT NULL DEFAULT false,
  accepted_by_seller BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_meetups_conversation
  ON public.chat_meetups (conversation_id);

ALTER TABLE public.chat_meetups ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.chat_meetups FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.chat_meetups TO authenticated;

DROP POLICY IF EXISTS "Participants can view chat meetups" ON public.chat_meetups;
CREATE POLICY "Participants can view chat meetups"
  ON public.chat_meetups
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = chat_meetups.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Participants can insert chat meetups" ON public.chat_meetups;
CREATE POLICY "Participants can insert chat meetups"
  ON public.chat_meetups
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = proposed_by
    AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = chat_meetups.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Participants can update chat meetups" ON public.chat_meetups;
CREATE POLICY "Participants can update chat meetups"
  ON public.chat_meetups
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = chat_meetups.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = chat_meetups.conversation_id
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

-- 4. Hardened updated_at trigger helper
CREATE OR REPLACE FUNCTION public.touch_marketplace_feature_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_touch_saved_price_alerts_updated_at ON public.saved_price_alerts;
CREATE TRIGGER trg_touch_saved_price_alerts_updated_at
  BEFORE UPDATE ON public.saved_price_alerts
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_marketplace_feature_updated_at();

DROP TRIGGER IF EXISTS trg_touch_chat_meetups_updated_at ON public.chat_meetups;
CREATE TRIGGER trg_touch_chat_meetups_updated_at
  BEFORE UPDATE ON public.chat_meetups
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_marketplace_feature_updated_at();
