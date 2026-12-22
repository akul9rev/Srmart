import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { onRequest as create } from '../functions/api/razorpay/create-order.js';
import { onRequest as verify } from '../functions/api/razorpay/verify-payment.js';
import { onRequest as webhook } from '../functions/api/razorpay/webhook.js';
import { onRequestGet as available } from '../functions/api/razorpay/availability.js';

const listingId = '24420443-1f9a-45e8-9329-8637458f7770';
const user = 'ef121a82-6f59-4ffd-a865-4b831cfd7cb2';
const env = {
  ENABLE_PAID_BOOSTS: 'true', VITE_SUPABASE_URL: 'https://isolated.test',
  SUPABASE_SERVICE_ROLE_KEY: 'fake', VITE_SUPABASE_ANON_KEY: 'fake',
  RAZORPAY_KEY_ID: 'rzp_test_mock', RAZORPAY_KEY_SECRET: 'fake',
  RAZORPAY_WEBHOOK_SECRET: 'fake-hook',
};
const sign = (value, key = env.RAZORPAY_KEY_SECRET) => createHmac('sha256', key).update(value).digest('hex');
const url = 'https://preview.srmart.pages.dev/api/razorpay/';
const post = (path, data, headers = {}) => ({ env, request: new Request(url + path, {
  method: 'POST', headers: { Authorization: 'Bearer mock', ...headers }, body: JSON.stringify(data),
}) });
const order = (planId = 'urgent') => post('create-order', { listingId, planId });
const verification = (planId = 'urgent') => post('verify-payment', {
  listingId, planId, razorpay_order_id: 'order_mock', razorpay_payment_id: 'pay_mock',
  razorpay_signature: sign('order_mock|pay_mock'),
});
const payment = { id: 'pay_mock', order_id: 'order_mock', currency: 'INR', amount: 900, status: 'captured' };

function fixture(t, overrides = {}) {
  const state = { calls: [], activations: [], stored: overrides.stored };
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    const { pathname: path, searchParams } = new URL(input);
    state.calls.push(path);
    const body = options.body && JSON.parse(options.body);
    const json = Response.json.bind(Response);
    switch (path) {
      case '/auth/v1/user': return json({ id: user });
      case '/rest/v1/profiles': return overrides.profile ?? json([{ is_suspended: false }]);
      case '/rest/v1/listings': return json([{ id: listingId, seller_id: user, status: 'available', ...overrides.listing }]);
      case '/rest/v1/rpc/boost_refunds_ready': return json(true);
      case '/rest/v1/boost_orders':
        if (options.method === 'POST') {
          if (overrides.conflict) return new Response(null, { status: 409 });
          state.stored = body;
          return new Response(null, { status: 201 });
        }
        if (searchParams.has('razorpay_order_id')) return json(state.stored ? [state.stored] : []);
        if (searchParams.get('select') === 'id') return overrides.velocity ?? json([]);
        return json([]);
      case '/v1/orders':
        state.checkout = body;
        return json({ ...body, id: 'order_mock' });
      case '/v1/payments/pay_mock':
        return json(overrides.payment ?? { ...payment, amount: state.stored.amount_paise });
      case '/v1/payments/pay_mock/capture': return json(overrides.capture);
      case '/rest/v1/rpc/activate_listing_boost_atomically':
        state.activations.push(body);
        return json({ ok: true, already_verified: state.activations.length > 1 });
      default: throw new Error('Unexpected call ' + path);
    }
  });
  return state;
}

for (const [plan, amount, hours] of [['urgent', 900, 168], ['spotlight', 1900, 72], ['spotlight_ext', 2900, 120]]) {
  test(plan + ' order, verification and signed webhook replay', async t => {
    const state = fixture(t);
    const res = await create(order(plan));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(state.checkout.amount, amount);
    assert.equal(state.checkout.currency, 'INR');
    assert.equal(state.stored.status, 'pending');
    assert.equal(state.activations.length, 0);
    const verified = await verify(verification(plan));
    assert.equal(verified.status, 200, await verified.clone().text());
    assert.equal((await verified.json()).verified, true);
    for (const event of ['payment.captured', 'order.paid']) {
      const data = { event, payload: { payment: { entity: { ...payment, amount } } } };
      const result = await webhook(post('webhook', data, {
        'X-Razorpay-Signature': sign(JSON.stringify(data), env.RAZORPAY_WEBHOOK_SECRET),
      }));
      assert.equal(result.status, 200);
      assert.equal((await result.json()).alreadyProcessed, true);
    }
    assert.equal(state.activations.length, 3);
    for (const args of state.activations) {
      assert.equal(args.p_duration_hours, hours);
      assert.equal(args.p_plan_id, plan);
      assert.equal(args.p_payment_id, payment.id);
    }
  });
}

for (const [name, config] of Object.entries({
  shared: { VITE_SUPABASE_URL: 'https://rnqdoziuhzkwfekkodll.supabase.co' },
  missingDatabase: { VITE_SUPABASE_URL: '' },
  livePreview: { RAZORPAY_KEY_ID: 'rzp_live_mock' },
  missingWebhook: { RAZORPAY_WEBHOOK_SECRET: '' },
  disabled: { ENABLE_PAID_BOOSTS: 'false' },
})) {
  test('checkout blocked: ' + name, async t => {
    const state = fixture(t);
    const settings = { ...env, ...config };
    const plans = await available({ env: settings, request: new Request(url + 'availability') });
    assert.ok(Object.values((await plans.json()).plans).every(p => !p.available));
    assert.equal((await create({ ...order(), env: settings })).status, 503);
    assert.equal(state.calls.length, 0);
  });
}

