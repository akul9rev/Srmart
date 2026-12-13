import { useState, useEffect } from 'react';

/**
 * Returns true for phones (< 768px), iPads (all sizes including iPad Pro 13" & iPadOS desktop-mode UA),
 * and Android/other tablets so they consistently receive the app view.
 * Windows/Mac/Linux desktops and laptops at >= 768px remain in web view.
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

  // iPadOS 13+ & Chrome DevTools iPad Pro emulation report Macintosh with touch points (>= 1)
  if (/Macintosh/i.test(ua) && maxTouchPoints > 0) return true;

  // Windows desktops/laptops (even touchscreen laptops) stay in web view at >= 768px
  if (/Windows/i.test(ua)) return false;

  // Touch-primary, hover-less tablets (e.g. emulated or Linux tablets) up to 1400px
  try {
    if (
      window.matchMedia('(pointer: coarse)').matches &&
      window.matchMedia('(hover: none)').matches &&
      window.innerWidth <= 1400
    ) {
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
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return isAppView;
}
