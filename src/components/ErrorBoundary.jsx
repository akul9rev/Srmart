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

  handleReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/';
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

            {import.meta.env.DEV && this.state.error && (
              <div className="text-left bg-black/50 border border-white/10 rounded-xl p-3 text-xs font-mono text-red-300 max-h-32 overflow-y-auto">
                <p className="font-semibold text-white/70 text-[11px] mb-1">[Dev Only Error]</p>
                <p className="text-[11px] text-red-300">{this.state.error.message || String(this.state.error)}</p>
              </div>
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
