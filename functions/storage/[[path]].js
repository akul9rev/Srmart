/**
 * Cloudflare Pages Function: Edge Storage CDN Proxy
 * Intercepts requests to /storage/v1/object/public/* on srmart.pages.dev
 * Caches Supabase images at Cloudflare Edge nodes (Chennai/Mumbai) with 0 bytes billed to Supabase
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

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }

  // Block directory traversal and SSRF attempts
  let decodedPath = '';
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch (e) {
    return new Response('Invalid path encoding', { status: 400 });
  }

  const lowerRawPath = url.pathname.toLowerCase();
  if (
    decodedPath.includes('..') ||
    decodedPath.includes('\\') ||
    /[?#\x00-\x1f\x7f]/.test(decodedPath) ||
    lowerRawPath.includes('%2e') ||
    lowerRawPath.includes('%25') ||
    lowerRawPath.includes('%3f') ||
    lowerRawPath.includes('%23')
  ) {
    return new Response('Invalid path', { status: 400 });
  }

  // Strictly enforce that the proxy ONLY handles public listing-images objects
  const isAllowedListingPath =
    decodedPath.startsWith('/storage/v1/object/public/listing-images/') ||
    decodedPath.startsWith('/storage/v1/render/image/public/listing-images/');

  if (!isAllowedListingPath) {
    return new Response('Forbidden: Only public listing images may be proxied.', { status: 403 });
  }

  // Chat attachments must go through the authenticated photo endpoint, even on cache hits.
  if (/\/listing-images\/[0-9a-f-]{36}\/chat(?:\/|$)/i.test(decodedPath.replace(/\/{2,}/g, '/'))) {
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  // Derive target Supabase storage URL & canonicalize query string to prevent cache-busting egress drain
  const supabaseHost = env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co';
  const cleanHost = supabaseHost.replace(/\/+$/, '');
  const isRenderPath = decodedPath.startsWith('/storage/v1/render/image/public/listing-images/');
  let cleanSearch = '';
  if (isRenderPath && url.search) {
    const allowedRenderParams = new URLSearchParams();
    const w = parseInt(url.searchParams.get('width') || '', 10);
    const h = parseInt(url.searchParams.get('height') || '', 10);
    const q = parseInt(url.searchParams.get('quality') || '', 10);
    const resize = (url.searchParams.get('resize') || '').toLowerCase();
    const format = (url.searchParams.get('format') || '').toLowerCase();
    // Clamp/quantize transforms to standard steps to prevent cache-busting transform quota drain
    const quantizeSize = (n) => (Number.isFinite(n) && n >= 64 && n <= 1200 ? Math.min(1200, Math.ceil(n / 100) * 100) : null);
    const qw = quantizeSize(w);
    const qh = quantizeSize(h);
    if (qw) allowedRenderParams.set('width', String(qw));
    if (qh) allowedRenderParams.set('height', String(qh));
    if (Number.isFinite(q) && q >= 40 && q <= 90) allowedRenderParams.set('quality', String(Math.round(q / 5) * 5));
    if (['cover', 'contain', 'fill'].includes(resize)) allowedRenderParams.set('resize', resize);
    if (['origin', 'webp'].includes(format)) allowedRenderParams.set('format', format);
    const qs = allowedRenderParams.toString();
    cleanSearch = qs ? `?${qs}` : '';
  }
  const normalizedPathname = decodedPath.replace(/\/{2,}/g, '/');
  const targetUrl = `${cleanHost}${normalizedPathname}${cleanSearch}`;

  const isGet = request.method === 'GET';
  const cache = caches.default;
  const canonicalUrl = `${url.origin}${normalizedPathname}${cleanSearch}`;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });

  try {
    const response = await cache.match(cacheKey);
    if (response) {
      return isGet
        ? response
        : new Response(null, { status: response.status, headers: response.headers });
    }
  } catch (e) { }

  // Fetch from Supabase Storage origin
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    let originResponse;
    try {
      originResponse = await fetch(targetUrl, {
        method: request.method,
        headers: {
          'Accept': request.headers.get('Accept') || 'image/webp,image/*,*/*',
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!originResponse.ok) {
      if (isRenderPath) {
        originResponse.body?.cancel?.().catch(() => { });
        const fallback = `${url.origin}${normalizedPathname.replace('/render/image/public/', '/object/public/')}`;
        return new Response(null, { status: 302, headers: { Location: fallback, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
      }
      if (originResponse.status === 429 || originResponse.status >= 500) {
        originResponse.body?.cancel?.().catch(() => { });
        return new Response('Storage temporarily unavailable', {
          status: 503,
          headers: {
            'Retry-After': '5',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }
      const errHeaders = new Headers(originResponse.headers);
      errHeaders.set('Access-Control-Allow-Origin', '*');
      if (originResponse.status === 404) {
        errHeaders.set('Cache-Control', 'public, max-age=15, s-maxage=30');
        const notFoundRes = new Response(originResponse.body, {
          status: 404,
          statusText: originResponse.statusText,
          headers: errHeaders,
        });
        if (request.method === 'GET') {
          context.waitUntil(cache.put(cacheKey, notFoundRes.clone()).catch(() => { }));
        }
        return notFoundRes;
      }
      return new Response(originResponse.body, {
        status: originResponse.status,
        statusText: originResponse.statusText,
        headers: errHeaders,
      });
    }

    // Only proxy safe raster image responses
    const originType = (originResponse.headers.get('content-type') || '').toLowerCase();
    if (!originType || !originType.startsWith('image/') || originType.includes('svg')) {
      originResponse.body?.cancel?.().catch(() => { });
      return new Response('Forbidden media type', { status: 403 });
    }

    // Add strong edge caching (1 year) and long-lived immutable browser caching (30 days) to conserve Function hits
    const newHeaders = new Headers(originResponse.headers);
    newHeaders.set('Cache-Control', 'public, max-age=2592000, s-maxage=31536000, immutable, stale-while-revalidate=86400');
    newHeaders.set('CDN-Cache-Control', 'max-age=31536000');
    newHeaders.set('Cloudflare-CDN-Cache-Control', 'max-age=31536000');
    newHeaders.set('Access-Control-Allow-Origin', '*');
    newHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    newHeaders.set('X-Content-Type-Options', 'nosniff');
    newHeaders.set('Referrer-Policy', 'strict-origin-when-cross-origin');

    const response = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers: newHeaders,
    });

    // Store in Cloudflare Edge Cache asynchronously (GET and 200 OK only)
    if (isGet && response.status === 200 && context.waitUntil) {
      context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => { }));
    }

    return response;
  } catch (err) {
    // If edge fetch fails, redirect directly to Supabase storage URL as seamless fallback with CORS
    return new Response(null, {
      status: 302,
      headers: {
        Location: isRenderPath ? url.origin + normalizedPathname.replace('/render/image/public/', '/object/public/') : targetUrl,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
}
