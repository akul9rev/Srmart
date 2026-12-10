/**
 * Cloudflare Pages Function: Check Boost Plan Slot Availability by Category
 * GET /api/razorpay/availability?listingId=<uuid>&category=<string>
 * Returns aggregate availability, slot caps, and earliest next-open timestamp without exposing seller PII.
 */
const CATEGORY_ACTIVE_SLOT_CAPS = {
  quick: 4,
  spotlight: 3,
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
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
    quick: { available: true, cap: CATEGORY_ACTIVE_SLOT_CAPS.quick, taken: 0, remaining: CATEGORY_ACTIVE_SLOT_CAPS.quick, nextAvailableAt: null, reason: null },
    spotlight: { available: true, cap: CATEGORY_ACTIVE_SLOT_CAPS.spotlight, taken: 0, remaining: CATEGORY_ACTIVE_SLOT_CAPS.spotlight, nextAvailableAt: null, reason: null },
  };

  if (!serviceRoleKey) {
    return jsonResponse({ ok: true, measured: false, category: category || null, plans: defaultPlans });
  }

  try {
    let listingStatus = 'available';
    if (listingId) {
      const lRes = await fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?id=eq.${listingId}&select=id,category,status&limit=1`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }
      );
      if (lRes.ok) {
        const lRows = await lRes.json().catch(() => []);
        const lRow = Array.isArray(lRows) ? lRows[0] : null;
        if (lRow) {
          if (lRow.category) category = String(lRow.category).trim();
          if (lRow.status) listingStatus = String(lRow.status).toLowerCase().trim();
        }
      }
    }

    if (listingStatus !== 'available') {
      const statusReason = 'Only active, available listings can be boosted.';
      return jsonResponse({
        ok: true,
        measured: true,
        category: category || null,
        listingStatus,
        plans: {
          urgent: { ...defaultPlans.urgent, available: false, reason: statusReason },
          quick: { ...defaultPlans.quick, available: false, reason: statusReason },
          spotlight: { ...defaultPlans.spotlight, available: false, reason: statusReason },
        },
      });
    }

    if (!category) {
      return jsonResponse({ ok: true, measured: true, category: null, listingStatus, plans: defaultPlans });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const pendingSinceIso = new Date(nowMs - 10 * 60 * 1000).toISOString();

    const activeFilter = listingId ? `&id=neq.${listingId}` : '';
    const pendingFilter = listingId ? `&listing_id=neq.${listingId}` : '';

    const [activeRes, pendingRes] = await Promise.all([
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/listings?select=id,boost_tier,boosted_until&status=eq.available&category=eq.${encodeURIComponent(category)}&boost_tier=in.(quick,spotlight)&boosted_until=gt.${encodeURIComponent(nowIso)}${activeFilter}&limit=20`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }
      ),
      fetchWithTimeout(
        `${supabaseHost}/rest/v1/boost_orders?select=listing_id,plan_id,created_at,listings!inner(category)&status=eq.pending&plan_id=in.(quick,spotlight)&created_at=gt.${encodeURIComponent(pendingSinceIso)}${pendingFilter}&listings.category=eq.${encodeURIComponent(category)}&limit=20`,
        {
          method: 'GET',
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
        }
      ),
    ]);

    if (!activeRes.ok) {
      return jsonResponse({ ok: false, error: 'Unable to check category boost availability right now.' }, 503);
    }

    const activeRows = await activeRes.json().catch(() => []);
    const pendingRows = pendingRes.ok ? await pendingRes.json().catch(() => []) : [];

    const buildPlanAvailability = (planId, planLabel) => {
      const cap = CATEGORY_ACTIVE_SLOT_CAPS[planId];
      const takenMap = new Map();

      if (Array.isArray(activeRows)) {
        for (const r of activeRows) {
          if (String(r?.boost_tier || '').toLowerCase() === planId && r?.id) {
            const releaseMs = r.boosted_until ? new Date(r.boosted_until).getTime() : NaN;
            takenMap.set(String(r.id), Number.isFinite(releaseMs) ? releaseMs : null);
          }
        }
      }

      if (Array.isArray(pendingRows)) {
        for (const p of pendingRows) {
          if (String(p?.plan_id || '').toLowerCase() === planId && p?.listing_id) {
            const createdMs = p.created_at ? new Date(p.created_at).getTime() : NaN;
            const releaseMs = Number.isFinite(createdMs) ? createdMs + 10 * 60 * 1000 : null;
            const idKey = String(p.listing_id);
            if (!takenMap.has(idKey)) {
              takenMap.set(idKey, releaseMs);
            }
          }
        }
      }

      const taken = takenMap.size;
      const available = taken < cap;
      const remaining = Math.max(0, cap - taken);
      let nextAvailableAt = null;
      if (!available) {
        const validReleaseTimes = Array.from(takenMap.values()).filter((ms) => Number.isFinite(ms) && ms > nowMs);
        if (validReleaseTimes.length > 0) {
          nextAvailableAt = new Date(Math.min(...validReleaseTimes)).toISOString();
        }
      }

      return {
        available,
        cap,
        taken,
        remaining,
        nextAvailableAt,
        reason: available
          ? null
          : `All ${cap} ${planLabel} spots in ${category} are currently active or reserved.`,
      };
    };

    return jsonResponse({
      ok: true,
      measured: true,
      category,
      listingStatus,
      plans: {
        urgent: { ...defaultPlans.urgent },
        quick: buildPlanAvailability('quick', 'Quick Boost'),
        spotlight: buildPlanAvailability('spotlight', 'Spotlight'),
      },
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Unable to check category boost availability right now.' }, 503);
  }
}
