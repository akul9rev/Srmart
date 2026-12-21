/**
 * Shared Pure Web-Crypto Web Push & Signed Quick-Reply Token Helpers
 * Used by Cloudflare Pages Functions without external npm dependencies.
 */
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const textEncoder = new TextEncoder();

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(tid);
  }
}

export async function isChatPushAllowed({ supabaseHost, serviceRoleKey, userId, conversationId }) {
  if (!UUID_REGEX.test(userId || '') || !UUID_REGEX.test(conversationId || '')) return false;
  const query = new URLSearchParams({
    select: 'id', user_id: `eq.${userId}`, conversation_id: `eq.${conversationId}`, limit: '1',
  });
  const headers = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
  try {
    const [spamRes, mutedRes] = await Promise.all([
      fetchWithTimeout(`${supabaseHost}/rest/v1/user_spam_conversations?${query}`, { headers }),
      fetchWithTimeout(`${supabaseHost}/rest/v1/user_muted_conversations?${query}`, { headers }),
    ]);
    const rows = spamRes.ok ? await spamRes.json() : null;
    if (!(Array.isArray(rows) && rows.length === 0)) return false;
    if (!mutedRes.ok) {
      // Only allow fallback if the table genuinely has not been migrated yet.
      if (mutedRes.status === 404) return true;
      const errBody = await mutedRes.json().catch(() => null);
      if (errBody?.code === 'PGRST205' || errBody?.code === '42P01') return true;
      return false;
    }
    const mutedRows = await mutedRes.json().catch(() => null);
    if (!Array.isArray(mutedRows) || mutedRows.length > 0) return false;
    return true;
  } catch {
    return false;
  }
}

export function decodeBase64Any(input) {
  const clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodeBase64Url(bytes) {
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

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'wns.windows.com',
]);

const ALLOWED_PUSH_SUFFIXES = [
  '.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
  '.wns.windows.com',
  '.push.opera.com',
  '.push.samsungosp.com',
  '.push.yandex.ru',
];

export function isValidPushEndpoint(endpointUrl) {
  try {
    const parsed = new URL(String(endpointUrl || '').trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (!host || host.includes(':') || host.startsWith('[')) return false;
    if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) return true;
    return ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  } catch {
    return false;
  }
}

export async function deriveQuickActionSecret(vapidPrivateKey, env = null) {
  const override = String(env?.PUSH_ACTION_SECRET || '').trim();
  const base = override || String(vapidPrivateKey || '').trim();
  if (!base) return null;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`srmart-quick-action-v1:${base}`)
  );
  return new Uint8Array(digest);
}

