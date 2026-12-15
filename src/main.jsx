import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { logger } from './utils/logger.js'
import './index.css'

// Global unhandled error & rejection listeners for production diagnostics
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    logger.error('Global runtime error:', event.message || event.error, {
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reasonMsg = String(event.reason?.message || event.reason || '');
    logger.error('Unhandled promise rejection:', reasonMsg);
    if (reasonMsg.includes('ResizeObserver') || reasonMsg.includes('AbortError')) {
      event.preventDefault();
    }
  });

  // Handle stale Vite dynamic chunk/preload errors seamlessly when online
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const reloadKey = 'srmart_vite_preload_reloaded';
      if (!sessionStorage.getItem(reloadKey)) {
        sessionStorage.setItem(reloadKey, '1');
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)

try {
  sessionStorage.removeItem('srmart_boot_script_recover');
  sessionStorage.removeItem('srmart_boot_script_recover_ts');
  sessionStorage.removeItem('srmart_vite_preload_reloaded');
  if (typeof window !== 'undefined' && window.location.search.includes('_cb=')) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('_cb');
    window.history.replaceState({}, '', cleanUrl.pathname + (cleanUrl.search || '') + (cleanUrl.hash || ''));
  }
} catch { }

// In development, ensure stale service workers or caches do not hijack requests
if ('serviceWorker' in navigator && import.meta.env.DEV) {
  navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const r of registrations) r.unregister();
  }).catch(() => { });
  if ('caches' in window) {
    caches.keys().then((names) => {
      for (const name of names) caches.delete(name);
    }).catch(() => { });
  }
}

// Register PWA Service Worker with active auto-upgrade and update detection
// Skip in search engine crawler/bot environments (Googlebot, Bingbot, Lighthouse) which reject service workers
const isSearchCrawler = typeof navigator !== 'undefined' && /bot|googlebot|crawler|spider|robot|crawling|lighthouse/i.test(navigator.userAgent);

if ('serviceWorker' in navigator && import.meta.env.PROD && !isSearchCrawler) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        let lastUpdateCheck = 0;
        const triggerUpdate = () => {
          if (document.visibilityState !== 'visible' || Date.now() - lastUpdateCheck < 5 * 60 * 1000) return;
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          lastUpdateCheck = Date.now();
          registration.update().catch(() => { });
        };

        // 1. Silent check on launch
        triggerUpdate();

        // 2. Auto-check on visibility change (whenever user switches back to the app on mobile or desktop)
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            triggerUpdate();
          }
        });

        // 3. Auto-check on window focus (switching desktop tabs or mobile app refocus)
        window.addEventListener('focus', triggerUpdate);

        // 4. Auto-check when device reconnects to internet
        window.addEventListener('online', triggerUpdate);

        // 5. Periodic check every 5 minutes while active so desktop and mobile never fall out of sync
        const updateInterval = setInterval(triggerUpdate, 5 * 60 * 1000);
        window.addEventListener('beforeunload', () => clearInterval(updateInterval));

        // 6. Instantly activate any waiting worker
        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        registration.addEventListener('updatefound', () => {
          const installingWorker = registration.installing;
          if (installingWorker) {
            installingWorker.addEventListener('statechange', () => {
              if (installingWorker.state === 'installed' && navigator.serviceWorker.controller) {
                installingWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          }
        });
      })
      .catch((error) => {
        // Suppress benign rejections from bots or restricted contexts to keep Google Search Console console clean
        if (isSearchCrawler || error?.message === 'Rejected' || String(error).includes('Rejected')) {
          return;
        }
        logger.warn('Service worker registration notice:', error?.message || error);
      });

    // 7. Seamless in-place reload when a new service worker version is activated
    let isRefreshing = false;
    const hadExistingController = Boolean(navigator.serviceWorker.controller);

    const clearStaleCatalogCaches = () => {
      try {
        sessionStorage.removeItem('srmart_listings_last_fetch');
        sessionStorage.removeItem('srmart_browse_visible_count');
        localStorage.removeItem('srmart_local_published_products');
        localStorage.removeItem('srmart_last_sync_iso');
        localStorage.removeItem('srmart_listings_last_fetch');
      } catch (e) { }
    };

    const performAutoUpgradeReload = () => {
      if (isRefreshing) return;
      isRefreshing = true;
      clearStaleCatalogCaches();
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadExistingController) {
        performAutoUpgradeReload();
      }
    });

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'PWA_AUTO_UPGRADED' && event.data.version) {
        const newVersion = event.data.version;
        let recordedVersion = null;
        try { recordedVersion = sessionStorage.getItem('srmart_sw_active_version'); } catch (e) { }

        if (!recordedVersion) {
          // First activation in this session: record current active version without disrupting user
          try { sessionStorage.setItem('srmart_sw_active_version', newVersion); } catch (e) { }
          return;
        }

        if (recordedVersion !== newVersion) {
          // New deployment detected: purge stale catalog caches without wiping active recovery/auth session keys
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          clearStaleCatalogCaches();
          try {
            sessionStorage.setItem('srmart_sw_active_version', newVersion);
          } catch (e) { }
          performAutoUpgradeReload();
        }
      }
    });
  });
}

