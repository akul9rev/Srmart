import React from 'react';
import { logger } from '../utils/logger';
import { copyTextToClipboard } from '../utils/clipboardUtils';

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, copied: false, copyError: false, offlineNotice: false };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    const splash = document.getElementById('app-splash');
    if (splash) {
      splash.remove();
    }
    logger.error('React ErrorBoundary caught unhandled crash:', error, {
      componentStack: errorInfo?.componentStack,
    });
  }

  clearAppCaches = async () => {
    // Never wipe CacheStorage or unregister Service Worker while offline — doing so bricks offline recovery
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.unregister();
      }
      if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('srmart_local_published_products');
        localStorage.removeItem('srmart_products');
        localStorage.removeItem('srmart_last_sync_iso');
        localStorage.removeItem('srmart_listings_last_fetch');
        localStorage.removeItem('srmart_saved_product_ids');
        localStorage.removeItem('srmart_deleted_listing_ids');
        localStorage.removeItem('srmart_profiles_cache');
        localStorage.removeItem('srmart_conversations');
        localStorage.removeItem('srmart_total_listings_count');
        localStorage.removeItem('srmart_search_query');
        localStorage.removeItem('srmart_selected_category');
      }
      return true;
    } catch (e) {
      return false;
    }
  };

  handleReload = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setState({ offlineNotice: true });
      return;
    }
    this.setState({ offlineNotice: false });
    await this.clearAppCaches();
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('force_reload', String(Date.now()));
        window.location.href = url.toString();
      } catch (e) {
        window.location.reload();
      }
    }
  };

  handleGoHome = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setState({ offlineNotice: true });
      return;
    }
    this.setState({ offlineNotice: false });
    await this.clearAppCaches();
    window.location.href = '/';
  };

  handleCopyError = async () => {
    const errorDetails = [
      `Error: ${this.state.error?.name || 'Error'}: ${this.state.error?.message || this.state.error}`,
      import.meta.env.DEV && this.state.error?.stack ? `Stack: ${this.state.error.stack}` : '',
      `URL: ${typeof window !== 'undefined' ? window.location.href : ''}`,
      `Time: ${new Date().toISOString()}`,
    ].filter(Boolean).join('\n\n');

    const ok = await copyTextToClipboard(errorDetails);
    this.setState({ copied: ok, copyError: !ok });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.floatingWidget) {
        return (
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, error: null })}
            title="Chat encountered an error — tap to reopen"
            aria-label="Reopen messages"
            className="fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-full bg-[#0f110d] text-white border border-red-400/50 shadow-2xl text-xs font-medium flex items-center gap-2 hover:border-[#70D100] cursor-pointer"
          >
            <span className="w-2 h-2 rounded-full bg-red-400" />
            <span>Reload Chat</span>
          </button>
        );
      }
      return (
        <div className="min-h-screen bg-off-white flex items-center justify-center p-4">
          <div className="bg-[#0f110d] text-white border border-white/15 rounded-[24px] p-6 sm:p-8 max-w-md w-full shadow-2xl text-center space-y-4 animate-fadeIn">
            <div className="w-14 h-14 rounded-2xl bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30 flex items-center justify-center mx-auto text-2xl font-bold">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>

            <h2 className="font-unica text-2xl uppercase tracking-wider text-white">
              Something went wrong
            </h2>

            <p className="text-white/60 text-xs sm:text-sm leading-relaxed">
              An unexpected error occurred while displaying this page. Your listings, account, and messages remain completely safe.
            </p>

            {Boolean(this.state.error) && (
              <details className="text-left bg-black/60 p-3 rounded-xl border border-red-500/30 overflow-x-auto max-h-48 text-[11px] font-mono text-red-300">
                <summary className="cursor-pointer text-xs font-semibold text-red-400 select-none pb-1">
                  Technical Details
                </summary>
                <p className="font-bold text-red-400 mb-1">
                  {String(this.state.error?.name || 'Error')}: {import.meta.env.DEV ? String(this.state.error?.message || this.state.error) : 'A rendering error occurred.'}
                </p>
                {import.meta.env.DEV && this.state.error?.stack && (
                  <pre className="text-white/50 text-[10px] whitespace-pre-wrap">{this.state.error.stack}</pre>
                )}
                <button
                  type="button"
                  onClick={this.handleCopyError}
                  className="mt-2 text-[10px] uppercase tracking-wider text-[#70D100] hover:underline cursor-pointer"
                >
                  {this.state.copied ? 'Copied Details' : this.state.copyError ? 'Could not copy' : 'Copy Error Details'}
                </button>
              </details>
            )}

            {this.state.offlineNotice && (
              <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2">
                You are currently offline. Connect to Wi-Fi or mobile data before reloading.
              </p>
            )}

            <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={this.handleReload}
                className="w-full sm:w-auto px-5 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
              >
                Reload Page
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="w-full sm:w-auto px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white/90 font-medium text-xs uppercase tracking-wider rounded-full border border-white/15 transition-all cursor-pointer"
              >
                Return to Campus Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