export async function hmacSha256(keyBytes, dataBytes) {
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

export async function signVapidJwt(endpointUrl, vapidPublicKey, vapidPrivateKey, subject) {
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

export async function encryptWebPushPayload(payloadJson, subP256dh, subAuth) {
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

/**
 * Dispatches a Web Push payload to an array of push_subscriptions rows and purges dead 404/410 tokens.
 */
export async function dispatchPushToSubscriptions({
  subs,
  payloadObj,
  vapidPublicKey,
  vapidPrivateKey,
  vapidSubject = 'mailto:support@srmart.pages.dev',
  supabaseHost,
  serviceRoleKey,
}) {
  if (!Array.isArray(subs) || subs.length === 0) {
    return { sent: 0, attempted: 0 };
  }
  const payloadJson = JSON.stringify(payloadObj);
  const staleIds = [];
  let deliveredCount = 0;
  const deliveredUserIds = new Set();
  let failedCount = 0;
  const deliveryErrors = [];

  await Promise.allSettled(
    subs.map(async (sub) => {
      if (!sub?.endpoint || !sub?.p256dh || !sub?.auth) return;
      if (!isValidPushEndpoint(sub.endpoint)) {
        if (sub.id) staleIds.push(sub.id);
        failedCount += 1;
        deliveryErrors.push('invalid_endpoint');
        return;
      }
      try {
        const [jwt, encryptedBody] = await Promise.all([
          signVapidJwt(sub.endpoint, vapidPublicKey, vapidPrivateKey, vapidSubject),
          encryptWebPushPayload(payloadJson, sub.p256dh, sub.auth),
        ]);

        const pushRes = await fetchWithTimeout(
          sub.endpoint,
          {
            method: 'POST',
            redirect: 'manual',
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

        if (pushRes.type === 'opaqueredirect' || (pushRes.status >= 300 && pushRes.status < 400)) {
          failedCount += 1;
          deliveryErrors.push(`redirect_blocked_${pushRes.status || 'opaque'}`);
          console.warn('[PUSH] Blocked unexpected redirect from push endpoint');
        } else if (pushRes.status >= 200 && pushRes.status < 300) {
          deliveredCount += 1;
          if (sub.user_id) deliveredUserIds.add(sub.user_id);
        } else if (pushRes.status === 404 || pushRes.status === 410) {
          staleIds.push(sub.id);
          failedCount += 1;
          deliveryErrors.push(`stale_${pushRes.status}`);
        } else {
          failedCount += 1;
          const errText = await pushRes.text().catch(() => '');
          const reason = `http_${pushRes.status}${errText ? `:${errText.slice(0, 80)}` : ''}`;
          deliveryErrors.push(reason);
          console.warn('[PUSH] Delivery error:', reason);
        }
      } catch (err) {
        failedCount += 1;
        const msg = String(err?.message || 'network_error').slice(0, 80);
        deliveryErrors.push(msg);
        console.warn('[PUSH] Delivery exception:', msg);
      }
    })
  );

  if (staleIds.length > 0 && supabaseHost && serviceRoleKey) {
    const idList = staleIds.filter((id) => UUID_REGEX.test(String(id))).join(',');
    if (idList) {
      await fetchWithTimeout(
        `${supabaseHost}/rest/v1/push_subscriptions?id=in.(${idList})`,
        {
          method: 'DELETE',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        },
        5000
      ).catch((err) => {
        console.warn('[PUSH] Stale subscription cleanup failed:', err?.message || err);
      });
    }
  }

  return {
    sent: deliveredCount,
    deliveredUserIds: [...deliveredUserIds],
    attempted: subs.length,
    failed: failedCount,
    staleRemoved: staleIds.length,
    ...(deliveryErrors.length > 0 ? { errors: deliveryErrors.slice(0, 5) } : {}),
  };
}

/**
 * Signs & verifies short-lived HMAC tokens for lock-screen quick-reply push notification buttons.
 */
export async function signQuickActionToken(payloadObj, secretKeyOrBytes) {
  const keyBytes =
    secretKeyOrBytes instanceof Uint8Array
      ? secretKeyOrBytes
      : textEncoder.encode(String(secretKeyOrBytes || ''));
  const dataB64 = encodeBase64Url(textEncoder.encode(JSON.stringify(payloadObj)));
  const sig = await hmacSha256(keyBytes, textEncoder.encode(dataB64));
  return `${dataB64}.${encodeBase64Url(sig)}`;
}

export async function verifyQuickActionToken(tokenStr, secretKeyOrBytes) {
  const parts = String(tokenStr || '').split('.');
  if (parts.length !== 2) return null;
  const [dataB64, sigB64] = parts;
  if (!dataB64 || !sigB64) return null;

  const keyBytes =
    secretKeyOrBytes instanceof Uint8Array
      ? secretKeyOrBytes
      : textEncoder.encode(String(secretKeyOrBytes || ''));
  const expectedSig = encodeBase64Url(
    await hmacSha256(keyBytes, textEncoder.encode(dataB64))
  );
  if (expectedSig.length !== sigB64.length) return null;

  let diff = 0;
  for (let i = 0; i < expectedSig.length; i += 1) {
    diff |= expectedSig.charCodeAt(i) ^ sigB64.charCodeAt(i);
  }
  if (diff !== 0) return null;

  try {
    const parsed = JSON.parse(new TextDecoder().decode(decodeBase64Any(dataB64)));
    if (!parsed || !parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getSupabaseConfig(env) {
  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey =
    env.VITE_SUPABASE_ANON_KEY ||
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { supabaseHost, anonKey, serviceRoleKey };
}
