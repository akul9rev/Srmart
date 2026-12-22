import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUUID } from './authService';

let cachedVapidPublicKey = null;

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function bufferToBase64Url(buf) {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isPushSupported() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getPushPermissionState() {
  if (!isPushSupported()) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

export function isIOSBrowserWithoutInstall() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = (navigator.userAgent || '').toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return false;
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    navigator.standalone === true;
  return !isStandalone;
}

export async function getVapidPublicKey() {
  if (cachedVapidPublicKey) return cachedVapidPublicKey;

  try {
    const res = await fetch('/api/push/vapid-key', { method: 'GET' });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.publicKey) {
        cachedVapidPublicKey = String(data.publicKey).trim();
        return cachedVapidPublicKey;
      }
    }
  } catch {
    // Ignore offline fetch failure
  }

  return null;
}

function subscriptionUsesCurrentKey(subscription, publicKey) {
  const key = subscription?.options?.applicationServerKey;
  return !key || bufferToBase64Url(key) === publicKey.replace(/=+$/, '');
}

function isExpiredSubscription(subscription) {
  return subscription?.expirationTime != null && subscription.expirationTime <= Date.now();
}

async function getReadyServiceWorkerRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration('/');
  if (reg?.active?.state === 'activated') return reg;
  if (!reg) {
    reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  }
  let timeout;
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(resolve => {
        timeout = setTimeout(() => resolve(reg.active?.state === 'activated' ? reg : null), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function upsertBrowserSubscription(userId, subscription, enableChat = false) {
  if (!isSupabaseConfigured || !userId || !isUUID(String(userId)) || !subscription) return false;
  const json = typeof subscription.toJSON === 'function' ? subscription.toJSON() : null;
  const endpoint = String(json?.endpoint || subscription.endpoint || '').trim();
  const p256dh = String(json?.keys?.p256dh || bufferToBase64Url(subscription.getKey?.('p256dh')) || '').trim();
  const auth = String(json?.keys?.auth || bufferToBase64Url(subscription.getKey?.('auth')) || '').trim();

  if (!endpoint || !p256dh || !auth) return false;

  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '').slice(0, 180) : '';

  const { error } = await supabase
    .from('push_subscriptions')
    .upsert(
      {
        user_id: userId,
        endpoint,
        p256dh,
        auth,
        user_agent: ua,
        ...(enableChat ? { chat_enabled: true } : {}),
      },
      { onConflict: 'user_id,endpoint' }
    );

  if (error) {
    console.warn('[PUSH] Subscription save error:', error.message || error);
    return false;
  }
  return true;
}

export async function subscribeToPushNotifications(userId, { enableChat = false } = {}) {
  if (!isPushSupported()) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!userId || !isUUID(String(userId))) {
    return { ok: false, reason: 'auth_required' };
  }

  let permission = getPushPermissionState();
  if (permission === 'default') {
    let timeout;
    try {
      permission = await Promise.race([
        Notification.requestPermission(),
        new Promise(resolve => {
          timeout = setTimeout(() => resolve(getPushPermissionState()), 20000);
        }),
      ]);
    } catch (error) {
      console.warn('[PUSH] Permission request failed:', error?.name);
      permission = getPushPermissionState();
    } finally {
      clearTimeout(timeout);
    }
  }

  if (permission !== 'granted') {
    return { ok: false, reason: permission === 'denied' ? 'denied' : 'dismissed' };
  }

  const vapidKey = await getVapidPublicKey();
  if (!vapidKey) {
    return { ok: false, reason: 'not_configured' };
  }

  let reg;
  try {
    reg = await getReadyServiceWorkerRegistration();
  } catch (error) {
    console.warn('[PUSH] Service worker setup failed:', error?.name);
    return { ok: false, reason: 'sw_unavailable' };
  }
  if (!reg?.pushManager) {
    return { ok: false, reason: 'sw_unavailable' };
  }

  if (getPushPermissionState() !== 'granted') {
    return { ok: false, reason: 'permission_changed' };
  }
  let sub;
  let stage = 'lookup';
  try {
    try {
      sub = await reg.pushManager.getSubscription();
    } catch (error) {
      // subscribe() can return the existing subscription even if lookup failed.
      if (error?.name !== 'AbortError') throw error;
    }
    if (sub && (!subscriptionUsesCurrentKey(sub, vapidKey) || isExpiredSubscription(sub))) {
      stage = 'renew';
      const oldEndpoint = sub.endpoint;
      if (!enableChat && oldEndpoint) enableChat = await getSavedChatPushPreference(userId, oldEndpoint).catch(() => false);
      await sub.unsubscribe();
      if (isSupabaseConfigured && oldEndpoint) {
        try {
          await supabase.from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', oldEndpoint);
        } catch {}
      }
      sub = null;
    }
    if (!sub) {
      stage = 'subscribe';
      const options = {
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      };
      try {
        sub = await reg.pushManager.subscribe(options);
      } catch (error) {
        if (!['AbortError', 'InvalidStateError'].includes(error?.name)) throw error;
        await new Promise(resolve => setTimeout(resolve, 800));
        if (getPushPermissionState() !== 'granted') return { ok: false, reason: 'permission_changed' };
        const current = await getReadyServiceWorkerRegistration();
        if (!current?.pushManager) return { ok: false, reason: 'sw_unavailable' };
        try {
          const existing = await current.pushManager.getSubscription();
          if (existing && subscriptionUsesCurrentKey(existing, vapidKey) && !isExpiredSubscription(existing)) {
            sub = existing;
          } else if (existing) {
            const oldEndpoint = existing.endpoint;
            if (!enableChat && oldEndpoint) {
              enableChat = await getSavedChatPushPreference(userId, oldEndpoint).catch(() => false);
            }
            await existing.unsubscribe().catch(() => {});
            if (isSupabaseConfigured && oldEndpoint) {
              try {
                await supabase.from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', oldEndpoint);
              } catch {}
            }
          }
        } catch {
          // Proceed to retry subscribe() below.
        }
        if (!sub) {
          sub = await current.pushManager.subscribe(options);
        }
      }
    }
  } catch (error) {
    console.warn('[PUSH] Device subscription failed:', error?.name);
    if (getPushPermissionState() === 'denied') return { ok: false, reason: 'denied' };
    if (error?.name === 'NotAllowedError') return { ok: false, reason: 'push_denied' };
    const name = ['AbortError', 'InvalidStateError', 'InvalidAccessError', 'SecurityError', 'NetworkError', 'TypeError']
      .includes(error?.name) ? error.name : 'UnknownError';
    return { ok: false, reason: 'push_unavailable', detail: stage + '/' + name };
  }

  if (getPushPermissionState() !== 'granted') {
    return { ok: false, reason: 'permission_changed' };
  }
  let saved;
  try {
    saved = await upsertBrowserSubscription(userId, sub, enableChat);
  } catch (error) {
    console.warn('[PUSH] Could not save device subscription:', error?.name);
    return { ok: false, reason: 'save_failed' };
  }
  if (getPushPermissionState() !== 'granted') {
    return { ok: false, reason: 'permission_changed' };
  }
  return { ok: saved, reason: saved ? null : 'save_failed' };
}

export async function syncExistingPushSubscription(userId) {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  if (!userId || !isUUID(String(userId))) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg?.pushManager) return false;
    const sub = await reg.pushManager.getSubscription();
    if (!sub || isExpiredSubscription(sub)) return false;
    const vapidKey = await getVapidPublicKey();
    if (!vapidKey || !subscriptionUsesCurrentKey(sub, vapidKey)) return false;
    return await upsertBrowserSubscription(userId, sub);
  } catch (err) {
    console.warn('[PUSH] Sync subscription failed:', err?.message || err);
    return false;
  }
}

