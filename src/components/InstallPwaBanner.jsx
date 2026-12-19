import React, { useState, useEffect } from 'react';

/**
 * Robust detection of whether the page is running inside an installed PWA / standalone app
 */
function isRunningStandalone() {
  if (typeof window === 'undefined') return false;

  // 1. Check all standalone display modes (Android WebAPK, Chrome standalone, minimal-ui)
  const isDisplayStandalone = 
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: minimal-ui)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches;
  if (isDisplayStandalone) return true;

  // 2. iOS Safari standalone home screen bookmark
  if (window.navigator && window.navigator.standalone === true) return true;

  // 3. Android WebAPK launch referrer
  if (document.referrer && (document.referrer.includes('android-app://') || document.referrer.includes('com.google.android.apps.chrome'))) {
    return true;
  }

  // 4. URL query parameters defined in start_url
  if (window.location.search && (
    window.location.search.includes('mode=standalone') || 
    window.location.search.includes('app=srmart') || 
    window.location.search.includes('source=pwa')
  )) {
    return true;
  }

  return false;
}

let shownThisPage = false;
function suppressed() {
  if (shownThisPage) return true;
  try { if (sessionStorage.getItem('srmart_install_shown')) return true; } catch {}
  try { return Number(localStorage.getItem('srmart_install_hide_until')) > Date.now(); }
  catch { return false; }
}

