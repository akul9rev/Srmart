/**
 * Cloudflare Pages Function: Single Listing Detail Edge Cache Proxy
 * Intercepts /api/listing/:slug on Cloudflare Pages
 * Caches product detail pages at Cloudflare Edge nodes with 0 PostgREST bytes billed to Supabase
 */
const BASE_DETAIL_SELECT_COLS =
  'id,seller_id,slug,title,price,category,condition,description,pickup_location,negotiable,status,sold_at,auto_delete_at,specifications,cover_image_url,created_at,updated_at,images:listing_images(image_url,sort_order),seller:profiles!seller_id!left(id,full_name,year_of_study,department,avatar_url)';

export async function onRequest(context) {
  const { request, env, params: routeParams } = context;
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

  const slugParam = Array.isArray(routeParams.slug) ? routeParams.slug.join('/') : (routeParams.slug || '');
  let decodedSlug = String(slugParam);
  try {
    decodedSlug = decodeURIComponent(decodedSlug);
  } catch (e) {
    return new Response(JSON.stringify({ error: 'Invalid slug encoding' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
  const cleanSlug = decodedSlug.replace(/\/+$/, '').replace(/[,()"'\\;%]/g, '').trim();

  if (!cleanSlug) {
    return new Response(JSON.stringify({ error: 'Missing slug' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }

  // Only authenticated explicit no-cache requests bypass Edge cache so anonymous bots cannot drain origin egress.
  const hasBearerAuth = (request.headers.get('Authorization') || '').startsWith('Bearer ');
  const bypassCache =
    hasBearerAuth && (request.headers.get('Cache-Control') || '').toLowerCase().includes('no-cache');
  const canonicalUrl = `${url.origin}/api/listing/${encodeURIComponent(cleanSlug.toLowerCase())}`;
  const cache = caches.default;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });

  if (!bypassCache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        return request.method === 'HEAD' ? new Response(null, { status: cached.status, headers: cached.headers }) : cached;
      }
    } catch (e) {}
  }

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanSlug);
  const selectCols = `${BASE_DETAIL_SELECT_COLS},boosted_until,boost_tier`;

  const params = new URLSearchParams();
  params.set('select', selectCols);
  if (isUuid) {
    params.set('or', `(slug.eq.${cleanSlug},id.eq.${cleanSlug})`);
  } else {
    params.set('slug', `eq.${cleanSlug}`);
  }
  params.set('status', 'in.(available,sold)');
  params.set('limit', '1');

  const targetUrl = `${supabaseHost}/rest/v1/listings?${params.toString()}`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    let originResponse;
    try {
      originResponse = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!originResponse.ok && originResponse.status === 400) {
      const errText = await originResponse.text().catch(() => '');
      if (/boosted_until|boost_tier/i.test(errText)) {
        params.set('select', BASE_DETAIL_SELECT_COLS);
        const retryCtrl = new AbortController();
        const retryTid = setTimeout(() => retryCtrl.abort(), 8000);
        try {
          originResponse = await fetch(`${supabaseHost}/rest/v1/listings?${params.toString()}`, {
            method: 'GET',
            headers: {
              apikey: anonKey,
              Authorization: `Bearer ${anonKey}`,
              'Content-Type': 'application/json',
            },
            signal: retryCtrl.signal,
          });
        } finally {
          clearTimeout(retryTid);
        }
      } else {
        return new Response(JSON.stringify({ error: 'Invalid listing request' }), {
          status: originResponse.status,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
        });
      }
    }

    if (!originResponse.ok) {
      return new Response(JSON.stringify({ error: 'Listing service temporarily unavailable' }), {
        status: originResponse.status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }

    const data = await originResponse.json().catch(() => null);
    if (data === null) {
      return new Response(JSON.stringify({ error: 'Invalid listing response' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
      });
    }
    const item = Array.isArray(data) ? (data[0] || null) : data;

    if (!item) {
      if (bypassCache) {
        try {
          await cache.delete(cacheKey);
          await cache.delete(new Request(`${url.origin}/__seo_product/${encodeURIComponent(cleanSlug.toLowerCase())}`));
        } catch (e) {}
      }
      return new Response(JSON.stringify({ error: 'Not found' }), {
        status: 404,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-store',
        },
      });
    }

    // ⚡ Egress Optimization: Purge any raw base64/blob binary strings recursively from specifications
    const scrubSpecs = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          const val = node[i];
          if (typeof val === 'string' && (/^(data:image\/|blob:)/i.test(val) || (val.length > 2048 && val.includes('base64,')))) {
            // Preserve array indices so originalImages[i] stays aligned with images[i].
            node[i] = null;
          } else if (val && typeof val === 'object') {
            scrubSpecs(val);
          }
        }
        return;
      }
      for (const k of Object.keys(node)) {
        const val = node[k];
        if (typeof val === 'string' && (/^(data:image\/|blob:)/i.test(val) || (val.length > 2048 && val.includes('base64,')))) {
          delete node[k];
        } else if (val && typeof val === 'object') {
          scrubSpecs(val);
          if (Array.isArray(val) && val.length === 0 && k === 'originalImages') {
            delete node[k];
          } else if (!Array.isArray(val) && Object.keys(val).length === 0 && k === 'coverViewImages') {
            delete node[k];
          }
        }
      }
    };
    if (item.specifications && typeof item.specifications === 'object') {
      if (Array.isArray(item.specifications.originalImages)) {
        item.specifications.originalImages = item.specifications.originalImages.map((img) =>
          typeof img === 'string' && !/^(data:|blob:)/i.test(img) && img.length <= 2048 ? img : null
        );
        if (item.specifications.originalImages.every((img) => img === null)) {
          delete item.specifications.originalImages;
        }
      }
      scrubSpecs(item.specifications);
    }

    const response = new Response(JSON.stringify(item), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=0, s-maxage=10',
        'CDN-Cache-Control': 'max-age=10',
        'Cloudflare-CDN-Cache-Control': 'max-age=10',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      },
    });

    if ((!bypassCache || request.method === 'HEAD') && response.status === 200) {
      try {
        context.waitUntil(cache.put(cacheKey, response.clone()));
      } catch (e) {}
    }

    return request.method === 'HEAD'
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(JSON.stringify({ error: isTimeout ? 'Listing request timed out' : 'Listing service unavailable' }), {
      status: isTimeout ? 504 : 502,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
}
