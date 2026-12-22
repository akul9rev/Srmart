import {
  UUID_REGEX,
  deriveQuickActionSecret,
  dispatchPushToSubscriptions,
  isChatPushAllowed,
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
    const [listRes, convRes, sellerRes] = await Promise.all([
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
        `${supabaseHost}/rest/v1/profiles?select=is_suspended&id=eq.${claims.sid}&limit=1`,
        { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
      ),
    ]);
    const [seller] = sellerRes.ok ? await sellerRes.json().catch(() => []) : [];
    if (!seller || seller.is_suspended) return jsonResponse({ error: 'Listing action unavailable.' }, 403);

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

    const now = new Date();

    const isPurgedOrExpiredSold =
      currentStatus === 'sold' &&
      (listing.specifications?.photos_purged === true ||
        listing.specifications?.photos_purged === 'true' ||
        (listing.auto_delete_at && Date.parse(listing.auto_delete_at) <= now.getTime()) ||
        (listing.sold_at && Date.parse(listing.sold_at) <= now.getTime() - 7 * 24 * 60 * 60 * 1000));

    if (cfg.listingStatus === 'available' && isPurgedOrExpiredSold) {
      return jsonResponse({ error: 'This listing cannot be relisted after the 7-day sold retention period.' }, 409);
    }

    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${actionToken}:${statusAction}`));
    const hex = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
    const actionId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const applied = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/apply_listing_quick_reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      body: JSON.stringify({
        p_action_id: actionId, p_listing_id: claims.lid, p_conversation_id: claims.cid,
        p_seller_id: claims.sid, p_expected_status: currentStatus, p_next_status: cfg.listingStatus,
      }),
    });
    const outcome = applied.ok ? await applied.json().catch(() => null) : null;
    if (!outcome?.ok) return jsonResponse({ error: 'This listing changed or is no longer active.' }, 409);
    if (outcome.replayed) {
      return jsonResponse({ ok: true, alreadyApplied: true, status: outcome.status, listingId: claims.lid, conversationId: claims.cid }, 200);
    }

    if (currentStatus !== cfg.listingStatus && globalThis.caches?.default && context.waitUntil) {
      const origin = new URL(request.url).origin;
      context.waitUntil(Promise.allSettled([
        ...[claims.lid, listing.slug].filter(Boolean).map(key =>
          caches.default.delete(new Request(`${origin}/api/listing/${encodeURIComponent(key.toLowerCase())}`))
        ),
        caches.default.delete(new Request(`${origin}/api/feed-pulse`)),
      ]));
    }

    // 3. Push buyer so they immediately see the seller's reply
    if (await isChatPushAllowed({
      supabaseHost, serviceRoleKey, userId: conv.buyer_id, conversationId: claims.cid,
    })) {
      const subsRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${conv.buyer_id}&chat_enabled=eq.true&order=updated_at.desc&limit=10`,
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
            senderName: 'Seller',
            itemTitle: String(listing.title || 'Campus Item').slice(0, 50),
            conversationId: claims.cid,
            listingId: claims.lid,
            sentAt: Date.now(),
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
