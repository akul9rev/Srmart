const CACHE_NAME = 'srmart-cache-v335';
const IMAGE_CACHE_NAME = 'srmart-storage-images-v3';
const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/manifest.json?v=restore-2',
  '/favicon.ico',
  '/favicon.ico?v=restore-2',
  '/favicon.png',
  '/favicon.png?v=restore-2',
  '/favicon-48x48.png',
  '/favicon-48x48.png?v=restore-2',
  '/favicon-96x96.png',
  '/favicon-96x96.png?v=restore-2',
  '/favicon-192x192.png',
  '/favicon-192x192.png?v=restore-2',
  '/favicon.svg',
  '/favicon.svg?v=restore-2',
  '/fonts/Supreme_Variable-s.p.129lh6-72dinr.woff2',
  '/fonts/56b70b6a2323ee6e-s.p.3j93zs7wynxgq.woff2',
  '/images/logo-icon.png',
  '/images/logo-icon.png?v=restore-2',
  '/images/logo-icon-white.png',
  '/images/apple-touch-icon.png',
  '/images/apple-touch-icon.png?v=restore-2',
  '/images/pwa-192x192.png',
  '/images/pwa-192x192.png?v=restore-2',
  '/images/pwa-512x512.png',
  '/images/pwa-512x512.png?v=restore-2',
  '/images/pwa-maskable-512x512.png',
  '/images/pwa-maskable-512x512.png?v=restore-2',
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
            if (res && res.status === 200) {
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
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== IMAGE_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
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
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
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

  if (isPublicStorageImage) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;

        try {
          const networkResponse = await fetch(event.request);
          // Cache 200 OK (CORS/same-origin) and opaque status 0 (cross-origin <img>) to eliminate duplicate Supabase egress
          if (networkResponse && (networkResponse.status === 200 || networkResponse.type === 'opaque')) {
            cache.put(event.request, networkResponse.clone()).then(() => {
              trimCache(IMAGE_CACHE_NAME, 250);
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

  // 3. Explicitly bypass Supabase REST API, Auth, and Realtime/WebSocket
  // Never intercept or cache tokens, auth responses, chat messages, or marketplace database calls
  if (url.hostname.includes('supabase.co')) return;

  // 4. Same-origin protection: only apply general caching logic to same-origin first-party requests
  if (url.origin !== self.location.origin) return;

  // 4. Manifest must ALWAYS be Network-First so browsers & Android WebAPK detect updates automatically
  if (url.pathname === '/manifest.json') {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
          }
          return networkResponse;
        })
        .catch(() => caches.match('/manifest.json'))
    );
    return;
  }

  // 5. For SPA navigation requests: Network-First with forced revalidation & cached index.html fallback
  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          // Bypasses browser HTTP disk cache completely so Ctrl+R always gets freshest index.html and Vite bundle hashes
          const networkResponse = await fetch(event.request.url, {
            cache: 'no-store',
            headers: {
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            }
          });
          if (networkResponse && (networkResponse.status === 200 || networkResponse.type === 'opaque')) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put('/index.html', networkResponse.clone());
            return networkResponse;
          }
          if (networkResponse) return networkResponse;
        } catch (err) {
          // Network failed or device is offline - serve precached shell
        }
        const indexMatch = await caches.match('/index.html');
        if (indexMatch) return indexMatch;
        const rootMatch = await caches.match('/');
        if (rootMatch) return rootMatch;
        return new Response('Network error occurred', { status: 408, statusText: 'Request Timeout' });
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
        const cached = await cache.match(event.request);
        if (cached) return cached;

        try {
          const networkResponse = await fetch(event.request);
          const contentType = (networkResponse.headers.get('content-type') || '').toLowerCase();
          // Guard against SPA fallback returning text/html (200 OK) for missing/old hashed /assets/*.js
          if (networkResponse && networkResponse.status === 200 && !contentType.includes('text/html')) {
            cache.put(event.request, networkResponse.clone());
          }
          if (contentType.includes('text/html')) {
            return new Response('Stale asset', { status: 404 });
          }
          return networkResponse;
        } catch (err) {
          return new Response('Asset unavailable offline', { status: 503 });
        }
      })
    );
    return;
  }

  // 7. For other static assets (images, fonts, icons): Network-First, falling back to cache when offline
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (
          networkResponse &&
          networkResponse.status === 200 &&
          (url.pathname.startsWith('/images/') ||
            url.pathname.startsWith('/fonts/') ||
            url.pathname === '/favicon.ico')
        ) {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => caches.match(event.request))
  );
});
