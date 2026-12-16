import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { onRequest as moderate } from '../functions/api/moderate.js';
import { onRequest as webhook } from '../functions/api/razorpay/webhook.js';
import { onRequest as activeIds } from '../functions/api/active-ids.js';
import { onRequest as createOrder } from '../functions/api/razorpay/create-order.js';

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

test('moderation outage keeps the saved listing private', async (t) => {
  const counts = mockReview(t);
  assert.equal((await moderate(reviewRequest())).status, 503);
  assert.equal(counts().approvals, 0);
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

test('new boost orders stay off until release configuration enables them', async () => {
  const response = await createOrder({ env, request: new Request('https://srmart.test/api/razorpay/create-order', { method: 'POST' }) });
  assert.equal(response.status, 503);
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
