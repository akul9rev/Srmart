import React from 'react';
import { logger } from '../utils/logger';

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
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
    } catch (e) {}
  };

  handleReload = async () => {
    await this.clearAppCaches();
    if (typeof window !== 'undefined') {
      const currentPath = window.location.pathname || '/';
      const currentSearch = window.location.search || '';
      const separator = currentSearch.includes('?') ? '&' : '?';
      window.location.href = currentPath + currentSearch + separator + 'force_reload=' + Date.now();
    }
  };

  handleGoHome = async () => {
    await this.clearAppCaches();
    window.location.href = '/';
  };

  handleCopyError = () => {
    const errorDetails = [
      `Error: ${this.state.error?.name || 'Error'}: ${this.state.error?.message || this.state.error}`,
      this.state.error?.stack ? `Stack: ${this.state.error.stack}` : '',
      `URL: ${typeof window !== 'undefined' ? window.location.href : ''}`,
      `Time: ${new Date().toISOString()}`,
    ].filter(Boolean).join('\n\n');

    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(errorDetails).then(() => {
        alert('Error details copied to clipboard.');
      }).catch(() => {});
    }
  };

  render() {
    if (this.state.hasError) {
      if (typeof document !== 'undefined') {
        const splash = document.getElementById('app-splash');
        if (splash) splash.remove();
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

            {import.meta.env.DEV && Boolean(this.state.error) && (
              <details className="text-left bg-black/60 p-3 rounded-xl border border-red-500/30 overflow-x-auto max-h-48 text-[11px] font-mono text-red-300">
                <summary className="cursor-pointer text-xs font-semibold text-red-400 select-none pb-1">
                  Technical Details
                </summary>
                <p className="font-bold text-red-400 mb-1">{String(this.state.error?.name || 'Error')}: {String(this.state.error?.message || this.state.error)}</p>
                {this.state.error?.stack && (
                  <pre className="text-white/50 text-[10px] whitespace-pre-wrap">{this.state.error.stack}</pre>
                )}
                <button
                  type="button"
                  onClick={this.handleCopyError}
                  className="mt-2 text-[10px] uppercase tracking-wider text-[#70D100] hover:underline cursor-pointer"
                >
                  Copy Error Details
                </button>
              </details>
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
