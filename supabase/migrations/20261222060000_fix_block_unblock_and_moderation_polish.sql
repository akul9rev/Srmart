BEGIN;

-- 1. CRITICAL FIX: Allow my_moderation() (and ONLY my_moderation(), after
--    checking actor = owner_id) to update profiles.is_suspended / suspended_at
--    via a transaction-local setting that PostgREST clients cannot set.
CREATE OR REPLACE FUNCTION public.enforce_profile_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Profile ID cannot be altered.';
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'Profile email must be updated through authentication provider.';
  END IF;
  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Profile creation timestamp cannot be altered.';
  END IF;
  IF COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), auth.role()) IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
     AND COALESCE(current_setting('srmart.allow_moderation_suspend', true), '') <> 'true' THEN
    IF NEW.is_suspended IS DISTINCT FROM OLD.is_suspended OR NEW.suspended_at IS DISTINCT FROM OLD.suspended_at THEN
      RAISE EXCEPTION 'Suspension status cannot be altered directly.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 2. Enable Realtime on public.profiles so blocked users are signed out live.
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
END $$;

-- 3. Update my_moderation():
--    - Set transaction-local flag around block/unblock UPDATE
--    - Group reports by listing so complaints don't split across pages
--    - Include total_rows / notices_has_more so Next only shows when more rows exist
CREATE OR REPLACE FUNCTION public.my_moderation(
  p_action text,
  p_target uuid DEFAULT NULL,
  p_reason text DEFAULT '',
  p_remarks text DEFAULT '',
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  owner_id constant uuid := '00000000-0000-4000-8000-000000000000';
  actor uuid := auth.uid();
  safe_offset integer := greatest(0, coalesce(p_offset, 0));
  item record;
  rows_out jsonb;
  has_more boolean := false;
  v_updated integer := 0;
BEGIN
  IF actor IS NULL OR NOT public.is_caller_not_suspended() THEN RAISE EXCEPTION 'Access denied'; END IF;
  IF p_action = 'inbox' THEN
    SELECT count(*) > 20 INTO has_more FROM (
      SELECT 1 FROM public.moderation_removals
      WHERE seller_id = actor
      LIMIT 21 OFFSET safe_offset
    ) c;
    SELECT coalesce(jsonb_agg(n), '[]') INTO rows_out FROM (
      SELECT listing_id, title, reason, remarks, created_at
      FROM public.moderation_removals
      WHERE seller_id = actor
      ORDER BY created_at DESC, listing_id
      LIMIT 20 OFFSET safe_offset
    ) n;
    RETURN jsonb_build_object('admin', actor = owner_id, 'notices', rows_out, 'notices_has_more', coalesce(has_more, false));
  END IF;
  IF actor <> owner_id THEN RAISE EXCEPTION 'Access denied'; END IF;

  IF p_action = 'claim_removal' THEN
    UPDATE public.moderation_removals SET alerted = true
      WHERE listing_id = p_target AND NOT alerted AND created_at > now() - interval '10 minutes'
      RETURNING seller_id, reason INTO item;
    IF FOUND THEN RETURN to_jsonb(item); END IF;
    RETURN NULL;
  END IF;

  IF p_action = 'reports' THEN
    SELECT coalesce(jsonb_agg(r), '[]') INTO rows_out FROM (
      SELECT
        l.id, l.title, l.slug, l.cover_image_url, l.seller_id, l.status, p.full_name, p.is_suspended,
        count(*) OVER (PARTITION BY l.id) AS total,
        count(*) OVER () AS total_rows,
        a.id AS report_id, a.reason, a.description, a.created_at,
        max(a.created_at) OVER (PARTITION BY l.id) AS latest_report_at
      FROM public.reports a
      JOIN public.listings l ON l.id = a.listing_id
      JOIN public.profiles p ON p.id = l.seller_id
      LEFT JOIN public.report_decisions d ON d.report_id = a.id
      WHERE NOT coalesce(d.dismissed, false)
      ORDER BY latest_report_at DESC, l.id, a.created_at DESC, a.id
      LIMIT 20 OFFSET safe_offset
    ) r;
    RETURN rows_out;
  ELSIF p_action = 'blocked' THEN
    SELECT coalesce(jsonb_agg(b), '[]') INTO rows_out FROM (
      SELECT id, full_name, suspended_at, count(*) OVER () AS total_rows
      FROM public.profiles
      WHERE is_suspended
      ORDER BY suspended_at DESC, id
      LIMIT 20 OFFSET safe_offset
    ) b;
    RETURN rows_out;
  ELSIF p_action IN ('block', 'unblock') THEN
    IF p_target = actor THEN RAISE EXCEPTION 'Cannot block yourself'; END IF;
    PERFORM set_config('srmart.allow_moderation_suspend', 'true', true);
    UPDATE public.profiles SET
      is_suspended = (p_action = 'block'),
      suspended_at = CASE WHEN p_action = 'block' THEN now() END
    WHERE id = p_target AND is_suspended = (p_action = 'unblock');
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    PERFORM set_config('srmart.allow_moderation_suspend', 'false', true);
    IF v_updated = 0 THEN RAISE EXCEPTION 'Account changed. Refresh and try again.'; END IF;
    IF p_action = 'block' THEN
      DELETE FROM public.push_subscriptions WHERE user_id = p_target;
    END IF;
    RETURN 'true';
  END IF;

  SELECT l.id, l.seller_id, l.title, l.status INTO item
  FROM public.reports r
  JOIN public.listings l ON l.id = r.listing_id
  WHERE r.id = p_target
  FOR UPDATE OF l;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.report_decisions WHERE report_id = p_target AND dismissed) THEN
    RAISE EXCEPTION 'Report already resolved';
  END IF;

  IF p_action = 'dismiss' THEN
    INSERT INTO public.report_decisions(report_id, dismissed) VALUES (p_target, true)
      ON CONFLICT (report_id) DO UPDATE SET dismissed = true;
  ELSIF p_action = 'remove' THEN
    IF item.status = 'deleted' OR p_reason IS NULL OR p_reason NOT IN
      ('Spam or misleading information', 'Scam or fraud', 'Offensive content', 'Prohibited item', 'Duplicate listing', 'Other')
      OR p_remarks IS NULL OR length(p_remarks) > 500 OR (p_reason = 'Other' AND trim(p_remarks) = '') THEN
      RAISE EXCEPTION 'Invalid removal';
    END IF;
    INSERT INTO public.moderation_removals(listing_id, seller_id, title, reason, remarks)
      VALUES (item.id, item.seller_id, item.title, p_reason, trim(p_remarks));
    UPDATE public.listings SET status = 'deleted', updated_at = now() WHERE id = item.id;
    INSERT INTO public.report_decisions(report_id, dismissed)
      SELECT id, true FROM public.reports WHERE listing_id = item.id
      ON CONFLICT (report_id) DO UPDATE SET dismissed = true;
    INSERT INTO public.notifications(user_id, type, title, body, listing_id, read)
      VALUES (
        item.seller_id,
        'message',
        'Listing Removed',
        'Your listing “' || item.title || '” was removed: ' || p_reason ||
          CASE WHEN trim(p_remarks) <> '' THEN ' — ' || trim(p_remarks) ELSE '' END,
        item.id,
        false
      );
  ELSE
    RAISE EXCEPTION 'Unknown action';
  END IF;
  RETURN 'true';
