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
  if (document.referrer && document.referrer.includes('android-app://')) return true;

  // 4. URL query parameters defined in start_url
  if (window.location.search && (window.location.search.includes('app=srmart') || window.location.search.includes('source=pwa'))) {
    return true;
  }

  // 5. Session flag set during previous check in this window
  try {
    if (sessionStorage.getItem('srmart_is_standalone') === 'true') return true;
  } catch (e) {}

  return false;
}

export default function InstallPwaBanner() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isDismissed, setIsDismissed] = useState(false);
  const [isStandalone, setIsStandalone] = useState(() => isRunningStandalone());
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showAndroidGuide, setShowAndroidGuide] = useState(false);

  useEffect(() => {
    // If running in installed app, lock out banner completely
    if (isRunningStandalone()) {
      setIsStandalone(true);
      try {
        sessionStorage.setItem('srmart_is_standalone', 'true');
      } catch (e) {}
      return;
    }

    // Detect mobile platforms
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isAppleDevice = /iphone|ipad|ipod/.test(userAgent);
    const isSafari = /safari/.test(userAgent) && !/chrome|crios|fxios/.test(userAgent);
    if (isAppleDevice || (isSafari && !/android/.test(userAgent))) {
      setIsIOS(true);
    }
    if (/android/.test(userAgent)) {
      setIsAndroid(true);
    }

    const handleBeforeInstall = (e) => {
      // If we are in the installed app, never capture prompt or display banner
      if (isRunningStandalone()) return;
      e.preventDefault();
      setDeferredPrompt(e);
      setIsDismissed(false);
    };

    const handleAppInstalled = () => {
      setIsStandalone(true);
      setIsDismissed(true);
      setDeferredPrompt(null);
      try {
        sessionStorage.setItem('srmart_is_standalone', 'true');
      } catch (e) {}
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      try {
        deferredPrompt.prompt();
        const choiceResult = await deferredPrompt.userChoice;
        if (choiceResult.outcome === 'accepted') {
          setIsDismissed(true);
        }
        setDeferredPrompt(null);
      } catch (err) {
        if (isAndroid) setShowAndroidGuide(true);
      }
    } else if (isIOS) {
      setShowIOSGuide(true);
    } else if (isAndroid) {
      setShowAndroidGuide(true);
    }
  };

  const handleDismiss = () => {
    setIsDismissed(true);
  };

  // NEVER render if running inside the installed standalone app, or if dismissed
  if (isStandalone || isRunningStandalone() || isDismissed) {
    return null;
  }

  // Strictly require browser install prompt on Android & Desktop!
  // Android Chrome NEVER provides beforeinstallprompt inside an installed app.
  if (!deferredPrompt && !isIOS) {
    return null;
  }

  return (
    <div className="fixed bottom-[74px] sm:bottom-6 left-3 right-3 sm:left-auto sm:right-6 sm:max-w-sm z-50 animate-fadeIn">
      <div className="bg-[#0f110d]/95 backdrop-blur-xl border border-[#70D100]/40 rounded-2xl p-3.5 shadow-[0_10px_35px_rgba(0,0,0,0.6)] flex items-center justify-between gap-3 text-white">
        
        {/* App Icon + Information */}
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/images/pwa-192x192.png?v=round-v1"
            alt="Srmart"
            className="w-10 h-10 rounded-full object-cover border border-white/20 shadow-md flex-shrink-0"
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

      {/* Android Instructions Guide Popover */}
      {showAndroidGuide && (
        <div className="mt-2 bg-[#171914] border border-[#70D100]/30 rounded-xl p-3 text-xs text-white/90 shadow-2xl space-y-2 animate-fadeIn">
          <div className="flex items-center justify-between font-bold text-[#70D100] uppercase text-[10px] tracking-wider">
            <span>Install on Android:</span>
            <button onClick={() => setShowAndroidGuide(false)} className="text-white/50 hover:text-white">✕</button>
          </div>
          <p className="text-white/80 leading-relaxed text-[11px]">
            1. Tap the <strong>⋮ (three dots)</strong> menu in Chrome (top right).<br />
            2. Tap <strong>"Install app"</strong> or <strong>"Add to Home screen"</strong>.
          </p>
        </div>
      )}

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
