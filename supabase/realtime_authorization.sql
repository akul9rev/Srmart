-- =========================================================================
-- SRMART SUPABASE REALTIME PRIVATE CHANNELS AUTHORIZATION
-- Paste this script into your Supabase Dashboard SQL Editor & click Run
-- Enforces Postgres RLS on realtime.messages for private broadcast channels
-- =========================================================================

-- 1. Helper function: extract conversation UUID safely from topic string
CREATE OR REPLACE FUNCTION public.get_conversation_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?chat[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?chat[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

-- 2. Helper function: extract user UUID safely from inbox topic string
CREATE OR REPLACE FUNCTION public.get_user_id_from_topic(p_topic text)
RETURNS uuid AS $$
BEGIN
  IF p_topic ~ '^(?:realtime:)?(?:user_inbox|inbox)[:_][0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RETURN substring(p_topic from '^(?:realtime:)?(?:user_inbox|inbox)[:_]([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')::uuid;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = public, pg_temp;

-- Grant execution permissions on helper functions
GRANT EXECUTE ON FUNCTION public.get_conversation_id_from_topic(text) TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.get_user_id_from_topic(text) TO authenticated, anon;

-- 3. Realtime Channel Authorization Policies on realtime.messages
-- Note: realtime.messages is a Supabase internal table with RLS enabled by default.

-- Policy A: Only conversation participants (buyer/seller) can join & receive on chat channels
DROP POLICY IF EXISTS "realtime_conversation_select_policy" ON realtime.messages;
CREATE POLICY "realtime_conversation_select_policy"
  ON realtime.messages FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = public.get_conversation_id_from_topic(realtime.topic())
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

-- Policy B: Only conversation participants can broadcast into chat channels
DROP POLICY IF EXISTS "realtime_conversation_insert_policy" ON realtime.messages;
CREATE POLICY "realtime_conversation_insert_policy"
  ON realtime.messages FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = public.get_conversation_id_from_topic(realtime.topic())
        AND (c.buyer_id = auth.uid() OR c.seller_id = auth.uid())
    )
  );

-- Policy C: Only the specific recipient or an active conversation counterparty can join on their inbox channel
DROP POLICY IF EXISTS "realtime_inbox_select_policy" ON realtime.messages;
CREATE POLICY "realtime_inbox_select_policy"
  ON realtime.messages FOR SELECT TO authenticated
  USING (
    auth.uid() = public.get_user_id_from_topic(realtime.topic())
    OR
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE (
        (c.buyer_id = auth.uid() AND c.seller_id = public.get_user_id_from_topic(realtime.topic()))
        OR
        (c.seller_id = auth.uid() AND c.buyer_id = public.get_user_id_from_topic(realtime.topic()))
      )
    )
  );

-- Policy D: Only the inbox owner or an active conversation counterparty can broadcast to that inbox
DROP POLICY IF EXISTS "realtime_inbox_insert_policy" ON realtime.messages;
CREATE POLICY "realtime_inbox_insert_policy"
  ON realtime.messages FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = public.get_user_id_from_topic(realtime.topic())
    OR
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE (
        (c.buyer_id = auth.uid() AND c.seller_id = public.get_user_id_from_topic(realtime.topic()))
        OR
        (c.seller_id = auth.uid() AND c.buyer_id = public.get_user_id_from_topic(realtime.topic()))
      )
    )
  );

-- Policy E: Anyone (authenticated or anon) can listen to public marketplace live feed
DROP POLICY IF EXISTS "realtime_marketplace_select_policy" ON realtime.messages;
CREATE POLICY "realtime_marketplace_select_policy"
  ON realtime.messages FOR SELECT TO authenticated, anon
  USING (
    realtime.topic() IN ('marketplace_live_feed', 'realtime:marketplace_live_feed')
    OR realtime.topic() LIKE '%marketplace_live_feed%'
  );

-- Policy F: Authenticated students (and active client sessions) can broadcast listing sync events to public marketplace live feed
DROP POLICY IF EXISTS "realtime_marketplace_insert_policy" ON realtime.messages;
CREATE POLICY "realtime_marketplace_insert_policy"
  ON realtime.messages FOR INSERT TO authenticated, anon
  WITH CHECK (
    realtime.topic() IN ('marketplace_live_feed', 'realtime:marketplace_live_feed')
    OR realtime.topic() LIKE '%marketplace_live_feed%'
  );

-- 4. Enable Realtime Replication on listings and listing_images
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'listings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.listings;
  END IF;
  
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables 
    WHERE pubname = 'supabase_realtime' 
      AND schemaname = 'public' 
      AND tablename = 'listing_images'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.listing_images;
  END IF;
END $$;

ALTER TABLE public.listings REPLICA IDENTITY FULL;
ALTER TABLE public.listing_images REPLICA IDENTITY FULL;
