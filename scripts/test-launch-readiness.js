import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { onRequest as moderate } from '../functions/api/moderate.js';
import { onRequest as webhook } from '../functions/api/razorpay/webhook.js';
import { onRequest as activeIds } from '../functions/api/active-ids.js';
import { onRequest as createOrder } from '../functions/api/razorpay/create-order.js';
import { onRequestGet as boostAvailability } from '../functions/api/razorpay/availability.js';

const host = 'https://listing.test';
const listingId = '24420443-1f9a-45e8-9329-8637458f7770';
const ownerId = 'ef121a82-6f59-4ffd-a865-4b831cfd7cb2';
const photos = Array.from({ length: 5 }, (_, i) => ({
  image_url: `${host}/storage/v1/object/public/listing-images/test/image-${i}.webp`,
}));
const version = '2026-12-16T12:00:00.001Z';
const env = {
  VITE_SUPABASE_URL: host,
  VITE_SUPABASE_ANON_KEY: 'fake-public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
  GEMINI_API_KEY: 'fake-review-key',
  RAZORPAY_WEBHOOK_SECRET: 'fake-webhook-signing-key',
  RAZORPAY_KEY_ID: 'fake-provider-id',
  RAZORPAY_KEY_SECRET: 'fake-provider-key',
};
const reviewRequest = () => ({
  env,
  request: new Request('https://srmart.test/api/moderate', {
    method: 'POST',
    headers: { Authorization: 'Bearer fake-user-token' },
    body: JSON.stringify({ listingId }),
  }),
});

function mockReview(t, { verdict, approve, restoreSold = false, reserved = true } = {}) {
  let photoCount = 0;
  let approvals = 0;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: ownerId });
    if (url.pathname === '/rest/v1/listings') {
      assert.equal(url.searchParams.get('seller_id'), `eq.${ownerId}`);
      return Response.json([{
        id: listingId, title: 'Textbook', description: 'Used textbook',
        status: 'pending_review', updated_at: version, listing_images: photos,
        review_restore_sold: restoreSold,
        specifications: { coverViewImages: { 0: photos[0].image_url, cardThumbnail: '/images/placeholder.svg' } },
      }]);
    }
    if (url.pathname.includes('/listing-images/')) {
      photoCount++;
      return new Response(Uint8Array.of(1, 2, 3), { headers: { 'Content-Type': 'image/webp' } });
    }
    if (url.hostname === 'generativelanguage.googleapis.com') {
      assert.equal(JSON.parse(options.body).contents[0].parts.filter(part => part.inlineData).length, 5);
      if (verdict === undefined) return new Response(null, { status: 503 });
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(verdict) }] } }] });
    }
    if (url.pathname.endsWith('/reserve_listing_review')) return Response.json(reserved);
    if (url.pathname.endsWith('/complete_listing_review')) {
      approvals++;
      assert.deepEqual(JSON.parse(options.body), { p_id: listingId, p_owner: ownerId, p_version: version });
      return Response.json(approve);
    }
    assert.fail(`Unexpected request to ${url.hostname}${url.pathname}`);
  });
  return () => ({ photoCount, approvals });
}

test('a successful review returns the listing to its sold state', async t => {
  const counts = mockReview(t, { verdict: { allowed: true }, approve: true, restoreSold: true });
  const response = await moderate(reviewRequest());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'sold');
  assert.deepEqual(counts(), { photoCount: 5, approvals: 1 });
});

test('moderation quota stops image and model requests', async t => {
  const counts = mockReview(t, { reserved: false });
  assert.equal((await moderate(reviewRequest())).status, 429);
  assert.deepEqual(counts(), { photoCount: 0, approvals: 0 });
});

test('publishing reviews all five saved photos and approves the version it examined', async (t) => {
  const counts = mockReview(t, { verdict: { allowed: true }, approve: true });
  const response = await moderate(reviewRequest());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).allowed, true);
  assert.deepEqual(counts(), { photoCount: 5, approvals: 1 });
});

test('provider outage still checks the stored version before publication', async t => {
  const counts = mockReview(t, { approve: true });
  const result = await moderate(reviewRequest());
  assert.equal((await result.json()).category, 'unchecked');
  assert.equal(counts().approvals, 1);
});

test('a changed listing cannot use an old moderation approval', async (t) => {
  mockReview(t, { verdict: { allowed: true }, approve: false });
  assert.equal((await moderate(reviewRequest())).status, 409);
});

