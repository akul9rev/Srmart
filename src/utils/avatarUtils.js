/**
 * Avatar Utilities
 * Permanently prevents Google-hosted auto-generated profile pictures (such as Google OAuth
 * letter circles and OAuth pictures from googleusercontent.com, ggpht.com, google.com, etc.)
 * from overwriting campus user avatars.
 * Custom campus uploads (e.g., Supabase Storage URLs) and base64/blob images are preserved.
 */

/**
 * Checks whether an avatar URL belongs to Google's OAuth / profile picture service.
 * @param {string|null|undefined} url
 * @returns {boolean}
 */
export function isGoogleAvatar(url) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  return (
    lower.includes('google') ||
    lower.includes('ggpht') ||
    lower.includes('gstatic')
  );
}

/**
 * Sanitizes an avatar URL. If it originates from Google, returns null.
 * Otherwise returns the valid custom avatar URL.
 * @param {string|null|undefined} url
 * @returns {string|null}
 */
export function sanitizeAvatar(url) {
  if (!url || typeof url !== 'string') return null;
  const clean = url.trim();
  // Strip Google OAuth letters, base64 data blobs, and oversized strings
  if (!clean || isGoogleAvatar(clean) || clean.startsWith('data:') || clean.length > 2048) {
    return null;
  }
  if (clean.startsWith('/') && !clean.startsWith('//')) {
    return clean;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const isTrusted =
      host.endsWith('.supabase.co') ||
      host === 'srmart.pages.dev' ||
      host.endsWith('.srmart.pages.dev') ||
      host === 'parsewave.ai' ||
      host.endsWith('.parsewave.ai') ||
      host === 'images.unsplash.com' ||
      host.endsWith('.cloudinary.com');
    return isTrusted ? clean : null;
  } catch {
    return null;
  }
}
