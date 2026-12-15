// Pure, shared unread/scroll decisions. Keep actual receipt writes in chatService.
export function unreadCountAfterMessage({ currentCount, localUnreadCount, isMine, isRead, isViewing, duplicate, credited }) {
  const count = Math.max(0, Number(currentCount) || 0);
  if (isMine) return count;
  if (isViewing) return 0;
  if (isRead) return count;
  return Math.max(1, Number(localUnreadCount) || 0, count + (duplicate || credited ? 0 : 1));
}

export function shouldFollowChatAppend({ sameThread, previousCount, nextCount, isOpen, switching, isMine, wasAtBottom, userScrolled }) {
  return Boolean(sameThread && isOpen && !switching && previousCount > 0 && nextCount > previousCount && (isMine || (wasAtBottom && !userScrolled)));
}

export function unreadAnchorFromMessages(incoming, expectedCount, getTime) {
  const count = Math.max(0, Number(expectedCount) || 0);
  if (!incoming.length) return null;
  const unread = incoming.filter(m => !m.read);
  // Opening can mark cached rows read before full history returns. The captured
  // unread count then reconstructs the original anchor from that history.
  const candidates = unread.length && unread.length >= count ? unread : (count > 0 ? incoming : unread);
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => getTime(a) - getTime(b));
  return sorted[Math.max(0, count > 0 ? sorted.length - count : 0)]?.id || null;
}

export function applyIncomingReadBoundary(conv, userId, timestamp, messageId) {
  const cutoff = timestamp ? new Date(timestamp).getTime() : Infinity;
  const isIncoming = m => m && m.sender !== 'me' && String(m.sender_id || '') !== String(userId || '');
  const messages = (conv.messages || []).map(m => {
    if (!isIncoming(m) || m.read) return m;
    const t = new Date(m.createdAt || m.created_at || 0).getTime();
    return String(m.id) === String(messageId || '') || (Number.isFinite(t) && t <= cutoff) ? { ...m, read: true } : m;
  });
  const remaining = messages.filter(m => isIncoming(m) && !m.read && !String(m.text || '').startsWith('📍 Previous meetup proposal:')).length;
  const lastTs = new Date(conv.lastMessageAt || 0).getTime();
  const hasNewerUnknown = lastTs > cutoff && conv.lastSenderId && String(conv.lastSenderId) !== String(userId) && !messages.some(m => new Date(m?.createdAt || m?.created_at || 0).getTime() >= lastTs);
  const unreadCount = Math.max(remaining, hasNewerUnknown ? 1 : 0);
  return { ...conv, messages, unread: unreadCount > 0, unreadCount };
}
