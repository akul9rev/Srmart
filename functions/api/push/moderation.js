import { serviceRoleHeaders } from '../../../lib/supabaseHeaders.js';
import { UUID_REGEX, dispatchPushToSubscriptions, fetchWithTimeout, getSupabaseConfig, jsonResponse } from '../../../lib/webpush.js';

async function resetAlertFlag({ supabaseHost, serviceRoleKey, kind, listingId }) {
  try {
    await fetchWithTimeout(supabaseHost + '/rest/v1/rpc/reset_moderation_alert', {
      method: 'POST',
      headers: serviceRoleHeaders(serviceRoleKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ p_kind: kind, p_listing: listingId }),
    });
  } catch {
    // Non-blocking retry flag cleanup
  }
}

export async function onRequestPost({ request, env }) {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return jsonResponse({ ok: false, error: 'Authentication required' }, 401);
  }
  const { kind, listingId } = await request.json().catch(() => null) || {};
  if (!UUID_REGEX.test(listingId) || !['report', 'removal'].includes(kind)) {
    return jsonResponse({ ok: false, error: 'Invalid request' }, 400);
  }
  const { supabaseHost, anonKey, serviceRoleKey } = getSupabaseConfig(env);
  const vapidPublicKey = env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY;
  const vapidPrivateKey = env.VAPID_PRIVATE_KEY;
  if (!vapidPublicKey || !vapidPrivateKey || !serviceRoleKey || !anonKey) return jsonResponse({ ok: false }, 503);

  let effectiveKind = kind;
  let claimedEvent = null;
  try {
    const report = kind === 'report';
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
    claimedEvent = await claim.json();

    // If a 10th report auto-removed the listing, notify the seller instead of alerting Soap.
    // Verify the caller actually reported this listing before calling the service_role RPC.
    if (report && !claimedEvent) {
      const reportCheck = await fetchWithTimeout(
        supabaseHost + '/rest/v1/reports?listing_id=eq.' + encodeURIComponent(listingId) + '&select=id&limit=1',
        { headers: { apikey: anonKey, Authorization: authorization } }
      );
      const reportRows = reportCheck.ok ? await reportCheck.json().catch(() => []) : [];
      if (Array.isArray(reportRows) && reportRows.length > 0) {
        const autoClaim = await fetchWithTimeout(supabaseHost + '/rest/v1/rpc/claim_auto_removal_alert', {
          method: 'POST',
          headers: serviceRoleHeaders(serviceRoleKey, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ p_listing: listingId }),
        });
        if (autoClaim.ok) {
          const autoEvent = await autoClaim.json().catch(() => null);
          if (autoEvent?.seller_id) {
            effectiveKind = 'removal';
            claimedEvent = autoEvent;
          }
        }
      }
    }

    if (!claimedEvent) return jsonResponse({ ok: true });

    const isReportAlert = effectiveKind === 'report';
    const recipient = isReportAlert ? '00000000-0000-4000-8000-000000000000' : claimedEvent.seller_id;
    if (!UUID_REGEX.test(recipient)) {
      await resetAlertFlag({ supabaseHost, serviceRoleKey, kind: effectiveKind, listingId });
      return jsonResponse({ ok: false }, 400);
    }

    // Deliver moderation alerts (reports/removals) even when chat push toggle is off.
    const query = new URLSearchParams({
      select: 'id,user_id,endpoint,p256dh,auth', user_id: 'eq.' + recipient,
      order: 'updated_at.desc', limit: '10',
    });
    const subscriptions = await fetchWithTimeout(supabaseHost + '/rest/v1/push_subscriptions?' + query, {
      headers: serviceRoleHeaders(serviceRoleKey),
    });
    if (!subscriptions.ok) {
      await resetAlertFlag({ supabaseHost, serviceRoleKey, kind: effectiveKind, listingId });
      return jsonResponse({ ok: false }, 503);
    }

    const subs = await subscriptions.json().catch(() => []);
    if (!Array.isArray(subs) || subs.length === 0) {
      return jsonResponse({ ok: true, sent: 0 });
    }

    const result = await dispatchPushToSubscriptions({
      subs, supabaseHost, serviceRoleKey, vapidPublicKey, vapidPrivateKey,
      vapidSubject: env.VAPID_SUBJECT || undefined,
      payloadObj: {
        kind: effectiveKind,
        title: isReportAlert ? 'New listing report' : 'Listing removed',
        body: isReportAlert ? 'Review the report in MySpace.' : claimedEvent.reason + '. See details in MySpace.',
        tag: 'moderation-' + listingId,
        sentAt: Date.now(),
      },
    });

    if (result?.attempted > 0 && result?.sent === 0) {
      await resetAlertFlag({ supabaseHost, serviceRoleKey, kind: effectiveKind, listingId });
      return jsonResponse({ ok: false }, 503);
    }

    return jsonResponse({ ok: true, sent: result?.sent || 0 });
  } catch {
    if (claimedEvent) {
      await resetAlertFlag({ supabaseHost, serviceRoleKey, kind: effectiveKind, listingId });
    }
    return jsonResponse({ ok: false }, 503);
  }
}
