// Local circuit breaker. Never probe project capacity by creating extra sockets.
let capacityBlockedUntil = 0;
export function isRealtimeCapacityError(error) {
  const parts = [error?.message, error?.reason, error?.code, typeof error === 'string' ? error : ''];
  try { parts.push(JSON.stringify(error)); } catch {}
  return /too[_ -]many[_ -](connections|channels|joins)|tenant_events|ConnectionRateLimitReached|ChannelRateLimitReached|ClientJoinRateLimitReached|rate.limit|429/i.test(parts.filter(Boolean).join(' '));
}
export function realtimeRetryDelay(attempt, error, random = Math.random) {
  const capacity = isRealtimeCapacityError(error);
  const base = capacity ? 30000 : 4000;
  const ceiling = capacity ? 120000 : 60000;
  const delay = Math.min(ceiling, base * 2 ** Math.min(Math.max(0, attempt - 1), 5));
  return Math.round(delay + random() * delay * 0.25);
}
export function recordRealtimeFailure(attempt, error, now = Date.now(), random = Math.random) {
  const delay = realtimeRetryDelay(attempt, error, random);
  if (isRealtimeCapacityError(error)) capacityBlockedUntil = Math.max(capacityBlockedUntil, now + delay);
  return Math.max(delay, realtimeCapacityWait(now));
}
export function realtimeCapacityWait(now = Date.now()) {
  return Math.max(0, capacityBlockedUntil - now);
}
export function canUseRealtime({ visible, online, authenticated = true, needed = true }) {
  return Boolean(visible && online && authenticated && needed);
}

export const REALTIME_IDLE_MS = 120000;
export function hasRealtimeDemand({ visible, online, activeThread, idleMs }) {
  return canUseRealtime({ visible, online, needed: activeThread || idleMs < REALTIME_IDLE_MS });
}
let lastActivity = Date.now();
let idleTimer = null;
const listeners = new Set();
let idle = false;
let pageHidden = false;
const emitDemand = () => listeners.forEach(fn => fn());
function scheduleIdle() {
  clearTimeout(idleTimer);
  if (!listeners.size) return;
  idleTimer = setTimeout(() => {
    const remaining = REALTIME_IDLE_MS - (Date.now() - lastActivity);
    if (remaining > 0) scheduleIdle();
    else if (!idle) { idle = true; emitDemand(); }
  }, Math.max(1, REALTIME_IDLE_MS - (Date.now() - lastActivity)));
}
function activity() {
  const wasIdle = idle;
  lastActivity = Date.now(); idle = false;
  if (wasIdle) { scheduleIdle(); emitDemand(); }
}
function pageHide() { pageHidden = true; emitDemand(); }
function visibility() {
  pageHidden = false;
  if (document.visibilityState === 'visible') { lastActivity = Date.now(); idle = false; scheduleIdle(); }
  emitDemand();
}
const activityEvents = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
export function realtimeDemanded(activeThread = false) {
  return hasRealtimeDemand({ visible: !pageHidden && (typeof document === 'undefined' || document.visibilityState === 'visible'), online: typeof navigator === 'undefined' || navigator.onLine !== false, activeThread, idleMs: Date.now() - lastActivity });
}
export function subscribeRealtimeDemand(listener) {
  if (typeof window === 'undefined') return () => {};
  listeners.add(listener);
  if (listeners.size === 1) {
    lastActivity = Date.now(); idle = false; pageHidden = false; scheduleIdle();
    activityEvents.forEach(e => window.addEventListener(e, activity, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', visibility);
    ['focus', 'online', 'pageshow'].forEach(e => window.addEventListener(e, visibility));
    ['offline', 'srmart_chat_demand_change'].forEach(e => window.addEventListener(e, emitDemand));
    window.addEventListener('pagehide', pageHide);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearTimeout(idleTimer);
      activityEvents.forEach(e => window.removeEventListener(e, activity, true));
      document.removeEventListener('visibilitychange', visibility);
      ['focus', 'online', 'pageshow'].forEach(e => window.removeEventListener(e, visibility));
      ['offline', 'srmart_chat_demand_change'].forEach(e => window.removeEventListener(e, emitDemand));
      window.removeEventListener('pagehide', pageHide);
    }
  };
}


// Keep repair traffic small while Realtime is delivering events. Add jitter
// so clients recovering from the same outage do not read Postgres in lockstep.
export function chatPollDelay({ scope, subscribed, active = true, emptyPolls = 0, capacityLimited = false, hasMore = false }, random = Math.random) {
  if (hasMore) return 250;
  let base;
  if (scope === 'thread') {
    base = subscribed ? 45000 : emptyPolls >= 8 ? 12000 : (capacityLimited ? 5000 : 2500);
  } else {
    base = !active ? 60000 : subscribed ? 45000 : emptyPolls >= 6 ? 30000 : (capacityLimited ? 12000 : 5000);
  }
  return Math.round(base * (1 + 0.20 * random()));
}

export function inboxReconcileDue({ elapsed, hadDelta, subscribed, active }) {
  if (hadDelta && elapsed >= 15000) return true;
  return elapsed >= (!active || subscribed ? 300000 : 120000);
}
