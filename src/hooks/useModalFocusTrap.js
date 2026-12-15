import { useEffect, useId, useRef } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const activeBodyScrollLocks = new Set();
let savedOverflow = null;
const activeModalHistoryKeys = new Set();

export function registerModalHistoryKey(key) {
  if (key) activeModalHistoryKeys.add(String(key));
}

export function unregisterModalHistoryKey(key) {
  if (key) activeModalHistoryKeys.delete(String(key));
}

export function consumePoppedModalHistory() {
  if (typeof window === 'undefined' || activeModalHistoryKeys.size === 0) return false;
  const currentState = window.history.state || {};
  let matched = false;
  for (const key of Array.from(activeModalHistoryKeys)) {
    if (!currentState[key]) {
      activeModalHistoryKeys.delete(key);
      matched = true;
    }
  }
  return matched;
}

export function acquireBodyScrollLock(lockKey) {
  if (typeof document === 'undefined') return;
  if (activeBodyScrollLocks.size === 0) savedOverflow = { body: document.body.style.overflow, html: document.documentElement.style.overflow };
  activeBodyScrollLocks.add(String(lockKey));
  document.body.style.overflow = 'hidden';
  document.documentElement.style.overflow = 'hidden';
}

export function releaseBodyScrollLock(lockKey) {
  if (typeof document === 'undefined') return;
  activeBodyScrollLocks.delete(String(lockKey));
  if (activeBodyScrollLocks.size === 0 && savedOverflow) {
    document.body.style.overflow = savedOverflow.body;
    document.documentElement.style.overflow = savedOverflow.html;
    savedOverflow = null;
  }
}

/**
 * Locks body scroll, focuses the modal on open, traps Tab/Shift+Tab inside modalRef,
 * handles Escape via onClose, and restores trigger focus on close.
 */
export function useModalFocusTrap(isOpen, modalRef, onClose) {
  const lockId = useId();
  const lastFocusedRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;

    const lockKey = `focus-trap-${lockId}`;
    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    acquireBodyScrollLock(lockKey);

    const getFocusables = () => {
      if (!modalRef.current) return [];
      return Array.from(modalRef.current.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
        if (el.getClientRects().length === 0) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });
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
      releaseBodyScrollLock(lockKey);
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
  }, [isOpen, modalRef, lockId]);
}
