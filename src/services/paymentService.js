import { supabase } from '../lib/supabaseClient';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '../utils/safeStorage';

const PENDING_BOOST_STORAGE_KEY_PREFIX = 'srmart_pending_boost_verification_';

export const BOOST_PLANS = {
  urgent: {
    id: 'urgent',
    name: 'Urgent Tag',
    priceInr: 9,
    durationHours: 24 * 7,
    durationLabel: '7 days',
    slotCap: null,
    description: 'Blue animated border & Urgent badge in Browse (no ranking advantage).',
  },
  spotlight: {
    id: 'spotlight',
    name: 'Spotlight',
    priceInr: 19,
    durationHours: 24 * 3,
    durationLabel: '3 days',
    slotCap: null,
    description: 'Golden card styling, rotating Homepage showcase & subtle golden Browse look.',
  },
  spotlight_ext: {
    id: 'spotlight_ext',
    name: 'Spotlight Extended',
    priceInr: 29,
    durationHours: 24 * 5,
    durationLabel: '5 days',
    slotCap: null,
    description: 'Identical Spotlight benefits extended to 5 days.',
  },
};

export const LEGACY_BOOST_PLANS = {
  quick: {
    id: 'quick',
    name: 'Boost',
    priceInr: 19,
    durationHours: 48,
    durationLabel: '48 hours',
    slotCap: null,
    description: 'Priority visibility boost.',
  },
};

export const BOOST_PLAN_PRIORITY = {
  spotlight_ext: 2,
  spotlight: 2,
  quick: 1,
  urgent: 0,
};

const MAX_EXTENSION_BASE_MS = 23 * 24 * 60 * 60 * 1000;

/**
 * Computes exact projected expiry timestamp matching backend activation & SQL extension rules.
 */
export function getProjectedBoostExpiry(listing, planId, nowMs = Date.now()) {
  const plan = BOOST_PLANS[planId];
  if (!plan) return null;
  const active = getActiveBoostInfo(listing, nowMs);
  const isSpotlightFamily = (id) => id === 'spotlight' || id === 'spotlight_ext';
  const isSamePlanRenewal = Boolean(
    active.isActive &&
    Number.isFinite(active.boostedUntilMs) &&
    (active.tier === plan.id || (isSpotlightFamily(active.tier) && isSpotlightFamily(plan.id)))
  );
  const isCappedExtension = isSamePlanRenewal && active.boostedUntilMs > nowMs + MAX_EXTENSION_BASE_MS;
  const baseMs = isSamePlanRenewal
    ? Math.min(active.boostedUntilMs, nowMs + MAX_EXTENSION_BASE_MS)
    : nowMs;
  return {
    isActive: active.isActive,
    currentTier: active.tier,
    currentUntilMs: active.boostedUntilMs,
    isSamePlanRenewal,
    isPlanChange: Boolean(active.isActive && !isSamePlanRenewal),
    isCappedExtension,
    projectedUntilMs: baseMs + plan.durationHours * 60 * 60 * 1000,
  };
}

/**
 * Fetches live category boost slot availability from Cloudflare Pages /api/razorpay/availability.
 */
