const CACHE_NAME = 'srmart-cache-v444';
const IMAGE_CACHE_NAME = 'srmart-storage-images-v4';
const NOTIF_PREFS_CACHE = 'srmart-notif-prefs';
const NOTIF_PREFS_URL = '/__notif_prefs.json';
const COMBINED_CHAT_TAG = 'srmart-chat-inbox';
const seenPushKeys = new Set();

function formatCombinedChatNotification(convCounts) {
  const entries = Object.values(convCounts || {});
  const total = entries.reduce((sum, entry) => sum + (Number(entry?.count) || 1), 0);
  const names = [];
  const seen = new Set();
  for (const entry of entries) {
    const clean = String(entry?.senderName || '').trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      names.push(clean);
    }
  }

  let title;
  if (names.length === 1) {
    title = names[0];
  } else if (names.length === 2) {
    title = `${names[0]} & ${names[1]}`;
  } else if (names.length > 2) {
    title = `${names[0]}, ${names[1]} + ${names.length - 2} more`;
  } else {
    title = total > 1 ? 'New messages on SRMART' : 'New message on SRMART';
  }

  return {
    title: title.slice(0, 80),
    body: total > 1 ? `${total} new messages` : '1 new message',
  };
}
const OFFLINE_FALLBACK_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>SRMART | No Internet Connection</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      min-height: 100dvh;
      background: #0f110d;
      color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      text-align: center;
    }
    .card {
      max-width: 380px;
      width: 100%;
      background: #171a14;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 24px;
      padding: 32px 24px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .icon {
      width: 56px;
      height: 56px;
      border-radius: 16px;
      background: rgba(112,209,0,0.12);
      border: 1px solid rgba(112,209,0,0.28);
      color: #70D100;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 18px;
    }
    .brand {
      font-size: 12px;
      letter-spacing: 0.2em;
      font-weight: 700;
      color: rgba(255,255,255,0.55);
      margin-bottom: 10px;
      text-transform: uppercase;
    }
    .brand span { color: #70D100; }
    h1 { font-size: 20px; font-weight: 700; margin-bottom: 8px; }
    p { font-size: 13px; line-height: 1.55; color: rgba(255,255,255,0.68); margin-bottom: 22px; }
    button {
      width: 100%;
      padding: 12px 20px;
      border: none;
      border-radius: 9999px;
      background: #70D100;
      color: #000000;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
    }
    button:active { transform: scale(0.98); }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">SR<span>MART</span></div>
    <div class="icon" aria-hidden="true">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
        <line x1="1" y1="1" x2="23" y2="23"></line>
        <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"></path>
        <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"></path>
        <path d="M10.71 5.05A16 16 0 0 1 22.58 9"></path>
        <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"></path>
        <path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path>
        <line x1="12" y1="20" x2="12.01" y2="20"></line>
      </svg>
    </div>
    <h1>No Internet Connection</h1>
    <p>Please check your Wi-Fi or mobile data connection and try again to load SRMART.</p>
    <button type="button" onclick="window.location.reload()">Try Again</button>
  </div>
  <script>
    window.addEventListener('online', function () {
      window.location.reload();
    });
  </script>
</body>
</html>`;
const PRECACHE_ASSETS = [
  '/',
  '/manifest.json',
  '/fonts/Supreme_Variable-s.p.129lh6-72dinr.woff2',
  '/images/led-matrix.png',
  '/images/logo-icon.png',
  '/images/placeholder.svg'
];

let _trimCounter = 0;
async function trimCache(cacheName, maxItems = 250) {
  _trimCounter++;
  if (_trimCounter % 15 !== 0) return;
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxItems) {
      const itemsToDelete = keys.slice(0, keys.length - maxItems);
      await Promise.all(itemsToDelete.map((key) => cache.delete(key)));
    }
  } catch (e) { }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Resilient precaching: individual try/catch prevents single asset glitch from failing installation
      await Promise.all(
        PRECACHE_ASSETS.map(async (asset) => {
          try {
            const res = await fetch(new Request(asset, { cache: 'no-cache' }));
            if (res && res.status === 200 && !res.redirected) {
              await cache.put(asset, res);
            }
          } catch (err) {
            console.warn(`[SW] Precache notice for ${asset}:`, err.message || err);
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      // Retain the preceding app cache for clients that defer reloading.
      const previous = keys.filter(key => /^srmart-cache-v\d+$/.test(key) && key !== CACHE_NAME)
        .sort((a, b) => Number(b.split('-v')[1]) - Number(a.split('-v')[1]))[0];
      return Promise.all(keys
        .filter(key => (key.startsWith('srmart-cache-') && key !== CACHE_NAME && key !== previous) ||
          (key.startsWith('srmart-storage-images-') && key !== IMAGE_CACHE_NAME))
        .map(key => caches.delete(key)));
    }).then(async () => {
      await self.clients.claim();
      // Broadcast update to all active clients for instant seamless auto-upgrade
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      clientList.forEach((client) => {
        client.postMessage({ type: 'PWA_AUTO_UPGRADED', version: CACHE_NAME });
      });
    })
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'SYNC_NOTIF_PREFS' && data.prefs) {
    event.waitUntil(
      caches
        .open(NOTIF_PREFS_CACHE)
        .then((cache) =>
          cache.put(
            NOTIF_PREFS_URL,
            new Response(JSON.stringify(data.prefs), {
              headers: { 'Content-Type': 'application/json' },
            })
          )
        )
        .catch(() => {})
    );
    return;
  }
  if (data.type === 'DISMISS_CONVERSATION_NOTIFICATION' && data.conversationId) {
    const convIdToRemove = String(data.conversationId);
    event.waitUntil(
      (async () => {
        try {
          const list = await self.registration.getNotifications({ tag: COMBINED_CHAT_TAG });
          for (const n of list) {
            const convCounts = { ...(n?.data?.convCounts || {}) };
            const targetLower = convIdToRemove.toLowerCase();
            const matchingKeys = Object.keys(convCounts).filter((k) => k.toLowerCase() === targetLower);
            if (matchingKeys.length === 0) {
              if (Object.keys(convCounts).length === 0) n.close();
              continue;
            }
            for (const key of matchingKeys) {
              delete convCounts[key];
            }
            const remainingIds = Object.keys(convCounts);
            if (remainingIds.length === 0) {
              n.close();
            } else {
              const formatted = formatCombinedChatNotification(convCounts);
              const singleId = remainingIds.length === 1 ? remainingIds[0] : '';
              const nextUrl = singleId
                ? `/?openChat=${encodeURIComponent(singleId)}`
                : '/?openChat=inbox';
              const preserveToken = Boolean(
                singleId &&
                n.data?.actionToken &&
                String(n.data?.conversationId || '').toLowerCase() === singleId.toLowerCase()
              );
              await self.registration.showNotification(formatted.title, {
                body: formatted.body,
                icon: '/favicon-192x192.png',
                badge: '/favicon-96x96.png',
                tag: COMBINED_CHAT_TAG,
                renotify: false,
                silent: true,
                ...(preserveToken
                  ? {
                      actions: [
                        { action: 'status_available', title: 'Available' },
                        { action: 'status_sold', title: 'Mark Sold' },
                      ],
                    }
                  : {}),
                data: {
                  lastAudibleAt: n.data?.lastAudibleAt,
                  url: nextUrl,
                  conversationId: singleId,
                  convCounts,
                  ...(preserveToken ? { actionToken: n.data.actionToken, listingId: n.data.listingId } : {}),
                },
              });
            }
          }
        } catch {
          // Non-blocking
        }
      })()
    );
  }
});

self.addEventListener('fetch', (event) => {
  // 1. Only handle GET requests
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // 2. Cache-First for Public Listing Images (Supabase Storage & CDN proxy)
  // Drastically conserves Supabase Storage egress by serving cached photos directly from device CacheStorage
  const isPublicStorageImage = (
    url.pathname.includes('/storage/v1/object/public/') ||
    url.pathname.includes('/storage/v1/render/image/public/') ||
    (url.hostname.includes('supabase.co') && (url.pathname.includes('/storage/v1/object/public/') || url.pathname.includes('/storage/v1/render/image/public/')))
  );

  let decodedSwPath = url.pathname;
  try {
    decodedSwPath = decodeURIComponent(url.pathname);
  } catch {
    decodedSwPath = url.pathname;
  }
  if (/\/listing-images\/[0-9a-f-]{36}\/chat(?:\/|$)/i.test(decodedSwPath.replace(/\/{2,}/g, '/'))) {
    event.respondWith(new Response('', { status: 404, headers: { 'Cache-Control': 'no-store' } }));
    return;
  }

  if (isPublicStorageImage) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;

        try {
          const networkResponse = await fetch(event.request);
          // Cache 200 OK (CORS/same-origin) responses; only cache opaque cross-origin responses outside Supabase CORS storage
          const allowOpaqueCache = networkResponse.type === 'opaque' && !url.pathname.includes('/storage/v1/');
          if (networkResponse && !networkResponse.redirected && (networkResponse.status === 200 || allowOpaqueCache)) {
            cache.put(event.request, networkResponse.clone()).then(() => {
              trimCache(IMAGE_CACHE_NAME, 400);
            }).catch(() => { });
          }
          return networkResponse;
        } catch (err) {
          const placeholder = await caches.match('/images/placeholder.svg');
          return placeholder || new Response('', { status: 404 });
        }
      })
    );
    return;
  }

  // 3. Explicitly bypass Supabase REST API, Auth, Realtime/WebSocket, and edge /api/ endpoints
  // Never intercept or cache tokens, auth responses, chat messages, or marketplace database calls
  if (url.hostname.includes('supabase.co')) return;

  // 4. Same-origin protection: only apply general caching logic to same-origin first-party requests
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // 4. Manifest must ALWAYS be Network-First so browsers & Android WebAPK detect updates automatically
  if (url.pathname === '/manifest.json') {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache).catch(() => { })).catch(() => { });
          }
          return networkResponse;
        })
        .catch(async () => (await caches.match('/manifest.json')) || new Response('', { status: 503 }))
    );
    return;
  }

  // 5. For SPA navigation requests: Network-First with short timeout & cached index.html fallback
  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const isOffline = typeof self.navigator !== 'undefined' && self.navigator.onLine === false;
        if (!isOffline) {
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timeoutId = controller ? setTimeout(() => controller.abort(), 6500) : null;
          try {
            // Bypasses browser HTTP disk cache completely so Ctrl+R always gets freshest index.html and Vite bundle hashes
            const networkResponse = await fetch(event.request.url, {
              cache: 'no-store',
              signal: controller ? controller.signal : undefined,
              headers: {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              }
            });
            if (timeoutId) clearTimeout(timeoutId);
            if (networkResponse && networkResponse.status === 200 && !networkResponse.redirected) {
              const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
              if (contentType.includes('text/html')) {
                const cache = await caches.open(CACHE_NAME);
                await cache.put('/index.html', networkResponse.clone()).catch(() => { });
              }
              return networkResponse;
            }
            if (networkResponse && networkResponse.redirected) {
              return new Response(networkResponse.body, {
                status: networkResponse.status,
                statusText: networkResponse.statusText,
                headers: networkResponse.headers,
              });
            }
            if (networkResponse && networkResponse.status < 500) return networkResponse;
          } catch (err) {
            if (timeoutId) clearTimeout(timeoutId);
            // Network timed out or device is offline - serve precached shell
          }
        }
        const currentCache = await caches.open(CACHE_NAME);
        const indexMatch = await currentCache.match('/index.html') || await currentCache.match('/');
        if (indexMatch) return indexMatch;
        const rootMatch = await caches.match('/');
        if (rootMatch) return rootMatch;
        return new Response(OFFLINE_FALLBACK_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      })()
    );
    return;
  }

  // 6. Cache-First for content-hashed immutable static bundles (/assets/*)
  // Vite builds produce deterministic content hashes in filenames (e.g. vendor-react-D4hJujZ_.js).
  // These files are immutable and never change. Serving from cache eliminates redundant network roundtrips.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request) || await caches.match(event.request);
        if (cached) return cached;

        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 15000) : null;
        try {
          const networkResponse = await fetch(event.request, {
            signal: controller ? controller.signal : undefined
          });
          if (timeoutId) clearTimeout(timeoutId);
          const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
          // Guard against SPA fallback returning text/html (200 OK) for missing/old hashed /assets/*.js
          if (networkResponse && networkResponse.status === 200 && !contentType.includes('text/html')) {
            cache.put(event.request, networkResponse.clone()).catch(() => { });
          }
          if ((networkResponse.status === 200 && contentType.includes('text/html')) || networkResponse.status === 404) {
            cache.delete('/index.html').catch(() => { });
            cache.delete('/').catch(() => { });
            return new Response('Stale asset', { status: 404 });
          }
          return networkResponse;
        } catch (err) {
          if (timeoutId) clearTimeout(timeoutId);
          return new Response('Asset unavailable offline', { status: 503 });
        }
      })
    );
    return;
  }

  // 7. Cache-First (Stale-While-Revalidate) for static UI assets (/images/, /fonts/, icons) so reload renders backgrounds instantly
  if (
    url.pathname.startsWith('/images/') ||
    url.pathname.startsWith('/fonts/') ||
    url.pathname === '/favicon.ico'
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        const networkPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone()).catch(() => { });
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const net = await networkPromise;
        return net || new Response('', { status: 404 });
      })
    );
    return;
  }

  // 8. Fallback for remaining same-origin GET assets
  event.respondWith(
    fetch(event.request).catch(async () => (await caches.match(event.request)) || new Response('', { status: 503 }))
  );
});

// 8. Real-Time Buyer/Seller Chat Web Push Handler
self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let data = {};
      try {
        if (event.data) {
          try {
            data = event.data.json() || {};
          } catch {
            const text = event.data.text();
            data = { body: text };
          }
        }
      } catch {
        data = {};
      }

      if (data.kind === 'report' || data.kind === 'removal') {
        const modSentAt = Number(data.sentAt || 0);
        if (Number.isFinite(modSentAt) && modSentAt > 0 && Date.now() - modSentAt > 10 * 60 * 1000) {
          return;
        }
        const modTitle = String(data.title || (data.kind === 'report' ? 'New listing report' : 'Listing removed')).slice(0, 80);
        const modBody = String(data.body || 'Open MySpace for details.').slice(0, 140);
        const modTag = typeof data.tag === 'string' && data.tag ? data.tag : `moderation-${data.kind}`;
        await self.registration.showNotification(modTitle, {
          body: modBody, tag: modTag, icon: '/favicon-192x192.png', badge: '/favicon-96x96.png',
          data: { url: data.kind === 'report' ? '/myspace?moderation=reports' : '/myspace' },
        });
        return;
      }
      const conversationId = data.conversationId ? String(data.conversationId) : '';
      if (!conversationId) return;
      const listingId = data.listingId ? String(data.listingId) : '';
      const messageId = data.messageId ? String(data.messageId) : '';
      const sentAt = Number(data.sentAt || 0);
      const title = String(data.title || 'New message on SRMART').slice(0, 80);
      const body = String(data.body || 'Tap to view buyer message').slice(0, 140);
      const senderName = String(data.senderName || title.split(' · ')[0] || 'SRMART Student').trim().slice(0, 50);
      const itemTitle = String(data.itemTitle || title.split(' · ')[1] || 'Campus Item').trim().slice(0, 60);
      const targetUrl =
        data.url || (conversationId ? `/?openChat=${encodeURIComponent(conversationId)}` : '/');

      // Stale notification prevention: drop pushes older than 10 minutes
      if (Number.isFinite(sentAt) && sentAt > 0 && Date.now() - sentAt > 10 * 60 * 1000) {
        return;
      }

      // Don't display the same message notification twice.
      const dedupeKey = messageId
        ? `msg:${messageId}`
        : (data.tag ? `tag:${data.tag}:${title}:${body}` : '');
      if (dedupeKey) {
        if (seenPushKeys.has(dedupeKey)) return;
        seenPushKeys.add(dedupeKey);
        if (seenPushKeys.size > 120) {
          const oldest = seenPushKeys.values().next().value;
          if (oldest) seenPushKeys.delete(oldest);
        }
      }

      // Load muted and spam conversations for this device.
      let prefs = {
        mutedConvIds: [],
      };
      try {
        const prefCache = await caches.open(NOTIF_PREFS_CACHE);
        const prefRes = await prefCache.match(NOTIF_PREFS_URL);
        if (prefRes) {
          const parsedPrefs = await prefRes.json().catch(() => null);
          if (parsedPrefs && typeof parsedPrefs === 'object') {
            prefs = { ...prefs, ...parsedPrefs };
          }
        }
      } catch {
        // Use defaults
      }

      // Spam and manual mute are independent so restoring a chat keeps its prior mute preference.
      const normalizedConvId = conversationId.toLowerCase();
      if (conversationId && [prefs.mutedConvIds, prefs.spamConvIds].some(
        ids => Array.isArray(ids) && ids.some((id) => String(id || '').trim().toLowerCase() === normalizedConvId)
      )) {
        return;
      }

      // Forward chat pushes to any visible/focused SRMART window so unread badge syncs without duplicate OS banner.
      if (conversationId) {
        try {
          const windowClients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          const focusedClients = windowClients.filter(
            (c) => c.focused === true
          );
          if (focusedClients.length > 0) {
            focusedClients.forEach((client) => {
              try {
                client.postMessage({
                  type: 'INCOMING_PUSH_FOR_IN_APP_ALERT',
                  conversationId,
                  messageId,
                  senderName,
                  itemTitle,
                  title,
                  body,
                  url: targetUrl,
                });
              } catch {
                // Ignore postMessage errors
              }
            });
            return;
          }
        } catch {
          // Proceed to show notification cleanly
        }
      }

      const tag = conversationId ? COMBINED_CHAT_TAG : (data.tag || 'srmart-alert');
      let finalTitle = title;
      let finalBody = body;
      let nextCount = 1;
      let withinSoundCooldown = false;
      let convCounts = {};
      let lastAudibleAt = Date.now();
      let resolvedUrl = targetUrl;
      let resolvedConvId = conversationId;

      if (conversationId) {
        try {
          const existingNotifs = await self.registration.getNotifications({ tag: COMBINED_CHAT_TAG });
          if (Array.isArray(existingNotifs) && existingNotifs.length > 0) {
            const prevNotif = existingNotifs[existingNotifs.length - 1];
            convCounts = { ...(prevNotif?.data?.convCounts || {}) };
            const prevLastAudibleAt = Number(prevNotif?.data?.lastAudibleAt || prevNotif?.data?.lastAt || 0);
            withinSoundCooldown = prevLastAudibleAt > 0 && (Date.now() - prevLastAudibleAt) < 60000;
            if (withinSoundCooldown) {
              lastAudibleAt = prevLastAudibleAt;
            }
          }
        } catch {
          // Fallback to fresh notification
        }

        let previousCount = 0;
        let previousName = '';
        for (const existingKey of Object.keys(convCounts)) {
          if (existingKey.toLowerCase() === normalizedConvId) {
            previousCount += Number(convCounts[existingKey]?.count) || 0;
            if (!previousName) previousName = String(convCounts[existingKey]?.senderName || '').trim();
            if (existingKey !== normalizedConvId) delete convCounts[existingKey];
          }
        }
        convCounts[normalizedConvId] = {
          count: previousCount + 1,
          senderName: senderName || previousName || 'SRMART Student',
        };
        const convIds = Object.keys(convCounts);
        nextCount = Object.values(convCounts).reduce((sum, e) => sum + (Number(e?.count) || 1), 0);

        const formatted = formatCombinedChatNotification(convCounts);
        finalTitle = formatted.title;
        finalBody = formatted.body;

        if (convIds.length > 1) {
          resolvedUrl = '/?openChat=inbox';
          resolvedConvId = '';
        } else {
          resolvedUrl = `/?openChat=${encodeURIComponent(normalizedConvId)}`;
          resolvedConvId = normalizedConvId;
        }
      }

      const shouldPlaySound = !withinSoundCooldown;
      if (shouldPlaySound) {
        lastAudibleAt = Date.now();
      }

      const canAttachQuickReplies = Boolean(
        resolvedConvId &&
        data.showQuickReplyActions === true &&
        typeof data.actionToken === 'string' &&
        data.actionToken.length > 0
      );

      const notifOptions = {
        body: finalBody,
        icon: '/favicon-192x192.png',
        badge: '/favicon-96x96.png',
        tag,
        renotify: conversationId ? (shouldPlaySound && nextCount > 1) : shouldPlaySound,
        silent: !shouldPlaySound,
        ...(shouldPlaySound ? { vibrate: [160, 60, 160] } : {}),
        ...(canAttachQuickReplies
          ? {
              actions: [
                { action: 'status_available', title: 'Available' },
                { action: 'status_sold', title: 'Mark Sold' },
              ],
            }
          : {}),
        data: {
          url: resolvedUrl,
          conversationId: resolvedConvId,
          listingId,
          convCounts,
          count: nextCount,
          lastAt: Date.now(),
          lastAudibleAt,
          ...(canAttachQuickReplies ? { actionToken: data.actionToken } : {}),
        },
      };

      await self.registration.showNotification(finalTitle, notifOptions);
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification?.data || {};
  const action = String(event.action || '');
  const conversationId = notifData.conversationId ? String(notifData.conversationId) : '';
  const targetUrl =
    notifData.url || (conversationId ? `/?openChat=${encodeURIComponent(conversationId)}` : '/');

  if (
    notifData.actionToken &&
    (action === 'status_available' || action === 'status_sold')
  ) {
    const statusAction = action.replace('status_', '');
    event.waitUntil(
      (async () => {
        try {
          const res = await fetch('/api/push/quick-reply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              actionToken: notifData.actionToken,
              statusAction,
            }),
          });
          const payload = res.ok ? await res.json().catch(() => null) : null;
          if (payload?.ok) {
            const windowClients = await self.clients.matchAll({
              type: 'window',
              includeUncontrolled: true,
            });
            for (const client of windowClients) {
              if (client.url && client.url.startsWith(self.location.origin)) {
                client.postMessage({
                  type: 'LISTING_STATUS_UPDATED_FROM_PUSH',
                  listingId: payload.listingId || notifData.listingId,
                  conversationId: payload.conversationId || conversationId,
                  status: payload.status,
                });
              }
            }
          } else {
            await self.registration.showNotification('Quick reply could not be sent', {
              body: 'Tap to open chat and reply manually.',
              icon: '/favicon-192x192.png',
              badge: '/favicon-96x96.png',
              tag: `srmart-chat-err-${conversationId || 'reply'}`,
              data: { url: targetUrl, conversationId },
            });
          }
        } catch {
          // Fallback opens chat if offline
          if (self.clients.openWindow && targetUrl) {
            await self.clients.openWindow(targetUrl);
          }
        }
      })()
    );
    return;
  }

  event.waitUntil(
    (async () => {
      try {
        const windowClients = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });

        for (const client of windowClients) {
          if (client.url && client.url.startsWith(self.location.origin)) {
            if (typeof client.focus === 'function') {
              await client.focus();
            }
            const openChat = typeof targetUrl === 'string' && targetUrl.startsWith('/') && !targetUrl.startsWith('//')
              ? new URL(targetUrl, self.location.origin).searchParams.get('openChat') : null;
            if (conversationId || openChat === 'inbox') {
              client.postMessage({
                type: 'OPEN_CHAT_FROM_PUSH',
                conversationId: conversationId || 'inbox',
              });
            } else if (typeof targetUrl === 'string' && targetUrl.startsWith('/') && !targetUrl.startsWith('//') && typeof client.navigate === 'function') {
              await client.navigate(targetUrl).catch(() => { });
            }
            return;
          }
        }
      } catch {
        // Fallback to opening a fresh window below
      }

      if (self.clients.openWindow) {
        const safeUrl = typeof targetUrl === 'string' && targetUrl.startsWith('/') && !targetUrl.startsWith('//') ? targetUrl : '/';
        await self.clients.openWindow(safeUrl);
      }
    })()
  );
});
