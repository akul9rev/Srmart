BEGIN;

CREATE TABLE IF NOT EXISTS public.user_muted_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_user_muted_conv UNIQUE (user_id, conversation_id)
);

CREATE INDEX IF NOT EXISTS idx_user_muted_conv_user ON public.user_muted_conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_user_muted_conv_conversation ON public.user_muted_conversations(conversation_id);

ALTER TABLE public.user_muted_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own muted conversations" ON public.user_muted_conversations;
CREATE POLICY "Users can read own muted conversations"
  ON public.user_muted_conversations FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own muted conversations" ON public.user_muted_conversations;
CREATE POLICY "Users can insert own muted conversations"
  ON public.user_muted_conversations FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id AND EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_id
        AND auth.uid() IN (c.buyer_id, c.seller_id)
    )
  );

DROP POLICY IF EXISTS "Users can delete own muted conversations" ON public.user_muted_conversations;
CREATE POLICY "Users can delete own muted conversations"
  ON public.user_muted_conversations FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE public.user_muted_conversations REPLICA IDENTITY FULL;

GRANT SELECT, INSERT, DELETE ON public.user_muted_conversations TO authenticated;
GRANT SELECT ON public.user_muted_conversations TO service_role;
REVOKE ALL ON public.user_muted_conversations FROM anon;

DO $$
BEGIN
  IF to_regclass('public.user_muted_conversations') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'user_muted_conversations'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.user_muted_conversations;
  END IF;
END $$;

COMMIT;
