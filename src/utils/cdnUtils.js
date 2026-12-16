/**
 * CDN URL Resolver & Storage Optimization
 * If VITE_STORAGE_CDN_URL is configured (e.g., Cloudflare free proxy at https://cdn.yourdomain.com),
 * this transparently rewrites direct Supabase Storage URLs to route through the CDN edge cache.
 * If not configured, returns the standard Supabase Storage URL untouched.
 */
export function getOptimizedImageUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (url.startsWith('/') || url.startsWith('data:') || url.includes('placeholder')) return url;

  let cdnBase = typeof import.meta !== 'undefined' && import.meta.env?.VITE_STORAGE_CDN_URL;

  // If deployed on Cloudflare Pages (*.pages.dev, parsewave.ai, or custom domains) without a custom VITE_STORAGE_CDN_URL,
  // automatically route through the native Cloudflare Pages /storage edge proxy!
  if (!cdnBase && typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname;
    const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host.startsWith('192.168.');
    if (!isLocalhost || host.endsWith('.pages.dev') || host.includes('srmart') || host.includes('parsewave')) {
      cdnBase = window.location.origin;
    }
  }

  if (!cdnBase) return url;

  try {
    const parsed = new URL(url);
    const isProxyableHost =
      parsed.hostname.endsWith('.supabase.co') ||
      parsed.hostname === 'srmart.pages.dev' ||
      parsed.hostname.endsWith('.srmart.pages.dev') ||
      parsed.hostname === 'parsewave.ai' ||
      parsed.hostname.endsWith('.parsewave.ai');
    if (isProxyableHost && (parsed.pathname.startsWith('/storage/v1/object/public/listing-images/') || parsed.pathname.startsWith('/storage/v1/render/image/public/listing-images/'))) {
      const cleanCdn = cdnBase.replace(/\/+$/, '');
      const isRenderPath = parsed.pathname.includes('/storage/v1/render/image/public/');
      let cleanSearch = '';
      if (isRenderPath && parsed.search) {
        const srcParams = new URLSearchParams(parsed.search);
        const allowed = new URLSearchParams();
        for (const k of ['width', 'height', 'quality', 'resize', 'format']) {
          const v = srcParams.get(k);
          if (v) allowed.set(k, v);
        }
        const qs = allowed.toString();
        cleanSearch = qs ? `?${qs}` : '';
      }
      return `${cleanCdn}${parsed.pathname}${cleanSearch}`;
    }
  } catch (e) {}

  return url;
}


// Supabase image transformations are not available on every plan. Only opt in
// when explicitly configured; free-tier deployments keep the original WebP URL.
export function getResponsiveListingSources(url) {
  if (import.meta.env?.VITE_ENABLE_IMAGE_TRANSFORMS !== 'true' || typeof url !== 'string') return undefined;
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith('/storage/v1/object/public/listing-images/')) return undefined;
    parsed.pathname = parsed.pathname.replace('/object/public/', '/render/image/public/');
    return [200, 400, 600, 800].map(width => {
      parsed.search = new URLSearchParams({ width: String(width), quality: '75', resize: 'contain' }).toString();
      return `${getOptimizedImageUrl(parsed.href)} ${width}w`;
    }).join(', ');
  } catch { return undefined; }
}
