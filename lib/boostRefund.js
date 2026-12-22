import { serviceRoleHeaders } from './supabaseHeaders.js';
const validPaymentId = id => /^pay_[a-zA-Z0-9]+$/.test(id || '');

export async function reconcileBoostRefund({ env, supabaseHost, serviceRoleKey, orderId, paymentId, amount, state, fetchWithTimeout }) {
  if (state === 'submitted' || state === 'refunded' || state === 'failed') return state;
  if (state !== 'pending' || !validPaymentId(paymentId) || !Number.isSafeInteger(amount) || amount <= 0) return null;

  const keyId = String(env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || '').trim();
  if (!keyId || !keySecret) return null;

  const dbHeaders = serviceRoleHeaders(serviceRoleKey, { 'Content-Type': 'application/json' });
  const authorization = `Basic ${btoa(`${keyId}:${keySecret}`)}`;
  const paymentUrl = `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`;
  const recordProcessedRefund = async () => {
    const recorded = await fetchWithTimeout(`${supabaseHost}/rest/v1/rpc/refund_listing_boost_atomically`, {
      method: 'POST', headers: dbHeaders,
      body: JSON.stringify({ p_order_id: orderId, p_payment_id: paymentId }),
    });
    return recorded.ok && (await recorded.json())?.ok ? 'refunded' : null;
  };
  try {
    const paymentResponse = await fetchWithTimeout(paymentUrl, { headers: { Authorization: authorization } });
    const payment = paymentResponse.ok ? await paymentResponse.json() : null;
    if (payment?.id !== paymentId || payment.order_id !== orderId ||
      payment.currency !== 'INR' || Number(payment.amount) !== amount) return null;

    if (payment.status === 'refunded' && Number(payment.amount_refunded) === amount) {
      return await recordProcessedRefund();
    }
    if (payment.status !== 'captured' || Number(payment.amount_refunded) !== 0) return null;

    const refundResponse = await fetchWithTimeout(`${paymentUrl}/refund`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json', 'X-Refund-Idempotency': `srmart-boost-${paymentId}` },
      body: JSON.stringify({ amount, speed: 'normal' }),
    });
    const refund = refundResponse.ok ? await refundResponse.json() : null;
    if (!refund?.id || refund.payment_id !== paymentId || Number(refund.amount) !== amount ||
      !['pending', 'processed', 'failed'].includes(refund.status)) return null;
    if (refund.status === 'processed') return await recordProcessedRefund();

    // A webhook may have already advanced the row. Only update a pending refund.
    const nextState = refund.status === 'failed' ? 'failed' : 'submitted';
    const params = new URLSearchParams({ payment_id: `eq.${paymentId}`, order_id: `eq.${orderId}`, state: 'eq.pending', select: 'state' });
    const recorded = await fetchWithTimeout(`${supabaseHost}/rest/v1/boost_payment_refunds?${params}`, {
      method: 'PATCH', headers: { ...dbHeaders, Prefer: 'return=representation' },
      body: JSON.stringify({ state: nextState, refund_id: refund.id, updated_at: new Date().toISOString() }),
    });
    const rows = recorded.ok ? await recorded.json() : null;
    if (!Array.isArray(rows)) return null;
    if (rows[0]?.state === nextState) return nextState;

    params.delete('state');
    const latest = await fetchWithTimeout(`${supabaseHost}/rest/v1/boost_payment_refunds?${params}`, { headers: dbHeaders });
    const current = latest.ok ? (await latest.json())?.[0]?.state : null;
    return ['submitted', 'refunded', 'failed'].includes(current) ? current : null;
  } catch {
    return null;
  }
}
