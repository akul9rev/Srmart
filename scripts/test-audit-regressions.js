import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as recover } from '../functions/api/auth/recovery.js';
import { onRequestGet as listingVisibility } from '../functions/api/listing-visibility.js';
import { onRequest as storageProxy } from '../functions/storage/[[path]].js';
import { onRequestPost as chatPhoto } from '../functions/api/chat-photo.js';
import { onRequestPost as priceDrop } from '../functions/api/push/price-drop.js';
import { onRequestPost as notifyChat } from '../functions/api/push/notify.js';
import { onRequest as renderSeo } from '../functions/_middleware.js';
import { onRequest as renderSitemap } from '../functions/sitemap.xml.js';
import { createServer } from 'vite';
import { encodeChatPhotoReference, parseChatPhotoReference } from '../src/utils/chatPhoto.js';

const id = '24420443-1f9a-45e8-9329-8637458f7770';
const sender = 'ef121a82-6f59-4ffd-a865-4b831cfd7cb2';
const path = `${sender}/chat/attachment.webp`;
const env = {
  VITE_SUPABASE_URL: 'https://storage.test',
  VITE_SUPABASE_ANON_KEY: 'public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

function mockWorkerGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  });
}

test('unknown HTML routes arrive with noindex and supported aliases retain their canonical metadata', async t => {
  const metadata = {};
  mockWorkerGlobal(t, 'HTMLRewriter', class {
    on(selector, handler) {
      handler.element({
        setInnerContent: value => { metadata[selector] = value; },
        setAttribute: (_, value) => { metadata[selector] = value; },
        remove: () => { metadata[`removed:${selector}`] = true; },
        append: value => { metadata[`appended:${selector}`] = value; },
      });
      return this;
    }
    transform(response) { return response; }
  });
  const visit = pathname => renderSeo({
    request: new Request(`https://srmart.pages.dev${pathname}`),
    next: () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
    env,
  });
  await visit('/missing-campus-page');
  assert.equal(metadata['meta[name="robots"]'], 'noindex, nofollow');
  assert.equal(metadata.title, 'Page not found | SRMART');
  assert.equal(metadata['removed:script[type="application/ld+json"]'], true);
  await visit('/privacy.html');
  assert.match(metadata['meta[name="robots"]'], /^index, follow/);
  assert.equal(metadata['link[rel="canonical"]'], 'https://srmart.pages.dev/privacy');
});

