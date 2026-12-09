/**
 * Cloudflare Pages Function: Razorpay Webhook Handler
 * POST /api/razorpay/webhook
 * Verifies X-Razorpay-Signature with RAZORPAY_WEBHOOK_SECRET and activates boost idempotently.
 */
const BOOST_PLANS = {
  urgent: 24 * 7,
  quick: 24,
  spotlight: 72,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!webhookSecret || !serviceRoleKey) {
    return new Response('Webhook not configured', { status: 503 });
  }

  const signature = (request.headers.get('X-Razorpay-Signature') || '').trim().toLowerCase();
  const rawBody = await request.text();
  if (!signature || !rawBody) {
    return new Response('Missing signature or payload', { status: 400 });
  }

  const expectedSig = await computeHmacSha256Hex(webhookSecret, rawBody);
  if (!timingSafeEqualHex(expectedSig, signature)) {
    return new Response('Invalid webhook signature', { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  if (event?.event !== 'payment.captured' && event?.event !== 'order.paid') {
    return new Response(JSON.stringify({ received: true, ignored: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const paymentEntity = event?.payload?.payment?.entity;
  const orderEntity = event?.payload?.order?.entity;
  const notes = paymentEntity?.notes || orderEntity?.notes || {};

  const orderId = paymentEntity?.order_id || orderEntity?.id || '';
  const paymentId = paymentEntity?.id || '';
  const listingId = String(notes.listing_id || '').trim();
  const userId = String(notes.user_id || '').trim();
  const planId = String(notes.plan_id || '').trim().toLowerCase();
  const durationHours = BOOST_PLANS[planId];

  if (!orderId || !UUID_REGEX.test(listingId) || !UUID_REGEX.test(userId) || !durationHours) {
    return new Response(JSON.stringify({ received: true, skipped: 'Missing boost metadata' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const paidCurrency = String(paymentEntity?.currency || orderEntity?.currency || '').toUpperCase();
  const paidAmount = Number(paymentEntity?.amount ?? orderEntity?.amount_paid ?? 0);

  if (paidCurrency && paidCurrency !== 'INR') {
    return new Response(JSON.stringify({ received: true, skipped: 'Invalid currency' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // Verify boost_orders record for idempotency & amount integrity
    const orderLookupRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?razorpay_order_id=eq.${encodeURIComponent(orderId)}&select=id,user_id,listing_id,plan_id,amount_paise,currency,status&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      }
    );
    if (!orderLookupRes.ok) {
      return new Response('Failed to query order', { status: 500 });
    }
    const orderRows = await orderLookupRes.json().catch(() => []);
    const order = Array.isArray(orderRows) ? orderRows[0] : null;
    if (!order) {
      return new Response(JSON.stringify({ received: true, skipped: 'Order not found' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (
      order.user_id !== userId ||
      order.listing_id !== listingId ||
      order.plan_id !== planId ||
      paidAmount < order.amount_paise
    ) {
      return new Response(JSON.stringify({ received: true, skipped: 'Order mismatch' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const nowMs = Date.now();
    let shouldPatchOrder = order.status !== 'paid';

    if (order.status === 'paid') {
      const checkListingRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&select=boost_tier,boosted_until&limit=1`,
        { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
      );
      if (checkListingRes.ok) {
        const rows = await checkListingRes.json().catch(() => []);
        const cur = rows?.[0];
        const curUntilMs = cur?.boosted_until ? new Date(cur.boosted_until).getTime() : 0;
        if (
          cur &&
          String(cur.boost_tier || '').toLowerCase() === order.plan_id &&
          Number.isFinite(curUntilMs) &&
          curUntilMs > nowMs
        ) {
          return new Response(JSON.stringify({ received: true, alreadyProcessed: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
      }
    }

    let baseBoostMs = nowMs;
    try {
      const existingRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&select=boost_tier,boosted_until&limit=1`,
        { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
      );
      if (existingRes.ok) {
        const rows = await existingRes.json().catch(() => []);
        const cur = rows?.[0];
        if (cur && String(cur.boost_tier || '').toLowerCase() === order.plan_id && cur.boosted_until) {
          const curUntilMs = new Date(cur.boosted_until).getTime();
          if (Number.isFinite(curUntilMs) && curUntilMs > nowMs) {
            baseBoostMs = Math.min(curUntilMs, nowMs + 23 * 24 * 60 * 60 * 1000);
          }
        }
      }
    } catch {}
    const boostedUntilIso = new Date(baseBoostMs + durationHours * 60 * 60 * 1000).toISOString();

    if (shouldPatchOrder) {
      const orderPatchRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/boost_orders?id=eq.${order.id}&status=eq.pending`,
        {
          method: 'PATCH',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            'Content-Type': 'application/json',
            Prefer: 'return=representation',
          },
          body: JSON.stringify({
            razorpay_payment_id: paymentId || null,
            status: 'paid',
            paid_at: new Date(nowMs).toISOString(),
          }),
        }
      );
      if (!orderPatchRes.ok) {
        return new Response('Failed to update order', { status: 500 });
      }
      const patchedOrders = await orderPatchRes.json().catch(() => []);
      if (!Array.isArray(patchedOrders) || patchedOrders.length === 0) {
        return new Response(JSON.stringify({ received: true, alreadyProcessed: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    const listingPatchRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&seller_id=eq.${order.user_id}&select=id,slug`,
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
          boost_tier: order.plan_id,
          updated_at: new Date(nowMs).toISOString(),
        }),
      }
    );
    if (!listingPatchRes.ok) {
      return new Response('Failed to activate boost', { status: 500 });
    }
    const updatedRows = await listingPatchRes.json().catch(() => []);
    try {
      const origin = new URL(request.url).origin;
      const cache = caches.default;
      const keys = [order.listing_id, updatedRows?.[0]?.slug].filter(Boolean);
      context.waitUntil?.(
        Promise.allSettled(
          keys.map((k) => cache.delete(new Request(`${origin}/api/listing/${encodeURIComponent(String(k).toLowerCase())}`, { method: 'GET' })))
        )
      );
    } catch {}

    return new Response(JSON.stringify({ received: true, activated: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(isTimeout ? 'Webhook upstream timeout' : 'Webhook processing failed', { status: isTimeout ? 504 : 500 });
  }
}
