import {
  UUID_REGEX,
  deriveQuickActionSecret,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
  signQuickActionToken,
} from '../../../lib/webpush.js';

function formatSnippet(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return 'Sent you a new message';
  const bracketMatch = s.match(/^\[IMAGE:\s*([^\]]+)\](?:\s*([\s\S]*))?$/i);
  if (bracketMatch) {
    const cap = (bracketMatch[2] || '').trim();
    if (cap) return `📷 ${cap.replace(/\s+/g, ' ').slice(0, 100)}`;
    return '📷 Sent a photo';
  }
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
      `${supabaseHost}/rest/v1/conversations?select=id,listing_id,buyer_id,seller_id,listing:listings!listing_id(id,title,status)&id=eq.${conversationId}&limit=1`,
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

    const isMeetupEvent = !UUID_REGEX.test(messageId) && /^(?:(?:📍|✅)\s*)?Meetup\b/i.test(fallbackSnippet);
    if (!UUID_REGEX.test(messageId) && !isMeetupEvent) {
      return jsonResponse({ error: 'Valid messageId is required' }, 400);
    }

    const [msgRes, meetupRes, spamRes, profileRes, subsRes] = await Promise.all([
      UUID_REGEX.test(messageId)
        ? fetchWithTimeout(
            `${supabaseHost}/rest/v1/messages?select=id,sender_id,text,read,created_at&id=eq.${messageId}&conversation_id=eq.${conversationId}&limit=1`,
            {
              method: 'GET',
              headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
            }
          )
        : Promise.resolve(null),
      isMeetupEvent
        ? fetchWithTimeout(
            `${supabaseHost}/rest/v1/chat_meetups?select=id,item_title,agreed_price,meetup_time,pickup_point,status,updated_at,proposed_by&conversation_id=eq.${conversationId}&limit=1`,
            {
              method: 'GET',
              headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
            }
          )
        : Promise.resolve(null),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/user_spam_conversations?select=id&user_id=eq.${recipientId}&conversation_id=eq.${conversationId}&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      ),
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

    const spamRows = spamRes?.ok ? await spamRes.json().catch(() => []) : [];
    if (Array.isArray(spamRows) && spamRows.length > 0) {
      return jsonResponse({ ok: true, sent: 0, muted: true }, 200);
    }

    if (!subsRes.ok) {
      return jsonResponse({ ok: false, error: 'Could not query subscriptions' }, 502);
    }
    const subs = await subsRes.json().catch(() => []);
    if (!Array.isArray(subs) || subs.length === 0) {
      return jsonResponse({ ok: true, sent: 0 }, 200);
    }

    let messageText = '';
    if (UUID_REGEX.test(messageId)) {
      if (!msgRes || !msgRes.ok) {
        return jsonResponse({ error: 'Could not verify message' }, 502);
      }
      const msgRows = await msgRes.json().catch(() => null);
      const msgRow = Array.isArray(msgRows) ? msgRows[0] : null;
      if (!msgRow) {
        return jsonResponse({ ok: true, skipped: true, reason: 'Message unsent or not found' }, 200);
      }
      if (msgRow.read === true) {
        return jsonResponse({ ok: true, skipped: true, reason: 'Message already read' }, 200);
      }
      if (String(msgRow.sender_id || '').toLowerCase() !== callerId) {
        return jsonResponse({ error: 'Forbidden message reference' }, 403);
      }
      const msgAgeMs = msgRow.created_at ? Date.now() - new Date(msgRow.created_at).getTime() : Infinity;
      if (!Number.isFinite(msgAgeMs) || msgAgeMs > 5 * 60 * 1000) {
        return jsonResponse({ error: 'Message notification window expired' }, 400);
      }
      messageText = msgRow.text || fallbackSnippet;
    } else if (isMeetupEvent) {
      const mRows = meetupRes?.ok ? await meetupRes.json().catch(() => []) : [];
      const mRow = Array.isArray(mRows) ? mRows[0] : null;
      const ageMs = mRow?.updated_at ? Date.now() - new Date(mRow.updated_at).getTime() : Infinity;
      const isActor = mRow?.status === 'pending' ? mRow.proposed_by === authUser.id
        : mRow?.status === 'confirmed' && Boolean(mRow.proposed_by) && mRow.proposed_by !== authUser.id;
      if (!isActor || !Number.isFinite(ageMs) || ageMs > 120 * 1000) {
        return jsonResponse({ error: 'No recent meetup update found' }, 400);
      }
      const priceLabel = `₹${Number(mRow.agreed_price || 0).toLocaleString('en-IN')}`;
      messageText =
        mRow.status === 'confirmed'
          ? `✅ Meetup confirmed: ${priceLabel} • ${mRow.meetup_time} @ ${mRow.pickup_point}`
          : `📍 Meetup proposed: ${priceLabel} • ${mRow.meetup_time} @ ${mRow.pickup_point}`;
    }

    const profRows = profileRes.ok ? await profileRes.json().catch(() => null) : null;
    const senderName =
      (Array.isArray(profRows) && profRows[0]?.full_name) ||
      authUser.user_metadata?.full_name ||
      'SRMART Student';
    const listingObj = Array.isArray(conv.listing) ? conv.listing[0] : conv.listing;
    const itemTitle = String(listingObj?.title || 'Campus Item').trim().slice(0, 60);

    // Attach lock-screen quick reply actions ("Available", "Sold") when buyer messages seller on an active/sold listing
    let actionToken = null;
    const listingStatus = String(listingObj?.status || 'available').toLowerCase();
    const showQuickReplyActions = Boolean(
      isBuyer &&
      conv.listing_id &&
      UUID_REGEX.test(String(conv.listing_id)) &&
      (listingStatus === 'available' || listingStatus === 'sold')
    );
    if (showQuickReplyActions) {
      const actionSecret = await deriveQuickActionSecret(vapidPrivateKey, env);
      actionToken = await signQuickActionToken(
        {
          cid: conversationId,
          lid: conv.listing_id,
          sid: conv.seller_id,
          bid: conv.buyer_id,
          exp: Math.floor(Date.now() / 1000) + 2 * 3600,
        },
        actionSecret
      );
    }

    const result = await dispatchPushToSubscriptions({
      subs,
      payloadObj: {
        title: `${senderName} · ${itemTitle}`,
        body: formatSnippet(messageText),
        senderName,
        itemTitle,
        messageId: UUID_REGEX.test(messageId) ? messageId : undefined,
        sentAt: Date.now(),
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

    if (result.failed > 0) {
      console.warn('[PUSH] Notify partial/failed delivery:', {
        conversationId,
        sent: result.sent,
        failed: result.failed,
        errors: result.errors,
      });
    }

    return jsonResponse({ ok: result.sent > 0 || result.attempted === 0, ...result }, 200);
  } catch (err) {
    console.error('[PUSH] Notify error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Push dispatch failed' }, 500);
  }
}
