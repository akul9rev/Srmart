import { checkoutConfigured } from '../../../lib/boostEnvironment.js';
/**
 * Cloudflare Pages Function: Create Razorpay Order for Listing Boost
 * POST /api/razorpay/create-order
 * Requires: Authorization: Bearer <supabase_access_token>
 * Body: { listingId: string, planId: 'urgent' | 'spotlight' | 'spotlight_ext' }
 */
const BOOST_PLANS = {
  urgent: { id: 'urgent', label: 'Urgent Tag (7 Days)', amountPaise: 900, durationHours: 24 * 7 },
  spotlight: { id: 'spotlight', label: 'Spotlight (3 Days)', amountPaise: 1900, durationHours: 24 * 3 },
  spotlight_ext: { id: 'spotlight_ext', label: 'Spotlight Extended (5 Days)', amountPaise: 2900, durationHours: 24 * 5 },
};

const CATEGORY_ACTIVE_SLOT_CAPS = {};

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

export async function onRequest(context) {
  const { request, env } = context;
  const respond = (body, status = 200) => jsonResponse(body, status, request);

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
    return respond({ error: 'Method not allowed' }, 405);
  }

  if (!checkoutConfigured(env, request)) {
    return respond({ error: 'Paid boosts are currently unavailable.' }, 503);
  }

  const keyId = String(env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) {
    return respond({ error: 'Razorpay is not configured on the server yet.' }, 503);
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

  const listingId = String(body?.listingId || '').trim();
  const planId = String(body?.planId || '').trim().toLowerCase();
  const plan = BOOST_PLANS[planId];

  if (!UUID_REGEX.test(listingId)) {
    return respond({ error: 'Valid listingId is required' }, 400);
  }
  if (!plan) {
    return respond({ error: 'Invalid boost plan selected' }, 400);
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  try {
    // 1. Verify caller's Supabase session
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

    // 1b. Block suspended users from creating boost payment orders
    if (serviceRoleKey) {
      const profRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/profiles?id=eq.${authUser.id}&select=is_suspended&limit=1`,
        {
          method: 'GET',
          headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
        }
      );
      const profRows = profRes.ok ? await profRes.json().catch(() => null) : null;
      if (!Array.isArray(profRows) || !profRows[0]) {
        return respond({ error: 'Could not confirm account eligibility. Please retry.' }, 503);
      }
      if (profRows[0].is_suspended === true) {
        return respond({ error: 'Your account is suspended and cannot purchase boosts.' }, 403);
      }
    }

    // 2. Verify listing exists and belongs to the authenticated seller
    const listingRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?select=id,seller_id,title,status,category,boost_tier,boosted_until&id=eq.${listingId}&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey || anonKey,
          Authorization: `Bearer ${serviceRoleKey || token}`,
        },
      }
    );
    if (!listingRes.ok) {
      return respond({ error: 'Could not verify listing ownership' }, 502);
    }
    const listings = await listingRes.json().catch(() => null);
    const listing = Array.isArray(listings) ? listings[0] : null;
    if (!listing) {
      return respond({ error: 'Listing not found' }, 404);
    }
    if (String(listing.seller_id).toLowerCase() !== String(authUser.id).toLowerCase()) {
      return respond({ error: 'You can only boost your own listings' }, 403);
    }
    if (listing.status !== 'available') {
      return respond({ error: 'Only active listings can be boosted' }, 400);
    }

    const spotlightPlans = ['spotlight', 'spotlight_ext'];
    const currentBoostTier = String(listing.boost_tier || '').toLowerCase().trim();
    const sameFamily = currentBoostTier === plan.id ||
      (spotlightPlans.includes(currentBoostTier) && spotlightPlans.includes(plan.id));
    if (listing.boost_tier && !sameFamily && Date.parse(listing.boosted_until) > Date.now()) {
      return respond({ error: 'Wait for the current boost to end before selecting a different boost.' }, 409);
    }

    if (!serviceRoleKey) return respond({ error: 'Payment configuration incomplete.' }, 503);
    const ready = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/boost_refunds_ready`, {
      method: 'POST',
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!ready.ok || await ready.json().catch(() => false) !== true) {
      return respond({ error: 'Paid boosts are temporarily unavailable.' }, 503);
    }

    // 2b. Enforce per-category active slot caps (active boosted listings + recent pending checkouts, fail-closed)
    const slotCap = CATEGORY_ACTIVE_SLOT_CAPS[plan.id];
    if (slotCap && listing.category) {
      if (!serviceRoleKey) {
        return respond({ error: 'Payment configuration incomplete on the server.' }, 503);
      }
      const nowIso = new Date().toISOString();
      const pendingSinceIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const [slotRes, pendingRes] = await Promise.all([
        fetchWithTimeout(
          `${supabaseHost}/rest/v1/listings?select=id&status=eq.available&category=eq.${encodeURIComponent(listing.category)}&boost_tier=eq.${plan.id}&boosted_until=gt.${encodeURIComponent(nowIso)}&id=neq.${listingId}&limit=${slotCap}`,
          {
            method: 'GET',
            headers: {
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
          }
        ),
        fetchWithTimeout(
          `${supabaseHost}/rest/v1/boost_orders?select=listing_id,listings!inner(category)&status=eq.pending&plan_id=eq.${plan.id}&created_at=gt.${encodeURIComponent(pendingSinceIso)}&listing_id=neq.${listingId}&listings.category=eq.${encodeURIComponent(listing.category)}&limit=${slotCap}`,
          {
            method: 'GET',
            headers: {
              apikey: serviceRoleKey,
              Authorization: `Bearer ${serviceRoleKey}`,
            },
          }
        ),
      ]);
      if (!slotRes.ok) {
        return respond({ error: 'Unable to check category boost availability right now. Please try again.' }, 503);
      }
      const activeSlotRows = await slotRes.json().catch(() => null);
      if (!Array.isArray(activeSlotRows)) {
        return respond({ error: 'Unable to verify category boost slots right now.' }, 502);
      }
      const takenIds = new Set(activeSlotRows.map((r) => String(r.id)));
      if (pendingRes.ok) {
        const pendingRows = await pendingRes.json().catch(() => []);
        if (Array.isArray(pendingRows)) {
          pendingRows.forEach((p) => {
            if (p?.listing_id) takenIds.add(String(p.listing_id));
          });
        }
      }
      if (takenIds.size >= slotCap) {
        return respond(
          {
            error: `All ${slotCap} ${plan.label} spots in ${listing.category} are currently active. Try Urgent Tag instead.`,
          },
          409
        );
      }
    }

    // 3. Reuse recent unpaid pending order for the exact (user, listing, plan, amount) to prevent spam
    if (!serviceRoleKey) {
      return respond({ error: 'Payment order storage is not configured on the server.' }, 503);
    }
    if (!Number.isFinite(plan.amountPaise) || plan.amountPaise < 100) {
      return respond({ error: 'Minimum order amount is 100 paise (₹1).' }, 400);
    }

    const basicAuth = btoa(`${keyId}:${keySecret}`);
    const reuseRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?user_id=eq.${authUser.id}&listing_id=eq.${listingId}&plan_id=eq.${plan.id}&status=eq.pending&amount_paise=eq.${plan.amountPaise}&select=razorpay_order_id,amount_paise,currency,created_at&order=created_at.desc&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      }
    );
    if (!reuseRes.ok) return respond({ error: 'Could not check existing checkout. Please try again.' }, 503);
    const existingPending = await reuseRes.json().catch(() => null);
    if (!Array.isArray(existingPending)) return respond({ error: 'Could not check existing checkout.' }, 503);
    const pendingOrder = existingPending[0];
    if (pendingOrder?.razorpay_order_id) {
      const orderUrl = `https://api.razorpay.com/v1/orders/${encodeURIComponent(pendingOrder.razorpay_order_id)}`;
      const headers = { Authorization: `Basic ${basicAuth}` };
      const providerRes = await fetchWithTimeout(orderUrl, { headers });
      const providerOrder = providerRes.ok ? await providerRes.json().catch(() => null) : null;
      if (providerOrder?.id !== pendingOrder.razorpay_order_id || Number(providerOrder.amount) !== plan.amountPaise ||
        providerOrder.currency !== 'INR' || !Number.isFinite(Number(providerOrder.amount_paid))) {
        return respond({ error: 'Could not confirm the existing Razorpay order. Please try again.' }, 503);
      }
      if (providerOrder.status === 'paid' || Number(providerOrder.amount_paid) > 0) {
        return respond({ error: 'Razorpay has recorded a payment for this boost. Check MySpace or contact support before paying again.' }, 409);
      }
      let unpaid = providerOrder.status === 'created';
      if (providerOrder.status === 'attempted') {
        const attemptsRes = await fetchWithTimeout(`${orderUrl}/payments`, { headers });
        const attempts = attemptsRes.ok ? await attemptsRes.json().catch(() => null) : null;
        unpaid = Array.isArray(attempts?.items) && attempts.items.length > 0 && attempts.items.every(payment => payment.status === 'failed');
      }
      if (!unpaid) return respond({ error: 'The previous payment attempt is still being checked. Wait before paying again.' }, 409);
      if (Date.now() - Date.parse(pendingOrder.created_at) <= 15 * 60 * 1000) {
        return respond({
          order_id: pendingOrder.razorpay_order_id, orderId: pendingOrder.razorpay_order_id,
          amount: pendingOrder.amount_paise, currency: 'INR', keyId, plan, reused: true,
        });
      }
    }

    // 3b. Per-user velocity cap against order flooding / carding retries (max 8 new orders / 10 mins)
    const velocityCutoffIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const velocityRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/boost_orders?user_id=eq.${authUser.id}&created_at=gt.${encodeURIComponent(velocityCutoffIso)}&select=id&limit=10`,
      {
        method: 'GET',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      }
    );
    const recentUserOrders = velocityRes.ok ? await velocityRes.json().catch(() => null) : null;
    if (!Array.isArray(recentUserOrders)) {
      return respond({ error: 'Could not check recent orders. Please retry.' }, 503);
    }
    if (recentUserOrders.length >= 8) {
        return respond({ error: 'Too many boost payment attempts. Please wait a few minutes and try again.' }, 429);
    }

    const receipt = `boost_${listingId.slice(0, 8)}_${Date.now()}`;

    const rzpRes = await fetchWithTimeout('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: plan.amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          listing_id: listingId,
          user_id: authUser.id,
          plan_id: plan.id,
          duration_hours: String(plan.durationHours),
        },
      }),
    }, 10000);

    const orderData = await rzpRes.json().catch(() => null);
    if (
      !rzpRes.ok ||
      !orderData?.id ||
      Number(orderData.amount) !== plan.amountPaise ||
      String(orderData.currency || '').toUpperCase() !== 'INR'
    ) {
      const status = rzpRes.status === 401 ? 401 : 500;
      const errMsg = rzpRes.status === 401
        ? 'Payment gateway authentication failed. Please try again later.'
        : (orderData?.error?.description || 'Failed to create Razorpay order');
      return respond({ error: errMsg }, status);
    }

    // 4. Record pending order in Supabase
    const orderInsertRes = await fetchWithTimeout(`${supabaseHost}/rest/v1/boost_orders`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        user_id: authUser.id,
        listing_id: listingId,
        plan_id: plan.id,
        amount_paise: plan.amountPaise,
        currency: 'INR',
        razorpay_order_id: orderData.id,
        status: 'pending',
      }),
    });
    if (orderInsertRes.status === 409) {
      return respond({ error: 'Another checkout was started. Reopen the boost to check the existing order.' }, 409);
    }
    if (!orderInsertRes.ok) {
      return respond({ error: 'Failed to record payment order' }, 502);
    }

    return respond({
      order_id: orderData.id,
      orderId: orderData.id,
      amount: orderData.amount,
      currency: orderData.currency || 'INR',
      keyId,
      plan,
    });
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return respond(
      { error: isTimeout ? 'Payment service timed out. Please try again.' : 'Unable to reach payment service right now.' },
      isTimeout ? 504 : 502
    );
  }
}
