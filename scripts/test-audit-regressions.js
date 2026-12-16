import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as recover } from '../functions/api/auth/recovery.js';
import { onRequestGet as listingVisibility } from '../functions/api/listing-visibility.js';
import { onRequest as storageProxy } from '../functions/storage/[[path]].js';
import { onRequestPost as chatPhoto } from '../functions/api/chat-photo.js';
import { onRequestPost as priceDrop } from '../functions/api/push/price-drop.js';
import { encodeChatPhotoReference, parseChatPhotoReference } from '../src/utils/chatPhoto.js';

const id = '24420443-1f9a-45e8-9329-8637458f7770';
const sender = 'ef121a82-6f59-4ffd-a865-4b831cfd7cb2';
const path = `${sender}/chat/attachment.webp`;
const env = {
  VITE_SUPABASE_URL: 'https://storage.test',
  VITE_SUPABASE_ANON_KEY: 'public-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
};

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
    if (url.pathname === '/rest/v1/listings') return Response.json([{ id, seller_id: id, price: 100, status: 'available' }]);
    if (url.pathname === '/rest/v1/saved_price_alerts') {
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
