BEGIN;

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
  WITH CHECK (
    auth.uid() = user_id AND EXISTS (
      SELECT 1 FROM public.conversations c WHERE c.id = conversation_id
        AND auth.uid() IN (c.buyer_id, c.seller_id)
    )
  );

DROP POLICY IF EXISTS "Users can delete own spam conversations" ON public.user_spam_conversations;
CREATE POLICY "Users can delete own spam conversations"
  ON public.user_spam_conversations FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE public.user_spam_conversations REPLICA IDENTITY FULL;

GRANT SELECT, INSERT, DELETE ON public.user_spam_conversations TO authenticated;
GRANT SELECT ON public.user_spam_conversations TO service_role;
REVOKE ALL ON public.user_spam_conversations FROM anon;

-- Import conversation mutes saved by previous app versions before switching to the table.
INSERT INTO public.user_spam_conversations (user_id, conversation_id)
SELECT u.id, c.id
FROM auth.users u
JOIN public.profiles p ON p.id = u.id
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE WHEN jsonb_typeof(u.raw_user_meta_data->'spam_conv_ids') = 'array'
    THEN u.raw_user_meta_data->'spam_conv_ids' ELSE '[]'::jsonb END
) AS legacy(conversation_id)
JOIN public.conversations c ON c.id = CASE
  WHEN legacy.conversation_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  THEN legacy.conversation_id::uuid ELSE NULL END
  AND u.id IN (c.buyer_id, c.seller_id)
ON CONFLICT (user_id, conversation_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.validate_report_submission()
RETURNS TRIGGER AS $report_guard$
DECLARE
  v_seller_id UUID;
  v_recent_count INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required to submit reports.';
  END IF;

  IF NEW.reporter_id IS NULL OR NEW.reporter_id <> auth.uid() THEN
    NEW.reporter_id := auth.uid();
  END IF;

  IF NEW.listing_id IS NULL THEN
    RAISE EXCEPTION 'A report must reference a valid listing.';
  END IF;

  SELECT seller_id INTO v_seller_id FROM public.listings
  WHERE id = NEW.listing_id AND status IN ('available', 'sold');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reported listing does not exist.';
  END IF;

  IF v_seller_id IS NOT NULL AND v_seller_id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot report your own listing.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('listing_report:' || auth.uid()::text));
  IF EXISTS (SELECT 1 FROM public.reports
             WHERE reporter_id = auth.uid() AND listing_id = NEW.listing_id) THEN
    RAISE EXCEPTION 'You have already submitted a report for this listing.' USING ERRCODE = '23505';
  END IF;

  SELECT count(*) INTO v_recent_count
  FROM public.reports
  WHERE reporter_id = auth.uid() AND created_at > (now() - interval '10 minutes');

  IF v_recent_count >= 10 THEN
    RAISE EXCEPTION 'Too many reports submitted recently. Please try again later.';
  END IF;

  RETURN NEW;
END;
$report_guard$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_validate_report_submission ON public.reports;
CREATE TRIGGER trg_validate_report_submission
  BEFORE INSERT ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_report_submission();

COMMIT;
