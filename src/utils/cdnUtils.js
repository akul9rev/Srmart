/**
 * CDN URL Resolver & Storage Optimization
 * If VITE_STORAGE_CDN_URL is configured (e.g., Cloudflare free proxy at https://cdn.yourdomain.com),
 * this transparently rewrites direct Supabase Storage URLs to route through the CDN edge cache.
 * If not configured, returns the standard Supabase Storage URL untouched.
 */
export function getOptimizedImageUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (url.startsWith('/') || url.startsWith('data:') || url.includes('placeholder')) return url;

  const cdnBase = typeof import.meta !== 'undefined' && import.meta.env?.VITE_STORAGE_CDN_URL;
  if (!cdnBase) return url;

  try {
    const parsed = new URL(url);
    if (parsed.hostname.endsWith('.supabase.co') && parsed.pathname.includes('/storage/v1/object/public/')) {
      const cleanCdn = cdnBase.replace(/\/+$/, '');
      return `${cleanCdn}${parsed.pathname}${parsed.search}`;
    }
  } catch (e) {}

  return url;
}
