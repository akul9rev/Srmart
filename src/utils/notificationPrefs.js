const PREFS_STORAGE_KEY = 'srmart_notif_prefs_v1';
const SW_PREFS_CACHE = 'srmart-notif-prefs';
const SW_PREFS_URL = '/__notif_prefs.json';

const DEFAULT_PREFS = {
  quietHoursEnabled: false,
  quietStartHour: 22,
  quietEndHour: 7,
  hidePreviewOnLockScreen: false,
  mutedConvIds: [],
  spamConvIds: [],
};

function sanitizePrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const start = Number(src.quietStartHour);
  const end = Number(src.quietEndHour);
  return {
    quietHoursEnabled: Boolean(src.quietHoursEnabled),
    quietStartHour: Number.isInteger(start) && start >= 0 && start <= 23 ? start : 22,
    quietEndHour: Number.isInteger(end) && end >= 0 && end <= 23 ? end : 7,
    hidePreviewOnLockScreen: Boolean(src.hidePreviewOnLockScreen),
    spamConvIds: Array.isArray(src.spamConvIds) ? [...new Set(src.spamConvIds.map(String))] : [],
    mutedConvIds: Array.isArray(src.mutedConvIds)
      ? Array.from(new Set(src.mutedConvIds.map((id) => String(id).trim()).filter(Boolean))).slice(0, 200)
      : [],
  };
}

export function getNotificationPrefs() {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return sanitizePrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function syncNotificationPrefsToSW(prefs) {
  if (typeof window === 'undefined') return;
  const clean = sanitizePrefs(prefs);
  try {
    if ('caches' in window) {
      caches
        .open(SW_PREFS_CACHE)
        .then((cache) =>
          cache.put(
            SW_PREFS_URL,
            new Response(JSON.stringify(clean), {
              headers: { 'Content-Type': 'application/json' },
            })
          )
        )
        .catch(() => {});
    }
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'SYNC_NOTIF_PREFS',
        prefs: clean,
      });
    }
  } catch {
    // Non-blocking
  }
}

export function updateNotificationPrefs(patch) {
  const current = getNotificationPrefs();
  const next = sanitizePrefs({ ...current, ...(patch || {}) });
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
    syncNotificationPrefsToSW(next);
  }
  return next;
}

export function isConversationMuted(convId, prefs = null) {
  if (!convId) return false;
  const target = String(convId).trim();
  const p = prefs || getNotificationPrefs();
  return Array.isArray(p.mutedConvIds) && p.mutedConvIds.includes(target);
}

export function toggleMuteConversation(convId) {
  if (!convId) return { muted: false, prefs: getNotificationPrefs() };
  const target = String(convId).trim();
  const current = getNotificationPrefs();
  const exists = current.mutedConvIds.includes(target);
  const nextMutedIds = exists
    ? current.mutedConvIds.filter((id) => id !== target)
    : [...current.mutedConvIds, target];
  const next = updateNotificationPrefs({ mutedConvIds: nextMutedIds });
  if (!exists) {
    dismissConversationPushNotification(target);
  }
  return { muted: !exists, prefs: next };
}

export function isInQuietHours(prefs = null, nowDate = null) {
  const p = prefs || getNotificationPrefs();
  if (!p.quietHoursEnabled) return false;
  const d = nowDate instanceof Date ? nowDate : new Date();
  const hour = d.getHours();
  const start = Number(p.quietStartHour);
  const end = Number(p.quietEndHour);
  if (start === end) return false;
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Wraps midnight (e.g. 22:00 -> 07:00)
  return hour >= start || hour < end;
}

export function dismissConversationPushNotification(conversationId) {
  if (typeof window === 'undefined' || !conversationId) return;
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({
        type: 'DISMISS_CONVERSATION_NOTIFICATION',
        conversationId: String(conversationId),
      });
    }
  } catch {
    // Non-blocking
  }
}