export default function InstallPwaBanner({ isAppView, home }) {
  const footerRef = React.useRef(null);
  const [nearFooter, setNearFooter] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState(() => {
    if (typeof window !== 'undefined' && window.__deferredPwaPrompt) {
      return window.__deferredPwaPrompt;
    }
    return null;
  });

  const [installed, setInstalled] = useState(isRunningStandalone);
  const [showGuide, setShowGuide] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(suppressed);
  const [visible, setVisible] = useState(false);
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const appleMobile = /iphone|ipad|ipod/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const safari = appleMobile && /webkit/i.test(ua) && !/crios|fxios|edgios|opios|duckduckgo|gsa/i.test(ua);
  const eligible = !installed && !dismissed && !nearFooter && (Boolean(deferredPrompt) || safari);

  useEffect(() => {
    if (!home || installed || !footerRef.current || typeof IntersectionObserver === 'undefined') {
      setNearFooter(false);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setNearFooter(entry.isIntersecting),
      { rootMargin: '0px 0px 100px 0px' });
    observer.observe(footerRef.current);
    return () => observer.disconnect();
  }, [home, installed]);

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem('srmart_install_hide_until', String(Date.now() + 86400000));
    } catch { /* Storage may be disabled in private browsing. */ }
  }

  useEffect(() => {
    // index.html captures the native event even before this component mounts.
    const refresh = () => setDeferredPrompt(window.__deferredPwaPrompt);
    const onInstalled = () => setInstalled(true);
    window.addEventListener('pwa-prompt-available', refresh);
    window.addEventListener('pwa-installed', onInstalled);
    refresh();
    if (typeof navigator.getInstalledRelatedApps === 'function') {
      navigator.getInstalledRelatedApps().then(apps => {
        if (apps.some(app => app.platform === 'webapp' && app.url && new URL(app.url).origin === location.origin)) onInstalled();
      }).catch(() => {});
    }
    return () => {
      window.removeEventListener('pwa-prompt-available', refresh);
      window.removeEventListener('pwa-installed', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!eligible) { setVisible(false); return; }
    let timer;
    let shown = false;
    const blocked = () => document.hidden || document.body.style.overflow === 'hidden' ||
      document.activeElement?.matches('input, textarea, select, [contenteditable="true"]') ||
      document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"], [data-chat-alert-prompt], .razorpay-container:not([style*="display: none"])');
    const check = () => {
      if (blocked()) {
        clearTimeout(timer);
        timer = undefined;
        if (shown) setDismissed(true);
      } else if (!shown && timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          if (blocked() || suppressed() || isRunningStandalone()) return;
          shown = shownThisPage = true;
          try { sessionStorage.setItem('srmart_install_shown', '1'); } catch {}
          setVisible(true);
        }, 10000);
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'role'] });
    const bodyObserver = new MutationObserver(check);
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    for (const event of ['focusin', 'focusout', 'visibilitychange']) document.addEventListener(event, check);
    check();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      bodyObserver.disconnect();
      for (const event of ['focusin', 'focusout', 'visibilitychange']) document.removeEventListener(event, check);
    };
  }, [eligible]);

  if (installed) return null;
  const guide = appleMobile
    ? 'Open SRMART in Safari, tap Share, then Add to Home Screen.'
    : 'Open your browser menu and look for Install app or Add to Home screen. If neither appears, try Chrome or Edge.';

  async function install(surface) {
    if (!deferredPrompt) {
      setShowGuide(open => open === surface ? null : surface);
      return;
    }
    if (busy) return;
    setBusy(true);
    // A native installation event can only be used once.
    if (window.__deferredPwaPrompt === deferredPrompt) window.__deferredPwaPrompt = null;
    setDeferredPrompt(null);
    try {
      await deferredPrompt.prompt();
      if ((await deferredPrompt.userChoice)?.outcome === 'accepted') setInstalled(true);
      else dismiss();
    } catch {
      setShowGuide('footer');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    {home && (
      <section ref={footerRef} aria-label="Get the SRMART app" className="bg-[#0b0d10] px-4 py-5 text-white">
        <div className="mx-auto flex max-w-md items-center gap-3">
          <img src="/images/pwa-192x192.png" alt="" width="44" height="44" className="shrink-0 rounded-xl ring-1 ring-white/15" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">Get the SRMART app</p>
            <p className="mt-0.5 text-xs text-white/65">Open SRMART in one tap.</p>
          </div>
          <button type="button" onClick={() => install('footer')} disabled={busy}
            aria-label="Install SRMART" aria-expanded={deferredPrompt ? undefined : showGuide === 'footer'}
            className="min-h-11 shrink-0 rounded-full bg-[#70D100] px-5 text-sm font-bold text-black hover:bg-[#92e735] focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-white">
            Install
          </button>
        </div>
        {showGuide === 'footer' && !deferredPrompt && <p role="status" className="mx-auto mt-3 max-w-md text-sm text-white/80">{guide}</p>}
      </section>
    )}
    {eligible && visible && (
    <aside aria-label="Install SRMART" className={`fixed z-30 inset-x-2 bottom-[calc(76px+env(safe-area-inset-bottom,0px))] motion-safe:animate-fadeIn ${isAppView ? '' : 'md:left-6 md:right-auto md:bottom-6 md:w-96'}`}>
      <div className="mx-auto max-w-md rounded-2xl border border-[#70D100]/30 bg-[#10120f] p-2 text-white shadow-xl sm:p-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <img src="/images/pwa-192x192.png" alt="" width="44" height="44"
            className="h-10 w-10 shrink-0 rounded-xl ring-1 ring-white/15 sm:h-11 sm:w-11" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold leading-tight sm:text-base">SRMART</p>
            <p className="mt-1 text-xs leading-snug text-white/70">Open from your home screen</p>
          </div>
          <button type="button" onClick={() => install('banner')} disabled={busy}
            aria-label="Install SRMART" aria-expanded={deferredPrompt ? undefined : showGuide === 'banner'}
            className="min-h-11 shrink-0 rounded-full bg-[#70D100] px-4 text-sm font-bold text-black transition-colors hover:bg-[#92e735] focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-white sm:px-5">
            Install
          </button>
          <button type="button" onClick={dismiss} aria-label="Dismiss install banner"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/65 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-white">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      {showGuide === 'banner' && (
        <p className="mt-3 border-t border-white/10 pt-3 text-sm text-white/80">
          {guide}
        </p>
      )}
      </div>
    </aside>
    )}
    </>
  );
}
