import {
  UUID_REGEX,
  dispatchPushToSubscriptions,
  fetchWithTimeout,
  getSupabaseConfig,
  jsonResponse,
} from '../../../lib/webpush.js';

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
    return jsonResponse({ ok: false, skipped: true }, 200);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const listingId = String(body?.listingId || '').trim();
  const offset = Math.max(0, Math.floor(Number(body?.offset) || 0));
  const BATCH_SIZE = 40;
  if (!UUID_REGEX.test(listingId)) {
    return jsonResponse({ error: 'Valid listingId required' }, 400);
  }

  try {
    const userRes = await fetchWithTimeout(`${supabaseHost}/auth/v1/user`, {
      method: 'GET',
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
    });
    if (!userRes.ok) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const authUser = await userRes.json().catch(() => null);
    if (!authUser?.id) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    const listRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/listings?select=id,seller_id,title,category,price,slug,status,created_at&id=eq.${listingId}&limit=1`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const listRows = listRes.ok ? await listRes.json().catch(() => null) : null;
    const listing = Array.isArray(listRows) ? listRows[0] : null;
    if (!listing || String(listing.seller_id).toLowerCase() !== String(authUser.id).toLowerCase()) {
      return jsonResponse({ error: 'Forbidden' }, 403);
    }
    if (listing.status !== 'available') {
      return jsonResponse({ ok: true, notified: 0, hasMore: false }, 200);
    }
    const listingAgeMs = listing.created_at ? Date.now() - new Date(listing.created_at).getTime() : Infinity;
    if (!Number.isFinite(listingAgeMs) || listingAgeMs > 15 * 60 * 1000) {
      return jsonResponse({ ok: true, notified: 0, hasMore: false }, 200);
    }

    const rawCategory = String(listing.category || 'All').replace(/[,()"'\\]/g, '').trim() || 'All';
    const isBookCategory = ['Books', 'Books & Notes', 'Textbooks & Notes'].includes(rawCategory);
    const categoryOrValue = isBookCategory
      ? '(category.eq."All",category.eq."Books",category.eq."Books & Notes",category.eq."Textbooks & Notes")'
      : `(category.eq."All",category.eq."${rawCategory.replace(/"/g, '')}")`;
    const searchesParams = new URLSearchParams({
      select: 'id,user_id,query,category,max_price',
      or: categoryOrValue,
      order: 'created_at.desc',
      limit: '400',
    });
    const searchesRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/saved_searches?${searchesParams.toString()}`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const searchRows = searchesRes.ok ? await searchesRes.json().catch(() => []) : [];
    const titleLower = String(listing.title || '').toLowerCase();
    const itemPrice = Number(listing.price) || 0;

    const matchedUserIds = Array.from(
      new Set(
        (Array.isArray(searchRows) ? searchRows : [])
          .filter((s) => {
            if (!s?.user_id || String(s.user_id).toLowerCase() === String(authUser.id).toLowerCase()) {
              return false;
            }
            if (s.max_price && Number.isFinite(Number(s.max_price)) && itemPrice > Number(s.max_price)) {
              return false;
            }
            const q = String(s.query || '').trim().toLowerCase();
            if (!q) {
              // Empty query only matches specific category alerts, never blanket 'All'
              return String(s.category || 'All').trim() !== 'All';
            }
            const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
            return tokens.length > 0 && tokens.some((tok) => titleLower.includes(tok));
          })
          .map((s) => s.user_id)
      )
    ).slice(0, 200);

    if (matchedUserIds.length === 0) {
      return jsonResponse({ ok: true, sent: 0, hasMore: false }, 200);
    }

    const subsRes = await fetchWithTimeout(
      `${supabaseHost}/rest/v1/push_subscriptions?select=id,endpoint,p256dh,auth&user_id=in.(${encodeURIComponent(matchedUserIds.join(','))})&order=id.asc&limit=400`,
      {
        method: 'GET',
        headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      }
    );
    const allSubs = subsRes.ok ? await subsRes.json().catch(() => []) : [];
    const subsList = Array.isArray(allSubs) ? allSubs : [];
    if (subsList.length === 0) {
      return jsonResponse({ ok: true, sent: 0, hasMore: false }, 200);
    }

    const subsBatch = subsList.slice(offset, offset + BATCH_SIZE);
    const nextOffset = offset + subsBatch.length;
    const hasMore = nextOffset < subsList.length;

    const itemSlug = listing.slug || listing.id;
    const result = subsBatch.length > 0
      ? await dispatchPushToSubscriptions({
          subs: subsBatch,
          payloadObj: {
            title: `New Match Found · ₹${itemPrice.toLocaleString('en-IN')}`,
            body: `${String(listing.title || 'New item').slice(0, 60)} matches your saved search.`,
            url: `/product/${encodeURIComponent(itemSlug)}`,
            tag: `srmart-search-${listingId}`,
          },
          vapidPublicKey,
          vapidPrivateKey,
          vapidSubject: String(env.VAPID_SUBJECT || 'mailto:support@srmart.pages.dev').trim(),
          supabaseHost,
          serviceRoleKey,
        })
      : { sent: 0, attempted: 0 };

    return jsonResponse(
      { ok: true, ...result, totalDevices: subsList.length, nextOffset, hasMore },
      200
    );
  } catch (err) {
    console.error('[PUSH] Saved search match error:', err?.message || err);
    return jsonResponse({ error: 'Saved search match dispatch failed' }, 500);
  }
}
