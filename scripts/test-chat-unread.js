import test from 'node:test';
import assert from 'node:assert/strict';
import { unreadCountAfterMessage, shouldFollowChatAppend, unreadAnchorFromMessages, applyIncomingReadBoundary } from '../src/utils/chatUnread.js';

const count = options => unreadCountAfterMessage({ currentCount: 0, localUnreadCount: 1, ...options });
const follow = options => shouldFollowChatAppend({ sameThread: true, previousCount: 4, nextCount: 5, isOpen: true, switching: false, isMine: false, wasAtBottom: true, userScrolled: false, ...options });
const me = 'me-id';
const sender = 'other-id';
const msg = (id, ms, read = false, mine = false) => ({ id, createdAt: new Date(100000 + ms).toISOString(), sender_id: mine ? me : sender, sender: mine ? 'me' : 'seller', text: 'same text', read });

test('first inbound message increments immediately', () => assert.equal(count({}), 1));
test('notification before message does not count twice', () => assert.equal(count({ currentCount: 1, credited: true }), 1));
test('broadcast plus DB duplicate does not count twice', () => assert.equal(count({ currentCount: 2, localUnreadCount: 2, duplicate: true }), 2));
test('distinct messages with identical content each count', () => assert.equal(count({ currentCount: 2, localUnreadCount: 3 }), 3));
test('own outgoing message cannot add an unread badge', () => assert.equal(count({ isMine: true, currentCount: 2 }), 2));
test('existing read message does not resurrect badge', () => assert.equal(count({ isRead: true, localUnreadCount: 0 }), 0));
test('currently viewed conversation does not count as a separate unopened inbox', () => assert.equal(count({ isViewing: true, currentCount: 2 }), 0));
test('first-unread anchor survives read receipt arriving before message history', () => {
  const rows = [msg('a', 0, true), msg('b', 100, true), msg('c', 200, true)];
  assert.equal(unreadAnchorFromMessages(rows, 2, m => Date.parse(m.createdAt)), 'b');
});
test('repeated text with distinct ids retains first unread anchor', () => {
  const rows = [msg('a', 0, true), msg('b', 100), msg('c', 200)];
  assert.equal(unreadAnchorFromMessages(rows, 2, m => Date.parse(m.createdAt)), 'b');
});
test('a read receipt leaves newer incoming and own outgoing unread flags intact', () => {
  const conv = { unread: true, unreadCount: 2, messages: [msg('a', 100), msg('own', 150, false, true), msg('b', 200)] };
  const result = applyIncomingReadBoundary(conv, me, msg('a', 100).createdAt, 'a');
  assert.equal(result.messages[0].read, true);
  assert.equal(result.messages[1].read, false);
  assert.equal(result.messages[2].read, false);
  assert.equal(result.unreadCount, 1);
});
test('all incoming read clears badge but never marks own outgoing Seen', () => {
  const conv = { unread: true, unreadCount: 1, messages: [msg('a', 100), msg('own', 150, false, true)] };
  const result = applyIncomingReadBoundary(conv, me, msg('a', 100).createdAt, 'a');
  assert.equal(result.unreadCount, 0);
  assert.equal(result.messages[1].read, false);
});
test('tall image and batched messages follow when user was at bottom', () => {
  assert.equal(follow({}), true);
  assert.equal(follow({ nextCount: 9 }), true);
});
test('incoming message cannot jump a reader away from older history', () => assert.equal(follow({ wasAtBottom: false, userScrolled: true }), false));
test('sending own message intentionally follows latest; changing chats does not', () => {
  assert.equal(follow({ isMine: true, wasAtBottom: false, userScrolled: true }), true);
  assert.equal(follow({ sameThread: false }), false);
});
