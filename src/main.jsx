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

// Register PWA Service Worker for home screen installation and fast offline shell in production
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        // Silently check for service worker script updates on page load
        registration.update().catch(() => {});
      })
      .catch((error) => {
        logger.error('Service worker registration failed:', error);
      });
  });
}

