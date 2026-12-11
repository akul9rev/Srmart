import {
  UUID_REGEX,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
  verifyQuickActionToken,
} from '../../../lib/webpush.js';

const ACTION_CONFIG = {
  available: {
    listingStatus: 'available',
    reserved: false,
    replyText: 'Yes, this listing is still available!',
    pushTitle: 'Listing Available',
  },
  reserved: {
    listingStatus: 'available',
    reserved: true,
    replyText: 'Marked as Reserved for now — let’s coordinate pickup!',
    pushTitle: 'Listing Reserved',
  },
  sold: {
    listingStatus: 'sold',
    reserved: false,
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

  const claims = await verifyQuickActionToken(actionToken, vapidPrivateKey);
  if (!claims || !UUID_REGEX.test(String(claims.cid)) || !UUID_REGEX.test(String(claims.lid)) || !UUID_REGEX.test(String(claims.sid))) {
    return jsonResponse({ error: 'Invalid or expired quick action token' }, 401);
  }

  try {
    // 1. Fetch current listing & verify seller ownership matches token
    const listRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?select=id,seller_id,title,status,specifications&id=eq.${claims.lid}&limit=1`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const listRows = listRes.ok ? await listRes.json().catch(() => null) : null;
    const listing = Array.isArray(listRows) ? listRows[0] : null;
    if (!listing || String(listing.seller_id).toLowerCase() !== String(claims.sid).toLowerCase()) {
      return jsonResponse({ error: 'Listing not found or unauthorized' }, 404);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const nextSpecs = {
      ...(listing.specifications && typeof listing.specifications === 'object' ? listing.specifications : {}),
      reserved: cfg.reserved,
    };

    const listingUpdate = {
      status: cfg.listingStatus,
      specifications: nextSpecs,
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

    // 2. Update listing + insert instant seller confirmation message concurrently
    const [updRes, msgRes] = await Promise.all([
      fetchWithTimeout(`${supabaseHost}/rest/v1/listings?id=eq.${claims.lid}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify(listingUpdate),
      }),
      fetchWithTimeout(`${supabaseHost}/rest/v1/messages`, {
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
          is_read: false,
        }),
      }),
    ]);

    if (!updRes.ok || !msgRes.ok) {
      return jsonResponse({ error: 'Could not apply status update' }, 502);
    }

    // Update conversation last_message metadata cleanly
    fetchWithTimeout(`${supabaseHost}/rest/v1/conversations?id=eq.${claims.cid}`, {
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
      { ok: true, status: cfg.listingStatus, reserved: cfg.reserved, listingId: claims.lid, conversationId: claims.cid },
      200
    );
  } catch (err) {
    console.error('[PUSH] Quick reply error:', err?.message || err);
    return jsonResponse({ error: 'Quick reply failed' }, 500);
  }
}