const refundRequest = () => {
  const body = JSON.stringify({ event: 'refund.processed', payload: { refund: { entity: { payment_id: 'pay_test' } } } });
  return {
    env,
    request: new Request('https://srmart.test/api/razorpay/webhook', {
      method: 'POST',
      headers: { 'X-Razorpay-Signature': createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex') },
      body,
    }),
  };
};

test('refund webhook leaves a failed atomic write retryable', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (new URL(input).hostname === 'api.razorpay.com') {
      return Response.json({ id: 'pay_test', order_id: 'order_test', amount: 900, amount_refunded: 900 });
    }
    assert.equal(new URL(input).pathname, '/rest/v1/rpc/refund_listing_boost_atomically');
    assert.deepEqual(JSON.parse(options.body), { p_order_id: 'order_test', p_payment_id: 'pay_test' });
    return new Response(null, { status: 500 });
  });
  assert.equal((await webhook(refundRequest())).status, 503);
});

test('partial refund preserves paid entitlement', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ id: 'pay_test', order_id: 'order_test', amount: 900, amount_refunded: 400 }));
  const response = await webhook(refundRequest());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).partialRefund, true);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('a signed failed refund records operator review and never reopens a completed refund', async (t) => {
  const refund = { id: 'rfnd_test', payment_id: 'pay_test', currency: 'INR', amount: 900 };
  const body = JSON.stringify({ event: 'refund.failed', payload: { refund: { entity: refund } } });
  const headers = {
    'X-Razorpay-Signature': createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex'),
  };
  let state = 'pending';
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, '/rest/v1/boost_payment_refunds');
    assert.equal(url.searchParams.get('payment_id'), 'eq.pay_test');
    assert.equal(url.searchParams.get('amount_paise'), 'eq.900');
    assert.equal(url.searchParams.get('or'), '(and(state.eq.pending,refund_id.is.null),and(state.eq.submitted,refund_id.eq.rfnd_test))');
    assert.equal(options.method, 'PATCH');
    assert.equal(JSON.parse(options.body).state, 'failed');
    if (state === 'refunded' || state === 'failed') return Response.json([]);
    state = 'failed';
    return Response.json([{ payment_id: refund.payment_id }]);
  });
  const handle = () => webhook({
    env, request: new Request('https://srmart.test/api/razorpay/webhook', { method: 'POST', headers, body }),
  });
  assert.equal((await (await handle()).json()).failedRefundRecorded, true);
  assert.equal((await (await handle()).json()).failedRefundRecorded, false);
  state = 'refunded';
  assert.equal((await (await handle()).json()).failedRefundRecorded, false);
  assert.equal(state, 'refunded');
});

test('new boost orders stay off until release configuration enables them', async () => {
  const response = await createOrder({ env, request: new Request('https://srmart.test/api/razorpay/create-order', { method: 'POST' }) });
  assert.equal(response.status, 503);
});

const captureRequest = () => {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: {
    id: 'pay_test', order_id: 'order_test', amount: 900, currency: 'INR', status: 'captured',
  } } } });
  return {
    env,
    request: new Request('https://srmart.test/api/razorpay/webhook', {
      method: 'POST',
      headers: { 'X-Razorpay-Signature': createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex') },
      body,
    }),
  };
};

test('unavailable listing refunds retry with the same key and stop after submission', async t => {
  const refundKeys = [];
  let state = 'pending';
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    switch (url.pathname) {
      case '/rest/v1/boost_orders':
        return Response.json([{ user_id: ownerId, listing_id: null, checkout_listing_id: listingId,
          plan_id: 'urgent', amount_paise: 900, currency: 'INR' }]);
      case '/rest/v1/rpc/activate_listing_boost_atomically':
        assert.equal(JSON.parse(options.body).p_listing_id, listingId);
        return Response.json({ ok: false, refund_state: state });
      case '/v1/payments/pay_test':
        return Response.json({ id: 'pay_test', order_id: 'order_test', amount: 900, amount_refunded: 0, currency: 'INR', status: 'captured' });
      case '/v1/payments/pay_test/refund':
        refundKeys.push(options.headers['X-Refund-Idempotency']);
        assert.deepEqual(JSON.parse(options.body), { amount: 900, speed: 'normal' });
        if (refundKeys.length === 1) throw new Error('Simulated provider timeout');
        return Response.json({ id: 'rfnd_test', payment_id: 'pay_test', amount: 900, status: 'pending' });
      case '/rest/v1/boost_payment_refunds':
        assert.equal(url.searchParams.get('state'), 'eq.pending');
        state = JSON.parse(options.body).state;
        return Response.json([{ state }]);
      default:
        assert.fail(`Unexpected request to ${url.pathname}`);
    }
  });
  assert.equal((await webhook(captureRequest())).status, 503);
  assert.equal((await (await webhook(captureRequest())).json()).refundState, 'submitted');
  assert.equal((await (await webhook(captureRequest())).json()).refundState, 'submitted');
  assert.deepEqual(refundKeys, ['srmart-boost-pay_test', 'srmart-boost-pay_test']);
});

