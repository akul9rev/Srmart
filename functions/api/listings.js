/**
 * Cloudflare Pages Function: Public Listings Feed Edge Cache Proxy
 * Intercepts /api/listings on Cloudflare Pages
 * Caches marketplace feeds at Cloudflare Edge nodes (Chennai/Mumbai) with 0 PostgREST bytes billed to Supabase
 */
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

  if (request.method !== 'GET') {
    return new Response('Method not allowed', { status: 405 });
  }

  const isDelta = Boolean(url.searchParams.get('sinceTimestamp'));

  // Check Cloudflare Edge Cache first (delta queries always query real-time to reflect new items instantly)
  const cache = caches.default;
  const cacheKey = new Request(url.toString(), request);
  const bypassCache = isDelta || request.headers.get('cache-control')?.includes('no-cache');

  if (!bypassCache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        return cached;
      }
    } catch (e) {}
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10));
  const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '18', 10)));
  const offset = (page - 1) * limit;
  const category = url.searchParams.get('category') || 'All';
  const searchQuery = (url.searchParams.get('searchQuery') || '').trim();
  const sortBy = url.searchParams.get('sortBy') || 'recent';
  const status = url.searchParams.get('status') || 'available';
  const sinceTimestamp = url.searchParams.get('sinceTimestamp');

  // Build PostgREST parameters
  const params = new URLSearchParams();
  params.set(
    'select',
    'id,seller_id,slug,title,price,category,condition,short_description,pickup_location,negotiable,status,sold_at,auto_delete_at,cover_image_url,created_at,updated_at,seller:profiles!seller_id!left(id,full_name,year_of_study,department,avatar_url)'
  );

  if (sinceTimestamp) {
    params.set('updated_at', `gt.${sinceTimestamp}`);
    params.set('limit', '100');
  } else {
    if (status && status !== 'all') {
      params.set('status', `eq.${status}`);
    } else if (!status) {
      params.set('status', 'eq.available');
    }

    if (category && category !== 'All') {
      params.set('category', `eq.${category}`);
    }

    if (searchQuery) {
      const q = searchQuery.replace(/[.,()"'\\;%]/g, ' ').replace(/\s+/g, ' ').trim();
      if (q) {
        params.set('or', `(title.ilike.%${q}%,short_description.ilike.%${q}%,category.ilike.%${q}%)`);
      }
    }

    if (sortBy === 'price-asc') {
      params.set('order', 'price.asc.nullslast');
    } else if (sortBy === 'price-desc') {
      params.set('order', 'price.desc.nullslast');
    } else {
      params.set('order', 'created_at.desc.nullslast');
    }

    params.set('limit', String(limit));
    params.set('offset', String(offset));
  }

  const targetUrl = `${supabaseHost}/rest/v1/listings?${params.toString()}`;

  try {
    const originResponse = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
        Prefer: 'count=exact',
      },
    });

    if (!originResponse.ok) {
      return new Response(originResponse.body, {
        status: originResponse.status,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }

    const data = await originResponse.json();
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
      count: totalCount !== null ? totalCount : (data || []).length,
    });

    // ⚡ Real-Time Edge Caching Headers:
    // - Delta Sync: real-time (0s edge cache) so newly published listings appear instantly
    // - Public Feed: 6s at Cloudflare Edge with 12s stale-while-revalidate for near-instant (6s) global propagation
    const responseHeaders = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      ...(isDelta
        ? {
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'CDN-Cache-Control': 'no-store',
            'Cloudflare-CDN-Cache-Control': 'no-store',
          }
        : {
            'Cache-Control': 'public, max-age=2, s-maxage=6, stale-while-revalidate=12',
            'CDN-Cache-Control': 'max-age=6',
            'Cloudflare-CDN-Cache-Control': 'max-age=6',
          }),
    });

    const response = new Response(payload, {
      status: 200,
      headers: responseHeaders,
    });

    // Store in Cloudflare Edge cache only for public feeds (never for delta syncs)
    if (!bypassCache && !isDelta && response.status === 200) {
      try {
        context.waitUntil(cache.put(cacheKey, response.clone()));
      } catch (e) {}
    }

    return response;
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 502,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}
