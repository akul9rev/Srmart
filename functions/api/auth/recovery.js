import { serviceRoleHeaders } from '../../../lib/supabaseHeaders.js';
const unavailable = 'Password recovery is temporarily unavailable. Please try again.';
const cooldown = 'Please wait 60 seconds before requesting another recovery email.';
const respond = (body, status) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const success = reservation => respond({ success: true, reservation }, 200);

export async function onRequestPost({ request, env }) {
  const host = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const publicKey = env.VITE_SUPABASE_ANON_KEY;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!publicKey || !serviceKey) return respond({ error: unavailable }, 503);

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return respond({ error: 'Please enter a valid email address.' }, 400);
  }

  const rpc = async (name, payload) => fetch(`${host}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: serviceRoleHeaders(serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });

  try {
    const reserve = await rpc('reserve_password_recovery', { p_email: email });
    const result = reserve.ok ? await reserve.json() : null;
    if (typeof result?.allowed !== 'boolean') return respond({ error: unavailable }, 503);
    const { reservation_id: id, ...reservation } = result;
    if (!reservation.allowed) return respond({ error: reservation.message || cooldown, reservation }, 429);
    if (!id) return respond({ error: unavailable }, 503);

    const check = await rpc('is_email_suspended', { p_email: email });
    if (!check.ok) return respond({ error: unavailable }, 503);
    if (await check.json() === true) return success(reservation);

    const redirect = new URL('/login', request.url);
    const requestTime = Number(body.requestTime);
    redirect.searchParams.set('type', 'recovery');
    redirect.searchParams.set('req_t', String(Math.abs(Date.now() - requestTime) < 60_000 ? requestTime : Date.now()));
    const recover = new URL(`${host}/auth/v1/recover`);
    recover.searchParams.set('redirect_to', redirect.href);
    const upstream = await fetch(recover, {
      method: 'POST',
      headers: { apikey: publicKey, Authorization: `Bearer ${publicKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(10_000),
    });
    if (upstream.ok) return success(reservation);

    const error = await upstream.json().catch(() => ({}));
    const code = error.error_code || error.code;
    if (code === 'user_not_found') return success(reservation);
    if (upstream.status === 429 || code === 'over_email_send_rate_limit' || code === 'email_address_invalid') {
      await rpc('release_password_recovery', { p_reservation_id: id }).catch(() => {});
      return respond({ error: upstream.status === 429 || code === 'over_email_send_rate_limit' ? cooldown : unavailable }, upstream.status === 429 ? 429 : 503);
    }
    // A timeout or provider failure can occur after acceptance. Retain the reservation.
    return respond({ error: unavailable }, 503);
  } catch {
    return respond({ error: unavailable }, 503);
  }
}