test('a paid Razorpay order still marked pending locally is never reused or replaced', async t => {
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    switch (url.pathname) {
      case '/auth/v1/user': return Response.json({ id: ownerId });
      case '/rest/v1/profiles': return Response.json([{ is_suspended: false }]);
      case '/rest/v1/listings': return Response.json([{ id: listingId, seller_id: ownerId, status: 'available' }]);
      case '/rest/v1/rpc/boost_refunds_ready': return Response.json(true);
      case '/rest/v1/boost_orders':
        return Response.json([{ razorpay_order_id: 'order_test', amount_paise: 900, currency: 'INR', created_at: new Date().toISOString() }]);
      case '/v1/orders/order_test':
        assert.equal(options.method, undefined);
        return Response.json({ id: 'order_test', amount: 900, amount_paid: 900, currency: 'INR', status: 'paid' });
      default:
        assert.fail(`Unexpected request to ${url.pathname}`);
    }
  });
  const response = await createOrder({
    env: { ...env, ENABLE_PAID_BOOSTS: 'true' },
    request: new Request('https://srmart.test/api/razorpay/create-order', {
      method: 'POST', headers: { Authorization: 'Bearer fake-user-token' },
      body: JSON.stringify({ listingId, planId: 'urgent' }),
    }),
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /recorded a payment/);
});

test('availability does not advertise checkout before the reconciliation migration', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    assert.equal(new URL(input).pathname, '/rest/v1/rpc/boost_refunds_ready');
    return new Response(null, { status: 404 });
  });
  const response = await boostAvailability({
    env: { ...env, ENABLE_PAID_BOOSTS: 'true' },
    request: new Request('https://srmart.test/api/razorpay/availability'),
  });
  assert.ok(Object.values((await response.json()).plans).every(plan => !plan.available));
});

test('approval of a previously reduced listing queues its price alert', async t => {
  const tasks = [];
  const alertPages = [];
  let baselineCleared = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: ownerId });
    if (url.pathname === '/rest/v1/listings' && options.method === 'PATCH') {
      baselineCleared = JSON.parse(options.body).review_price_baseline === null;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/rest/v1/listings') {
      return Response.json([{ id: listingId, seller_id: ownerId, price: 500, review_price_baseline: 700,
        title: 'Textbook', status: url.searchParams.has('listing_images.limit') ? 'pending_review' : 'available',
        updated_at: version, listing_images: [photos[0]] }]);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) return Response.json(true);
    if (url.pathname === '/rest/v1/saved_price_alerts') {
      alertPages.push(url.searchParams.get('target_price'));
      return Response.json([]);
    }
    if (url.pathname.includes('/listing-images/')) {
      return new Response(Uint8Array.of(1, 2, 3), { headers: { 'Content-Type': 'image/webp' } });
    }
    if (url.hostname === 'generativelanguage.googleapis.com') {
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"allowed":true}' }] } }] });
    }
    assert.fail(`Unexpected request to ${url.pathname}`);
  });
  const response = await moderate({
    ...reviewRequest(),
    env: { ...env, VAPID_PUBLIC_KEY: 'fake-vapid-public', VAPID_PRIVATE_KEY: 'fake-vapid-private' },
    waitUntil: task => tasks.push(task),
  });
  assert.equal((await response.json()).priceDropScheduled, true);
  await Promise.all(tasks);
  assert.deepEqual(alertPages, ['gte.500']);
  assert.equal(baselineCleared, true);
});


async function activeIndexResponse(t, handlePage) {
  const cache = { match: async () => null, put: async () => {} };
  const oldCaches = globalThis.caches;
  globalThis.caches = { default: cache };
  t.after(() => {
    if (oldCaches === undefined) delete globalThis.caches;
    else globalThis.caches = oldCaches;
  });
  t.mock.method(globalThis, 'fetch', async input => handlePage(Number(new URL(input).searchParams.get('offset'))));
  return activeIds({ env, request: new Request('https://srmart.test/api/active-ids'), waitUntil: () => {} });
}
const fakeIds = (offset, length) => Array.from({ length }, (_, i) => ({ id: String(offset + i) }));

test('catalog index never returns or caches the first page as a complete result after a failed second page', async t => {
  const response = await activeIndexResponse(t, offset =>
    offset === 0 ? Response.json(fakeIds(0, 1000)) : new Response(null, { status: 503 }));
  assert.equal(response.status, 502);
});