async function getDevicePushEndpoint({ requireUsable = false, requireGranted = true } = {}) {
  if (requireGranted && getPushPermissionState() !== 'granted') return null;
  if (!isPushSupported()) return null;
  let registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration) {
    registration = await navigator.serviceWorker.getRegistration?.().catch(() => null);
  }
  const subscription = await registration?.pushManager?.getSubscription();
  if (!subscription?.endpoint) return null;
  if (requireUsable) {
    if (isExpiredSubscription(subscription)) return null;
    if (subscription.options?.applicationServerKey) {
      const key = await getVapidPublicKey();
      if (key && !subscriptionUsesCurrentKey(subscription, key)) return null;
    }
  }
  if (requireGranted && getPushPermissionState() !== 'granted') return null;
  return subscription.endpoint;
}

export async function getDeviceChatPushEnabled(userId) {
  if (!isSupabaseConfigured || !isUUID(String(userId))) return false;
  const endpoint = await getDevicePushEndpoint({ requireUsable: true });
  return endpoint ? getSavedChatPushPreference(userId, endpoint) : false;
}

async function getSavedChatPushPreference(userId, endpoint) {
  const { data, error } = await supabase.from('push_subscriptions')
    .select('chat_enabled').eq('user_id', userId).eq('endpoint', endpoint).maybeSingle();
  if (error) throw error;
  return data?.chat_enabled === true;
}

