const CACHE_NAME = 'srmart-cache-v4';
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.ico',
  '/fonts/Supreme_Variable-s.p.129lh6-72dinr.woff2',
  '/fonts/56b70b6a2323ee6e-s.p.3j93zs7wynxgq.woff2',
  '/images/logo-icon.png',
  '/images/logo-icon-white.png',
  '/images/apple-touch-icon.png',
  '/images/pwa-192x192.png',
  '/images/pwa-512x512.png',
  '/images/pwa-maskable-512x512.png',
  '/images/placeholder.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Resilient precaching: individual try/catch prevents single asset glitch from failing installation
      await Promise.all(
        PRECACHE_ASSETS.map(async (asset) => {
          try {
            await cache.add(asset);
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
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  // 1. Only handle GET requests
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // 2. Explicitly bypass Supabase REST API, Auth, Realtime/WebSocket, and Storage
  // Never intercept or cache tokens, auth responses, chat messages, or marketplace data
  if (url.hostname.includes('supabase.co')) return;

  // 3. Same-origin protection: only apply caching logic to same-origin first-party requests
  if (url.origin !== self.location.origin) return;

  // 4. For SPA navigation requests: Network-First with cached index.html fallback
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put('/index.html', responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(async () => {
          const indexMatch = await caches.match('/index.html');
          if (indexMatch) return indexMatch;
          const rootMatch = await caches.match('/');
          if (rootMatch) return rootMatch;
          return new Response('Network error occurred', { status: 408, statusText: 'Request Timeout' });
        })
    );
    return;
  }

  // 5. For static assets (hashed JS/CSS, images, fonts, icons): Cache-first with network revalidation
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            (url.pathname.startsWith('/assets/') ||
              url.pathname.startsWith('/images/') ||
              url.pathname.startsWith('/fonts/') ||
              url.pathname === '/favicon.ico' ||
              url.pathname === '/manifest.json')
          ) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});
