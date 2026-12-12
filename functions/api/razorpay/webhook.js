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

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  const webhookSecret = String(env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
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

  if (event?.event === 'refund.created' || event?.event === 'refund.processed') {
    const refundEntity = event?.payload?.refund?.entity;
    const refundedPayId = String(refundEntity?.payment_id || event?.payload?.payment?.entity?.id || '').trim();
    const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
    if (refundedPayId) {
      try {
        const orderRes = await fetchWithTimeout(
          `${supabaseHost}/rest/v1/boost_orders?razorpay_payment_id=eq.${encodeURIComponent(refundedPayId)}&select=id,listing_id,plan_id,status&limit=1`,
          { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
        );
        const orderRows = orderRes.ok ? await orderRes.json().catch(() => []) : [];
        const refundedOrder = Array.isArray(orderRows) ? orderRows[0] : null;
        if (refundedOrder && refundedOrder.status !== 'refunded') {
          await fetchWithTimeout(
            `${supabaseHost}/rest/v1/boost_orders?id=eq.${refundedOrder.id}`,
            {
              method: 'PATCH',
              headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: 'refunded' }),
            }
          ).catch(() => {});
          if (UUID_REGEX.test(String(refundedOrder.listing_id || ''))) {
            const otherPaidRes = await fetchWithTimeout(
              `${supabaseHost}/rest/v1/boost_orders?listing_id=eq.${refundedOrder.listing_id}&status=eq.paid&id=neq.${refundedOrder.id}&select=id&limit=1`,
              { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
            ).catch(() => null);
            const otherPaidRows = otherPaidRes?.ok ? await otherPaidRes.json().catch(() => []) : [];
            if (!Array.isArray(otherPaidRows) || otherPaidRows.length === 0) {
              await fetchWithTimeout(
                `${supabaseHost}/rest/v1/listings?id=eq.${refundedOrder.listing_id}&boost_tier=eq.${encodeURIComponent(refundedOrder.plan_id)}`,
                {
                  method: 'PATCH',
                  headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ boosted_until: null, boost_tier: null, updated_at: new Date().toISOString() }),
                }
              ).catch(() => {});
            }
            try {
              const origin = new URL(request.url).origin;
              const evict = Promise.allSettled([
                caches.default.delete(new Request(`${origin}/api/feed-pulse`, { method: 'GET' })),
                caches.default.delete(new Request(`${origin}/api/listing/${encodeURIComponent(String(refundedOrder.listing_id).toLowerCase())}`, { method: 'GET' })),
              ]);
              if (typeof context.waitUntil === 'function') context.waitUntil(evict);
            } catch {}
          }
        }
      } catch {}
    }
    return new Response(JSON.stringify({ received: true, refunded: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (event?.event !== 'payment.captured' && event?.event !== 'order.paid') {
    return new Response(JSON.stringify({ received: true, ignored: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const paymentEntity = event?.payload?.payment?.entity;
  const orderEntity = event?.payload?.order?.entity;
  const hasUsableNotes = (n) => n && typeof n === 'object' && !Array.isArray(n) && Object.keys(n).length > 0;
  const notes = hasUsableNotes(paymentEntity?.notes)
    ? paymentEntity.notes
    : (hasUsableNotes(orderEntity?.notes) ? orderEntity.notes : {});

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

  if (event?.event === 'payment.captured' && String(paymentEntity?.status || '').toLowerCase() !== 'captured') {
    return new Response(JSON.stringify({ received: true, skipped: 'Payment not captured' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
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
      `${supabaseHost}/rest/v1/boost_orders?razorpay_order_id=eq.${encodeURIComponent(orderId)}&select=id,user_id,listing_id,plan_id,amount_paise,currency,status,paid_at&limit=1`,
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
      String(order.user_id).toLowerCase() !== userId.toLowerCase() ||
      String(order.listing_id).toLowerCase() !== listingId.toLowerCase() ||
      String(order.plan_id).toLowerCase() !== planId ||
      paidAmount < Number(order.amount_paise)
    ) {
      return new Response(JSON.stringify({ received: true, skipped: 'Order mismatch' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Prefer atomic Postgres RPC (blocks post-expiry webhook replay and concurrent stacking with verify-payment)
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
        p_listing_id: order.listing_id,
        p_plan_id: order.plan_id,
        p_duration_hours: durationHours,
      }),
    });
    if (rpcRes.ok) {
      const rpcOut = await rpcRes.json().catch(() => null);
      if (rpcOut?.ok) {
        try {
          const origin = new URL(request.url).origin;
          const cache = caches.default;
          const keys = [
            `${origin}/api/feed-pulse`,
            ...[order.listing_id, rpcOut?.slug].filter(Boolean).map((k) => `${origin}/api/listing/${encodeURIComponent(String(k).toLowerCase())}`),
          ];
          context.waitUntil?.(Promise.allSettled(keys.map((k) => cache.delete(new Request(k, { method: 'GET' })))));
        } catch {}
        return new Response(JSON.stringify({ received: true, activated: !rpcOut.already_verified, alreadyProcessed: Boolean(rpcOut.already_verified) }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ received: true, skipped: rpcOut?.error || 'Rejected' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } else {
      const rpcErr = await rpcRes.json().catch(() => null);
      const isMissingRpc = rpcRes.status === 404 || rpcErr?.code === 'PGRST202';
      if (!isMissingRpc) {
        return new Response('Boost activation upstream error', { status: 500 });
      }
    }

    const nowMs = Date.now();
    if (order.status === 'paid') {
      return new Response(JSON.stringify({ received: true, alreadyProcessed: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let baseBoostMs = nowMs;
    const existingRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&select=status,boost_tier,boosted_until&limit=1`,
      { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }
    );
    if (!existingRes.ok) {
      return new Response('Failed to query listing', { status: 500 });
    }
    const existingRows = await existingRes.json().catch(() => []);
    const cur = existingRows?.[0];
    if (!cur || cur.status !== 'available') {
      return new Response(JSON.stringify({ received: true, skipped: 'Listing unavailable' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const curTier = String(cur.boost_tier || '').toLowerCase();
    const isSpotlightFamily = (id) => id === 'spotlight' || id === 'spotlight_ext';
    const isSamePlanFamily = curTier === order.plan_id || (isSpotlightFamily(curTier) && isSpotlightFamily(order.plan_id));
    if (isSamePlanFamily && cur.boosted_until) {
      const curUntilMs = new Date(cur.boosted_until).getTime();
      if (Number.isFinite(curUntilMs) && curUntilMs > nowMs) {
        baseBoostMs = Math.min(curUntilMs, nowMs + 23 * 24 * 60 * 60 * 1000);
      }
    }
    const boostedUntilIso = new Date(baseBoostMs + durationHours * 60 * 60 * 1000).toISOString();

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

    const listingPatchRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?id=eq.${order.listing_id}&seller_id=eq.${order.user_id}&status=eq.available&select=id,slug`,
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
      const keys = [
        `${origin}/api/feed-pulse`,
        ...[order.listing_id, updatedRows?.[0]?.slug].filter(Boolean).map((k) => `${origin}/api/listing/${encodeURIComponent(String(k).toLowerCase())}`),
      ];
      context.waitUntil?.(
        Promise.allSettled(
          keys.map((k) => cache.delete(new Request(k, { method: 'GET' })))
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
