import {
  UUID_REGEX,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
  signQuickActionToken,
} from '../../../lib/webpush.js';

function formatSnippet(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return 'Sent you a new message';
  if (s.startsWith('IMAGE:')) {
    const rest = s.slice(6);
    const sep = rest.indexOf('|CAPTION:');
    if (sep !== -1) {
      const cap = rest.slice(sep + 9).trim();
      if (cap) return `📷 ${cap.slice(0, 100)}`;
    }
    return '📷 Sent a photo';
  }
  return s.replace(/\s+/g, ' ').slice(0, 110);
}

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
    return jsonResponse({ ok: false, skipped: true, reason: 'Push service not configured' }, 200);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const conversationId = String(body?.conversationId || '').trim();
  const messageId = String(body?.messageId || '').trim();
  const fallbackSnippet = String(body?.fallbackSnippet || '').trim();

  if (!UUID_REGEX.test(conversationId)) {
    return jsonResponse({ error: 'Valid conversationId is required' }, 400);
  }

  try {
    const userRes = await fetchWithTimeout(`${supabaseHost}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (!userRes.ok) {
      return jsonResponse({ error: 'Invalid or expired session' }, 401);
    }
    const authUser = await userRes.json().catch(() => null);
    if (!authUser?.id) {
      return jsonResponse({ error: 'Unauthorized user' }, 401);
    }

    const convRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/conversations?select=id,listing_id,buyer_id,seller_id,product_title,spam_by_buyer,spam_by_seller&id=eq.${conversationId}&limit=1`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    if (!convRes.ok) {
      return jsonResponse({ error: 'Could not verify conversation' }, 502);
    }
    const convRows = await convRes.json().catch(() => null);
    const conv = Array.isArray(convRows) ? convRows[0] : null;
    if (!conv) {
      return jsonResponse({ error: 'Conversation not found' }, 404);
    }

    const callerId = String(authUser.id).toLowerCase();
    const isSeller = String(conv.seller_id || '').toLowerCase() === callerId;
    const isBuyer = String(conv.buyer_id || '').toLowerCase() === callerId;
    if (!isSeller && !isBuyer) {
      return jsonResponse({ error: 'Forbidden' }, 403);
    }

    const recipientId = isSeller ? conv.buyer_id : conv.seller_id;
    if (!recipientId) {
      return jsonResponse({ ok: true, sent: 0 }, 200);
    }

    const recipientMarkedSpam = isSeller ? Boolean(conv.spam_by_buyer) : Boolean(conv.spam_by_seller);
    if (recipientMarkedSpam) {
      return jsonResponse({ ok: true, sent: 0, muted: true }, 200);
    }

    const [msgRes, profileRes, subsRes] = await Promise.all([
      UUID_REGEX.test(messageId)
        ? fetchWithTimeout(
            `${supabaseHost}/rest/v1/messages?select=id,sender_id,text&id=eq.${messageId}&conversation_id=eq.${conversationId}&limit=1`,
            {
              method: 'GET',
              headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
            }
          )
        : Promise.resolve(null),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/profiles?select=full_name&id=eq.${authUser.id}&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${recipientId}&order=updated_at.desc&limit=10`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
    ]);

    if (!subsRes.ok) {
      return jsonResponse({ ok: false, error: 'Could not query subscriptions' }, 502);
    }
    const subs = await subsRes.json().catch(() => []);
    if (!Array.isArray(subs) || subs.length === 0) {
      return jsonResponse({ ok: true, sent: 0 }, 200);
    }

    let messageText = fallbackSnippet;
    if (msgRes && msgRes.ok) {
      const msgRows = await msgRes.json().catch(() => null);
      const msgRow = Array.isArray(msgRows) ? msgRows[0] : null;
      if (msgRow) {
        if (String(msgRow.sender_id || '').toLowerCase() !== callerId) {
          return jsonResponse({ error: 'Forbidden message reference' }, 403);
        }
        messageText = msgRow.text || fallbackSnippet;
      }
    }

    const profRows = profileRes.ok ? await profileRes.json().catch(() => null) : null;
    const senderName =
      (Array.isArray(profRows) && profRows[0]?.full_name) ||
      authUser.user_metadata?.full_name ||
      'SRMART Student';
    const itemTitle = String(conv.product_title || 'Campus Item').trim().slice(0, 60);

    // Attach lock-screen quick reply actions ("Available", "Reserved", "Sold") when buyer messages seller
    let actionToken = null;
    const showQuickReplyActions = Boolean(isBuyer && conv.listing_id && UUID_REGEX.test(String(conv.listing_id)));
    if (showQuickReplyActions) {
      actionToken = await signQuickActionToken(
        {
          cid: conversationId,
          lid: conv.listing_id,
          sid: conv.seller_id,
          bid: conv.buyer_id,
          exp: Math.floor(Date.now() / 1000) + 24 * 3600,
        },
        vapidPrivateKey
      );
    }

    const result = await dispatchPushToSubscriptions({
      subs,
      payloadObj: {
        title: `${senderName} · ${itemTitle}`,
        body: formatSnippet(messageText),
        conversationId,
        listingId: conv.listing_id || undefined,
        url: `/?openChat=${encodeURIComponent(conversationId)}`,
        tag: `srmart-chat-${conversationId}`,
        showQuickReplyActions,
        actionToken: actionToken || undefined,
      },
      vapidPublicKey,
      vapidPrivateKey,
      vapidSubject: String(env.VAPID_SUBJECT || 'mailto:support@srmart.pages.dev').trim(),
      supabaseHost,
      serviceRoleKey,
    });

    return jsonResponse({ ok: true, ...result }, 200);
  } catch (err) {
    console.error('[PUSH] Notify error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Push dispatch failed' }, 500);
  }
}