export async function disableDeviceChatPush(userId) {
  if (!isSupabaseConfigured || !isUUID(String(userId))) return false;
  const endpoint = await getDevicePushEndpoint({ requireGranted: false });
  if (!endpoint) {
    return true;
  }
  const { error } = await supabase.from('push_subscriptions')
    .update({ chat_enabled: false }).eq('user_id', userId).eq('endpoint', endpoint);
  return !error;
}

export function getPushSetupMessage(reason, detail) {
  if (isIOSBrowserWithoutInstall()) return 'Add SRMART to your Home Screen, then open the app to enable notifications.';
  if (reason === 'denied' || reason === 'push_denied' || reason === 'permission_changed') {
    return 'Allow SRMART notifications in your phone or browser settings, then try again.';
  }
  if (reason === 'unsupported') return 'Push notifications are unavailable in this browser.';
  if (reason === 'dismissed') return 'If no prompt appeared, allow notifications for SRMART in your browser settings.';
  if (reason === 'not_configured') return 'Chat alerts are temporarily unavailable. Try again later.';
  if (reason === 'sw_unavailable') return 'Close and reopen SRMART, then try again.';
  if (reason === 'push_unavailable') return 'Couldn’t register chat alerts. Try another network. (' + detail + ')';
  if (reason === 'save_failed') return 'Couldn’t save chat alerts. Check your connection and try again.';
  return 'Notifications could not be enabled. Please try again.';
}

export async function closeAllNotifications() {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker?.getRegistration) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg?.getNotifications) return;
    const notifications = await reg.getNotifications();
    if (Array.isArray(notifications)) {
      notifications.forEach((n) => {
        try { n?.close?.(); } catch {}
      });
    }
  } catch {}
}

export async function unsubscribeFromPushNotifications(userId) {
  if (!isPushSupported()) return false;
  try {
    let reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) {
      reg = await navigator.serviceWorker.getRegistration?.().catch(() => null);
    }
    const sub = await reg?.pushManager?.getSubscription();
    const endpoint = sub?.endpoint || '';
    const notifications = await reg?.getNotifications().catch(() => []);
    notifications?.forEach(notification => notification.close());
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
    if (isSupabaseConfigured && userId && isUUID(String(userId)) && endpoint) {
      const { error } = await supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', userId)
        .eq('endpoint', endpoint);
      if (error) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Fire-and-forget real-time Web Push dispatch right after sending a chat message.
 * Never throws or blocks chat UX if push fails or recipient hasn't enabled alerts.
 */
export async function sendChatPushAlert({ conversationId, messageId = null, fallbackSnippet = '' } = {}) {
  if (!isSupabaseConfigured || !conversationId || !isUUID(String(conversationId))) {
    return { ok: false, skipped: true, reason: 'invalid_conversation' };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, skipped: true, reason: 'offline' };
  }

  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) {
      return { ok: false, skipped: true, reason: 'no_session' };
    }

    const res = await fetch('/api/push/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        conversationId,
        messageId: messageId || undefined,
        fallbackSnippet: String(fallbackSnippet || '').slice(0, 140),
      }),
      keepalive: true,
    });

    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = body?.error || `http_${res.status}`;
      console.warn('[PUSH] /api/push/notify error:', res.status, reason);
      return { ok: false, status: res.status, error: reason };
    }
    if (body && body.ok === false && !body.skipped) {
      console.warn('[PUSH] /api/push/notify delivery failed:', body);
    }
    return body || { ok: true };
  } catch (err) {
    console.warn('[PUSH] sendChatPushAlert network error:', err?.message || err);
    return { ok: false, error: err?.message || 'network_error' };
  }
}
