import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let activeTrapScrollLocks = 0;

function lockTrapBodyScroll() {
  if (typeof document === 'undefined') return;
  activeTrapScrollLocks += 1;
  document.body.style.overflow = 'hidden';
}

function unlockTrapBodyScroll() {
  if (typeof document === 'undefined') return;
  activeTrapScrollLocks = Math.max(0, activeTrapScrollLocks - 1);
  if (activeTrapScrollLocks === 0) {
    document.body.style.overflow = '';
  }
}

/**
 * Locks body scroll, focuses the modal on open, traps Tab/Shift+Tab inside modalRef,
 * handles Escape via onClose, and restores trigger focus on close.
 */
export function useModalFocusTrap(isOpen, modalRef, onClose) {
  const lastFocusedRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    lockTrapBodyScroll();

    const getFocusables = () => {
      if (!modalRef.current) return [];
      return Array.from(modalRef.current.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null
      );
    };

    const focusTimer = setTimeout(() => {
      const focusables = getFocusables();
      if (focusables.length > 0 && !modalRef.current?.contains(document.activeElement)) {
        focusables[0].focus();
      }
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusables();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !modalRef.current?.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !modalRef.current?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      unlockTrapBodyScroll();
      window.removeEventListener('keydown', handleKeyDown);
      const returnTarget = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === 'function') {
        setTimeout(() => {
          try {
            returnTarget.focus();
          } catch (e) {}
        }, 0);
      }
    };
  }, [isOpen, modalRef]);
}
