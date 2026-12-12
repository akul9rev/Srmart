/**
 * Cloudflare Pages Function: Verify Razorpay Payment & Activate Listing Boost
 * POST /api/razorpay/verify-payment
 * Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature, listingId, planId }
 */
const BOOST_PLANS = {
  urgent: { id: 'urgent', durationHours: 24 * 7, amountPaise: 900 },
  spotlight: { id: 'spotlight', durationHours: 24 * 3, amountPaise: 1900 },
  spotlight_ext: { id: 'spotlight_ext', durationHours: 24 * 5, amountPaise: 2900 },
  quick: { id: 'quick', durationHours: 48, amountPaise: 1900 },
};

const RAZORPAY_ID_REGEX = /^[A-Za-z0-9_]{6,64}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveCorsOrigin(request) {
  const reqOrigin = request.headers.get('Origin') || '';
  if (!reqOrigin) return new URL(request.url).origin;
  try {
    const parsed = new URL(reqOrigin);
    const reqUrl = new URL(request.url);
    const host = parsed.hostname.toLowerCase();
    const isLocalReq = reqUrl.hostname === 'localhost' || reqUrl.hostname === '127.0.0.1';
    if (
      parsed.origin === reqUrl.origin ||
      host === 'srmart.pages.dev' ||
      host === 'www.srmart.pages.dev' ||
      host.endsWith('.srmart.pages.dev') ||
      host === 'parsewave.ai' ||
      host.endsWith('.parsewave.ai') ||
      (isLocalReq && (host === 'localhost' || host === '127.0.0.1'))
    ) {
      return parsed.origin;
    }
  } catch {}
  return new URL(request.url).origin;
}

