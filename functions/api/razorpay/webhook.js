import { boostEnvironmentMatches } from '../../../lib/boostEnvironment.js';
import { reconcileBoostRefund } from '../../../lib/boostRefund.js';

/**
 * Cloudflare Pages Function: Razorpay Webhook Handler
 * POST /api/razorpay/webhook
 * Verifies X-Razorpay-Signature with RAZORPAY_WEBHOOK_SECRET and activates boost idempotently.
 */
const BOOST_PLANS = {
  urgent: 24 * 7,
  spotlight: 24 * 3,
  spotlight_ext: 24 * 5,
  quick: 48,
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

async function evictBoostCaches(request, listingId, slug) {
  try {
    const origin = new URL(request.url).origin;
    const paths = ['/api/feed-pulse', ...[listingId, slug].filter(Boolean)
      .map(key => `/api/listing/${encodeURIComponent(String(key).toLowerCase())}`)];
    await Promise.allSettled(paths.map(path => caches.default.delete(new Request(origin + path))));
  } catch {}
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!webhookSecret || !serviceRoleKey || !boostEnvironmentMatches(env, request)) {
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

  if (event?.event === 'refund.failed') {
    const refund = event.payload?.refund?.entity;
    if (!/^rfnd_[a-zA-Z0-9]+$/.test(refund?.id || '') ||
      !/^pay_[a-zA-Z0-9]+$/.test(refund?.payment_id || '') ||
      !Number.isSafeInteger(refund.amount) || refund.amount <= 0 || refund.currency !== 'INR') {
      return new Response('Invalid failed refund', { status: 400 });
    }

    const host = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
    const filters = new URLSearchParams({
      payment_id: `eq.${refund.payment_id}`,
      amount_paise: `eq.${refund.amount}`,
      // Also handle delivery before the refund API caller saves the provider ID.
      or: `(and(state.eq.pending,refund_id.is.null),and(state.eq.submitted,refund_id.eq.${refund.id}))`,
      select: 'payment_id',
    });
    try {
      const result = await fetchWithTimeout(`${host}/rest/v1/boost_payment_refunds?${filters}`, {
        method: 'PATCH',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({ state: 'failed', refund_id: refund.id, updated_at: new Date().toISOString() }),
      });
      const changed = result.ok ? await result.json().catch(() => null) : null;
      if (!Array.isArray(changed)) return new Response('Failed refund could not be recorded', { status: 503 });
      if (changed.length) console.error('Boost refund needs operator review', { paymentId: refund.payment_id, refundId: refund.id });
      return Response.json({ received: true, failedRefundRecorded: changed.length > 0 });
    } catch {
      return new Response('Failed refund could not be recorded', { status: 503 });
    }
  }

  if (event?.event === 'refund.processed') {
    const paymentId = String(event?.payload?.refund?.entity?.payment_id || '').trim();
    const keyId = String(env.RAZORPAY_KEY_ID || '').trim();
    const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim();
    if (!paymentId) return new Response('Missing refund payment', { status: 400 });
    if (!keyId || !keySecret) return new Response('Refund verification not configured', { status: 503 });

    const host = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
    try {
      const paymentRes = await fetchWithTimeout(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
        headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}` },
      });
      if (!paymentRes.ok) return new Response('Refund verification unavailable', { status: 502 });
      const payment = await paymentRes.json();
      if (payment.id !== paymentId || !payment.order_id || !(Number(payment.amount) > 0)) {
        return new Response('Invalid payment response', { status: 502 });
      }
      if (!Number.isFinite(Number(payment.amount_refunded))) {
        return new Response('Invalid refund amount', { status: 502 });
      }
      if (Number(payment.amount_refunded) < Number(payment.amount)) {
        return Response.json({ received: true, partialRefund: true });
      }
      const refundRes = await fetchWithTimeout(`${host}/rest/v1/rpc/refund_listing_boost_atomically`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_order_id: payment.order_id, p_payment_id: paymentId }),
      });
      const result = await refundRes.json().catch(() => null);
      if (!refundRes.ok || !result?.ok) return new Response('Refund reconciliation unavailable', { status: 503 });
      if (result.listing_id) {
        context.waitUntil?.(evictBoostCaches(request, result.listing_id, result.slug));
      }
      return Response.json({ received: true, refunded: Boolean(result.refunded) });
    } catch {
      return new Response('Refund reconciliation failed', { status: 502 });
    }
  }

  if (event?.event !== 'payment.captured' && event?.event !== 'order.paid') {
    return new Response(JSON.stringify({ received: true, ignored: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const paymentEntity = event?.payload?.payment?.entity;
  const orderEntity = event?.payload?.order?.entity;
  const orderId = paymentEntity?.order_id || orderEntity?.id || '';
  const paymentId = paymentEntity?.id || '';

  if (!/^order_[a-zA-Z0-9]+$/.test(orderId)) {
    return new Response('Missing Razorpay order', { status: 400 });
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const paidCurrency = String(paymentEntity?.currency || orderEntity?.currency || '').toUpperCase();
  const paidAmount = Number(paymentEntity?.amount ?? orderEntity?.amount_paid ?? 0);

  if (!paymentId || String(paymentEntity?.status || '').toLowerCase() !== 'captured') {
    return new Response('Captured payment information is unavailable', { status: 503 });
  }
  if (paidCurrency !== 'INR') {
    return new Response(JSON.stringify({ received: true, skipped: 'Invalid currency' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    // Verify boost_orders record for idempotency & amount integrity
    const orderLookupRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?razorpay_order_id=eq.${encodeURIComponent(orderId)}&select=id,user_id,listing_id,checkout_listing_id,plan_id,amount_paise,currency,status,paid_at&limit=1`,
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
      const notes = paymentEntity?.notes || orderEntity?.notes;
      if (!UUID_REGEX.test(String(notes?.listing_id || '')) || !BOOST_PLANS[notes?.plan_id]) {
        return Response.json({ received: true, ignored: true });
      }
      return new Response('Order record is not available yet', { status: 503 });
    }
    const durationHours = BOOST_PLANS[order.plan_id];
    if (!durationHours || String(order.currency).toUpperCase() !== paidCurrency || paidAmount !== Number(order.amount_paise)) {
      console.error('Captured boost payment did not match the stored order.', { orderId, paymentId });
      return new Response('Captured payment does not match boost order', { status: 503 });
    }

    // The database commits the order and listing together.
    const rpcRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/activate_listing_boost_atomically`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_order_id: orderId,
        p_payment_id: paymentId || null,
        p_user_id: order.user_id,
        p_listing_id: order.checkout_listing_id || order.listing_id,
        p_plan_id: order.plan_id,
        p_duration_hours: durationHours,
      }),
    });
    if (rpcRes.ok) {
      const rpcOut = await rpcRes.json().catch(() => null);
      if (rpcOut?.ok) {
        context.waitUntil?.(evictBoostCaches(request, order.listing_id, rpcOut.slug));
        return new Response(JSON.stringify({ received: true, activated: !rpcOut.already_verified, alreadyProcessed: Boolean(rpcOut.already_verified) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (rpcOut?.refunded) return Response.json({ received: true, refunded: true });
      if (rpcOut?.refund_state) {
        const state = await reconcileBoostRefund({
          env, supabaseHost, serviceRoleKey, orderId, paymentId, amount: paidAmount,
          state: rpcOut.refund_state, fetchWithTimeout,
        });
        if (state) return Response.json({ received: true, refundState: state });
        console.error('Boost refund requires another attempt.', { orderId, paymentId });
      }
      return new Response('Captured payment requires boost reconciliation', { status: 503 });
    }
    return new Response('Atomic boost activation unavailable', { status: 503 });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(isTimeout ? 'Webhook upstream timeout' : 'Webhook processing failed', { status: isTimeout ? 504 : 500 });
  }
}
