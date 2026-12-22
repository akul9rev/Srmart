import { anonHeaders } from '../../lib/supabaseHeaders.js';
/**
 * Cloudflare Pages Function: Public Listings Feed Edge Cache Proxy
 * Intercepts /api/listings on Cloudflare Pages
 * Caches marketplace feeds at Cloudflare Edge nodes (Chennai/Mumbai) with 0 PostgREST bytes billed to Supabase
 */
const BASE_SELECT_FIELDS =
  'id,seller_id,slug,title,price,category,condition,short_description,pickup_location,negotiable,status,sold_at,auto_delete_at,cover_image_url,created_at,updated_at,brokerage:specifications->>brokerage,card_thumbnail:specifications->coverViewImages->>cardThumbnail,peopleCount:specifications->>peopleCount,brand:specifications->>brand,isBundle:specifications->>isBundle,canSplitBundle:specifications->>canSplitBundle,user_edited:specifications->>user_edited,user_edited_at:specifications->>user_edited_at,seller:profiles!seller_id!left(id,full_name,year_of_study,department,avatar_url)';

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // If OPTIONS preflight, return CORS headers immediately
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }

  const rawSinceTimestamp = url.searchParams.get('sinceTimestamp');
  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '18', 10) || 18));
  const offset = (page - 1) * limit;
  const VALID_CATEGORIES = new Set([
    'All',
    'Flat Deals',
    'Lab & Uniforms',
    'Projects',
    'Calculators',
    'Bike & Scooty',
    'Furniture',
    'Hostel Essentials',
    'Flat Essentials',
    'Books',
    'Electronics',
    'Other',
  ]);
  const rawCategory = (url.searchParams.get('category') || 'All').trim() || 'All';
  const mappedCategory = ['Books & Notes', 'Textbooks & Notes'].includes(rawCategory) ? 'Books' : rawCategory;
  const category = VALID_CATEGORIES.has(mappedCategory) ? mappedCategory : 'All';
  const searchQuery = (url.searchParams.get('searchQuery') || '').trim().slice(0, 100).toLowerCase();
  const rawSort = (url.searchParams.get('sortBy') || 'recent').trim().toLowerCase();
  const sortBy = ['price-asc', 'price-desc', 'urgent'].includes(rawSort) ? rawSort : 'recent';
  const rawStatus = (url.searchParams.get('status') || 'available').trim().toLowerCase();
  const status = ['available', 'sold', 'available,sold'].includes(rawStatus) ? rawStatus : 'available';

  // Build canonical cache key with 15s bucketing for delta sync to eliminate cache fragmentation
  let effectiveSinceTimestamp = '';
  if (rawSinceTimestamp) {
    const parsedTs = new Date(rawSinceTimestamp).getTime();
    if (!isNaN(parsedTs) && parsedTs > 0) {
      effectiveSinceTimestamp = new Date(Math.floor(parsedTs / 15000) * 15000).toISOString();
    } else {
      return new Response(JSON.stringify({ error: 'Invalid sinceTimestamp' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }
  }
  const isDelta = Boolean(effectiveSinceTimestamp);

  const canonicalParams = new URLSearchParams();
  canonicalParams.set('revision', sortBy === 'urgent' && !isDelta ? '444' : '441');
  if (isDelta) {
    canonicalParams.set('since', effectiveSinceTimestamp);
  } else {
    canonicalParams.set('category', category);
    canonicalParams.set('limit', String(limit));
    canonicalParams.set('page', String(page));
    if (searchQuery) canonicalParams.set('searchQuery', searchQuery);
    canonicalParams.set('sortBy', sortBy);
    canonicalParams.set('status', status);
  }
  canonicalParams.sort();
  const canonicalUrl = `${url.origin}/api/listings?${canonicalParams.toString()}`;

  // Check Cloudflare Edge Cache first (3s for delta queries, 6s for public feed)
  const cache = caches.default;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === 'HEAD' ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
    }
  } catch (e) { }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  // Build PostgREST parameters
  const params = new URLSearchParams();
  params.set('select', `${BASE_SELECT_FIELDS},boosted_until,boost_tier`);

  const syncThrough = isDelta ? new Date().toISOString() : null;
  if (effectiveSinceTimestamp) {
    params.set('and', `(updated_at.lte.${syncThrough})`);
    params.set('updated_at', `gt.${effectiveSinceTimestamp}`);
    params.set('status', 'in.(available,sold)');
    params.set('order', 'updated_at.desc,id.desc');
    params.set('limit', '100');
  } else {
    if (status && status !== 'all') {
      params.set('status', status.includes(',') ? `in.(${status})` : `eq.${status}`);
    } else if (!status) {
      params.set('status', 'eq.available');
    }

    if (category && category !== 'All') {
      params.set('category', category === 'Books'
        ? 'in.(Books,"Books & Notes","Textbooks & Notes")' : `eq.${category}`);
    }

    if (searchQuery) {
      const q = searchQuery.replace(/[.,()"'\\;%*_]/g, ' ').replace(/\s+/g, ' ').trim();
      if (q) {
        params.set('or', `(title.ilike.%${q}%,short_description.ilike.%${q}%,category.ilike.%${q}%)`);
      }
    }

    if (sortBy === 'urgent') {
      params.set('boosted_until', `gt.${new Date().toISOString()}`);
      params.set('boost_tier', 'in.(urgent,spotlight_ext)');
      params.set('order', 'boosted_until.desc,created_at.desc.nullslast,id.asc');
    } else if (sortBy === 'price-asc') {
      params.set('order', 'price.asc.nullslast,id.asc');
    } else if (sortBy === 'price-desc') {
      params.set('order', 'price.desc.nullslast,id.asc');
    } else {
      params.set('order', 'created_at.desc.nullslast,id.asc');
    }

    params.set('limit', String(limit));
    params.set('offset', String(offset));
  }

  const targetUrl = `${supabaseHost}/rest/v1/listings?${params.toString()}`;

  try {
    const originHeaders = anonHeaders(anonKey, {
      'Content-Type': 'application/json',
    });
    if (!isDelta && page === 1) {
      originHeaders.Prefer = 'count=exact';
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    let originResponse;
    try {
      originResponse = await fetch(targetUrl, {
        method: 'GET',
        headers: originHeaders,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!originResponse.ok && originResponse.status === 400) {
      const errText = await originResponse.text().catch(() => '');
      if (/boosted_until|boost_tier/i.test(errText)) {
        if (sortBy === 'urgent') {
          return Response.json({ data: [], count: 0 }, { headers: { 'Cache-Control': 'no-store' } });
        }
        params.set('select', BASE_SELECT_FIELDS);
        const retryCtrl = new AbortController();
        const retryTid = setTimeout(() => retryCtrl.abort(), 8000);
        try {
          originResponse = await fetch(`${supabaseHost}/rest/v1/listings?${params.toString()}`, {
            method: 'GET',
            headers: originHeaders,
            signal: retryCtrl.signal,
          });
        } finally {
          clearTimeout(retryTid);
        }
      } else {
        return new Response(JSON.stringify({ error: 'Invalid catalog query' }), {
          status: originResponse.status,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
      }
    }

    if (!originResponse.ok) {
      return new Response(JSON.stringify({ error: 'Catalog service temporarily unavailable' }), {
        status: originResponse.status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const data = await originResponse.json().catch(() => null);
    if (!Array.isArray(data)) {
      return new Response(JSON.stringify({ error: 'Invalid catalog response' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }
    const contentRange = originResponse.headers.get('content-range');
    let totalCount = null;
    if (contentRange && contentRange.includes('/')) {
      const parts = contentRange.split('/');
      if (parts[1] && parts[1] !== '*') {
        totalCount = parseInt(parts[1], 10);
      }
    }

    const payload = JSON.stringify({
      data: data || [],
      count: totalCount,
      syncThrough,
    });

    // ⚡ Ultra-Efficient Real-Time Edge Caching Headers:
    // - Delta Sync: 10s at Cloudflare Edge with 10s stale-while-revalidate (aligned with 15s bucket)
    // - Public Feed: 60s at Cloudflare Edge with 300s (5m) stale-while-revalidate
    const edgeTtl = isDelta ? 10 : 60;
    const swrTtl = isDelta ? 10 : 300;

    const responseHeaders = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': `public, max-age=2, s-maxage=${edgeTtl}, stale-while-revalidate=${swrTtl}`,
      'CDN-Cache-Control': `max-age=${edgeTtl}`,
      'Cloudflare-CDN-Cache-Control': `max-age=${edgeTtl}`,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });

    const response = new Response(payload, {
      status: 200,
      headers: responseHeaders,
    });

    // Store in Cloudflare Edge cache
    if (response.status === 200) {
      try {
        context.waitUntil(cache.put(cacheKey, response.clone()));
      } catch (e) { }
    }

    return request.method === 'HEAD'
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(JSON.stringify({ error: isTimeout ? 'Catalog request timed out' : 'Catalog service unavailable' }), {
      status: isTimeout ? 504 : 502,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}
