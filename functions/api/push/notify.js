/**
 * Cloudflare Pages Function: Real-Time Encrypted Web Push Alert for Buyer/Seller Chat
 * POST /api/push/notify
 * Requires: Authorization: Bearer <supabase_access_token>
 * Body: { conversationId: string, messageId?: string, fallbackSnippet?: string }
 *
 * Implements RFC 8292 (VAPID ES256) and RFC 8291 (aes128gcm) purely via Web Crypto API.
 */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const textEncoder = new TextEncoder();

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(tid);
  }
}

function decodeBase64Any(input) {
  const clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    merged.set(arr, offset);
    offset += arr.length;
  }
  return merged;
}

async function hmacSha256(keyBytes, dataBytes) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, dataBytes);
  return new Uint8Array(sig);
}

async function signVapidJwt(endpointUrl, vapidPublicKey, vapidPrivateKey, subject) {
  const pubBytes = decodeBase64Any(vapidPublicKey);
  const privBytes = decodeBase64Any(vapidPrivateKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04 || privBytes.length !== 32) {
    throw new Error('Invalid VAPID P-256 key format');
  }

  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: encodeBase64Url(pubBytes.slice(1, 33)),
    y: encodeBase64Url(pubBytes.slice(33, 65)),
    d: encodeBase64Url(privBytes),
    ext: true,
  };

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const origin = new URL(endpointUrl).origin;
  const headerB64 = encodeBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = encodeBase64Url(
    textEncoder.encode(
      JSON.stringify({
        aud: origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: subject,
      })
    )
  );

  const signingInput = textEncoder.encode(`${headerB64}.${payloadB64}`);
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signingKey, signingInput)
  );

  return `${headerB64}.${payloadB64}.${encodeBase64Url(rawSig)}`;
}

async function encryptWebPushPayload(payloadJson, subP256dh, subAuth) {
  const uaPublicBytes = decodeBase64Any(subP256dh);
  const authSecretBytes = decodeBase64Any(subAuth);

  if (uaPublicBytes.length !== 65 || uaPublicBytes[0] !== 0x04 || authSecretBytes.length !== 16) {
    throw new Error('Invalid subscription encryption keys');
  }

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPublicKey }, ephemeral.privateKey, 256)
  );

  const prkKey = await hmacSha256(authSecretBytes, ecdhSecret);
  const keyInfo = concatBytes(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes,
    new Uint8Array([0x01])
  );
  const ikm = await hmacSha256(prkKey, keyInfo);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);

  const cekFull = await hmacSha256(
    prk,
    concatBytes(textEncoder.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([0x01]))
  );
  const nonceFull = await hmacSha256(
    prk,
    concatBytes(textEncoder.encode('Content-Encoding: nonce\0'), new Uint8Array([0x01]))
  );

  const cekBytes = cekFull.slice(0, 16);
  const nonceBytes = nonceFull.slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cekBytes, { name: 'AES-GCM' }, false, ['encrypt']);
  const paddedPlaintext = concatBytes(textEncoder.encode(payloadJson), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonceBytes }, aesKey, paddedPlaintext)
  );

  // Record header: salt(16) || rs=4096(4) || idlen=65(1) || as_public(65)
  const recordHeader = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  recordHeader.set(salt, 0);
  recordHeader[16] = 0x00;
  recordHeader[17] = 0x00;
  recordHeader[18] = 0x10;
  recordHeader[19] = 0x00;
  recordHeader[20] = asPublicBytes.length;
  recordHeader.set(asPublicBytes, 21);

  return concatBytes(recordHeader, ciphertext);
}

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
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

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

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey =
    env.VITE_SUPABASE_ANON_KEY ||
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  try {
    // 1. Verify caller identity strictly via Supabase Auth
    const userRes = await fetchWithTimeout(`${supabaseHost}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userRes.ok) {
      return jsonResponse({ error: 'Invalid or expired session' }, 401);
    }
    const authUser = await userRes.json().catch(() => null);
    if (!authUser?.id) {
      return jsonResponse({ error: 'Unauthorized user' }, 401);
    }

    // 2. Fetch conversation & confirm caller is genuinely a participant
    const convRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/conversations?select=id,buyer_id,seller_id,product_title,spam_by_buyer,spam_by_seller&id=eq.${conversationId}&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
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

    // Respect receiver spam-mute state
    const recipientMarkedSpam = isSeller ? Boolean(conv.spam_by_buyer) : Boolean(conv.spam_by_seller);
    if (recipientMarkedSpam) {
      return jsonResponse({ ok: true, sent: 0, muted: true }, 200);
    }

    // 3. Look up verified message snippet & sender name concurrently
    const [msgRes, profileRes, subsRes] = await Promise.all([
      UUID_REGEX.test(messageId)
        ? fetchWithTimeout(
            `${supabaseHost}/rest/v1/messages?select=id,sender_id,text&id=eq.${messageId}&conversation_id=eq.${conversationId}&limit=1`,
            {
              method: 'GET',
              headers: {
                apikey: serviceRoleKey,
                Authorization: `Bearer ${serviceRoleKey}`,
              },
            }
          )
        : Promise.resolve(null),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/profiles?select=full_name&id=eq.${authUser.id}&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }
      ),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth&user_id=eq.${recipientId}&order=updated_at.desc&limit=10`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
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

    const payloadJson = JSON.stringify({
      title: `${senderName} · ${itemTitle}`,
      body: formatSnippet(messageText),
      conversationId,
      url: `/?openChat=${encodeURIComponent(conversationId)}`,
      tag: `srmart-chat-${conversationId}`,
    });

    const vapidSubject = String(env.VAPID_SUBJECT || 'mailto:support@srmart.pages.dev').trim();
    const staleIds = [];
    let deliveredCount = 0;

    await Promise.allSettled(
      subs.map(async (sub) => {
        if (!sub?.endpoint || !sub?.p256dh || !sub?.auth) return;
        try {
          const [jwt, encryptedBody] = await Promise.all([
            signVapidJwt(sub.endpoint, vapidPublicKey, vapidPrivateKey, vapidSubject),
            encryptWebPushPayload(payloadJson, sub.p256dh, sub.auth),
          ]);

          const pushRes = await fetchWithTimeout(
            sub.endpoint,
            {
              method: 'POST',
              headers: {
                Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                TTL: '86400',
                Urgency: 'high',
              },
              body: encryptedBody,
            },
            7000
          );

          if (pushRes.status >= 200 && pushRes.status < 300) {
            deliveredCount += 1;
          } else if (pushRes.status === 404 || pushRes.status === 410) {
            staleIds.push(sub.id);
          }
        } catch {
          // Best-effort per-device delivery
        }
      })
    );

    if (staleIds.length > 0) {
      const idList = staleIds.filter((id) => UUID_REGEX.test(String(id))).join(',');
      if (idList) {
        fetchWithTimeout(
          `${supabaseHost}/rest/v1/push_subscriptions?id=in.(${idList})`,
          {
            method: 'DELETE',
            headers: {
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
          },
          5000
        ).catch(() => {});
      }
    }

    return jsonResponse({ ok: true, sent: deliveredCount, attempted: subs.length }, 200);
  } catch (err) {
    console.error('[PUSH] Notify error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Push dispatch failed' }, 500);
  }
}
