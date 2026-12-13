import { useState, useEffect } from 'react';

/**
 * Returns true for phones (< 768px), iPads (including iPadOS desktop-mode UA),
 * and Android/other tablets so they receive the app view.
 * Windows/Mac/Linux desktops and laptops at >= 768px always stay in web view.
 */
export function isAppViewDevice() {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return true;

  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = String(nav.userAgent || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);

  // Explicit iPad / Android tablet / Kindle / PlayBook UAs
  if (/(iPad|Tablet|PlayBook|Silk)/i.test(ua)) return true;
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return true;

  // iPadOS 13+ reports Macintosh in desktop mode, but has touch points (Macs have 0)
  if (/Macintosh/i.test(ua) && maxTouchPoints > 1) return true;

  // Desktop OS (Windows / Linux desktop / ChromeOS) at >= 768px always stays in web view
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
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return isAppView;
}
