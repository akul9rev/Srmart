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

export default function InstallPwaBanner() {
  const [deferredPrompt, setDeferredPrompt] = useState(() => {
    if (typeof window !== 'undefined' && window.__deferredPwaPrompt) {
      return window.__deferredPwaPrompt;
    }
    return null;
  });

  // Session-persisted dismissal: if the user closed the banner once, remember across reloads in this session
  const [isDismissed, setIsDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('srmart_pwa_dismissed') === 'true';
    } catch (e) {
      return false;
    }
  });

  const [isStandalone, setIsStandalone] = useState(() => isRunningStandalone());
  const [isIOS, setIsIOS] = useState(false);
  const [isSafari, setIsSafari] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    // If running in installed app, lock out banner completely
    if (isRunningStandalone()) {
      setIsStandalone(true);
      return;
    }

    // Platform detection
    const ua = (window.navigator && window.navigator.userAgent) ? window.navigator.userAgent.toLowerCase() : '';
    const isApple = /iphone|ipad|ipod/.test(ua) || (window.navigator?.platform === 'MacIntel' && window.navigator?.maxTouchPoints > 1);
    const isWebKit = /webkit/.test(ua);
    const isExcludedBrowser = /crios|chrome|fxios|edgios|opios|duckduckgo|gsa/.test(ua);
    const isSafariBrowser = isWebKit && !isExcludedBrowser;

    if (isApple) {
      setIsIOS(true);
      if (isSafariBrowser) {
        setIsSafari(true);
      }
    }

    // Check if early head script already captured prompt
    if (window.__deferredPwaPrompt) {
      setDeferredPrompt(window.__deferredPwaPrompt);
    }

    // Check getInstalledRelatedApps API in Chromium to suppress for installed users
    if (typeof navigator !== 'undefined' && 'getInstalledRelatedApps' in navigator) {
      navigator.getInstalledRelatedApps().then((apps) => {
        if (apps && apps.length > 0) {
          setIsStandalone(true);
        }
      }).catch(() => {});
    }

    // Listen to custom event dispatched by early index.html script
    const handlePromptAvailable = (e) => {
      if (isRunningStandalone()) return;
      const promptEvent = e.detail || window.__deferredPwaPrompt;
      if (promptEvent) {
        setDeferredPrompt(promptEvent);
      }
    };

    const handleBeforeInstall = (e) => {
      if (isRunningStandalone()) return;
      e.preventDefault();
      window.__deferredPwaPrompt = e;
      try {
        localStorage.removeItem('srmart_pwa_installed');
      } catch (err) {}
      setDeferredPrompt(e);
    };

    const handleAppInstalled = () => {
      setIsStandalone(true);
      setIsDismissed(true);
      setDeferredPrompt(null);
      if (typeof window !== 'undefined') {
        window.__deferredPwaPrompt = null;
      }
      try {
        localStorage.setItem('srmart_pwa_installed', 'true');
        sessionStorage.setItem('srmart_pwa_dismissed', 'true');
      } catch (err) {}
    };

    window.addEventListener('pwa-prompt-available', handlePromptAvailable);
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('pwa-installed', handleAppInstalled);

    return () => {
      window.removeEventListener('pwa-prompt-available', handlePromptAvailable);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('pwa-installed', handleAppInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    const promptObj = deferredPrompt || (typeof window !== 'undefined' ? window.__deferredPwaPrompt : null);
    
    // Direct 1-tap browser installation prompt for Android / Desktop Chromium
    if (promptObj) {
      try {
        await promptObj.prompt();
        const choiceResult = await promptObj.userChoice;
        if (choiceResult && choiceResult.outcome === 'accepted') {
          setIsDismissed(true);
          setIsStandalone(true);
          try {
            localStorage.setItem('srmart_pwa_installed', 'true');
            sessionStorage.setItem('srmart_pwa_dismissed', 'true');
          } catch (e) {}
        }
        setDeferredPrompt(null);
        if (typeof window !== 'undefined') {
          window.__deferredPwaPrompt = null;
        }
      } catch (err) {
        console.error('Failed to trigger PWA install:', err);
      }
    } else if (isIOS) {
      setShowIOSGuide((prev) => !prev);
    }
  };

  const handleDismiss = () => {
    setIsDismissed(true);
    try {
      sessionStorage.setItem('srmart_pwa_dismissed', 'true');
    } catch (e) {}
  };

  // Check if session was dismissed (via state or sessionStorage)
  const isSessionDismissed = isDismissed || (() => {
    try {
      return sessionStorage.getItem('srmart_pwa_dismissed') === 'true';
    } catch (e) {
      return false;
    }
  })();

  const [hasOpenModal, setHasOpenModal] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const checkModalState = () => {
      const bodyLocked = document.body?.style?.overflow === 'hidden';
      const activeDialog = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
      setHasOpenModal(bodyLocked || activeDialog);
    };
    checkModalState();
    const observer = new MutationObserver(checkModalState);
    observer.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    const dialogObserver = new MutationObserver(checkModalState);
    dialogObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['role', 'aria-modal'],
      childList: true,
      subtree: true,
    });
    return () => { observer.disconnect(); dialogObserver.disconnect(); };
  }, []);

  // NEVER render if running inside the installed standalone app, dismissed in this session, or a modal/editor is open
  if (isStandalone || isRunningStandalone() || isSessionDismissed || hasOpenModal) {
    return null;
  }

  // Active prompt object check
  const promptObj = deferredPrompt || (typeof window !== 'undefined' ? window.__deferredPwaPrompt : null);

  // If flagged as installed in localStorage and no active install prompt is available, suppress banner
  if (!promptObj) {
    try {
      if (localStorage.getItem('srmart_pwa_installed') === 'true') {
        return null;
      }
    } catch (e) {}
  }

  // On Android & Desktop Chromium:
  // ONLY render when promptObj is available.
  // Chrome NEVER fires beforeinstallprompt if the app is already installed on the device.
  // This ensures installed users NEVER see the banner, and uninstalled users get direct 1-tap install.
  if (!promptObj && !isIOS) {
    return null;
  }

  // On iOS: only render in Safari when not standalone and not installed
  if (isIOS && !isSafari) {
    return null;
  }

  return (
    <div className="fixed bottom-[calc(env(safe-area-inset-bottom,0px)+74px)] left-3 right-3 z-40 md:relative md:inset-auto md:mx-auto md:my-5 md:max-w-sm animate-fadeIn">
      <div className="bg-[#0f110d]/95 backdrop-blur-xl border border-[#70D100]/40 rounded-2xl p-3.5 shadow-[0_10px_35px_rgba(0,0,0,0.6)] flex items-center justify-between gap-3 text-white">
        
        {/* App Icon + Information */}
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/images/pwa-192x192.png?v=pwa-orig-1"
            alt="Srmart"
            className="w-10 h-10 rounded-xl object-cover border border-white/20 shadow-md flex-shrink-0"
          />
          <div className="min-w-0">
            <h4 className="font-unica text-sm sm:text-base font-bold text-white tracking-wider uppercase leading-tight truncate">
              Install Srmart App
            </h4>
            <p className="text-[11px] text-white/70 truncate">
              Campus Marketplace • 1-tap fast access
            </p>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={handleInstallClick}
            className="px-3.5 py-1.5 bg-[#70D100] text-black font-unica text-xs font-bold uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-sm active:scale-95"
          >
            Install
          </button>
          <button
            type="button"
            onClick={handleDismiss}
            className="p-1 rounded-full text-white/40 hover:text-white transition-colors cursor-pointer"
            aria-label="Dismiss"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

      </div>

      {/* iOS Instructions Guide Popover */}
      {showIOSGuide && (
        <div className="mt-2 bg-[#171914] border border-white/20 rounded-xl p-3 text-xs text-white/90 shadow-2xl space-y-2 animate-fadeIn">
          <div className="flex items-center justify-between font-bold text-[#70D100] uppercase text-[10px] tracking-wider">
            <span>Install on iPhone / iPad:</span>
            <button onClick={() => setShowIOSGuide(false)} className="text-white/50 hover:text-white">✕</button>
          </div>
          <p className="text-white/80 leading-relaxed text-[11px]">
            1. Tap the <strong>Share</strong> button <span className="inline-block px-1 bg-white/10 rounded">⎋</span> in Safari's bottom toolbar.<br />
            2. Scroll down and tap <strong>"Add to Home Screen"</strong> <span className="inline-block px-1 bg-white/10 rounded">⊞</span>.
          </p>
        </div>
      )}
    </div>
  );
}
