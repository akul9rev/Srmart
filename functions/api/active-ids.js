import { anonHeaders } from '../../lib/supabaseHeaders.js';
/**
 * Cloudflare Pages Function: Active Listings IDs Edge Cache Proxy
 * Intercepts /api/active-ids on Cloudflare Pages
 * Caches active available IDs at Cloudflare Edge nodes so cache hits avoid an origin request
 */
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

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

  const cache = caches.default;
  const canonicalUrl = `${url.origin}/api/active-ids`;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === 'HEAD' ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
    }
  } catch (e) {}

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  const baseTargetUrl = `${supabaseHost}/rest/v1/listings?select=id&status=eq.available&order=id.asc`;

  try {
    const fetchPage = async (offset) => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      try {
        return await fetch(`${baseTargetUrl}&limit=1000&offset=${offset}`, {
          method: 'GET',
          headers: anonHeaders(anonKey, {
            ...(offset === 0 ? { Prefer: 'count=exact' } : {}),
            'Content-Type': 'application/json',
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }
    };

    const originResponse = await fetchPage(0);

    if (!originResponse.ok) {
      return new Response(JSON.stringify({ error: 'Catalog index unavailable' }), {
        status: originResponse.status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const firstData = await originResponse.json().catch(() => null);
    if (!Array.isArray(firstData)) {
      return new Response(JSON.stringify({ error: 'Invalid catalog index response' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const totalMatch = originResponse.headers.get('content-range')?.match(/\/(\d+)$/);
    const total = totalMatch ? Number(totalMatch[1]) : null;
    const incomplete = () => {
      const response = Response.json({ complete: false }, {
        headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300', 'Access-Control-Allow-Origin': '*' },
      });
      context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
      return request.method === 'HEAD' ? new Response(null, { headers: response.headers }) : response;
    };
    // Skip the second 1,000 IDs when the catalog already exceeds the index budget.
    if (total >= 2000) return incomplete();
    let combinedData = firstData;
    if (firstData.length === 1000 && total !== 1000) {
      const secondResponse = await fetchPage(1000);
      const secondData = secondResponse.ok ? await secondResponse.json().catch(() => null) : null;
      if (!Array.isArray(secondData)) return Response.json({ error: 'Catalog index unavailable' }, { status: 502 });
      if (secondData.length === 1000) return incomplete();
      combinedData = [...firstData, ...secondData];
    }
    const ids = Array.from(new Set(combinedData.map((row) => String(row.id))));
    // Row caps and changes between pages can leave a partial snapshot.
    if (ids.length !== combinedData.length || (total !== null && ids.length !== total)) return incomplete();

    const response = new Response(JSON.stringify(ids), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=5, s-maxage=60, stale-while-revalidate=180',
        'CDN-Cache-Control': 'max-age=60',
        'Cloudflare-CDN-Cache-Control': 'max-age=60',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      },
    });

    if (response.status === 200) {
      try {
        context.waitUntil(cache.put(cacheKey, response.clone()));
      } catch (e) {}
    }

    return request.method === 'HEAD'
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(JSON.stringify({ error: isTimeout ? 'Catalog index timed out' : 'Catalog index unavailable' }), {
      status: isTimeout ? 504 : 502,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}
