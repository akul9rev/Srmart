BEGIN;

ALTER TABLE public.listings ADD COLUMN IF NOT EXISTS review_restore_sold boolean NOT NULL DEFAULT false;
UPDATE public.listings SET review_restore_sold = true WHERE status = 'pending_review' AND sold_at IS NOT NULL;


CREATE OR REPLACE FUNCTION public.require_listing_review()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.review_restore_sold := OLD.review_restore_sold;
    IF OLD.status IN ('sold', 'archived', 'pending_review', 'hidden') AND OLD.sold_at IS NOT NULL
      AND NEW.status NOT IN ('available', 'deleted') THEN
      NEW.sold_at := OLD.sold_at;
      NEW.auto_delete_at := OLD.auto_delete_at;
    END IF;
    IF OLD.specifications->>'photos_purged' = 'true' THEN
      NEW.specifications := jsonb_set(COALESCE(NEW.specifications, '{}'::jsonb), '{photos_purged}', 'true'::jsonb, true);
    END IF;
    IF OLD.status IN ('sold', 'archived', 'pending_review', 'hidden') AND NEW.status IN ('available', 'pending_review')
      AND (OLD.auto_delete_at <= now() OR OLD.sold_at <= now() - interval '7 days'
           OR OLD.specifications->>'photos_purged' = 'true') THEN
      RAISE EXCEPTION 'Expired listings cannot return to the marketplace.';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.review_restore_sold := false;
    NEW.status := 'pending_review';
  ELSIF (OLD.status = 'pending_review' AND NEW.status <> 'deleted')
    OR (NEW.status IN ('available', 'sold') AND OLD.status NOT IN ('available', 'sold'))
    OR (NEW.status IN ('available', 'sold') AND (
      OLD.title IS DISTINCT FROM NEW.title OR OLD.description IS DISTINCT FROM NEW.description
      OR OLD.category IS DISTINCT FROM NEW.category OR OLD.condition IS DISTINCT FROM NEW.condition
      OR OLD.pickup_location IS DISTINCT FROM NEW.pickup_location
      OR OLD.cover_image_url IS DISTINCT FROM NEW.cover_image_url
      OR OLD.specifications IS DISTINCT FROM NEW.specifications
    )) THEN
    NEW.status := 'pending_review';
  END IF;
  IF NEW.status = 'pending_review' THEN
    NEW.updated_at := clock_timestamp();
    IF TG_OP = 'UPDATE' AND (OLD.status = 'sold' OR OLD.review_restore_sold) THEN
      NEW.review_restore_sold := true;
      NEW.sold_at := OLD.sold_at;
      NEW.auto_delete_at := OLD.auto_delete_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_listing_review(
  p_id uuid, p_owner uuid, p_version timestamptz
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE changed integer;
BEGIN
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'Unauthorized: service_role required.';
  END IF;
  UPDATE public.listings
    SET status = CASE WHEN review_restore_sold THEN 'sold' ELSE 'available' END,
        review_restore_sold = false, updated_at = clock_timestamp()
  WHERE id = p_id AND seller_id = p_owner AND updated_at = p_version AND status = 'pending_review'
    AND (auto_delete_at IS NULL OR auto_delete_at > now())
    AND (sold_at IS NULL OR sold_at > now() - interval '7 days')
    AND (specifications->>'photos_purged') IS DISTINCT FROM 'true';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END;
$$;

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
  markers := '<!--unsent:' || markers || '-->';
  UPDATE public.conversations
    SET last_message = left(COALESCE(last_row.text || ' ', ''), 2000 - char_length(markers)) || markers,
        last_message_at = last_row.created_at
    WHERE id = thread.id;

  RETURN jsonb_build_object('id', target.id, 'conversation_id', thread.id, 'recipient_id', recipient,
    'last_message', last_row.text, 'last_message_at', last_row.created_at,
    'recipient_unread_count', remaining_unread);
END;
$$;

CREATE OR REPLACE FUNCTION public.email_quota_key(p_email text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN split_part(lower(trim(p_email)), '@', 2) IN ('gmail.com', 'googlemail.com')
    THEN replace(split_part(split_part(lower(trim(p_email)), '@', 1), '+', 1), '.', '') || '@gmail.com'
    ELSE lower(trim(p_email)) END;
$$;

CREATE INDEX IF NOT EXISTS idx_email_rate_limits_canonical
  ON public.email_rate_limits (public.email_quota_key(email), rate_type, requested_at DESC);


CREATE OR REPLACE FUNCTION public.check_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := public.email_quota_key(p_email);
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 OR char_length(v_clean_email) > 254 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Valid email is required.');
  END IF;

  SELECT count(*), min(requested_at)
  INTO v_count, v_oldest
  FROM public.email_rate_limits
  WHERE public.email_quota_key(email) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', (3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.record_email_rate_limit(p_email TEXT, p_type TEXT DEFAULT 'recovery')
RETURNS jsonb AS $$
DECLARE
  v_clean_email TEXT := public.email_quota_key(p_email);
  v_type TEXT := CASE WHEN lower(trim(COALESCE(p_type, ''))) = 'verification' THEN 'verification' ELSE 'recovery' END;
  v_count INT;
  v_oldest TIMESTAMPTZ;
  v_latest TIMESTAMPTZ;
  v_minutes_left INT := 0;
BEGIN
  IF v_clean_email IS NULL OR length(v_clean_email) = 0 OR char_length(v_clean_email) > 254 THEN
    RETURN jsonb_build_object('allowed', false, 'count', 0, 'max', 3, 'remaining_attempts', 0, 'message', 'Valid email is required.');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || v_clean_email || ':' || v_type));

  SELECT count(*), min(requested_at), max(requested_at)
  INTO v_count, v_oldest, v_latest
  FROM public.email_rate_limits
  WHERE public.email_quota_key(email) = v_clean_email
    AND rate_type = v_type
    AND requested_at > now() - INTERVAL '1 hour';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', false,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left,
      'message', 'Hourly limit reached: 3 requests have already been sent to this email in the last hour.'
    );
  END IF;

  IF v_type = 'recovery' AND v_latest > now() - INTERVAL '60 seconds' THEN
    RETURN jsonb_build_object(
      'allowed', false, 'count', v_count, 'max', 3, 'remaining_attempts', 3 - v_count,
      'message', 'Please wait 60 seconds before requesting another recovery email.'
    );
  END IF;

  INSERT INTO public.email_rate_limits (email, rate_type, requested_at)
  VALUES (v_clean_email, v_type, now());

  v_count := v_count + 1;
  IF v_oldest IS NULL THEN
    v_oldest := now();
  END IF;

  DELETE FROM public.email_rate_limits
  WHERE requested_at < now() - INTERVAL '24 hours';

  IF v_count >= 3 THEN
    v_minutes_left := GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_oldest + INTERVAL '1 hour') - now())) / 60));
    RETURN jsonb_build_object(
      'allowed', true,
      'is_limited', true,
      'count', v_count,
      'max', 3,
      'remaining_attempts', 0,
      'minutes_left', v_minutes_left
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'is_limited', false,
    'count', v_count,
    'max', 3,
    'remaining_attempts', GREATEST(0, 3 - v_count),
    'minutes_left', 0
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

CREATE OR REPLACE FUNCTION public.reserve_password_recovery(p_email text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  email_key text := public.email_quota_key(p_email);
  decision jsonb;
  reservation_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || email_key || ':recovery'));
  IF EXISTS (
    SELECT 1 FROM public.email_rate_limits
    WHERE public.email_quota_key(email) = email_key AND rate_type = 'recovery_failed'
      AND requested_at > now() - interval '60 seconds'
  ) THEN
    RETURN jsonb_build_object('allowed', false,
      'message', 'Please wait 60 seconds before requesting another recovery email.');
  END IF;

  decision := public.record_email_rate_limit(email_key, 'recovery');
  IF decision->>'allowed' = 'true' THEN
    SELECT id INTO STRICT reservation_id FROM public.email_rate_limits
      WHERE email = email_key AND rate_type = 'recovery' AND requested_at = now();
    RETURN decision || jsonb_build_object('reservation_id', reservation_id);
  END IF;
  RETURN decision;
