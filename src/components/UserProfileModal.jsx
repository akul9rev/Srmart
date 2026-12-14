import React, { useState, useEffect, useRef } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { acquireBodyScrollLock, releaseBodyScrollLock } from '../hooks/useModalFocusTrap';

export default function UserProfileModal({ onNavigate }) {
  const {
    viewingProfile,
    closeUserProfileModal,
  } = useMarketplace();

  const [avatarError, setAvatarError] = useState(false);
  const dialogRef = useRef(null);
  const lastFocusedRef = useRef(null);

  useEffect(() => {
    setAvatarError(false);
  }, [viewingProfile]);

  useEffect(() => {
    if (!viewingProfile) {
      releaseBodyScrollLock('user-profile-modal');
      return;
    }

    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    acquireBodyScrollLock('user-profile-modal');

    const getFocusables = () => {
      if (!dialogRef.current) return [];
      return Array.from(
        dialogRef.current.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);
    };

    const focusTimer = setTimeout(() => {
      const focusables = getFocusables();
      if (focusables.length > 0 && !dialogRef.current?.contains(document.activeElement)) {
        focusables[0].focus();
      }
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeUserProfileModal();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusables();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !dialogRef.current?.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialogRef.current?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      releaseBodyScrollLock('user-profile-modal');
      window.removeEventListener('keydown', handleKeyDown);
      const returnTarget = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === 'function') {
        setTimeout(() => {
          try {
            returnTarget.focus();
          } catch (e) { }
        }, 0);
      }
    };
  }, [viewingProfile, closeUserProfileModal]);

  if (!viewingProfile) return null;

  const initial = viewingProfile?.name ? String(viewingProfile.name).trim().charAt(0).toUpperCase() : 'U';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
      onClick={closeUserProfileModal}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-profile-title"
        className="relative w-full max-w-[390px] sm:max-w-[410px] max-h-[90dvh] overflow-y-auto overflow-x-hidden no-scrollbar bg-[#0f110d] rounded-[24px] border border-white/15 p-6 sm:p-8 text-white shadow-2xl space-y-5 text-center animate-scaleUp"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Subtle Ambient Background Glow */}
        <div className="absolute inset-0 overflow-hidden rounded-[24px] pointer-events-none">
          <div className="absolute -top-12 -right-12 w-40 h-40 bg-[#70D100]/12 rounded-full blur-3xl" />
          <div className="absolute -bottom-10 -left-10 w-36 h-36 bg-[#70D100]/12 rounded-full blur-3xl" />
        </div>

        {/* Single Top Close Button */}
        <button
          type="button"
          onClick={closeUserProfileModal}
          className="absolute top-3.5 right-3.5 min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-white/10 hover:bg-white/20 text-white/75 hover:text-white flex items-center justify-center transition-all cursor-pointer text-base z-20 hover:scale-105 active:scale-95 touch-manipulation"
          aria-label="Close"
        >
          ✕
        </button>

        {/* Profile Picture (PFP) */}
        <div className="relative z-10 flex flex-col items-center pt-2">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-[#70D100] border-2 border-[#70D100] shadow-[0_0_28px_rgba(112,209,0,0.35)] flex items-center justify-center text-black font-unica text-4xl sm:text-5xl font-bold overflow-hidden select-none">
            {viewingProfile.avatar && !isGoogleAvatar(viewingProfile.avatar) && !avatarError ? (
              <img
                src={getOptimizedImageUrl(viewingProfile.avatar)}
                alt={viewingProfile.name || 'Profile'}
                className="w-full h-full object-cover"
                loading="eager"
                decoding="sync"
                onError={() => setAvatarError(true)}
              />
            ) : (
              <span className="w-full h-full flex items-center justify-center leading-none">
                {initial}
              </span>
            )}
          </div>

          {/* User Name */}
          <h2 id="user-profile-title" className="font-unica text-2xl sm:text-3xl font-bold uppercase tracking-wider text-white mt-4 leading-tight">
            {viewingProfile.name || 'SRM Student'}
          </h2>
          <p className="text-xs text-white/50 font-mono mt-1">
            SRM Institute of Science & Technology
          </p>
        </div>

        {/* Branch & Grade Info */}
        <div className="relative z-10 bg-[#151712] rounded-2xl border border-white/10 p-4 space-y-3 text-left">
          {/* Branch / Department */}
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center flex-shrink-0">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
                <path d="M6 12v5c3 3 9 3 12 0v-5" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <span className="text-[10px] uppercase font-bold tracking-wider text-white/40 block leading-none">
                Branch / Department
              </span>
              <span className="text-sm font-semibold text-white truncate block mt-1">
                {viewingProfile.department && viewingProfile.department !== 'Engineering' && viewingProfile.department !== '—' ? viewingProfile.department : '—'}
              </span>
            </div>
          </div>

          {/* Grade / Year */}
          <div className="flex items-center gap-3 pt-3 border-t border-white/5">
            <div className="w-9 h-9 rounded-xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center flex-shrink-0">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <span className="text-[10px] uppercase font-bold tracking-wider text-white/40 block leading-none">
                Grade / Year
              </span>
              <span className="text-sm font-semibold text-white truncate block mt-1">
                {viewingProfile.year && viewingProfile.year !== 'Student' && viewingProfile.year !== '—' ? viewingProfile.year : '—'}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
