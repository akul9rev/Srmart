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
    lower.includes('googleusercontent.com') ||
    lower.includes('ggpht.com') ||
    lower.includes('google.') ||
    lower.includes('googleapis.com') ||
    lower.includes('gstatic.com') ||
    lower.includes('/google') ||
    lower.includes('google_user')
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
  if (!clean || isGoogleAvatar(clean)) return null;
  return clean;
}
