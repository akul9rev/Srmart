import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';

// Structural spam-only client pre-check (external spam/phishing links).
// All content/context moderation (18+, irrelevant items, prohibited goods, memes)
// is evaluated contextually by Gemini AI in /api/moderate.
const SPAM_LINK_PATTERNS = [
  /\b(t\.me\/|telegram\.me\/|bit\.ly\/|tinyurl\.com\/|wa\.me\/|whatsapp\.com\/channel)\b/i,
  /\b(crypto\s*signal|forex\s*signal|earn\s*daily\s*₹?\d+|betting\s*id|satta|teen\s*patti\s*cash)\b/i,
];

/**
 * Fast structural pre-check (spam links & repeated-char gibberish) before hitting /api/moderate.
 * Returns { allowed: boolean, reason?: string }.
 */
export function checkPostTextSafety({ title = '', description = '' } = {}) {
  const combined = `${String(title || '').trim()} ${String(description || '').trim()}`.trim();
  if (!combined) {
    return { allowed: false, reason: 'Please enter a valid title and description.' };
  }

  for (const pattern of SPAM_LINK_PATTERNS) {
    if (pattern.test(combined)) {
      return {
        allowed: false,
        reason: 'External spam or promotional links are not allowed on SRMART.',
      };
    }
  }

  // Block keyboard-smash / repeated letter spam (5+ identical letters in a row, e.g. "aaaaa")
  if (/([a-zA-Z])\1{4,}/.test(combined)) {
    return {
      allowed: false,
      reason: 'Please write a genuine product title and description (avoid repeated spam characters).',
    };
  }

  return { allowed: true };
}

/**
 * Checks whether the seller has reached the 3 posts / 24h anti-spam limit.
 * Uses head:true count query (0 row egress).
 */
export async function checkDailyPostLimit(userId) {
  if (!isSupabaseConfigured || !userId) return { allowed: true, count: 0 };
  try {
    const sinceIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error } = await supabase
      .from('listings')
      .select('id', { count: 'exact', head: true })
      .eq('seller_id', userId)
      .gte('created_at', sinceIso);

    if (error) return { allowed: true, count: 0 };
    const total = Number(count || 0);
    if (total >= 3) {
      return {
        allowed: false,
        count: total,
        reason: 'Daily limit reached: you can publish up to 3 listings per 24 hours to prevent spam. Please try again later.',
      };
    }
    return { allowed: true, count: total };
  } catch {
    return { allowed: true, count: 0 };
  }
}

/**
 * Calls Cloudflare Pages Function /api/moderate (Gemini multimodal safety check).
 * Keep uploaded photos if the server may have saved the listing.
 */
export async function moderateListingWithAI(listingId, submission = null) {
  const retry = submission ? { allowed: false, reason: 'Could not confirm publication. Your draft is here. Check MySpace before retrying.' } : { allowed: false, reason: 'Review did not finish. Your listing is private. Select Retry review in MySpace → My Listings.' };
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) return { allowed: false, notPublished: true, reason: 'Sign in again before publishing.' };
    const res = await fetch('/api/moderate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(submission || { listingId }),
      signal: AbortSignal.timeout(45000),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401) return { allowed: false, notPublished: true, reason: 'Sign in again and try again.' };
      if (([400, 403, 404, 409, 413, 422, 429].includes(res.status) || data?.notPublished === true) && typeof data?.error === 'string') {
        return { allowed: false, notPublished: true, reason: data.error };
      }
      return retry;
    }
    if (data?.allowed === true) return { allowed: true, saved: data.saved, status: data.status === 'sold' ? 'sold' : 'available', priceDropScheduled: data.priceDropScheduled === true };
    return data?.allowed === false ? { allowed: false, notPublished: true, reason: data.reason || retry.reason } : retry;
  } catch {
    return retry;
  }
}
