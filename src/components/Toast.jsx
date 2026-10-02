import React from 'react';

/**
 * Universal SRMART Toast Component
 * Minimal, dark, high-contrast, perfectly aligned with the campus aesthetic.
 */
export default function Toast({ toast, onDismiss }) {
  if (!toast) return null;

  const isError = toast.type === 'error';
  const isMessage = toast.type === 'message';
  const isWarning = toast.type === 'warning';
  const isSuccess = (toast.type === 'success' || !toast.type) && !isMessage;

  const title = toast.title || (isError ? 'Notice' : isMessage ? 'New Message' : isSuccess ? 'Success' : 'Update');
  const message = typeof toast === 'string' ? toast : toast.message || toast.text || '';
  const isClickable = typeof toast.onClick === 'function';

  const handleToastClick = () => {
    if (isClickable) {
      toast.onClick();
      if (onDismiss) onDismiss();
    }
  };

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fixed top-4 sm:top-6 inset-x-4 sm:inset-x-auto sm:right-6 z-[9999] max-w-md pointer-events-auto animate-fadeIn"
    >
      <div
        onClick={isClickable ? handleToastClick : undefined}
        className={`bg-[#0f110d] text-white rounded-2xl border p-4 sm:p-4.5 shadow-[0_12px_36px_rgba(0,0,0,0.85)] flex items-start gap-3 backdrop-blur-xl transition-all ${
          isClickable ? 'cursor-pointer hover:border-[#70D100] active:scale-[0.99]' : ''
        } ${
          isError
            ? 'border-red-500/50 shadow-[0_0_24px_rgba(239,68,68,0.2)]'
            : isWarning
            ? 'border-amber-500/50 shadow-[0_0_24px_rgba(245,158,11,0.2)]'
            : isMessage
            ? 'border-[#70D100]/60 shadow-[0_0_28px_rgba(112,209,0,0.25)]'
            : 'border-[#70D100]/40 shadow-[0_0_24px_rgba(112,209,0,0.15)]'
        }`}
      >
        {/* Status Icon */}
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
            isError
              ? 'bg-red-500/15 border-red-500/40 text-red-400'
              : isWarning
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
              : isMessage
              ? 'bg-[#70D100]/20 border-[#70D100]/60 text-[#70D100]'
              : 'bg-[#70D100]/15 border-[#70D100]/40 text-[#70D100]'
          }`}
        >
          {isError ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          ) : isWarning ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          ) : isMessage ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0 pr-1 pt-0.5">
          <h4 className="text-xs sm:text-sm font-bold uppercase tracking-wider font-unica flex items-center gap-2">
            <span className={isError ? 'text-red-400' : isWarning ? 'text-amber-400' : 'text-[#70D100]'}>
              {title}
            </span>
            <span className="text-[10px] lowercase tracking-normal font-sans text-white/40">• just now</span>
          </h4>
          <p className="text-xs text-white/85 leading-relaxed mt-0.5 break-words">
            {message}
          </p>
        </div>

        {/* Close Button */}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="text-white/40 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer shrink-0"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
