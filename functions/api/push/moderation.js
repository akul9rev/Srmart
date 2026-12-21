import { UUID_REGEX, dispatchPushToSubscriptions, fetchWithTimeout, getSupabaseConfig, jsonResponse } from '../../../lib/webpush.js';

export async function onRequestPost({ request, env }) {
  const authorization = request.headers.get('Authorization');
  const { kind, listingId } = await request.json().catch(() => null) || {};
  if (!authorization?.startsWith('Bearer ')) {
    return jsonResponse({ ok: false, error: 'Authentication required' }, 401);
  }
  if (!UUID_REGEX.test(listingId) || !['report', 'removal'].includes(kind)) {
    return jsonResponse({ ok: false, error: 'Invalid request' }, 400);
  }
  const { supabaseHost, anonKey, serviceRoleKey } = getSupabaseConfig(env);
  const vapidPublicKey = env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY;
  const vapidPrivateKey = env.VAPID_PRIVATE_KEY;
  if (!vapidPublicKey || !vapidPrivateKey || !serviceRoleKey || !anonKey) return jsonResponse({ ok: false }, 503);
  const report = kind === 'report';
  try {
    // Claim only a fresh, persisted event using the caller's own database permissions.
    const rpc = report ? 'claim_report_alert' : 'my_moderation';
    const claim = await fetchWithTimeout(supabaseHost + '/rest/v1/rpc/' + rpc, {
      method: 'POST',
      headers: { apikey: anonKey, Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(report ? { p_listing: listingId } : { p_action: 'claim_removal', p_target: listingId }),
    });
    if (!claim.ok) {
      const status = claim.status === 401 ? 401 : (claim.status === 403 ? 403 : 503);
      return jsonResponse({ ok: false }, status);
    }
    const event = await claim.json();
    if (!event) return jsonResponse({ ok: true });
    const recipient = report ? '00000000-0000-4000-8000-000000000000' : event.seller_id;
    if (!UUID_REGEX.test(recipient)) return jsonResponse({ ok: false }, 400);
    // Deliver moderation alerts (reports/removals) even when chat push toggle is off.
    const query = new URLSearchParams({
      select: 'id,user_id,endpoint,p256dh,auth', user_id: 'eq.' + recipient,
      order: 'updated_at.desc', limit: '10',
    });
    const subscriptions = await fetchWithTimeout(supabaseHost + '/rest/v1/push_subscriptions?' + query, {
      headers: { apikey: serviceRoleKey, Authorization: 'Bearer ' + serviceRoleKey },
    });
    if (!subscriptions.ok) return jsonResponse({ ok: false }, 503);
    await dispatchPushToSubscriptions({
      subs: await subscriptions.json(), supabaseHost, serviceRoleKey, vapidPublicKey, vapidPrivateKey,
      vapidSubject: env.VAPID_SUBJECT || undefined,
      payloadObj: {
        kind, title: report ? 'New listing report' : 'Listing removed',
        body: report ? 'Review the report in MySpace.' : event.reason + '. See details in MySpace.',
        tag: 'moderation-' + listingId,
        sentAt: Date.now(),
      },
    });
    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse({ ok: false }, 503);
  }
}
