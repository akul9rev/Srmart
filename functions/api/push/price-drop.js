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
    console.warn('[PUSH] Price drop dispatch configuration is incomplete');
    return jsonResponse({ ok: false, error: 'Price alert delivery is temporarily unavailable' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const listingId = String(body?.listingId || '').trim();
  const after = String(body?.after || '');
  if (after && !UUID_REGEX.test(after)) return jsonResponse({ error: 'Invalid alert cursor' }, 400);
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

    const currentPrice = Math.round(Number(listing.price) * 100) / 100;

    const USER_BATCH_SIZE = 25;
    const alertParams = new URLSearchParams({
      select: 'id,user_id', listing_id: `eq.${listingId}`, target_price: `gte.${currentPrice}`,
      user_id: `neq.${authUser.id}`, order: 'id.asc', limit: String(USER_BATCH_SIZE + 1),
      or: `(last_notified_price.is.null,last_notified_price.gt.${currentPrice})`,
    });
    if (after) alertParams.set('id', `gt.${after}`);
    const headers = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
    const alertsRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/saved_price_alerts?${alertParams}`, { headers });
    if (!alertsRes.ok) return jsonResponse({ error: 'Could not load price alerts' }, 503);
    const alertRows = await alertsRes.json();
    const matchingAlerts = alertRows.slice(0, USER_BATCH_SIZE);
    if (!matchingAlerts.length) return jsonResponse({ ok: true, notified: 0, hasMore: false }, 200);

    const batchUserIds = [...new Set(matchingAlerts.map(alert => alert.user_id))];
    const subsBatch = [];
    let afterSubscription = null;
    do {
      const params = new URLSearchParams({
        select: 'id,user_id,endpoint,p256dh,auth', user_id: `in.(${batchUserIds.join(',')})`,
        order: 'id.asc', limit: '50',
      });
      if (afterSubscription) params.set('id', `gt.${afterSubscription}`);
      const response = await fetchWithTimeout(`${supabaseHost}/rest/v1/push_subscriptions?${params}`, { headers });
      if (!response.ok) return jsonResponse({ error: 'Could not load push subscriptions' }, 503);
      const page = await response.json();
      subsBatch.push(...page);
      afterSubscription = page.length === 50 ? page.at(-1).id : null;
    } while (afterSubscription);

    const itemSlug = listing.slug || listing.id;
    const itemTitle = String(listing.title || 'Saved item').slice(0, 60);

    let sent = 0;
    let deliveredUserIds = [];
    let retryableFailures = false;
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
      deliveredUserIds = dispatchRes.deliveredUserIds || [];
      retryableFailures = Number(dispatchRes.failed || 0) > Number(dispatchRes.staleRemoved || 0);
      if (retryableFailures) {
        console.warn('[PUSH] Some price alerts could not be delivered', {
          listingId, attempted: subsBatch.length, sent, failed: dispatchRes.failed,
        });
      }
    }

    const delivered = new Set(deliveredUserIds);
    const alertIds = matchingAlerts.filter(alert => delivered.has(alert.user_id)).map(alert => alert.id);
    if (alertIds.length) {
      const patchRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/saved_price_alerts?id=in.(${alertIds.join(',')})&or=(last_notified_price.is.null,last_notified_price.gt.${currentPrice})`,
        { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ last_notified_price: currentPrice }) }
      );
      if (!patchRes.ok) return jsonResponse({ error: 'Could not record price alert delivery' }, 503);
    }

    return jsonResponse(
      { ok: true, matched: matchingAlerts.length, sent, retryableFailures, totalDevices: subsBatch.length, nextCursor: matchingAlerts.at(-1).id, hasMore: alertRows.length > USER_BATCH_SIZE },
      200
    );
  } catch (err) {
    console.error('[PUSH] Price drop error:', err?.message || err);
    return jsonResponse({ error: 'Price drop dispatch failed' }, 500);
  }
}
