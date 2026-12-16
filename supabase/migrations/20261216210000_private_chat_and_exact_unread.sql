BEGIN;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('chat-attachments', 'chat-attachments', false, 2097152,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS "Chat attachment owner upload" ON storage.objects;
CREATE POLICY "Chat attachment owner upload" ON storage.objects
FOR INSERT TO authenticated WITH CHECK (
  bucket_id = 'chat-attachments'
  AND (storage.foldername(name))[1] = auth.uid()::text
  AND name ~ '^[0-9a-f-]{36}/chat/[a-zA-Z0-9_.-]+$'
);

DROP POLICY IF EXISTS "Prevent new public chat attachments" ON storage.objects;
CREATE POLICY "Prevent new public chat attachments" ON storage.objects
AS RESTRICTIVE FOR INSERT TO anon, authenticated WITH CHECK (
  bucket_id <> 'listing-images' OR name !~ '^[0-9a-f-]{36}/chat/'
);

DROP POLICY IF EXISTS "Prevent moving objects to public chat paths" ON storage.objects;
CREATE POLICY "Prevent moving objects to public chat paths" ON storage.objects
AS RESTRICTIVE FOR UPDATE TO anon, authenticated WITH CHECK (
  bucket_id <> 'listing-images' OR name !~ '^[0-9a-f-]{36}/chat/'
);

-- Private objects are signed by the server only after a message RLS check.
-- Ordinary users cannot overwrite immutable attachments after sending.
CREATE OR REPLACE FUNCTION public.require_private_chat_photo()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.text LIKE '[IMAGE:%' AND NEW.text !~ (
    '^\[IMAGE: chat-photo:' || NEW.sender_id::text || '/chat/[a-zA-Z0-9_.-]+\]'
  ) THEN
    RAISE EXCEPTION 'Chat photos must use private storage. Refresh the app before sending.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_require_private_chat_photo ON public.messages;
CREATE TRIGGER trg_require_private_chat_photo BEFORE INSERT ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.require_private_chat_photo();

-- Only the server-side migration utility may enumerate legacy objects.
CREATE OR REPLACE FUNCTION public.list_public_chat_objects(p_after text DEFAULT '')
RETURNS TABLE (name text)
LANGUAGE sql STABLE SET search_path = public, storage, pg_temp AS $$
  SELECT o.name FROM storage.objects o
  WHERE o.bucket_id = 'listing-images' AND o.name > COALESCE(p_after, '')
    AND o.name ~ '^[0-9a-f-]{36}/chat/[a-zA-Z0-9_.-]+$'
  ORDER BY o.name LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.list_public_chat_objects(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_public_chat_objects(text) TO service_role;

CREATE OR REPLACE FUNCTION public.chat_unread_counts(p_conversation_ids uuid[])
RETURNS TABLE (conversation_id uuid, unread_count bigint)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT m.conversation_id, count(*)
  FROM public.messages m
  JOIN public.conversations c ON c.id = m.conversation_id
  WHERE auth.uid() IN (c.buyer_id, c.seller_id)
    AND m.conversation_id = ANY ((p_conversation_ids)[1:100])
    AND m.sender_id <> auth.uid() AND NOT m.read
    AND m.text NOT LIKE '[UNSENT]%'
    AND m.text NOT LIKE '% Previous meetup proposal:%'
  GROUP BY m.conversation_id;
$$;
REVOKE ALL ON FUNCTION public.chat_unread_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_unread_counts(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.unsend_chat_message_by_id(p_message_id uuid, p_conversation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  caller uuid := auth.uid();
  target public.messages%ROWTYPE;
  thread public.conversations%ROWTYPE;
  last_row public.messages%ROWTYPE;
  recipient uuid;
  prior_ids text;
  markers text;
  remaining_unread bigint;
BEGIN
  IF caller IS NULL OR p_message_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO target FROM public.messages WHERE id = p_message_id AND sender_id = caller;
  IF NOT FOUND OR (p_conversation_id IS NOT NULL AND target.conversation_id <> p_conversation_id) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO thread FROM public.conversations WHERE id = target.conversation_id
    AND caller IN (buyer_id, seller_id) FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  DELETE FROM public.messages WHERE id = p_message_id AND sender_id = caller RETURNING * INTO target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  DELETE FROM public.notifications WHERE message_id = p_message_id;

  SELECT * INTO last_row FROM public.messages WHERE conversation_id = thread.id
    AND text NOT LIKE '[UNSENT]%' ORDER BY created_at DESC, id DESC LIMIT 1;
  recipient := CASE WHEN thread.buyer_id = caller THEN thread.seller_id ELSE thread.buyer_id END;
  SELECT count(*) INTO remaining_unread FROM public.messages WHERE conversation_id = thread.id
    AND sender_id <> recipient AND NOT read AND text NOT LIKE '[UNSENT]%'
    AND text NOT LIKE '% Previous meetup proposal:%';

  prior_ids := substring(thread.last_message from '<!--unsent:([0-9a-f,-]+)-->');
  markers := array_to_string((string_to_array(p_message_id::text || COALESCE(',' || prior_ids, ''), ','))[1:20], ',');
  UPDATE public.conversations
    SET last_message = COALESCE(last_row.text || ' ', '') || '<!--unsent:' || markers || '-->',
        last_message_at = last_row.created_at
    WHERE id = thread.id;

  RETURN jsonb_build_object('id', target.id, 'conversation_id', thread.id, 'recipient_id', recipient,
    'last_message', last_row.text, 'last_message_at', last_row.created_at,
    'recipient_unread_count', remaining_unread);
END;
$$;
REVOKE ALL ON FUNCTION public.unsend_chat_message_by_id(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unsend_chat_message_by_id(uuid, uuid) TO authenticated;

-- Keep cached clients compatible while retiring deletion based on message content.
CREATE OR REPLACE FUNCTION public.unsend_message(
  p_message_id uuid DEFAULT NULL, p_conversation_id uuid DEFAULT NULL, p_text text DEFAULT NULL
)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT public.unsend_chat_message_by_id(p_message_id, p_conversation_id) IS NOT NULL;
$$;

COMMIT;
