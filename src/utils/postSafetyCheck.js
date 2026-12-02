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

  // Block keyboard-smash / repeated character spam (5+ identical letters or symbols in a row, e.g. "aaaaa" or "!!!!!")
  if (/([^\d\s])\1{4,}/.test(combined)) {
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
 * Fails open on network/API unavailability so legitimate users are never blocked by outages.
 */
export async function moderateListingWithAI({ title, description, category, images = [] }) {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) return { allowed: true };

    const sampleImages = (Array.isArray(images) ? images : [])
      .filter((img) => typeof img === 'string' && img.trim() && !img.includes('placeholder'))
      .slice(0, 2);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 18000);
    let res;
    try {
      res = await fetch('/api/moderate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          title: String(title || '').trim(),
          description: String(description || '').trim(),
          category: String(category || '').trim(),
          images: sampleImages,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!res.ok) return { allowed: true };
    const data = await res.json().catch(() => null);
    if (data && data.allowed === false) {
      return {
        allowed: false,
        reason: data.reason || 'This listing was flagged by our safety filter and cannot be published.',
      };
    }
    return { allowed: true };
  } catch {
    return { allowed: true };
  }
}