END;
$$;

CREATE TABLE IF NOT EXISTS public.suspended_emails (
  email TEXT PRIMARY KEY,
  reason TEXT DEFAULT 'Violation of community guidelines',
  suspended_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.suspended_emails ENABLE ROW LEVEL SECURITY;

-- Revoke blanket public / client read access to protect student privacy
DROP POLICY IF EXISTS "Allow read on suspended_emails" ON public.suspended_emails;
REVOKE ALL ON public.suspended_emails FROM anon, authenticated, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.suspended_emails TO service_role;

CREATE OR REPLACE FUNCTION public.sync_suspended_email()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.is_suspended = true AND (OLD IS NULL OR OLD.is_suspended IS DISTINCT FROM true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      INSERT INTO public.suspended_emails (email, suspended_at)
      VALUES (lower(trim(NEW.email)), now())
      ON CONFLICT (email) DO NOTHING;
    END IF;
  ELSIF NEW.is_suspended = false AND (OLD IS NOT NULL AND OLD.is_suspended = true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      DELETE FROM public.suspended_emails WHERE email = lower(trim(NEW.email));
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

DROP TRIGGER IF EXISTS trg_sync_suspended_email ON public.profiles;
CREATE TRIGGER trg_sync_suspended_email
  AFTER INSERT OR UPDATE OF is_suspended ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_suspended_email();

CREATE OR REPLACE FUNCTION public.is_email_suspended(p_email TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  IF p_email IS NULL OR trim(p_email) = '' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.suspended_emails 
    WHERE public.email_quota_key(email) = public.email_quota_key(p_email)
  ) OR EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE public.email_quota_key(email) = public.email_quota_key(p_email) AND is_suspended = true
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

GRANT EXECUTE ON FUNCTION public.is_email_suspended(TEXT) TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.listing_review_quota (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL,
  requests integer NOT NULL
);
ALTER TABLE public.listing_review_quota ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_review_quota FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.listing_review_quota TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_listing_review(p_user_id uuid)
RETURNS boolean LANGUAGE sql SET search_path = public, pg_temp AS $$
  WITH result AS (
    INSERT INTO public.listing_review_quota AS q (user_id, window_started_at, requests)
    VALUES (p_user_id, now(), 1)
    ON CONFLICT (user_id) DO UPDATE SET
      window_started_at = CASE WHEN q.window_started_at <= now() - interval '10 minutes'
        THEN now() ELSE q.window_started_at END,
      requests = CASE WHEN q.window_started_at <= now() - interval '10 minutes' THEN 1 ELSE q.requests + 1 END
    WHERE q.window_started_at <= now() - interval '10 minutes' OR q.requests < 8
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM result);
$$;
REVOKE ALL ON FUNCTION public.reserve_listing_review(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_listing_review(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_listing_quick_reply(
  p_action_id uuid, p_listing_id uuid, p_conversation_id uuid, p_seller_id uuid,
  p_expected_status text, p_next_status text
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  item public.listings%ROWTYPE;
  thread public.conversations%ROWTYPE;
  reply text;
BEGIN
  IF p_next_status IS NULL OR p_next_status NOT IN ('available', 'sold')
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_seller_id AND NOT is_suspended) THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  SELECT * INTO item FROM public.listings WHERE id = p_listing_id AND seller_id = p_seller_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false); END IF;
  SELECT * INTO thread FROM public.conversations
    WHERE id = p_conversation_id AND listing_id = item.id AND seller_id = p_seller_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false); END IF;

  IF EXISTS (SELECT 1 FROM public.messages WHERE id = p_action_id AND conversation_id = thread.id) THEN
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'status', item.status);
  END IF;
  IF item.status NOT IN ('available', 'sold') OR item.status IS DISTINCT FROM p_expected_status THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  IF item.status = 'sold' AND p_next_status = 'available' AND (
    item.auto_delete_at <= now() OR item.sold_at <= now() - interval '7 days'
    OR item.specifications->>'photos_purged' = 'true'
  ) THEN RETURN jsonb_build_object('ok', false); END IF;

  IF item.status <> p_next_status THEN
    UPDATE public.listings SET status = p_next_status, updated_at = now() WHERE id = item.id;
  END IF;
  reply := CASE WHEN p_next_status = 'available' THEN 'Yes, this listing is still available!'
    ELSE 'Sorry, this item has just been marked Sold.' END;
  INSERT INTO public.messages (id, conversation_id, sender_id, text, read)
    VALUES (p_action_id, thread.id, p_seller_id, reply, false);
  UPDATE public.conversations SET last_message = reply, last_message_at = now()
    WHERE id = thread.id AND (last_message_at IS NULL OR last_message_at <= now());

  RETURN jsonb_build_object('ok', true, 'status', p_next_status);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_listing_quick_reply(uuid, uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_listing_quick_reply(uuid, uuid, uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.refund_listing_boost_atomically(p_order_id text, p_payment_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

COMMIT;
