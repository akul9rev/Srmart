import { useState, useEffect } from 'react';

/**
 * Returns true for phones, iPads (all sizes including iPadOS desktop-mode UA),
 * and Android/other tablets so they consistently receive the app view.
 * Desktops and laptops with fine pointers at >= 768px remain in web view.
 */
export function isAppViewDevice() {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return true;

  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = String(nav.userAgent || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);

  if (/(iPad|Tablet|PlayBook|Silk)/i.test(ua)) return true;
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && maxTouchPoints > 1) return true;

  try {
    if (window.matchMedia('(pointer: coarse)').matches && window.innerWidth <= 1400) {
      return true;
    }
  } catch { }

  return false;
}

export function useIsAppView() {
  const [isAppView, setIsAppView] = useState(() => isAppViewDevice());

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const update = () => setIsAppView(isAppViewDevice());
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    let mql = null;
    try {
      mql = window.matchMedia('(pointer: coarse)');
      if (mql?.addEventListener) mql.addEventListener('change', update);
    } catch { }
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      try {
        if (mql?.removeEventListener) mql.removeEventListener('change', update);
      } catch { }
    };
  }, []);

  return isAppView;
}