test('sitemap never caches an outage fallback and recovers product links on the next request', async t => {
  const cacheWrites = [];
  mockWorkerGlobal(t, 'caches', {
    default: { match: async () => null, put: async (_key, response) => { cacheWrites.push(response); } },
  });
  let upstream = () => new Response(null, { status: 503 });
  t.mock.method(globalThis, 'fetch', async () => upstream());
  const visit = () => renderSitemap({ request: new Request('https://srmart.pages.dev/sitemap.xml'), env, waitUntil() {} });
  const unavailable = await visit();
  assert.equal(unavailable.headers.get('Cache-Control'), 'no-store');
  assert.doesNotMatch(await unavailable.text(), /\/product\//);

  upstream = () => new Response('bad JSON', { status: 200 });
  assert.equal((await visit()).headers.get('Cache-Control'), 'no-store');
  assert.equal(cacheWrites.length, 0);

  upstream = () => Response.json([{ slug: 'sample-listing', updated_at: '2026-12-20' }]);
  const available = await visit();
  assert.match(await available.text(), /\/product\/sample-listing/);
  assert.equal(cacheWrites.length, 1);
});

test('chat push is suppressed for Spam and when the spam lookup fails', async t => {
  for (const lookup of [() => Response.json([{ id }]), () => new Response(null, { status: 503 })]) {
    const fetchMock = t.mock.method(globalThis, 'fetch', async input => {
      const url = new URL(input);
      assert.equal(url.hostname, 'storage.test');
      switch (url.pathname) {
        case '/auth/v1/user': return Response.json({ id: sender });
        case '/rest/v1/conversations': return Response.json([{ id, buyer_id: sender, seller_id: id }]);
        case '/rest/v1/user_spam_conversations':
          assert.equal(url.searchParams.get('user_id'), `eq.${id}`);
          assert.equal(url.searchParams.get('conversation_id'), `eq.${id}`);
          return lookup();
        case '/rest/v1/messages': return Response.json([{ id, sender_id: sender, read: false }]);
        case '/rest/v1/profiles': return Response.json([]);
        case '/rest/v1/push_subscriptions': return Response.json([{ endpoint: 'https://push.example.com/test' }]);
        default: assert.fail(`Unexpected request to ${url.pathname}`);
      }
    });
    try {
      const result = await notifyChat({
        env: { ...env, VAPID_PUBLIC_KEY: 'fake-public-vapid', VAPID_PRIVATE_KEY: 'fake-private-vapid' },
        request: new Request('https://srmart.test/api/push/notify', {
          method: 'POST', headers: { Authorization: 'Bearer test-user' },
          body: JSON.stringify({ conversationId: id, messageId: id }),
        }),
      });
      assert.deepEqual(await result.json(), { ok: true, sent: 0, muted: true });
    } finally {
      fetchMock.mock.restore();
    }
  }
});

test('chat push can be enabled after site permission is restored', async t => {
  const app = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  t.after(() => app.close());
  const { subscribeToPushNotifications } = await app.ssrLoadModule('/src/services/pushService.js');
  const { supabase } = await app.ssrLoadModule('/src/lib/supabaseClient.js');
  let prompts = 0;
  const notification = {
    permission: 'denied',
    async requestPermission() {
      prompts += 1;
      return this.permission;
    },
  };
  const subscription = { toJSON: () => ({ endpoint: 'https://push.test/chat', keys: { p256dh: 'test-key', auth: 'test-auth' } }) };
  let pushAllowed = false;
  let transientFailures = 0;
  let written = 0;
  const registration = { pushManager: {
    permissionState: async () => 'denied',
    getSubscription: async () => null,
    subscribe: async () => {
      if (!pushAllowed) throw new DOMException('Push blocked by browser', 'NotAllowedError');
      if (transientFailures > 0) {
        transientFailures -= 1;
        throw new DOMException('Push service unavailable', 'AbortError');
      }
      return subscription;
    },
  } };
  mockWorkerGlobal(t, 'Notification', notification);
  mockWorkerGlobal(t, 'window', { Notification: notification, PushManager: {}, atob });
  mockWorkerGlobal(t, 'navigator', { serviceWorker: {
    getRegistration: async () => registration,
    ready: Promise.resolve(registration),
  } });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ publicKey: 'AQ' }));
  t.mock.method(supabase, 'from', table => {
    assert.equal(table, 'push_subscriptions');
    return { upsert: async payload => {
      assert.equal(payload.chat_enabled, true);
      written += 1;
      return { error: null };
    } };
  });

  const enable = () => subscribeToPushNotifications(id, { enableChat: true });
  assert.deepEqual(await enable(), { ok: false, reason: 'denied' });
  assert.equal(prompts, 0);
  notification.permission = 'default';
  assert.deepEqual(await enable(), { ok: false, reason: 'dismissed' });
  assert.equal(prompts, 1);

  const requestMock = t.mock.method(notification, 'requestPermission', () => new Promise(() => {}));
  const originalSetTimeout = globalThis.setTimeout;
  const timeoutMock = t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) =>
    originalSetTimeout(callback, delay === 20000 ? 0 : delay, ...args));
  try {
    assert.deepEqual(await enable(), { ok: false, reason: 'dismissed' });
  } finally {
    timeoutMock.mock.restore();
    requestMock.mock.restore();
  }

  notification.permission = 'granted';
  assert.deepEqual(await enable(), { ok: false, reason: 'push_denied' });
  assert.equal(written, 0);
  pushAllowed = true;
  transientFailures = 2;
  assert.deepEqual(await enable(), { ok: false, reason: 'push_unavailable', detail: 'subscribe/AbortError' });
  assert.equal(written, 0);
  transientFailures = 1;
  assert.deepEqual(await enable(), { ok: true, reason: null });
  assert.equal(written, 1);
  registration.pushManager.getSubscription = async () => { throw new DOMException('Lookup failed', 'AbortError'); };
  assert.equal((await enable()).ok, true);
  assert.equal(written, 2);
  assert.equal(prompts, 1);
});

