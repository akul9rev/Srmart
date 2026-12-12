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
    if (isProxyableHost && (parsed.pathname.includes('/storage/v1/object/public/') || parsed.pathname.includes('/storage/v1/render/image/public/'))) {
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
