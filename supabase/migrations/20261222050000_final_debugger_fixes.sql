BEGIN;

-- 1. Allow read-only check_email_rate_limit for cross-device UI display while
--    keeping record_email_rate_limit strictly service_role-only (prevents DoS lockouts).
GRANT EXECUTE ON FUNCTION public.check_email_rate_limit(text, text) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_email_rate_limit(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_email_rate_limit(text, text) TO service_role;

-- 2. Auto-removal after 10 distinct reports should also close all open reports
--    for that listing so they don't remain stuck in Soap's Reports queue.
CREATE OR REPLACE FUNCTION public.check_open_listing_reports()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  item record;
BEGIN
  SELECT id, seller_id, title, status INTO item FROM public.listings WHERE id = NEW.listing_id FOR UPDATE;
  IF NOT FOUND OR item.status = 'deleted' THEN RETURN NEW; END IF;
  IF (
    SELECT count(DISTINCT r.reporter_id)
    FROM public.reports r
    LEFT JOIN public.report_decisions d ON d.report_id = r.id
    WHERE r.listing_id = item.id AND NOT coalesce(d.dismissed, false)
  ) >= 10 THEN
    INSERT INTO public.moderation_removals(listing_id, seller_id, title, reason, remarks)
      VALUES (item.id, item.seller_id, item.title, 'Removed after 10 community reports', '')
      ON CONFLICT (listing_id) DO NOTHING;
    UPDATE public.listings SET status = 'deleted', updated_at = now() WHERE id = item.id;
    INSERT INTO public.report_decisions(report_id, dismissed)
      SELECT id, true FROM public.reports WHERE listing_id = item.id
      ON CONFLICT (report_id) DO UPDATE SET dismissed = true;
    INSERT INTO public.notifications(user_id, type, title, body, listing_id, read)
      VALUES (
        item.seller_id,
        'message',
        'Listing Removed',
        'Your listing “' || item.title || '” was removed after 10 community reports.',
        item.id,
        false
      );
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.check_open_listing_reports() FROM public, anon, authenticated;

-- 3. Clamp negative p_offset, return listing_id in inbox, and insert an in-app
--    notification on manual listing removal.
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
BEGIN
  IF actor IS NULL OR NOT public.is_caller_not_suspended() THEN RAISE EXCEPTION 'Access denied'; END IF;
  IF p_action = 'inbox' THEN
    SELECT coalesce(jsonb_agg(n), '[]') INTO rows_out FROM (
      SELECT listing_id, title, reason, remarks, created_at
      FROM public.moderation_removals
      WHERE seller_id = actor
      ORDER BY created_at DESC, listing_id
      LIMIT 20 OFFSET safe_offset
    ) n;
    RETURN jsonb_build_object('admin', actor = owner_id, 'notices', rows_out);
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
      SELECT l.id, l.title, l.slug, l.cover_image_url, l.seller_id, l.status, p.full_name, p.is_suspended,
        count(*) OVER (PARTITION BY l.id) AS total, a.id AS report_id, a.reason, a.description, a.created_at
      FROM public.reports a
      JOIN public.listings l ON l.id = a.listing_id
      JOIN public.profiles p ON p.id = l.seller_id
      LEFT JOIN public.report_decisions d ON d.report_id = a.id
      WHERE NOT coalesce(d.dismissed, false)
      ORDER BY a.created_at DESC, a.id
      LIMIT 20 OFFSET safe_offset
    ) r;
    RETURN rows_out;
  ELSIF p_action = 'blocked' THEN
    SELECT coalesce(jsonb_agg(b), '[]') INTO rows_out FROM (
      SELECT id, full_name, suspended_at
      FROM public.profiles
      WHERE is_suspended
      ORDER BY suspended_at DESC, id
      LIMIT 20 OFFSET safe_offset
    ) b;
    RETURN rows_out;
  ELSIF p_action IN ('block', 'unblock') THEN
    IF p_target = actor THEN RAISE EXCEPTION 'Cannot block yourself'; END IF;
    UPDATE public.profiles SET
      is_suspended = (p_action = 'block'),
      suspended_at = CASE WHEN p_action = 'block' THEN now() END
    WHERE id = p_target AND is_suspended = (p_action = 'unblock');
    IF NOT FOUND THEN RAISE EXCEPTION 'Account changed. Refresh and try again.'; END IF;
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

-- 4. Guard claim_report_alert with suspension check.
CREATE OR REPLACE FUNCTION public.claim_report_alert(p_listing uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_caller_not_suspended() THEN
    RETURN false;
  END IF;
  INSERT INTO public.report_decisions(report_id, alerted)
    SELECT r.id, true
    FROM public.reports r
    JOIN public.listings l ON l.id = r.listing_id
    WHERE r.listing_id = p_listing
      AND r.reporter_id = auth.uid()
      AND l.status <> 'deleted'
      AND r.created_at > now() - interval '10 minutes'
    ON CONFLICT (report_id) DO UPDATE SET alerted = true
    WHERE NOT report_decisions.alerted AND NOT report_decisions.dismissed;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.claim_report_alert(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.claim_report_alert(uuid) TO authenticated;

-- 5. Match email_quota_key when unblocking so Gmail dot/+ aliases are removed
--    from public.suspended_emails reliably.
CREATE OR REPLACE FUNCTION public.sync_suspended_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.is_suspended = true AND (OLD IS NULL OR OLD.is_suspended IS DISTINCT FROM true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      INSERT INTO public.suspended_emails (email, suspended_at)
      VALUES (lower(trim(NEW.email)), now())
      ON CONFLICT (email) DO NOTHING;
    END IF;
  ELSIF NEW.is_suspended = false AND (OLD IS NOT NULL AND OLD.is_suspended = true) THEN
    IF NEW.email IS NOT NULL AND trim(NEW.email) <> '' THEN
      DELETE FROM public.suspended_emails
      WHERE public.email_quota_key(email) = public.email_quota_key(NEW.email);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