test('reporting resolves a listing slug and uses the signed-in reporter', async t => {
  const app = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  t.after(() => app.close());
  const { listingService } = await app.ssrLoadModule('/src/services/listingService.js');
  const { supabase } = await app.ssrLoadModule('/src/lib/supabaseClient.js');
  let activeUser = sender;
  let insertError = null;
  const writes = [];
  t.mock.method(supabase.auth, 'getSession', async () => ({
    data: { session: activeUser ? { user: { id: activeUser } } : null },
  }));
  t.mock.method(supabase, 'from', table => {
    if (table === 'listings') {
      return {
        select(fields) {
          assert.equal(fields, 'id,seller_id');
          return { eq(column, value) {
            assert.equal(column, 'slug');
            assert.equal(value, 'campus-book');
            return { maybeSingle: async () => ({ data: { id, seller_id: id } }) };
          } };
        },
      };
    }
    assert.equal(table, 'reports');
    return { insert: async payload => {
      writes.push(payload);
      return { error: insertError };
    } };
  });
  const submit = () => listingService.submitReport(id, 'campus-book', 'Wrong category', ' Wrong category ');
  assert.equal((await submit()).success, true);
  assert.deepEqual(writes, [{ reporter_id: sender, listing_id: id, reason: 'Wrong category', description: 'Wrong category' }]);

  insertError = { code: '23505' };
  await assert.rejects(submit, /already submitted/);
  activeUser = id;
  await assert.rejects(submit, /cannot report your own listing/);
  activeUser = null;
  await assert.rejects(submit, /sign in/);
  assert.equal(writes.length, 2);
});

test('private attachments and legacy references resolve to the same storage object', () => {
  assert.deepEqual(parseChatPhotoReference(encodeChatPhotoReference(path)), { path, private: true });
  const oldUrl = `https://storage.test/storage/v1/object/public/listing-images/${path}`;
  assert.deepEqual(parseChatPhotoReference(oldUrl), { path, private: false });
  assert.equal(parseChatPhotoReference('https://storage.test/storage/v1/object/public/listing-images/sale.webp'), null);
});

test('the public image proxy skips cache and upstream for legacy chat photos', async () => {
  const result = await storageProxy({
    request: new Request(`https://srmart.test/storage/v1/object/public/listing-images/${path}`), env,
  });
  assert.equal(result.status, 404);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
});

test('photo signing requires a matching message accessible to the caller', async t => {
  const request = token => new Request('https://srmart.test/api/chat-photo', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: JSON.stringify({ messageId: id }),
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    const auth = new Headers(init.headers).get('Authorization');
    calls.push([url.pathname, auth]);
    if (url.pathname === '/rest/v1/messages') {
      return Response.json(auth === 'Bearer participant'
        ? { sender_id: sender, text: `[IMAGE: ${encodeChatPhotoReference(path)}]` }
        : null);
    }
    assert.equal(url.pathname, `/storage/v1/object/sign/chat-attachments/${path}`);
    assert.equal(auth, 'Bearer service-key');
    return Response.json({ signedURL: '/object/sign/chat-attachments/photo.webp?token=fake' });
  });
  assert.equal((await chatPhoto({ request: request(), env })).status, 401);
  assert.equal((await chatPhoto({ request: request('other'), env })).status, 404);
  assert.equal(calls.length, 1);
  const result = await chatPhoto({ request: request('participant'), env });
  assert.equal(result.status, 200);
  assert.match(result.headers.get('Cache-Control'), /no-store/);
  assert.equal(calls.length, 3);
});

test('homepage availability returns only active IDs from the origin', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const query = new URL(input).searchParams;
    assert.equal(query.get('select'), 'id');
    assert.equal(query.get('status'), 'eq.available');
    return Response.json([{ id }]);
  });
  const request = new Request(`https://srmart.test/api/listing-visibility?ids=${id},${sender}`);
  const response = await listingVisibility({ request, env });
  assert.deepEqual(await response.json(), { available: [id] });
});

