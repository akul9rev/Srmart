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
    logger.error('Unhandled promise rejection:', event.reason?.message || event.reason);
  });
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
)

// In development, ensure stale service workers or caches do not hijack requests
if ('serviceWorker' in navigator && import.meta.env.DEV) {
  navigator.serviceWorker.getRegistrations().then((registrations) => {
    for (const r of registrations) r.unregister();
  }).catch(() => {});
  if ('caches' in window) {
    caches.keys().then((names) => {
      for (const name of names) caches.delete(name);
    }).catch(() => {});
  }
}

// Register PWA Service Worker with active auto-upgrade and update detection
// Skip in search engine crawler/bot environments (Googlebot, Bingbot, Lighthouse) which reject service workers
const isSearchCrawler = typeof navigator !== 'undefined' && /bot|googlebot|crawler|spider|robot|crawling|lighthouse/i.test(navigator.userAgent);

if ('serviceWorker' in navigator && import.meta.env.PROD && !isSearchCrawler) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        // 1. Silent check on launch
        registration.update().catch(() => {});

        // 2. Auto-check on visibility change (whenever user switches back to the app)
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            registration.update().catch(() => {});
          }
        });

        // 3. Auto-check when device reconnects to internet
        window.addEventListener('online', () => {
          registration.update().catch(() => {});
        });

        // 4. Periodic check every 15 minutes while active
        const updateInterval = setInterval(() => {
          registration.update().catch(() => {});
        }, 15 * 60 * 1000);
        window.addEventListener('beforeunload', () => clearInterval(updateInterval));

        // 5. Instantly activate any waiting worker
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

    // 6. Seamless in-place reload when new version takes control (only when upgrading existing worker)
    let isRefreshing = false;
    const hadExistingController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!isRefreshing && hadExistingController) {
        isRefreshing = true;
        window.location.reload();
      }
    });

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'PWA_AUTO_UPGRADED' && !isRefreshing && hadExistingController) {
        isRefreshing = true;
        window.location.reload();
      }
    });
  });
}