function jsonResponse(body, status = 200, request = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': request ? resolveCorsOrigin(request) : 'https://srmart.pages.dev',
      'Vary': 'Origin',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function computeHmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function onRequest(context) {
  const { request, env } = context;
  const respond = (body, status = 200) => jsonResponse(body, status, request);

  const evictListingEdgeCache = async (id, slug) => {
    try {
      const origin = new URL(request.url).origin;
      const cache = caches.default;
      const targets = [
        `${origin}/api/feed-pulse`,
        ...[id, slug].filter(Boolean).map((k) => `${origin}/api/listing/${encodeURIComponent(String(k).toLowerCase())}`),
      ];
      await Promise.allSettled(
        targets.map((u) => cache.delete(new Request(u, { method: 'GET' })))
      );
    } catch {}
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': resolveCorsOrigin(request),
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
        'Vary': 'Origin',
      },
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405, request);
  }

  const keyId = String(env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim();
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!keyId || !keySecret || !serviceRoleKey) {
    return jsonResponse({ error: 'Payment verification is not configured on the server.' }, 503, request);
  }

  const authHeader = request.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return respond({ error: 'Authentication required' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return respond({ error: 'Invalid JSON body' }, 400);
  }

  const orderId = String(body?.razorpay_order_id || '').trim();
  const paymentId = String(body?.razorpay_payment_id || '').trim();
  const signature = String(body?.razorpay_signature || '').trim().toLowerCase();
  const listingId = String(body?.listingId || '').trim();
  const planId = String(body?.planId || '').trim().toLowerCase();
  const plan = BOOST_PLANS[planId];

  if (
    !RAZORPAY_ID_REGEX.test(orderId) ||
    !RAZORPAY_ID_REGEX.test(paymentId) ||
    !signature ||
    !UUID_REGEX.test(listingId) ||
    !plan
  ) {
    return respond({ error: 'Missing or invalid payment verification parameters' }, 400);
  }

  const expectedSig = await computeHmacSha256Hex(keySecret, `${orderId}|${paymentId}`);
  if (!timingSafeEqualHex(expectedSig, signature)) {
    return respond({ error: 'Invalid Razorpay payment signature' }, 400);
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  try {
    const userRes = await fetchWithTimeout(`${supabaseHost}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!userRes.ok) {
      return respond({ error: 'Invalid or expired session' }, 401);
    }
    const authUser = await userRes.json().catch(() => null);
    if (!authUser?.id) {
      return respond({ error: 'Unauthorized user' }, 401);
    }

    const nowMs = Date.now();

    // 1. Verify the order record in boost_orders (prevents plan tampering, replay, and ownership bypass)
    const orderLookupRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?razorpay_order_id=eq.${encodeURIComponent(orderId)}&user_id=eq.${authUser.id}&select=id,listing_id,plan_id,amount_paise,currency,status,razorpay_payment_id,paid_at&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      }
    );
    if (!orderLookupRes.ok) {
      return respond({ error: 'Failed to verify order record' }, 502);
    }
    const orderRows = await orderLookupRes.json().catch(() => []);
    const order = Array.isArray(orderRows) ? orderRows[0] : null;
    if (!order) {
      return respond({ error: 'Order not found for this account' }, 404);
    }
    if (
      String(order.plan_id).toLowerCase() !== plan.id ||
      String(order.listing_id).toLowerCase() !== listingId.toLowerCase() ||
      Number(order.amount_paise) !== plan.amountPaise ||
      String(order.currency || '').toUpperCase() !== 'INR'
    ) {
      return jsonResponse({ error: 'Order details do not match payment parameters' }, 400, request);
    }

    // 1a. Verify directly with Razorpay REST API (prevents uncaptured, refunded, partial, or mismatched-amount replay)
    const basicAuth = btoa(`${keyId}:${keySecret}`);
    const rzpPayRes = await fetchWithTimeout(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
      },
      10000
    );
    if (!rzpPayRes.ok) {
      return jsonResponse({ error: 'Unable to confirm payment status with Razorpay. Please retry shortly.' }, 502, request);
    }
    let rzpPayment = await rzpPayRes.json().catch(() => null);
    if (!rzpPayment || rzpPayment.id !== paymentId || rzpPayment.order_id !== orderId) {
      return jsonResponse({ error: 'Razorpay payment does not match this order' }, 400, request);
    }
    if (
      String(rzpPayment.currency || '').toUpperCase() !== 'INR' ||
      Number(rzpPayment.amount) !== Number(order.amount_paise)
    ) {
      return jsonResponse({ error: 'Payment amount or currency mismatch' }, 400, request);
    }
    if (Number(rzpPayment.amount_refunded || 0) > 0 || String(rzpPayment.status || '').toLowerCase() === 'refunded') {
      return jsonResponse({ error: 'Refunded payments cannot be used to activate a boost.' }, 409, request);
    }
    if (String(rzpPayment.status || '').toLowerCase() === 'authorized') {
      const capRes = await fetchWithTimeout(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/capture`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basicAuth}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ amount: Number(order.amount_paise), currency: 'INR' }),
        },
        10000
      );
      if (capRes.ok) {
        const captured = await capRes.json().catch(() => null);
        if (captured?.status) rzpPayment = captured;
      } else {
        const recheck = await fetchWithTimeout(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
          { method: 'GET', headers: { Authorization: `Basic ${basicAuth}` } },
          8000
        );
        if (recheck.ok) {
          const latest = await recheck.json().catch(() => null);
          if (latest?.status) rzpPayment = latest;
        }
      }
    }
    if (String(rzpPayment.status || '').toLowerCase() !== 'captured') {
      return jsonResponse({ error: 'Payment has not been captured yet. Please retry in a few seconds.' }, 402, request);
    }

    // 1b. Prefer atomic Postgres RPC (serializes concurrent verify + webhook with FOR UPDATE + boost_applied_at)
    const rpcRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/activate_listing_boost_atomically`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_order_id: orderId,
        p_payment_id: paymentId,
        p_user_id: authUser.id,
        p_listing_id: listingId,
        p_plan_id: plan.id,
        p_duration_hours: plan.durationHours,
      }),
    });
    if (rpcRes.ok) {
      const rpcOut = await rpcRes.json().catch(() => null);
      if (rpcOut?.ok) {
        context.waitUntil?.(evictListingEdgeCache(rpcOut.listing_id || order.listing_id, rpcOut.slug));
        return respond({
          verified: true,
          alreadyVerified: Boolean(rpcOut.already_verified),
          listingId: rpcOut.listing_id || order.listing_id,
          boostTier: rpcOut.boost_tier || plan.id,
          boostedUntil: rpcOut.boosted_until || null,
        });
      }
      return respond({ error: rpcOut?.error || 'Could not activate boost' }, Number(rpcOut?.status) || 400);
    }

    if (!rpcRes.ok) {
      const rpcErr = await rpcRes.json().catch(() => null);
      const isMissingRpc = rpcRes.status === 404 || rpcErr?.code === 'PGRST202';
      if (!isMissingRpc) {
        return respond({ error: rpcErr?.message || 'Unable to verify boost payment right now.' }, 502);
      }
    }

    // Fallback path only when atomic RPC has not been deployed yet
    if (order.status === 'paid') {
      if (order.razorpay_payment_id === paymentId) {
        const paidAtMs = order.paid_at ? new Date(order.paid_at).getTime() : 0;
        const lRes = await fetchWithTimeout(
          `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&select=id,slug,status,boost_tier,boosted_until&limit=1`,
          { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
        );
        const rows = lRes.ok ? await lRes.json().catch(() => []) : [];
        const existingListing = rows?.[0];
        const existingUntilMs = existingListing?.boosted_until ? new Date(existingListing.boosted_until).getTime() : NaN;
        const existingIsActiveFromOrder =
          Number.isFinite(existingUntilMs) &&
          existingUntilMs > nowMs &&
          (!Number.isFinite(paidAtMs) || existingUntilMs >= paidAtMs);
        // Never allow free replay on expired orders paid more than 10 minutes ago
        const isWithinRecoveryWindow = Number.isFinite(paidAtMs) && (nowMs - paidAtMs) <= 10 * 60 * 1000;
        if (!isWithinRecoveryWindow || existingIsActiveFromOrder) {
          context.waitUntil?.(evictListingEdgeCache(order.listing_id, existingListing?.slug));
          return respond({
            verified: true,
            alreadyVerified: true,
            listingId: order.listing_id,
            boostTier: order.plan_id,
            boostedUntil: existingListing?.boosted_until || null,
          });
        }
        if (existingListing && existingListing.status !== 'available') {
          return respond({ error: 'Only available listings can be boosted' }, 409);
        }
        const repairUntilIso = new Date(nowMs + plan.durationHours * 60 * 60 * 1000).toISOString();
        const repairRes = await fetchWithTimeout(
          `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&seller_id=eq.${authUser.id}&status=eq.available&select=id,slug`,
          {
            method: 'PATCH',
            headers: {
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
              'Content-Type': 'application/json',
              Prefer: 'return=representation',
            },
            body: JSON.stringify({
              boosted_until: repairUntilIso,
              boost_tier: plan.id,
              updated_at: new Date(nowMs).toISOString(),
            }),
          }
        );
        if (!repairRes.ok) {
          return respond({ error: 'Failed to activate boost on listing' }, 502);
        }
        const repairedRows = await repairRes.json().catch(() => []);
        context.waitUntil?.(evictListingEdgeCache(order.listing_id, repairedRows?.[0]?.slug));
        return respond({
          verified: true,
          repaired: true,
          listingId: order.listing_id,
          boostTier: order.plan_id,
          boostedUntil: repairUntilIso,
        });
      }
      return respond({ error: 'Order has already been paid' }, 409);
    }
    if (order.status !== 'pending') {
      return respond({ error: 'Order is not eligible for verification' }, 409);
    }

    let baseBoostMs = nowMs;
    const existingRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&select=status,boost_tier,boosted_until&limit=1`,
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
    );
    if (!existingRes.ok) {
      return respond({ error: 'Failed to verify listing status' }, 502);
    }
    const existingRows = await existingRes.json().catch(() => []);
    const cur = existingRows?.[0];
    if (!cur || cur.status !== 'available') {
      return respond({ error: 'Only available listings can be boosted' }, 409);
    }
    const curTier = String(cur.boost_tier || '').toLowerCase();
    const isSpotlightFamily = (id) => id === 'spotlight' || id === 'spotlight_ext';
    const isSamePlanFamily = curTier === plan.id || (isSpotlightFamily(curTier) && isSpotlightFamily(plan.id));
    if (isSamePlanFamily && cur.boosted_until) {
      const curUntilMs = new Date(cur.boosted_until).getTime();
      if (Number.isFinite(curUntilMs) && curUntilMs > nowMs) {
        baseBoostMs = Math.min(curUntilMs, nowMs + 23 * 24 * 60 * 60 * 1000);
      }
    }
    const boostedUntilIso = new Date(baseBoostMs + plan.durationHours * 60 * 60 * 1000).toISOString();

    // 2. Atomically transition pending boost order -> paid
    const orderPatchRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?id=eq.${order.id}&user_id=eq.${authUser.id}&status=eq.pending`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          razorpay_payment_id: paymentId,
          status: 'paid',
          paid_at: new Date(nowMs).toISOString(),
        }),
      }
    );
    if (!orderPatchRes.ok) {
      return respond({ error: 'Failed to update order status' }, 502);
    }
    const patchedOrders = await orderPatchRes.json().catch(() => []);
    if (!Array.isArray(patchedOrders) || patchedOrders.length === 0) {
      return respond({ error: 'Order was already processed' }, 409);
    }

    // 3. Activate boost on the listing owned by the authenticated user
    const updateRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&seller_id=eq.${authUser.id}&status=eq.available&select=id,slug`,
      {
        method: 'PATCH',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          boosted_until: boostedUntilIso,
          boost_tier: plan.id,
          updated_at: new Date(nowMs).toISOString(),
        }),
      }
    );

    if (!updateRes.ok) {
      return respond({ error: 'Failed to activate boost on listing. Retrying verification will repair it.' }, 502);
    }
    const updatedListings = await updateRes.json().catch(() => []);
    if (!Array.isArray(updatedListings) || updatedListings.length === 0) {
      return respond({ error: 'Listing not found, unavailable, or unauthorized' }, 404);
    }

    context.waitUntil?.(evictListingEdgeCache(order.listing_id, updatedListings[0]?.slug));

    return respond({
      verified: true,
      listingId: order.listing_id,
      boostTier: plan.id,
      boostedUntil: boostedUntilIso,
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return respond(
      { error: isTimeout ? 'Verification timed out. Tap Retry Verification instead of paying again.' : 'Unable to verify payment right now.' },
      isTimeout ? 504 : 502
    );
  }
}
