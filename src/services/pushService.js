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

  const envKey = typeof import.meta !== 'undefined' ? String(import.meta.env?.VITE_VAPID_PUBLIC_KEY || '').trim() : '';
  if (envKey) {
    cachedVapidPublicKey = envKey;
    return cachedVapidPublicKey;
  }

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

async function getReadyServiceWorkerRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  let reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg) {
    reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  }
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((resolve) => setTimeout(() => resolve(reg), 4000)),
  ]);
}

async function upsertBrowserSubscription(userId, subscription) {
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
      },
      { onConflict: 'user_id,endpoint' }
    );

  if (error) {
    console.warn('[PUSH] Subscription save error:', error.message || error);
    return false;
  }
  return true;
}

export async function subscribeToPushNotifications(userId) {
  if (!isPushSupported()) {
    return { ok: false, reason: 'unsupported' };
  }
  if (!userId || !isUUID(String(userId))) {
    return { ok: false, reason: 'auth_required' };
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    return { ok: false, reason: permission === 'denied' ? 'denied' : 'dismissed' };
  }

  const vapidKey = await getVapidPublicKey();
  if (!vapidKey) {
    return { ok: false, reason: 'not_configured' };
  }

  const reg = await getReadyServiceWorkerRegistration();
  if (!reg?.pushManager) {
    return { ok: false, reason: 'sw_unavailable' };
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidKey),
    });
  }

  const saved = await upsertBrowserSubscription(userId, sub);
  return { ok: saved, reason: saved ? null : 'save_failed' };
}

export async function syncExistingPushSubscription(userId) {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  if (!userId || !isUUID(String(userId))) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg?.pushManager) return false;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const vapidKey = await getVapidPublicKey();
      if (!vapidKey) return false;
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      });
    }
    return await upsertBrowserSubscription(userId, sub);
  } catch (err) {
    console.warn('[PUSH] Sync subscription failed:', err?.message || err);
    return false;
  }
}

export async function getActiveDevicePushStatus() {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager?.getSubscription();
    return Boolean(sub?.endpoint);
  } catch {
    return false;
  }
}

export async function unsubscribeFromPushNotifications(userId) {
  if (!isPushSupported()) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager?.getSubscription();
    const endpoint = sub?.endpoint || '';
    const notifications = await reg?.getNotifications().catch(() => []);
    notifications?.forEach(notification => notification.close());
    if (sub) {
      await sub.unsubscribe().catch(() => {});
    }
    if (isSupabaseConfigured && userId && isUUID(String(userId)) && endpoint) {
      await supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', userId)
        .eq('endpoint', endpoint);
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