test('catalog index explicitly declines to enumerate very large catalogs', async t => {
  const response = await activeIndexResponse(t, offset => Response.json(fakeIds(offset, 1000)));
  assert.deepEqual(await response.json(), { complete: false });
});

test('catalog index still returns a complete list when the final page fits the budget', async t => {
  const response = await activeIndexResponse(t, offset => Response.json(fakeIds(offset, offset ? 18 : 1000)));
  const result = await response.json();
  assert.equal(result.length, 1018);
  assert.equal(result.at(-1), '1017');
});

for (const [name, verdict, status] of [
  ['approved', { allowed: true }, 200],
  ['blocked', { allowed: false, reason: 'Prohibited item' }, 200],
  ['offline', null, 200],
  ['quota', null, 200],
  ['missing key', null, 200],
  ['network', null, 200],
  ['safety', null, 200],
  ['undecided', {}, 200],
  ['malformed', null, 200],
  ['provider400', null, 200],
  ['limit unavailable', null, 503],
  ['limit redirect', null, 503],
  ['photo redirect', null, 422],
  ['save redirect', { allowed: true }, 503],
  ['save timeout', { allowed: true }, 503],
  ['daily limit', { allowed: true }, 429],
  ['one photo', { allowed: true }, 200],
]) {
  test('new listing: ' + name, async t => {
    const calls = [];
    const images = photos.slice(0, name === 'one photo' ? 1 : 5).map(p => p.image_url);
    const draft = { title: 'Physics', category: 'Books', condition: 'Good', slug: 'physics-123',
      price: 50, pickup_location: 'Campus', description: 'Textbook', negotiable: true, specifications: {} };
    t.mock.method(globalThis, 'fetch', async (input, options) => {
      const url = new URL(input);
      calls.push(url.pathname);
      // Workers without fetch_redirect_error reject this option before sending anything.
      if (options.redirect === 'error') throw new TypeError('Unsupported redirect mode');
      if ((name === 'limit redirect' && url.pathname.endsWith('/reserve_listing_review')) ||
          (name === 'photo redirect' && images.includes(String(input))) ||
          (name === 'save redirect' && url.pathname.endsWith('/publish_checked_listing'))) {
        assert.equal(options.redirect, 'manual');
        return Response.redirect('https://other.test/', 302);
      }
      if (url.pathname === '/auth/v1/user') return Response.json({ id: ownerId });
      if (url.pathname.endsWith('/reserve_listing_review')) return name === 'limit unavailable' ? new Response(null, { status: 503 }) : Response.json(true);
      if (images.includes(String(input))) return new Response(Uint8Array.of(1), { headers: { 'Content-Type': 'image/webp' } });
      if (url.hostname === 'generativelanguage.googleapis.com') {
        if (name === 'malformed') return Response.json({ candidates: [{ content: { parts: [{ text: '{' }] } }] });
        if (name === 'provider400') return new Response(null, { status: 400 });
        if (name === 'network') throw new TypeError('offline');
        if (name === 'quota') return new Response(null, { status: 429 });
        if (name === 'safety') return Response.json({ promptFeedback: { blockReason: 'SAFETY' } });
        if (!verdict) return new Response(null, { status: 503 });
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(verdict) }] } }] });
      }
      assert.ok(url.pathname.endsWith('/publish_checked_listing'));
      if (name === 'save timeout') throw new DOMException('Timeout', 'AbortError');
      if (name === 'daily limit') return Response.json({ message: 'Daily limit reached' }, { status: 400 });
      assert.deepEqual(JSON.parse(options.body), { p_owner: ownerId, p_draft: draft, p_images: images });
      return Response.json({ id: listingId });
    });
    const response = await moderate({ env: name === 'missing key' ? { ...env, GEMINI_API_KEY: '' } : env, request: new Request('https://srmart.test/api/moderate', {
      method: 'POST', headers: { Authorization: 'Bearer test' }, body: JSON.stringify({ draft, images }),
    }) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    const stoppedEarly = name.startsWith('limit ');
    const shouldSave = !stoppedEarly && !['blocked', 'safety', 'photo redirect'].includes(name);
    assert.equal(calls.filter(path => path.endsWith('/publish_checked_listing')).length, Number(shouldSave));
    assert.equal(calls.filter(path => path.includes('/listing-images/')).length, stoppedEarly ? 0 : images.length);
    if (shouldSave && status === 200) assert.equal(result.saved.id, listingId);
    if (name.startsWith('save ')) assert.equal(result.notPublished, undefined);
    if (stoppedEarly) assert.equal(result.notPublished, true);
    if (verdict?.allowed === false) assert.match(result.reason, /safety check/);
  });
}
