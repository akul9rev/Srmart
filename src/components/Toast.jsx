import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, MessageCircle, X } from 'lucide-react';

/**
 * Universal SRMART Toast Component
 * Minimal, dark, high-contrast, accessible, aligned with campus aesthetic.
 */
export default function Toast({ toast, onDismiss, chatToasts = [], onDismissChatToast }) {
  const hasToast = Boolean(toast && (toast.message || toast.title));
  const hasChatToasts = Array.isArray(chatToasts) && chatToasts.length > 0;
  if (!hasToast && !hasChatToasts) return null;

  const type = toast?.type || 'info';
  const isError = type === 'error';
  const isWarning = type === 'warning';
  const isSuccess = type === 'success';

  const borderClass = isError
    ? 'border-red-500/45'
    : isWarning
      ? 'border-amber-400/45'
      : isSuccess
        ? 'border-[#70D100]/45'
        : 'border-white/20';

  const iconClass = isError
    ? 'bg-red-500/15 text-red-400'
    : isWarning
      ? 'bg-amber-400/15 text-amber-300'
      : isSuccess
        ? 'bg-[#70D100]/15 text-[#70D100]'
        : 'bg-white/10 text-white/80';

  const Icon = isError
    ? AlertCircle
    : isWarning
      ? AlertTriangle
      : isSuccess
        ? CheckCircle2
        : Info;

  return (
    <div
      className="fixed bottom-20 md:bottom-6 right-4 left-4 md:left-auto md:w-full md:max-w-sm z-[120] pointer-events-none flex flex-col gap-2 items-end"
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      {hasChatToasts && chatToasts.map((ct) => (
        <div
          key={ct.convId}
          role="button"
          tabIndex={0}
          onClick={() => ct.onClick?.()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              ct.onClick?.();
            }
          }}
          className="pointer-events-auto w-full bg-[#0f110d]/95 backdrop-blur-md text-white rounded-2xl border border-[#70D100]/45 px-3.5 py-2.5 shadow-2xl flex items-center gap-2.5 animate-fadeIn cursor-pointer hover:bg-[#171a14] focus:outline-none focus:ring-2 focus:ring-[#70D100]/60"
        >
          <div className="w-7 h-7 rounded-xl bg-[#70D100]/15 text-[#70D100] flex items-center justify-center shrink-0">
            <MessageCircle className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold tracking-wide text-white leading-tight truncate">
              {ct.title}
            </p>
            <p className="text-[11px] text-white/75 leading-snug mt-0.5 truncate">
              {ct.message}
            </p>
          </div>
          {typeof onDismissChatToast === 'function' && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDismissChatToast(ct.convId);
              }}
              aria-label="Dismiss chat notification"
              className="text-white/45 hover:text-white p-1 -mr-1 rounded-lg transition-colors cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ))}
      {hasToast && (
      <div
        role={typeof toast.onClick === 'function' ? 'button' : undefined}
        tabIndex={typeof toast.onClick === 'function' ? 0 : undefined}
        onClick={typeof toast.onClick === 'function' ? toast.onClick : undefined}
        onKeyDown={
          typeof toast.onClick === 'function'
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toast.onClick(e);
                }
              }
            : undefined
        }
        className={`pointer-events-auto w-full bg-[#0f110d]/95 backdrop-blur-md text-white rounded-2xl border ${borderClass} px-4 py-3 shadow-2xl flex items-start gap-3 animate-fadeIn ${typeof toast.onClick === 'function' ? 'cursor-pointer hover:bg-[#171a14] focus:outline-none focus:ring-2 focus:ring-[#70D100]/60' : ''}`}
      >
        <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${iconClass}`}>
          <Icon className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          {toast.title && (
            <p className="text-xs font-bold tracking-wide text-white leading-tight">
              {toast.title}
            </p>
          )}
          {toast.message && (
            <p className="text-[11px] sm:text-xs text-white/75 leading-snug mt-0.5 break-words">
              {toast.message}
            </p>
          )}
        </div>
        {typeof onDismiss === 'function' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismiss();
            }}
            aria-label="Dismiss notification"
            className="text-white/45 hover:text-white p-1 -mr-1 -mt-0.5 rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      )}
    </div>
  );
}
