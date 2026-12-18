// Cloudflare Pages passes the branch name at build time only. Check the
// request host too, including immutable preview deployment URLs.
export function boostEnvironmentMatches(env, request) {
  const key = String(env.RAZORPAY_KEY_ID || '').trim();
  const preview = new URL(request.url).hostname.endsWith('.srmart.pages.dev');
  const test = key.startsWith('rzp_test_');
  if (preview && !test) return false;
  if (!test) return true;
  try {
    const db = new URL(env.VITE_SUPABASE_URL);
    return db.protocol === 'https:' &&
      db.hostname.replace(/\.$/, '') !== 'rnqdoziuhzkwfekkodll.supabase.co';
  } catch {
    return false;
  }
}

export function checkoutConfigured(env, request) {
  return env.ENABLE_PAID_BOOSTS === 'true' && boostEnvironmentMatches(env, request) &&
    ['SUPABASE_SERVICE_ROLE_KEY', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']
      .every(name => Boolean(String(env[name] || '').trim()));
}
