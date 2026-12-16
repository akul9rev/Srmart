BEGIN;

CREATE OR REPLACE FUNCTION public.reserve_password_recovery(p_email text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  email_key text := lower(trim(p_email));
  decision jsonb;
  reservation_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('email_rl:' || email_key || ':recovery'));
  IF EXISTS (
    SELECT 1 FROM public.email_rate_limits
    WHERE lower(trim(email)) = email_key AND rate_type = 'recovery_failed'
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

CREATE OR REPLACE FUNCTION public.release_password_recovery(p_reservation_id uuid)
RETURNS void LANGUAGE sql SET search_path = public, pg_temp AS $$
  UPDATE public.email_rate_limits SET rate_type = 'recovery_failed'
  WHERE id = p_reservation_id AND rate_type = 'recovery'
    AND requested_at > now() - interval '60 seconds';
$$;

REVOKE ALL ON FUNCTION public.reserve_password_recovery(text), public.release_password_recovery(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_password_recovery(text), public.release_password_recovery(uuid)
  TO service_role;

COMMIT;
