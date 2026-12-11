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

  if (decodedPath.includes('..') || url.pathname.toLowerCase().includes('%2e')) {
    return new Response('Invalid path', { status: 400 });
  }

  // Strictly enforce that the proxy ONLY handles public listing-images objects
  const isAllowedListingPath = 
    decodedPath.startsWith('/storage/v1/object/public/listing-images/') ||
    decodedPath.startsWith('/storage/v1/render/image/public/listing-images/');

  if (!isAllowedListingPath) {
    return new Response('Forbidden: Only public listing images may be proxied.', { status: 403 });
  }

  // Derive target Supabase storage URL & canonicalize query string to prevent cache-busting egress drain
  const supabaseHost = env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co';
  const cleanHost = supabaseHost.replace(/\/+$/, '');
  const isRenderPath = decodedPath.startsWith('/storage/v1/render/image/public/listing-images/');
  let cleanSearch = '';
  if (isRenderPath && url.search) {
    const allowedRenderParams = new URLSearchParams();
    for (const key of ['width', 'height', 'quality', 'resize', 'format']) {
      const val = url.searchParams.get(key);
      if (val) allowedRenderParams.set(key, val);
    }
    const qs = allowedRenderParams.toString();
    cleanSearch = qs ? `?${qs}` : '';
  }
  const targetUrl = `${cleanHost}${url.pathname}${cleanSearch}`;

  const isGet = request.method === 'GET';
  const cache = caches.default;
  const canonicalUrl = `${url.origin}${url.pathname}${cleanSearch}`;
  const cacheKey = new Request(canonicalUrl, { method: 'GET' });

  if (isGet) {
    try {
      const response = await cache.match(cacheKey);
      if (response) {
        return response;
      }
    } catch (e) {}
  }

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
      const errHeaders = new Headers(originResponse.headers);
      errHeaders.set('Access-Control-Allow-Origin', '*');
      return new Response(originResponse.body, {
        status: originResponse.status,
        statusText: originResponse.statusText,
        headers: errHeaders,
      });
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
      context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
    }

    return response;
  } catch (err) {
    // If edge fetch fails, redirect directly to Supabase storage URL as seamless fallback with CORS
    return new Response(null, {
      status: 302,
      headers: {
        Location: targetUrl,
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
}
