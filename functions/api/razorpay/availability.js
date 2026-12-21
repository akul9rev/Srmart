import { checkoutConfigured } from '../../../lib/boostEnvironment.js';
/**
 * Cloudflare Pages Function: Check Boost Plan Slot Availability by Category
 * GET /api/razorpay/availability?listingId=<uuid>&category=<string>
 * Returns aggregate availability, slot caps, and earliest next-open timestamp without exposing seller PII.
 */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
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

export async function onRequestGet(context) {
  const { request, env } = context;
  const reqUrl = new URL(request.url);
  const rawListingId = String(reqUrl.searchParams.get('listingId') || '').trim();
  const listingId = UUID_REGEX.test(rawListingId) ? rawListingId : '';
  let category = String(reqUrl.searchParams.get('category') || '').trim();

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const serviceRoleKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const defaultPlans = {
    urgent: { available: true, cap: null, taken: 0, remaining: null, nextAvailableAt: null, reason: null },
    spotlight: { available: true, cap: null, taken: 0, remaining: null, nextAvailableAt: null, reason: null },
    spotlight_ext: { available: true, cap: null, taken: 0, remaining: null, nextAvailableAt: null, reason: null },
  };

  const unavailable = () => {
    const plans = Object.fromEntries(Object.entries(defaultPlans).map(([id, plan]) =>
      [id, { ...plan, available: false, reason: 'Paid boosts are currently unavailable.' }]
    ));
    return jsonResponse({ ok: true, measured: false, category: category || null, plans });
  };

  if (!checkoutConfigured(env, request)) return unavailable();

  try {
    const readiness = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/boost_refunds_ready`, {
      method: 'POST',
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!readiness.ok || await readiness.json().catch(() => false) !== true) return unavailable();

    let listingStatus = 'available';
    let isPublicOrSold = true;
    let activeBoostTier = null;
    if (listingId) {
      const lRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?id=eq.${listingId}&select=id,category,status,boost_tier,boosted_until&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }
      );
      if (!lRes.ok) return unavailable();
      const lRows = await lRes.json().catch(() => []);
      const lRow = Array.isArray(lRows) ? lRows[0] : null;
      if (lRow) {
        const st = String(lRow.status || '').toLowerCase().trim();
        isPublicOrSold = st === 'available' || st === 'sold';
        if (isPublicOrSold) {
          if (lRow.category) category = String(lRow.category).trim();
          listingStatus = st;
          const boostedUntilMs = lRow.boosted_until ? new Date(lRow.boosted_until).getTime() : 0;
          if (Number.isFinite(boostedUntilMs) && boostedUntilMs > Date.now() && lRow.boost_tier) {
            activeBoostTier = String(lRow.boost_tier).toLowerCase().trim();
          }
        } else {
          // Do not leak hidden/deleted/archived metadata on unauthenticated availability checks
          category = '';
          listingStatus = 'unavailable';
        }
      } else {
        category = '';
        listingStatus = 'unavailable';
        isPublicOrSold = false;
      }
    }

    if (listingStatus !== 'available') {
      const statusReason = 'Only active, available listings can be boosted.';
      return jsonResponse({
        ok: true,
        measured: true,
        category: category || null,
        listingStatus: isPublicOrSold ? listingStatus : 'unavailable',
        plans: {
          urgent: { ...defaultPlans.urgent, available: false, reason: statusReason },
          spotlight: { ...defaultPlans.spotlight, available: false, reason: statusReason },
          spotlight_ext: { ...defaultPlans.spotlight_ext, available: false, reason: statusReason },
        },
      });
    }

    const plans = { ...defaultPlans };
    if (activeBoostTier) {
      const spotlightPlans = ['spotlight', 'spotlight_ext'];
      const conflictMsg = 'Wait for the current boost to end before selecting a different boost.';
      for (const planId of Object.keys(plans)) {
        const sameFamily = activeBoostTier === planId || (spotlightPlans.includes(activeBoostTier) && spotlightPlans.includes(planId));
        if (!sameFamily) {
          plans[planId] = { ...plans[planId], available: false, reason: conflictMsg };
        }
      }
    }

    return jsonResponse({
      ok: true,
      measured: true,
      category: category || null,
      listingStatus,
      activeBoostTier,
      plans,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Unable to check boost availability right now.' }, 503);
  }
}
