import test from 'node:test';
import assert from 'node:assert/strict';
import { isRealtimeCapacityError, realtimeRetryDelay, recordRealtimeFailure, realtimeCapacityWait, hasRealtimeDemand, REALTIME_IDLE_MS, chatPollDelay, inboxReconcileDue } from '../src/utils/realtimePolicy.js';
import { createRealtimeTransport } from '../src/utils/realtimeTransportCore.js';

const active = { visible: true, online: true, activeThread: false, idleMs: 0 };
test('200 joined clients plus a rejected client use bounded cooldown; no production connections opened', () => {
  const errors = ['too_many_connections', 'too_many_channels', 'too_many_joins', 'tenant_events', 'ConnectionRateLimitReached', 'ChannelRateLimitReached', 'ClientJoinRateLimitReached', 'too many connections'];
  for (const reason of errors) assert.equal(isRealtimeCapacityError({ reason }), true);
  const retries = Array.from({ length: 201 }, (_, i) => realtimeRetryDelay(1, 'too_many_connections', () => i / 201));
  assert.ok(retries.every(delay => delay >= 30000 && delay <= 37500));
  assert.equal(new Set(retries).size, 201);
});
test('capacity cooldown shared by thread, feed, inbox', () => {
  const now = 1000;
  assert.equal(recordRealtimeFailure(1, { code: 'too_many_connections' }, now, () => 0), 30000);
  assert.equal(realtimeCapacityWait(now + 12000), 18000);
  assert.equal(realtimeCapacityWait(now + 30000), 0);
});
test('normal errors also back off, not tight retry loops', () => {
  assert.equal(realtimeRetryDelay(1, 'network lost', () => 0), 4000);
  assert.equal(realtimeRetryDelay(3, 'network lost', () => 0), 16000);
  assert.equal(realtimeRetryDelay(20, 'network lost', () => 0), 60000);
});
test('visible idle inbox releases after two minutes but active chat remains connected', () => {
  assert.equal(hasRealtimeDemand(active), true);
  assert.equal(hasRealtimeDemand({ ...active, idleMs: REALTIME_IDLE_MS }), false);
  assert.equal(hasRealtimeDemand({ ...active, idleMs: REALTIME_IDLE_MS * 4, activeThread: true }), true);
});
test('visibility/offline constraints override even active thread', () => {
  assert.equal(hasRealtimeDemand({ ...active, activeThread: true, visible: false }), false);
  assert.equal(hasRealtimeDemand({ ...active, activeThread: true, online: false }), false);
});
const createFixture = (initialChannels = [], options = {}) => {
  let channels = [...initialChannels]; let requests = [], disconnects = 0, removes = 0;
  const client = {
    getChannels: () => channels,
    auth: { getSession: async () => ({ data: { session: options.noSession ? null : { access_token: 'mock-auth' } } }) },
    removeChannel: async ch => { removes++; if (!options.failFirst || removes > 1) channels = channels.filter(c => c !== ch); },
    realtime: { disconnect: async () => { disconnects++; } },
    channel: () => { throw Error('send-only code must not create a subscription'); },
  };
  const transport = createRealtimeTransport({ client, url: 'https://example.invalid', anonKey: 'mock-public', isOnline: () => !options.offline,
    fetchFn: async (url, params) => { requests.push({ url, params }); return { ok: !options.rejected }; } });
  return { ...transport, requests, client, get disconnects() { return disconnects; }, get removes() { return removes; } };
};
test('send-only broadcast uses authenticated private HTTP without registering a channel', async () => {
  const f = createFixture();
  assert.equal(await f.sendPrivateRealtimeBroadcast('user_inbox_other', 'new_message', { id: 'm' }), true);
  assert.equal(f.requests.length, 1);
  assert.equal(f.client.getChannels().length, 0);
  assert.equal(f.requests[0].params.headers.Authorization, 'Bearer mock-auth');
  assert.deepEqual(JSON.parse(f.requests[0].params.body), { messages: [{ topic: 'user_inbox_other', event: 'new_message', payload: { id:'m' }, private:true }] });
});
test('existing live channel reused without new registrations', async () => {
  let sends = 0; const ch = { topic: 'realtime:chat_c', state: 'joined', send: async () => { sends++; return 'ok'; } };
  const f = createFixture([ch]);
  assert.equal(await f.sendPrivateRealtimeBroadcast('chat_c', 'messages_read', {}), true);
  assert.equal(sends, 1); assert.equal(f.requests.length, 0);
});
test('capacity rejection falls back to DB/polling rather than another connection', async () => {
  const f = createFixture([], { rejected: true });
  assert.equal(await f.sendPrivateRealtimeBroadcast('chat_c', 'new_message', {id:1}), false);
  assert.equal(f.requests.length, 1); assert.equal(f.client.getChannels().length, 0);
});
test('offline and missing authentication never send', async () => {
  for (const props of [{ offline: true }, { noSession: true }]) {
    const f = createFixture([], props);
    assert.equal(await f.sendPrivateRealtimeBroadcast('chat_c', 'new_message', {id:1}), false);
    assert.equal(f.requests.length, 0);
  }
});
test('teardown retries a failed removal but does not disconnect another active channel', async () => {
  const old = { topic:'realtime:chat_old' }, keep = { topic:'realtime:user_inbox_me', state:'joined' };
  const f = createFixture([old, keep], {failFirst:true});
  await Promise.all([f.releaseRealtimeChannel(old), f.releaseRealtimeChannel(old)]);
  assert.deepEqual(f.client.getChannels(), [keep]);
  assert.equal(f.removes, 2); assert.equal(f.disconnects, 0);
});


test('healthy inbox and active thread repair reads are spread over 45 to 54 seconds', () => {
  for (const scope of ['inbox', 'thread']) {
    const settings = { scope, subscribed: true };
    assert.equal(chatPollDelay(settings, () => 0), 45000);
    assert.equal(chatPollDelay(settings, () => 0.5), 49500);
    assert.equal(chatPollDelay(settings, () => 1), 54000);
  }
});

test('outage polls start promptly and back off when empty or the capacity limit is active', () => {
  const start = { subscribed: false, active: true, emptyPolls: 0 };
  assert.equal(chatPollDelay({ ...start, scope: 'thread' }, () => 0), 2500);
  assert.equal(chatPollDelay({ ...start, scope: 'inbox', capacityLimited: true }, () => 0), 12000);
  assert.equal(chatPollDelay({ ...start, scope: 'inbox', emptyPolls: 6 }, () => 0), 30000);
  assert.equal(chatPollDelay({ ...start, scope: 'thread', emptyPolls: 8 }, () => 0), 12000);
  assert.equal(chatPollDelay({ ...start, scope: 'inbox', active: false }, () => 0), 60000);
});

test('a full delta page drains promptly and full inbox pulls have their own time budget', () => {
  assert.equal(chatPollDelay({ scope: 'thread', subscribed: false, hasMore: true }, () => 1), 250);
  assert.equal(inboxReconcileDue({ elapsed: 20000, active: true, subscribed: true, hadDelta: false }), false);
  assert.equal(inboxReconcileDue({ elapsed: 20000, active: true, subscribed: true, hadDelta: true }), true);
  assert.equal(inboxReconcileDue({ elapsed: 120000, active: true, subscribed: false }), true);
  assert.equal(inboxReconcileDue({ elapsed: 120000, active: false, subscribed: false }), false);
  assert.equal(inboxReconcileDue({ elapsed: 300000, active: false, subscribed: false }), true);
});
