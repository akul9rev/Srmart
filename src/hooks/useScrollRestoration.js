import { useEffect, useRef } from 'react';

/**
 * Robust SPA scroll restoration hook that sustains scroll position across page reloads
 * and back/forward navigation, while allowing fresh navigations to start cleanly at top.
 */
export function useScrollRestoration(currentPath, isAppInitializing) {
  const isNavigatingRef = useRef(false);
  const rawClean = typeof currentPath === 'string' ? currentPath.split('?')[0] : '/';
  const cleanPath = rawClean.length > 1 ? rawClean.replace(/\/+$/, '').toLowerCase() : (rawClean || '/');
  const isInitialLoadRef = useRef(true);

  // 1. Instruct browser to let our SPA control scroll restoration manually
  useEffect(() => {
    if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  // 2. Continuously record current scroll position per route in sessionStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Never record or restore scroll for auth pages - they must always begin at top 0
    const isAuth = cleanPath === '/login' || cleanPath === '/register' || cleanPath === '/signup' || cleanPath === '/auth' || cleanPath === '/forgot-password';
    if (isAuth) {
      try {
        sessionStorage.removeItem(`srmart_scroll_${cleanPath}`);
      } catch {}
      return;
    }

    const legacyKey = { '/': 'home', '/browse': 'browse', '/myspace': 'myspace' }[cleanPath];
    let rAFId = null;
    const saveCurrentScroll = () => {
      if (isNavigatingRef.current) return;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const pathKey = `srmart_scroll_${cleanPath}`;
      try {
        const offset = String(Math.round(y));
        if (sessionStorage.getItem(pathKey) !== offset) sessionStorage.setItem(pathKey, offset);
        if (legacyKey && sessionStorage.getItem(`srmart_${legacyKey}_scroll_pos`) !== offset) {
          sessionStorage.setItem(`srmart_${legacyKey}_scroll_pos`, offset);
        }
      } catch {}
    };

    const handleScroll = () => {
      if (rAFId) cancelAnimationFrame(rAFId);
      rAFId = requestAnimationFrame(saveCurrentScroll);
    };

    const handleBeforeUnload = () => {
      saveCurrentScroll();
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      if (rAFId) cancelAnimationFrame(rAFId);
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
    };
  }, [cleanPath]);

  // 3. Restore scroll ONLY on initial app load / page reload once app initialization completes
  useEffect(() => {
    if (isAppInitializing || typeof window === 'undefined') return;

    const isAuth = cleanPath === '/login' || cleanPath === '/register' || cleanPath === '/signup' || cleanPath === '/auth' || cleanPath === '/forgot-password';
    if (isAuth) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      return;
    }

    if (isInitialLoadRef.current) {
      isInitialLoadRef.current = false;
      const pathKey = `srmart_scroll_${cleanPath}`;
      let savedY = 0;
      try {
        const stored = sessionStorage.getItem(pathKey);
        if (stored) {
          savedY = parseInt(stored, 10);
        }
      } catch {}

    if (savedY > 0) {
      let isRestorationActive = true;
      const timers = [];

      const stopRestoration = () => {
        isRestorationActive = false;
        timers.forEach((t) => clearTimeout(t));
        timers.length = 0;
      };

      const applyScroll = () => {
        if (!isRestorationActive) return;
        window.scrollTo({ top: savedY, behavior: 'instant' });
        // If we reached the target position, no need to keep repeating
        const currentY = window.scrollY || document.documentElement.scrollTop || 0;
        if (Math.abs(currentY - savedY) <= 10) {
          stopRestoration();
        }
      };

      // Immediate attempt on frame 0
      applyScroll();

      const rAF = requestAnimationFrame(applyScroll);
      timers.push(setTimeout(applyScroll, 40));
      timers.push(setTimeout(applyScroll, 120));
      timers.push(setTimeout(applyScroll, 250));
      timers.push(setTimeout(applyScroll, 500));

      // If user starts scrolling or interacting, instantly yield control
      const onUserInteraction = () => {
        stopRestoration();
      };

      window.addEventListener('wheel', onUserInteraction, { passive: true });
      window.addEventListener('touchstart', onUserInteraction, { passive: true });
      window.addEventListener('pointerdown', onUserInteraction, { passive: true });

        return () => {
          cancelAnimationFrame(rAF);
          stopRestoration();
          window.removeEventListener('wheel', onUserInteraction);
          window.removeEventListener('touchstart', onUserInteraction);
          window.removeEventListener('pointerdown', onUserInteraction);
        };
      }
    }
  }, [cleanPath, isAppInitializing]);
}
