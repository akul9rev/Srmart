/**
 * Build Supabase REST headers compatible with both legacy JWT service_role keys
 * and newer opaque `sb_secret_*` keys (which must omit Authorization: Bearer).
 */
export function serviceRoleHeaders(serviceRoleKey, extra = {}) {
  const key = String(serviceRoleKey || '').trim();
  const headers = { apikey: key, ...extra };
  if (key && !key.startsWith('sb_secret_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}
