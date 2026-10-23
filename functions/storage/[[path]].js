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

  // Derive target Supabase storage URL
  const supabaseHost = env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co';
  const cleanHost = supabaseHost.replace(/\/+$/, '');
  const targetUrl = `${cleanHost}${url.pathname}${url.search}`;

  const cache = caches.default;
  const cacheKey = new Request(url.toString(), request);
  let response = await cache.match(cacheKey);

  if (response) {
    return response;
  }

  // Fetch from Supabase Storage origin
  try {
    const originResponse = await fetch(targetUrl, {
      method: request.method,
      headers: {
        'Accept': request.headers.get('Accept') || 'image/webp,image/*,*/*',
      },
    });

    if (!originResponse.ok) {
      return originResponse;
    }

    // Add aggressive edge and browser caching headers (1 year immutable)
    const newHeaders = new Headers(originResponse.headers);
    newHeaders.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    newHeaders.set('Access-Control-Allow-Origin', '*');
    newHeaders.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

    response = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers: newHeaders,
    });

    // Store in Cloudflare Edge Cache asynchronously
    context.waitUntil(cache.put(cacheKey, response.clone()));

    return response;
  } catch (err) {
    // If edge fetch fails, redirect directly to Supabase storage URL as seamless fallback
    return Response.redirect(targetUrl, 302);
  }
}
