import { supabase } from '../lib/supabaseClient';

export const BOOST_PLANS = {
  urgent: {
    id: 'urgent',
    name: 'Urgent Tag',
    priceInr: 9,
    durationLabel: '7 days',
    description: 'Adds a highlighted URGENT badge to attract quick buyers.',
  },
  quick: {
    id: 'quick',
    name: 'Quick Boost',
    priceInr: 19,
    durationLabel: '24 hours',
    description: 'Enters the top rotating slots in Browse.',
  },
  spotlight: {
    id: 'spotlight',
    name: 'Spotlight',
    priceInr: 49,
    durationLabel: '72 hours',
    description: 'Top of Browse + Home Featured strip + highlighted border.',
  },
};

let razorpayLoaderPromise = null;

/**
 * Lazily loads Razorpay Checkout script only when a seller opens Boost checkout.
 */
export function loadRazorpayCheckoutScript() {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (razorpayLoaderPromise) return razorpayLoaderPromise;

  razorpayLoaderPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => {
      razorpayLoaderPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return razorpayLoaderPromise;
}

/**
 * Starts Razorpay checkout for a listing boost via /api/razorpay/create-order & verify-payment.
 */
export async function startBoostCheckout({ listing, planId, user, onSuccess, onError }) {
  try {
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

    const orderRes = await fetch('/api/razorpay/create-order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        listingId: listing.id,
        planId,
      }),
    });

    const orderPayload = await orderRes.json().catch(() => null);
    if (!orderRes.ok || !orderPayload?.orderId || !orderPayload?.keyId) {
      throw new Error(orderPayload?.error || 'Could not initialize payment order.');
    }

    const plan = BOOST_PLANS[planId];
    const rzp = new window.Razorpay({
      key: orderPayload.keyId,
      amount: orderPayload.amount,
      currency: orderPayload.currency || 'INR',
      name: 'SRMART',
      description: `${plan.name} — ${listing.title || 'Listing Boost'}`,
      order_id: orderPayload.orderId,
      prefill: {
        name: user?.name || '',
        email: user?.email || '',
      },
      theme: {
        color: '#70D100',
      },
      handler: async (response) => {
        try {
          const { data: freshSessionData } = await supabase.auth.getSession();
          const freshToken = freshSessionData?.session?.access_token || accessToken;
          const verifyRes = await fetch('/api/razorpay/verify-payment', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${freshToken}`,
            },
            body: JSON.stringify({
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              listingId: listing.id,
              planId,
            }),
          });
          const verifyPayload = await verifyRes.json().catch(() => null);
          if (!verifyRes.ok || !verifyPayload?.verified) {
            throw new Error(verifyPayload?.error || 'Payment verification failed.');
          }
          onSuccess?.(verifyPayload);
        } catch (verifyErr) {
          onError?.(verifyErr);
        }
      },
    });

    rzp.on('payment.failed', (failure) => {
      const msg = failure?.error?.description || 'Payment failed or was cancelled.';
      onError?.(new Error(msg));
    });

    rzp.open();
  } catch (err) {
    onError?.(err);
  }
}
