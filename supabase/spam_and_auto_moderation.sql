-- =========================================================================
-- SRMART MIGRATION: CROSS-DEVICE SPAM SYNC & AUTOMATED MODERATION
-- =========================================================================
-- 1. user_spam_conversations: Syncs spam conversation state across all devices
-- 2. profiles.is_suspended: Tracks user suspension status
-- 3. reports enhancements: Supports user reporting and nullable listing_id
-- 4. Triggers: Auto-deletes listing at 3+ reports, auto-suspends user at 3+ reports/spam
-- =========================================================================

BEGIN;

-- -------------------------------------------------------------------------
-- 1. CROSS-DEVICE SPAM CONVERSATIONS TABLE
-- -------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_spam_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_user_spam_conv UNIQUE (user_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_user_spam_conv_user ON public.user_spam_conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_user_spam_conv_conversation ON public.user_spam_conversations(conversation_id);

ALTER TABLE public.user_spam_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can read own spam conversations"
  ON public.user_spam_conversations FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can insert own spam conversations"
  ON public.user_spam_conversations FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can delete own spam conversations"
  ON public.user_spam_conversations FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Enable realtime broadcasts for cross-device sync
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.user_spam_conversations;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;


-- -------------------------------------------------------------------------
-- 2. USER SUSPENSION COLUMNS ON public.profiles
-- -------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'is_suspended'
  ) THEN
    ALTER TABLE public.profiles ADD COLUMN is_suspended BOOLEAN NOT NULL DEFAULT false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'suspended_at'
  ) THEN
    ALTER TABLE public.profiles ADD COLUMN suspended_at TIMESTAMPTZ;
  END IF;
END $$;

-- Ensure public/authenticated can read is_suspended from profiles
DO $$
BEGIN
  GRANT SELECT (id, full_name, department, year_of_study, avatar_url, is_suspended, created_at, updated_at) 
  ON public.profiles TO anon, authenticated;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;


-- -------------------------------------------------------------------------
-- 3. REPORTS TABLE ENHANCEMENTS (reported_user_id & nullable listing_id)
-- -------------------------------------------------------------------------
DO $$
BEGIN
  -- Allow listing_id to be nullable for direct user reports from chat
  ALTER TABLE public.reports ALTER COLUMN listing_id DROP NOT NULL;

  -- Add reported_user_id column if not exists
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'reports' AND column_name = 'reported_user_id'
  ) THEN
    ALTER TABLE public.reports ADD COLUMN reported_user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_reports_reported_user ON public.reports(reported_user_id);
CREATE INDEX IF NOT EXISTS idx_reports_listing ON public.reports(listing_id);

-- Update RLS for reports table to allow authenticated users to insert user reports
DROP POLICY IF EXISTS "Authenticated users can submit reports" ON public.reports;
CREATE POLICY "Authenticated users can submit reports"
  ON public.reports FOR INSERT TO authenticated 
  WITH CHECK (
    reporter_id = auth.uid() AND
    (listing_id IS NOT NULL OR reported_user_id IS NOT NULL)
  );

DROP POLICY IF EXISTS "Users can read own submitted reports" ON public.reports;
CREATE POLICY "Users can read own submitted reports"
  ON public.reports FOR SELECT TO authenticated
  USING (reporter_id = auth.uid());


-- -------------------------------------------------------------------------
-- 4. AUTOMATED MODERATION TRIGGER FUNCTION (REPORTS)
-- Auto-deletes listing at 3+ unique student reports
-- Auto-suspends user and deletes their listings at 3+ unique student reports
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_moderate_on_report()
RETURNS TRIGGER AS $$
DECLARE
  v_listing_reports INT := 0;
  v_target_user_id UUID := NULL;
  v_user_reports INT := 0;
BEGIN
  -- 1. Listing Moderation Check
  IF NEW.listing_id IS NOT NULL THEN
    -- If reported_user_id is not set, resolve it from listing seller
    IF NEW.reported_user_id IS NULL THEN
      SELECT seller_id INTO v_target_user_id FROM public.listings WHERE id = NEW.listing_id;
      IF v_target_user_id IS NOT NULL THEN
        NEW.reported_user_id := v_target_user_id;
      END IF;
    ELSE
      v_target_user_id := NEW.reported_user_id;
    END IF;

    -- Count distinct reporters for this listing
    SELECT COUNT(DISTINCT reporter_id) INTO v_listing_reports
    FROM public.reports
    WHERE listing_id = NEW.listing_id;

    -- If 3 or more distinct students report this listing, auto-delete it
    IF v_listing_reports >= 3 THEN
      UPDATE public.listings
      SET status = 'deleted', updated_at = now()
      WHERE id = NEW.listing_id;
    END IF;
  ELSE
    v_target_user_id := NEW.reported_user_id;
  END IF;

  -- 2. User Suspension Check
  IF v_target_user_id IS NOT NULL THEN
    -- Count distinct reporters targeting this user (direct user reports or reports on their listings)
    SELECT COUNT(DISTINCT r.reporter_id) INTO v_user_reports
    FROM public.reports r
    LEFT JOIN public.listings l ON r.listing_id = l.id
    WHERE r.reported_user_id = v_target_user_id OR l.seller_id = v_target_user_id;

    -- If 7 or more distinct students report this user, auto-suspend and delete their listings
    IF v_user_reports >= 7 THEN
      UPDATE public.profiles
      SET is_suspended = true, suspended_at = now(), updated_at = now()
      WHERE id = v_target_user_id;

      -- Soft-delete all available listings owned by the suspended user
      UPDATE public.listings
      SET status = 'deleted', updated_at = now()
      WHERE seller_id = v_target_user_id AND status = 'available';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_auto_moderate_report ON public.reports;
CREATE TRIGGER trg_auto_moderate_report
  AFTER INSERT ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_moderate_on_report();


-- -------------------------------------------------------------------------
-- 5. AUTOMATED MODERATION TRIGGER FUNCTION (SPAM FLAGS)
-- Auto-suspends user if 3+ distinct students flag conversations with them as spam
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_moderate_on_spam()
RETURNS TRIGGER AS $$
DECLARE
  v_other_user_id UUID;
  v_spam_flags_count INT := 0;
BEGIN
  -- Determine the other participant in the flagged conversation
  SELECT 
    CASE 
      WHEN buyer_id = NEW.user_id THEN seller_id 
      ELSE buyer_id 
    END INTO v_other_user_id
  FROM public.conversations
  WHERE id = NEW.conversation_id;

  IF v_other_user_id IS NOT NULL THEN
    -- Count how many distinct students have marked conversations with this user as spam
    SELECT COUNT(DISTINCT usc.user_id) INTO v_spam_flags_count
    FROM public.user_spam_conversations usc
    JOIN public.conversations c ON usc.conversation_id = c.id
    WHERE (c.buyer_id = v_other_user_id OR c.seller_id = v_other_user_id)
      AND usc.user_id <> v_other_user_id;

    -- If 7 or more students flagged this user as spam, auto-suspend user and delete their listings
    IF v_spam_flags_count >= 7 THEN
      UPDATE public.profiles
      SET is_suspended = true, suspended_at = now(), updated_at = now()
      WHERE id = v_other_user_id;

      UPDATE public.listings
      SET status = 'deleted', updated_at = now()
      WHERE seller_id = v_other_user_id AND status = 'available';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_auto_moderate_spam ON public.user_spam_conversations;
CREATE TRIGGER trg_auto_moderate_spam
  AFTER INSERT ON public.user_spam_conversations
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_moderate_on_spam();

COMMIT;