export async function fetchBoostPlanAvailability(listing) {
  if (!listing?.id && !listing?.category) return null;
  const params = new URLSearchParams();
  if (listing?.id) params.set('listingId', String(listing.id));
  if (listing?.category) params.set('category', String(listing.category));
  const res = await fetchWithTimeout(`/api/razorpay/availability?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  }, 6000);
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || 'Could not check category availability.');
  }
  return payload;
}

/**
 * Evaluates whether a listing currently has an active, non-expired paid boost.
 */
export function getActiveBoostInfo(listing, nowMs = Date.now()) {
  if (!listing || typeof listing !== 'object') {
    return {
      isActive: false,
      tier: null,
      plan: null,
      boostedUntilMs: null,
      isSpotlight: false,
      hasActiveUrgent: false,
    };
  }
  const status = String(listing.status || 'available').toLowerCase().trim();
  if (status !== 'available' || listing.isSold || listing.sold_at || listing.isDeleted) {
    return {
      isActive: false,
      tier: null,
      plan: null,
      boostedUntilMs: null,
      isSpotlight: false,
      hasActiveUrgent: false,
    };
  }
  const rawUntil = listing.boosted_until || listing.boostedUntil || null;
  const rawTier = listing.boost_tier || listing.boostTier || null;
  const tier = rawTier ? String(rawTier).toLowerCase().trim() : '';
  const plan = tier ? (BOOST_PLANS[tier] || LEGACY_BOOST_PLANS[tier] || null) : null;
  const untilMs = rawUntil ? new Date(rawUntil).getTime() : NaN;
  const hasActiveTier = Boolean(plan && Number.isFinite(untilMs) && untilMs > nowMs);

  if (!hasActiveTier) {
    return {
      isActive: false,
      tier: null,
      plan: null,
      boostedUntilMs: null,
      isSpotlight: false,
      hasActiveUrgent: false,
    };
  }

  const isSpotlightTier = tier === 'spotlight' || tier === 'spotlight_ext';

  return {
    isActive: true,
    tier,
    plan,
    boostedUntilMs: untilMs,
    isSpotlight: isSpotlightTier,
    hasActiveUrgent: tier === 'urgent' || tier === 'spotlight_ext',
    badgeLabel: isSpotlightTier ? 'Spotlight' : tier === 'quick' ? 'Boosted' : 'Urgent',
  };
}

let razorpayLoaderPromise = null;

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...options,
      signal: controller ? controller.signal : undefined,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Request timed out. Please check your internet connection and try again.');
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function getPendingBoostVerification(listingId) {
  if (typeof sessionStorage === 'undefined' || !listingId) return null;
  try {
    const key = `${PENDING_BOOST_STORAGE_KEY_PREFIX}${String(listingId)}`;
    const raw = safeStorageGet(sessionStorage, key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || String(parsed.listingId) !== String(listingId) || !parsed.razorpay_payment_id) {
      return null;
    }
    // Expire pending proof after 2 hours
    if (parsed.savedAt && Date.now() - parsed.savedAt > 2 * 60 * 60 * 1000) {
      safeStorageRemove(sessionStorage, key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingBoostVerification(payload) {
  if (typeof sessionStorage === 'undefined' || !payload?.listingId || !payload?.razorpay_payment_id) return;
  const key = `${PENDING_BOOST_STORAGE_KEY_PREFIX}${String(payload.listingId)}`;
  safeStorageSet(sessionStorage, key, JSON.stringify({ ...payload, savedAt: Date.now() }));
}

export function clearPendingBoostVerification(listingId = null) {
  if (typeof sessionStorage === 'undefined' || !listingId) return;
  safeStorageRemove(sessionStorage, `${PENDING_BOOST_STORAGE_KEY_PREFIX}${String(listingId)}`);
}

/**
 * Lazily loads Razorpay Checkout script only when a seller opens Boost checkout.
 */
export function loadRazorpayCheckoutScript() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve(false);
  if (razorpayLoaderPromise) return razorpayLoaderPromise;

  razorpayLoaderPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;

    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(tid);
      if (!ok) {
        razorpayLoaderPromise = null;
        try {
          if (script.parentNode) script.parentNode.removeChild(script);
        } catch {}
      }
      resolve(ok);
    };

    const tid = setTimeout(() => finish(false), 12000);
    script.onload = () => finish(Boolean(window.Razorpay));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
  });

  return razorpayLoaderPromise;
}

/**
 * Verifies a captured Razorpay payment against /api/razorpay/verify-payment with bounded retry.
 */
export async function verifyBoostPayment(pendingPayload, { retries = 1, fallbackAccessToken = null } = {}) {
  if (!pendingPayload?.razorpay_order_id || !pendingPayload?.razorpay_payment_id || !pendingPayload?.razorpay_signature) {
    throw new Error('Missing payment proof details.');
  }
  // A mobile payment can finish while the browser is still offline.
  savePendingBoostVerification(pendingPayload);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error("You're offline. Reconnect and tap Retry Verification — do not pay again.");
    offlineErr.pendingVerification = pendingPayload;
    throw offlineErr;
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { data: freshSessionData } = await supabase.auth.getSession();
      const freshToken = freshSessionData?.session?.access_token || fallbackAccessToken;
      if (!freshToken) {
        const authErr = new Error('Please sign in again and tap Retry Verification to activate your boost.');
        authErr.pendingVerification = pendingPayload;
        throw authErr;
      }

      const verifyRes = await fetchWithTimeout('/api/razorpay/verify-payment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({
          razorpay_order_id: pendingPayload.razorpay_order_id,
          razorpay_payment_id: pendingPayload.razorpay_payment_id,
          razorpay_signature: pendingPayload.razorpay_signature,
          listingId: pendingPayload.listingId,
          planId: pendingPayload.planId,
        }),
      }, 12000);

      const verifyPayload = await verifyRes.json().catch(() => null);
      if (!verifyRes.ok || !verifyPayload?.verified) {
        const err = new Error(verifyPayload?.error || 'Payment verification failed. Tap Retry Verification.');
        err.status = verifyRes.status;
        if (['refunded', 'partial_refund', 'failed'].includes(verifyPayload?.refundState)) {
          clearPendingBoostVerification(pendingPayload.listingId);
          err.paymentRefunded = verifyPayload.refundState === 'refunded';
          err.refundState = verifyPayload.refundState;
        } else {
          err.pendingVerification = pendingPayload;
        }
        // Retry only on transient 5xx/504 server responses
        if (verifyRes.status >= 500 && attempt < retries) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
        throw err;
      }

      clearPendingBoostVerification(pendingPayload.listingId);
      return verifyPayload;
    } catch (err) {
      lastErr = err;
      if (!err.pendingVerification && !err.paymentRefunded && !['partial_refund', 'failed'].includes(err.refundState)) {
        err.pendingVerification = pendingPayload;
      }
      const isRetryable = (!err.status || err.status >= 500) && attempt < retries;
      if (isRetryable && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Payment verification failed.');
}

/**
 * Starts Razorpay checkout for a listing boost via /api/razorpay/create-order & verify-payment.
 */
export async function startBoostCheckout({ listing, planId, user, onSuccess, onError, onDismiss, onStageChange }) {
  let settled = false;
  let handlerCalled = false;
  let lastAttemptError = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error("You're offline. Connect to Wi-Fi or mobile data and try again.");
    }
    if (!listing?.id || !BOOST_PLANS[planId]) {
      throw new Error('Invalid listing or boost plan.');
    }

    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) {
      throw new Error('Please sign in again before boosting your listing.');
    }

    const scriptLoaded = await loadRazorpayCheckoutScript();
    if (!scriptLoaded) {
      throw new Error('Could not load Razorpay Checkout. Please check your connection and try again.');
    }

    const orderRes = await fetchWithTimeout('/api/razorpay/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        listingId: listing.id,
        planId,
      }),
    }, 12000);

    const orderPayload = await orderRes.json().catch(() => null);
    const resolvedOrderId = orderPayload?.order_id || orderPayload?.orderId;
    const resolvedKeyId = orderPayload?.keyId || import.meta.env.VITE_RAZORPAY_KEY_ID;
    if (!orderRes.ok || !resolvedOrderId || !resolvedKeyId) {
      const orderErr = new Error(orderPayload?.error || 'Could not initialize payment order.');
      orderErr.status = orderRes.status;
      throw orderErr;
    }

    const plan = BOOST_PLANS[planId];
    const rzp = new window.Razorpay({
      key: resolvedKeyId,
      amount: orderPayload.amount,
      currency: orderPayload.currency || 'INR',
      name: 'SRMART',
      description: `${plan.name} — ${listing.title || 'Listing Boost'}`,
      order_id: resolvedOrderId,
      prefill: {
        name: user?.name || '',
        email: user?.email || '',
      },
      theme: {
        color: '#70D100',
      },
      modal: {
        ondismiss: () => {
          // Delay briefly so mobile UPI flows firing ondismiss right before handler never swallow payment verification
          setTimeout(() => {
            if (!handlerCalled && !settled) {
              settled = true;
              if (lastAttemptError) onError?.(lastAttemptError);
              else onDismiss?.();
            }
          }, 350);
        },
      },
      handler: async (response) => {
        if (handlerCalled) return;
        handlerCalled = true;
        settled = true;
        const pendingPayload = {
          razorpay_order_id: response.razorpay_order_id,
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_signature: response.razorpay_signature,
          listingId: listing.id,
          planId,
        };
        try {
          onStageChange?.('verifying');
          const verifyPayload = await verifyBoostPayment(pendingPayload, {
            retries: 1,
            fallbackAccessToken: accessToken,
          });
          onSuccess?.(verifyPayload, pendingPayload);
        } catch (verifyErr) {
          onError?.(verifyErr);
        }
      },
    });

    rzp.on('payment.failed', (failure) => {
      // Razorpay keeps Checkout open after an unsuccessful attempt. A retry
      // in that same dialog can still succeed, so keep the order locked.
      if (handlerCalled || settled) return;
      lastAttemptError = new Error(failure?.error?.description || 'Payment failed or was cancelled.');
    });

    try {
      onStageChange?.('checkout');
      rzp.open();
    } catch (openErr) {
      throw new Error(openErr?.message || 'Unable to open Razorpay Checkout window.');
    }
  } catch (err) {
    if (!settled && !handlerCalled) {
      settled = true;
      onError?.(err);
    }
  }
}
