import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { onRequestPost as recover } from '../functions/api/auth/recovery.js';
import { onRequestGet as listingVisibility } from '../functions/api/listing-visibility.js';
import { onRequest as storageProxy } from '../functions/storage/[[path]].js';
import { onRequestPost as chatPhoto } from '../functions/api/chat-photo.js';
import { onRequestPost as priceDrop } from '../functions/api/push/price-drop.js';
import { onRequestPost as notifyChat } from '../functions/api/push/notify.js';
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

test('price alert pages advance past users with no push subscription without recording delivery', async t => {
  const alerts = Array.from({ length: 26 }, (_, index) => ({
    id: `24420443-1f9a-45e8-9329-${String(index + 1).padStart(12, '0')}`,
    user_id: sender,
  }));
  const seenCursors = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    assert.notEqual(init?.method, 'PATCH');
    if (url.pathname === '/auth/v1/user') return Response.json({ id });
    if (url.pathname === '/rest/v1/listings') return Response.json([{ id, seller_id: id, price: 99.95, status: 'available' }]);
    if (url.pathname === '/rest/v1/saved_price_alerts') {
      assert.equal(url.searchParams.get('target_price'), 'gte.99.95');
      assert.equal(url.searchParams.get('or'), '(last_notified_price.is.null,last_notified_price.gt.99.95)');
      const after = url.searchParams.get('id');
      seenCursors.push(after);
      return Response.json(after ? alerts.slice(25) : alerts);
    }
    assert.equal(url.pathname, '/rest/v1/push_subscriptions');
    return Response.json([]);
  });

  const send = async after => {
    const request = new Request('https://srmart.test/api/push/price-drop', {
      method: 'POST',
      headers: { Authorization: 'Bearer seller' },
      body: JSON.stringify({ listingId: id, after }),
    });
    return (await priceDrop({ request, env: { ...env, VAPID_PUBLIC_KEY: 'public', VAPID_PRIVATE_KEY: 'private' } })).json();
  };
  const first = await send(null);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextCursor, alerts[24].id);
  const last = await send(first.nextCursor);
  assert.equal(last.hasMore, false);
  assert.equal(last.sent, 0);
  assert.deepEqual(seenCursors, [null, `gt.${alerts[24].id}`]);
});

test('price drop records a qualifying alert only after the push provider accepts it', async t => {
  const vapid = createECDH('prime256v1');
  const device = createECDH('prime256v1');
  vapid.generateKeys();
  device.generateKeys();
  const pushEnv = {
    ...env,
    VAPID_PUBLIC_KEY: vapid.getPublicKey().toString('base64url'),
    VAPID_PRIVATE_KEY: vapid.getPrivateKey().toString('base64url'),
  };
  let providerStatus = 503;
  let recordedDeliveries = 0;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'fcm.googleapis.com') return new Response(null, { status: providerStatus });
    if (url.pathname === '/auth/v1/user') return Response.json({ id });
    if (url.pathname === '/rest/v1/listings') return Response.json([{ id, seller_id: id, price: 99.95, status: 'available' }]);
    if (url.pathname === '/rest/v1/push_subscriptions') {
      return Response.json([{
        id, user_id: sender, endpoint: 'https://fcm.googleapis.com/fcm/send/test',
        p256dh: device.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url'),
      }]);
    }
    assert.equal(url.pathname, '/rest/v1/saved_price_alerts');
    if (init?.method === 'PATCH') {
      assert.deepEqual(JSON.parse(init.body), { last_notified_price: 99.95 });
      recordedDeliveries += 1;
      return new Response(null, { status: 204 });
    }
    assert.equal(url.searchParams.get('user_id'), `neq.${id}`);
    assert.equal(url.searchParams.get('target_price'), 'gte.99.95');
    return Response.json([{ id, user_id: sender }]);
  });
  const send = async () => (await priceDrop({
    env: pushEnv,
    request: new Request('https://srmart.test/api/push/price-drop', {
      method: 'POST', headers: { Authorization: 'Bearer seller' }, body: JSON.stringify({ listingId: id }),
    }),
  })).json();
  const failure = await send();
  assert.equal(failure.retryableFailures, true);
  assert.equal(recordedDeliveries, 0);
  providerStatus = 201;
  const delivery = await send();
  assert.equal(delivery.sent, 1);
  assert.equal(recordedDeliveries, 1);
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
