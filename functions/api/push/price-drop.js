import {
  UUID_REGEX,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
} from '../../../lib/webpush.js';

export async function onRequestPost(context) {
  const { request, env } = context;

  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return jsonResponse({ error: 'Authentication required' }, 401);
  }

  const vapidPublicKey = String(env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const vapidPrivateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  const { supabaseHost, anonKey, serviceRoleKey } = getSupabaseConfig(env);

  if (!vapidPublicKey || !vapidPrivateKey || !serviceRoleKey) {
    return jsonResponse({ ok: false, skipped: true }, 200);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const listingId = String(body?.listingId || '').trim();
  const offset = Math.max(0, Math.floor(Number(body?.offset) || 0));
  if (!UUID_REGEX.test(listingId)) {
    return jsonResponse({ error: 'Valid listingId required' }, 400);
  }

  try {
    const userRes = await fetchWithTimeout(`${supabaseHost}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (!userRes.ok) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const authUser = await userRes.json().catch(() => null);
    if (!authUser?.id) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    const listRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?select=id,seller_id,title,price,slug,status&id=eq.${listingId}&limit=1`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const listRows = listRes.ok ? await listRes.json().catch(() => null) : null;
    const listing = Array.isArray(listRows) ? listRows[0] : null;
    if (!listing || String(listing.seller_id).toLowerCase() !== String(authUser.id).toLowerCase()) {
      return jsonResponse({ error: 'Forbidden' }, 403);
    }

    if (listing.status !== 'available' || !Number.isFinite(Number(listing.price))) {
      return jsonResponse({ ok: true, notified: 0, hasMore: false }, 200);
    }

    const currentPrice = Math.round(Number(listing.price));

    const alertsRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/saved_price_alerts?select=id,user_id,target_price,last_notified_price&listing_id=eq.${listingId}&target_price=gte.${currentPrice}&order=id.asc&limit=400`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const alertRows = alertsRes.ok ? await alertsRes.json().catch(() => []) : [];
    const matchingAlerts = (Array.isArray(alertRows) ? alertRows : []).filter(
      (a) =>
        String(a.user_id).toLowerCase() !== String(authUser.id).toLowerCase() &&
        (a.last_notified_price === null || a.last_notified_price === undefined || Number(a.last_notified_price) > currentPrice)
    );

    if (matchingAlerts.length === 0) {
      return jsonResponse({ ok: true, notified: 0, hasMore: false }, 200);
    }

    const targetUserIds = Array.from(new Set(matchingAlerts.map((a) => a.user_id).filter(Boolean)));
    const USER_BATCH_SIZE = 25;
    const batchUserIds = targetUserIds.slice(0, USER_BATCH_SIZE);
    let hasMore = targetUserIds.length > USER_BATCH_SIZE;
    const subsRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/push_subscriptions?select=id,user_id,endpoint,p256dh,auth&user_id=in.(${batchUserIds.map((id) => encodeURIComponent(id)).join(',')})&order=id.asc&limit=250`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const allSubs = subsRes.ok ? await subsRes.json().catch(() => []) : [];
    const subsBatch = Array.isArray(allSubs) ? allSubs : [];
    const nextOffset = offset + 1;

    const itemSlug = listing.slug || listing.id;
    const itemTitle = String(listing.title || 'Saved item').slice(0, 60);

    let sent = 0;
    if (subsBatch.length > 0) {
      const dispatchRes = await dispatchPushToSubscriptions({
        subs: subsBatch,
        payloadObj: {
          title: `Price Drop Alert · ₹${currentPrice.toLocaleString('en-IN')}`,
          body: `${itemTitle} just dropped in price to ₹${currentPrice.toLocaleString('en-IN')}! Tap to grab it on SRMART.`,
          url: `/product/${encodeURIComponent(itemSlug)}`,
          tag: `srmart-price-${listingId}`,
          sentAt: Date.now(),
        },
        vapidPublicKey,
        vapidPrivateKey,
        vapidSubject: String(env.VAPID_SUBJECT || 'mailto:support@srmart.pages.dev').trim(),
        supabaseHost,
        serviceRoleKey,
      });
      sent = dispatchRes.sent;
    }

    // Mark all users in this batch (including users with 0 subscriptions) so subsequent calls advance cleanly without skipping
    if (batchUserIds.length > 0) {
      const batchUserSet = new Set(batchUserIds.map((id) => String(id).toLowerCase()));
      const alertIds = matchingAlerts
        .filter((a) => batchUserSet.has(String(a.user_id || '').toLowerCase()))
        .map((a) => a.id)
        .filter((id) => UUID_REGEX.test(String(id)));
      if (alertIds.length > 0) {
        const patchRes = await fetchWithTimeout(
          `${supabaseHost}/rest/v1/saved_price_alerts?id=in.(${alertIds.join(',')})`,
          {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({ last_notified_price: currentPrice }),
          }
        ).catch(() => null);
        if (!patchRes?.ok) {
          hasMore = false;
        }
      }
    }

    return jsonResponse(
      { ok: true, matched: matchingAlerts.length, sent, totalDevices: subsBatch.length, nextOffset, hasMore },
      200
    );
  } catch (err) {
    console.error('[PUSH] Price drop error:', err?.message || err);
    return jsonResponse({ error: 'Price drop dispatch failed' }, 500);
  }
}
