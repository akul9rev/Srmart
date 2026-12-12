import {
  UUID_REGEX,
  deriveQuickActionSecret,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
  verifyQuickActionToken,
} from '../../../lib/webpush.js';

const ACTION_CONFIG = {
  available: {
    listingStatus: 'available',
    replyText: 'Yes, this listing is still available!',
    pushTitle: 'Listing Available',
  },
  sold: {
    listingStatus: 'sold',
    replyText: 'Sorry, this item has just been marked Sold.',
    pushTitle: 'Item Sold',
  },
};

export async function onRequestPost(context) {
  const { request, env } = context;
  const vapidPublicKey = String(env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const vapidPrivateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  const { supabaseHost, serviceRoleKey } = getSupabaseConfig(env);

  if (!vapidPublicKey || !vapidPrivateKey || !serviceRoleKey) {
    return jsonResponse({ error: 'Quick reply service unavailable' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const actionToken = String(body?.actionToken || '').trim();
  const actionType = String(body?.statusAction || '').trim().toLowerCase();
  const cfg = ACTION_CONFIG[actionType];
  if (!actionToken || !cfg) {
    return jsonResponse({ error: 'Valid actionToken and statusAction required' }, 400);
  }

  const actionSecret = await deriveQuickActionSecret(vapidPrivateKey, env);
  const claims = await verifyQuickActionToken(actionToken, actionSecret);
  if (!claims || !UUID_REGEX.test(String(claims.cid)) || !UUID_REGEX.test(String(claims.lid)) || !UUID_REGEX.test(String(claims.sid))) {
    return jsonResponse({ error: 'Invalid or expired quick action token' }, 401);
  }

  try {
    // 1. Fetch current listing, conversation, and recent messages to guard against deleted items & replays
    const [listRes, convRes, recentMsgRes] = await Promise.all([
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?select=id,seller_id,slug,title,status,sold_at,auto_delete_at,specifications&id=eq.${claims.lid}&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/conversations?select=id,listing_id,seller_id,buyer_id&id=eq.${claims.cid}&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/messages?select=id,sender_id,text,created_at&conversation_id=eq.${claims.cid}&order=created_at.desc&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
    ]);

    const listRows = listRes.ok ? await listRes.json().catch(() => null) : null;
    const listing = Array.isArray(listRows) ? listRows[0] : null;
    if (!listing || String(listing.seller_id).toLowerCase() !== String(claims.sid).toLowerCase()) {
      return jsonResponse({ error: 'Listing not found or unauthorized' }, 404);
    }

    const currentStatus = String(listing.status || '').toLowerCase();
    if (currentStatus !== 'available' && currentStatus !== 'sold') {
      return jsonResponse({ error: 'This listing is no longer active.' }, 409);
    }

    const convRows = convRes.ok ? await convRes.json().catch(() => null) : null;
    const conv = Array.isArray(convRows) ? convRows[0] : null;
    if (
      !conv ||
      String(conv.seller_id || '').toLowerCase() !== String(claims.sid).toLowerCase() ||
      (conv.listing_id && String(conv.listing_id).toLowerCase() !== String(claims.lid).toLowerCase())
    ) {
      return jsonResponse({ error: 'Conversation is no longer valid' }, 404);
    }

    const recentMsgs = recentMsgRes.ok ? await recentMsgRes.json().catch(() => []) : [];
    const latestMsg = Array.isArray(recentMsgs) ? recentMsgs[0] : null;
    const latestAgeMs = latestMsg?.created_at ? Date.now() - new Date(latestMsg.created_at).getTime() : Infinity;
    if (
      currentStatus === cfg.listingStatus &&
      latestMsg &&
      String(latestMsg.sender_id || '').toLowerCase() === String(claims.sid).toLowerCase() &&
      latestMsg.text === cfg.replyText &&
      Number.isFinite(latestAgeMs) &&
      latestAgeMs < 120 * 1000
    ) {
      return jsonResponse(
        { ok: true, alreadyApplied: true, status: cfg.listingStatus, listingId: claims.lid, conversationId: claims.cid },
        200
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();

    const isPurgedOrExpiredSold =
      currentStatus === 'sold' &&
      (listing.specifications?.photos_purged === true ||
        listing.specifications?.photos_purged === 'true' ||
        (listing.auto_delete_at && Date.parse(listing.auto_delete_at) <= now.getTime()) ||
        (listing.sold_at && Date.parse(listing.sold_at) <= now.getTime() - 7 * 24 * 60 * 60 * 1000));

    if (cfg.listingStatus === 'available' && isPurgedOrExpiredSold) {
      return jsonResponse({ error: 'This listing cannot be relisted after the 7-day sold retention period.' }, 409);
    }

    // 2. Apply listing status change first (only when status actually changes) so message never outruns failed relist
    if (currentStatus !== cfg.listingStatus) {
      const listingUpdate = {
        status: cfg.listingStatus,
        updated_at: nowIso,
        ...(cfg.listingStatus === 'sold'
          ? {
              sold_at: nowIso,
              auto_delete_at: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(),
            }
          : {
              sold_at: null,
              auto_delete_at: null,
            }),
      };
      const updRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/listings?id=eq.${claims.lid}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify(listingUpdate),
      });
      if (!updRes.ok) {
        return jsonResponse({ error: 'Could not apply listing status update' }, 409);
      }
      // Best-effort Cloudflare edge cache eviction so Feed / Product pages reflect the status change quickly
      try {
        const origin = new URL(request.url).origin;
        const evictTasks = [
          caches.default.delete(new Request(`${origin}/api/feed-pulse`, { method: 'GET' })),
          caches.default.delete(new Request(`${origin}/api/listing/${encodeURIComponent(claims.lid)}`, { method: 'GET' })),
        ];
        if (listing.slug) {
          evictTasks.push(
            caches.default.delete(new Request(`${origin}/api/listing/${encodeURIComponent(listing.slug)}`, { method: 'GET' }))
          );
        }
        if (typeof context.waitUntil === 'function') {
          context.waitUntil(Promise.all(evictTasks).catch(() => {}));
        }
      } catch {}
    }

    // 3. Insert instant seller confirmation message after status update succeeds
    const msgRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        conversation_id: claims.cid,
        sender_id: claims.sid,
        text: cfg.replyText,
        read: false,
      }),
    });

    if (!msgRes.ok) {
      return jsonResponse({ error: 'Could not send quick reply message' }, 502);
    }

    // Update conversation last_message metadata cleanly
    await fetchWithTimeout(`${supabaseHost}/rest/v1/conversations?id=eq.${claims.cid}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({
        last_message: cfg.replyText,
        last_message_at: nowIso,
      }),
    }).catch(() => {});

    // 3. Push buyer so they immediately see the seller's reply
    if (claims.bid && UUID_REGEX.test(String(claims.bid))) {
      const subsRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${claims.bid}&order=updated_at.desc&limit=10`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      );
      const subs = subsRes.ok ? await subsRes.json().catch(() => []) : [];
      if (Array.isArray(subs) && subs.length > 0) {
        await dispatchPushToSubscriptions({
          subs,
          payloadObj: {
            title: `${cfg.pushTitle} · ${String(listing.title || 'Campus Item').slice(0, 50)}`,
            body: cfg.replyText,
            conversationId: claims.cid,
            url: `/?openChat=${encodeURIComponent(claims.cid)}`,
            tag: `srmart-chat-${claims.cid}`,
          },
          vapidPublicKey,
          vapidPrivateKey,
          vapidSubject: String(env.VAPID_SUBJECT || 'mailto:support@srmart.pages.dev').trim(),
          supabaseHost,
          serviceRoleKey,
        });
      }
    }

    return jsonResponse(
      { ok: true, status: cfg.listingStatus, listingId: claims.lid, conversationId: claims.cid },
      200
    );
  } catch (err) {
    console.error('[PUSH] Quick reply error:', err?.message || err);
    return jsonResponse({ error: 'Quick reply failed' }, 500);
  }
}