END $$;
REVOKE ALL ON FUNCTION public.my_moderation(text, uuid, text, text, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.my_moderation(text, uuid, text, text, integer) TO authenticated;

-- 4. service_role helpers for retrying failed moderation push alerts and
--    claiming 10-report auto-removal seller pushes.
CREATE OR REPLACE FUNCTION public.reset_moderation_alert(p_kind text, p_listing uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_kind = 'removal' THEN
    UPDATE public.moderation_removals SET alerted = false
    WHERE listing_id = p_listing AND alerted = true;
  ELSIF p_kind = 'report' THEN
    UPDATE public.report_decisions d SET alerted = false
    FROM public.reports r
    WHERE d.report_id = r.id
      AND r.listing_id = p_listing
      AND d.alerted = true
      AND NOT d.dismissed;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.reset_moderation_alert(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_moderation_alert(text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_auto_removal_alert(p_listing uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item record;
BEGIN
  UPDATE public.moderation_removals SET alerted = true
  WHERE listing_id = p_listing
    AND NOT alerted
    AND reason = 'Removed after 10 community reports'
    AND created_at > now() - interval '10 minutes'
  RETURNING seller_id, reason INTO item;
  IF FOUND THEN RETURN to_jsonb(item); END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.claim_auto_removal_alert(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_auto_removal_alert(uuid) TO service_role;

COMMIT;