test('legacy price alert requests cannot send push notifications', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Obsolete endpoint attempted a request'));
  const response = await priceDrop({
    request: new Request('https://srmart.test/api/push/price-drop', { method: 'POST' }), env,
  });
  assert.equal(response.status, 410);
});

test('recovery releases an explicit provider rate-limit rejection and keeps ambiguous requests reserved', async t => {
  for (const status of [429, 502, 200]) {
    const calls = [];
    const mock = t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(input);
      const route = url.pathname.split('/').at(-1);
      calls.push(route);
      if (route === 'reserve_password_recovery') return Response.json({ allowed: true, count: 1, reservation_id: id });
      if (route === 'is_email_suspended') return Response.json(false);
      if (route === 'release_password_recovery') {
        assert.deepEqual(JSON.parse(init.body), { p_reservation_id: id });
        return new Response(null, { status: 204 });
      }
      assert.equal(route, 'recover');
      assert.equal(new URL(url.searchParams.get('redirect_to')).origin, 'https://srmart.test');
      return Response.json({}, { status });
    });
    const request = new Request('https://srmart.test/api/auth/recovery', {
      method: 'POST', body: JSON.stringify({ email: 'qa@example.com', requestTime: Date.now() }),
    });
    const result = await recover({ request, env });
    assert.equal(result.status, status === 502 ? 503 : status);
    assert.equal(calls.includes('release_password_recovery'), status === 429);
    assert.equal(Object.hasOwn(await result.json(), 'reservation_id'), false);
    mock.mock.restore();
  }
});

test('failed meetup lookup prevents overwriting an existing invite', async t => {
  const app = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  t.after(() => app.close());
  const { featureService } = await app.ssrLoadModule('/src/services/featureService.js');
  const { supabase } = await app.ssrLoadModule('/src/lib/supabaseClient.js');
  t.mock.method(supabase.auth, 'getSession', async () => ({ data: { session: { user: { id: sender } } } }));
  let writes = 0;
  t.mock.method(supabase, 'from', () => ({
    select() { return this; },
    eq() { return this; },
    maybeSingle: async () => ({ error: { message: 'offline' } }),
    upsert() { writes++; },
  }));
  const result = await featureService.proposeMeetup({
    conversationId: id, proposerId: sender, pickupPoint: 'Arch Gate', meetupTime: 'Tomorrow at noon',
  });
  assert.equal(result.success, false);
  assert.match(result.error, /check the current meetup/);
  assert.equal(writes, 0);
});

test('equivalent browse queries share a request and stale responses cannot replace a forced refresh', async t => {
  const app = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom' });
  t.after(() => app.close());
  const { listingService } = await app.ssrLoadModule('/src/services/listingService.js');
  mockWorkerGlobal(t, 'window', {});
  let finish;
  const first = new Promise(resolve => { finish = resolve; });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => ++reads === 1 ? first : Response.json({ data: [], count: 2 }));
  const original = listingService.getListings({ category: 'Books & Notes', sortBy: 'recommended' });
  const same = listingService.getListings({ category: 'Books' });
  const latest = await listingService.getListings({ category: 'Books', bypassCache: true });
  finish(Response.json({ data: [], count: 1 }));
  await Promise.all([original, same]);
  assert.equal(reads, 2);
  assert.equal(latest.count, 2);
  assert.equal((await listingService.getListings({ category: 'Books' })).count, 2);
  assert.equal(reads, 2);
});

test('urgent browse matches the badge tiers and stable expiry order', async t => {
  const { onRequest } = await import('../functions/api/listings.js');
  mockWorkerGlobal(t, 'caches', { default: { match: async () => null, put: async () => {} } });
  let params;
  t.mock.method(globalThis, 'fetch', async url => {
    params = new URL(url).searchParams;
    return Response.json([]);
  });
  const request = new Request('https://srmart.test/api/listings?sortBy=urgent');
  const response = await onRequest({ env, request, waitUntil() {} });
  assert.equal(response.status, 200);
  assert.equal(params.get('boost_tier'), 'in.(urgent,spotlight_ext)');
  assert.match(params.get('boosted_until'), /^gt\./);
  assert.equal(params.get('order'), 'boosted_until.desc,created_at.desc.nullslast,id.asc');
});
