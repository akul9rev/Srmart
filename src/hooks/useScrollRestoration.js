import { useEffect, useRef } from 'react';

/**
 * Robust SPA scroll restoration hook that sustains scroll position across page reloads
 * and back/forward navigation, while allowing fresh navigations to start cleanly at top.
 */
export function useScrollRestoration(currentPath, isAppInitializing) {
  const isNavigatingRef = useRef(false);
  const cleanPath = currentPath ? currentPath.split('?')[0] : '/';

  // 1. Instruct browser to let our SPA control scroll restoration manually
  useEffect(() => {
    if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  // 2. Continuously record current scroll position per route in sessionStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let rAFId = null;
    const saveCurrentScroll = () => {
      if (isNavigatingRef.current) return;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const pathKey = `srmart_scroll_${cleanPath}`;
      try {
        sessionStorage.setItem(pathKey, String(Math.round(y)));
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

  // 3. Restore scroll on page mount / reload once app initialization completes
  useEffect(() => {
    if (isAppInitializing || typeof window === 'undefined') return;

    const pathKey = `srmart_scroll_${cleanPath}`;
    let savedY = 0;
    try {
      const stored = sessionStorage.getItem(pathKey);
      if (stored) {
        savedY = parseInt(stored, 10);
      }
    } catch {}

    if (savedY > 0) {
      const applyScroll = () => {
        window.scrollTo({ top: savedY, behavior: 'instant' });
      };

      // Immediate attempt
      applyScroll();

      // Staggered attempts to account for DOM layout, images, and card mounting
      const rAF = requestAnimationFrame(applyScroll);
      const t1 = setTimeout(applyScroll, 50);
      const t2 = setTimeout(applyScroll, 150);
      const t3 = setTimeout(applyScroll, 300);
      const t4 = setTimeout(applyScroll, 550);
      const t5 = setTimeout(applyScroll, 900);

      return () => {
        cancelAnimationFrame(rAF);
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
        clearTimeout(t4);
        clearTimeout(t5);
      };
    }
  }, [cleanPath, isAppInitializing]);
}
