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
  -- Clear any suspended test accounts
  UPDATE public.profiles SET is_suspended = false WHERE is_suspended = true;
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
-- -------------------------------------------------------------------------
-- 4. AUTOMATED MODERATION TRIGGER FUNCTION (REPORTS)
-- Auto-deletes listing at 10+ unique student reports and sends a notification to the seller.
-- No automated user account suspensions are performed.
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_moderate_on_report()
RETURNS TRIGGER AS $$
DECLARE
  v_listing_reports INT := 0;
  v_target_user_id UUID := NULL;
  v_listing_title TEXT := 'item';
BEGIN
  -- 1. Listing Moderation Check
  IF NEW.listing_id IS NOT NULL THEN
    -- Resolve seller and title from listing
    SELECT seller_id, title INTO v_target_user_id, v_listing_title 
    FROM public.listings 
    WHERE id = NEW.listing_id;

    IF NEW.reported_user_id IS NULL AND v_target_user_id IS NOT NULL THEN
      NEW.reported_user_id := v_target_user_id;
    END IF;

    -- Count distinct student reporters for this listing
    SELECT COUNT(DISTINCT reporter_id) INTO v_listing_reports
    FROM public.reports
    WHERE listing_id = NEW.listing_id;

    -- If 10 or more distinct students report this listing, auto-delete it and notify seller
    IF v_listing_reports >= 10 THEN
      UPDATE public.listings
      SET status = 'deleted', updated_at = now()
      WHERE id = NEW.listing_id;

      -- Create an informative notification for the seller explaining the takedown
      IF v_target_user_id IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.notifications 
          WHERE user_id = v_target_user_id 
            AND listing_id = NEW.listing_id 
            AND title = 'Listing Removed'
        ) THEN
          INSERT INTO public.notifications (user_id, type, title, body, listing_id, read)
          VALUES (
            v_target_user_id,
            'message',
            'Listing Removed',
            'Your listing "' || COALESCE(v_listing_title, 'item') || '" was removed because it received 10 community reports for violating campus guidelines.',
            NEW.listing_id,
            false
          );
        END IF;
      END IF;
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

-- Drop any previous spam suspension triggers
DROP TRIGGER IF EXISTS trg_auto_moderate_spam ON public.user_spam_conversations;
DROP FUNCTION IF EXISTS public.auto_moderate_on_spam();

COMMIT;