for (const [name, options, status] of [
  ['suspended', { profile: Response.json([{ is_suspended: true }]) }, 403],
  ['profile offline', { profile: new Response(null, { status: 503 }) }, 503],
  ['orders offline', { velocity: new Response(null, { status: 503 }) }, 503],
  ['too many orders', { velocity: Response.json(Array(8).fill({})) }, 429],
  ['other seller', { listing: { seller_id: 'different' } }, 403],
  ['sold listing', { listing: { status: 'sold' } }, 400],
]) {
  test('order rejected: ' + name, async t => {
    const state = fixture(t, options);
    assert.equal((await create(order())).status, status);
    assert.ok(!state.calls.includes('/v1/orders'));
  });
}

for (const [name, changes, status] of [
  ['authorized then captured', {}, 200],
  ['wrong currency', { currency: 'USD' }, 400],
  ['wrong amount', { amount: 1900 }, 400],
  ['wrong order', { order_id: 'order_different' }, 400],
  ['partial refund', { amount_refunded: 100 }, 409],
  ['full refund', { status: 'refunded', amount_refunded: 900 }, 409],
  ['still processing', { status: 'authorized' }, 402],
]) {
  test('capture response: ' + name, async t => {
    const state = fixture(t, { payment: { ...payment, status: 'authorized' }, capture: { ...payment, ...changes } });
    assert.equal((await create(order())).status, 200);
    assert.equal((await verify(verification())).status, status);
    assert.equal(state.activations.length, status === 200 ? 1 : 0);
  });
}

test('checkout cancellation, failed attempt, offline proof and retry without repaying', async t => {
  const { createServer } = await import('vite');
  const app = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  t.after(() => app.close());
  const service = await app.ssrLoadModule('/src/services/paymentService.js');
  const { supabase } = await app.ssrLoadModule('/src/lib/supabaseClient.js');
  t.mock.method(supabase.auth, 'getSession', async () => ({ data: { session: { access_token: 'mock' } } }));
  let options, failed, created = 0, verified = 0;
  const events = [];
  const storage = new Map();
  function replace(obj, name, value) {
    const original = Object.getOwnPropertyDescriptor(obj, name);
    Object.defineProperty(obj, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(obj, name, original) : delete obj[name]);
  }
  replace(globalThis, 'sessionStorage', {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  });
  replace(globalThis, 'window', { Razorpay: class {
    constructor(params) { options = params; }
    on(name, callback) { if (name === 'payment.failed') failed = callback; }
    open() { events.push('opened'); }
  } });
  const network = { onLine: true };
  replace(globalThis, 'navigator', network);
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/api/razorpay/create-order') {
      created++;
      return Response.json({ orderId: 'order_mock', amount: 900, currency: 'INR', keyId: env.RAZORPAY_KEY_ID });
    }
    assert.equal(path, '/api/razorpay/verify-payment');
    verified++;
    return Response.json({ verified: true });
  });
  const start = () => service.startBoostCheckout({
    listing: { id: listingId }, planId: 'urgent',
    onError: err => events.push(err.pendingVerification ? 'pending' : 'failed'),
    onSuccess: () => events.push('verified'), onDismiss: () => events.push('dismissed'),
  });
  await start();
  options.modal.ondismiss();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(events, ['opened', 'dismissed']);
  await start();
  failed({});
  failed({});
  assert.equal(verified, 0);
  assert.equal(events.at(-1), 'opened');
  options.modal.ondismiss();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(events.slice(-2), ['opened', 'failed']);
  await start();
  network.onLine = false;
  const proof = await verification().request.json();
  await options.handler(proof);
  assert.equal(events.at(-1), 'pending');
  const saved = service.getPendingBoostVerification(listingId);
  assert.equal(saved.razorpay_payment_id, proof.razorpay_payment_id);
  network.onLine = true;
  assert.equal((await service.verifyBoostPayment(saved)).verified, true);
  assert.equal(service.getPendingBoostVerification(listingId), null);
  assert.equal(created, 3);
  assert.equal(verified, 1);
  await start();
  failed({ error: { description: 'First bank attempt cancelled' } });
  assert.equal(events.at(-1), 'opened');
  options.modal.ondismiss();
  await options.handler(proof);
  await options.handler(proof);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(events.slice(-2), ['opened', 'verified']);
  assert.equal(verified, 2);
});

test('isolated preview advertises all plans only for available listings', async t => {
  const listing = { status: 'available' };
  fixture(t, { listing });
  for (const status of ['available', 'sold', 'pending_review']) {
    listing.status = status;
    const response = await available({ env, request: new Request(url + 'availability?listingId=' + listingId) });
    const result = await response.json();
    assert.equal(result.measured, true);
    assert.equal(Object.keys(result.plans).length, 3);
    assert.ok(Object.values(result.plans).every(plan => plan.available === (status === 'available')));
  }
});

test('invalid payment proof and webhook signatures never activate a listing', async t => {
  const state = fixture(t);
  const data = await verification().request.json();
  const result = await verify(post('verify-payment', { ...data, razorpay_signature: '0'.repeat(64) }));
  assert.equal(result.status, 400);
  const event = await webhook(post('webhook', { event: 'payment.captured' }, { 'X-Razorpay-Signature': '0'.repeat(64) }));
  assert.equal(event.status, 400);
  assert.equal(state.calls.length, 0);
});

test('a concurrent checkout conflict never returns an unrecorded provider order', async t => {
  const state = fixture(t, { conflict: true });
  const response = await create(order());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).order_id, undefined);
  assert.equal(state.stored, undefined);
});
