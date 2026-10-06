import React, { useState, useEffect } from 'react';

export default function InstallPwaBanner() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isDismissed, setIsDismissed] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [showAndroidGuide, setShowAndroidGuide] = useState(false);

  useEffect(() => {
    // Check if running in standalone mode (already installed & opened as app)
    const checkStandalone = () => {
      const isApp = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
      setIsStandalone(isApp);
      return isApp;
    };

    checkStandalone();

    // Check with modern browser API if app is currently installed on device
    if ('getInstalledRelatedApps' in navigator) {
      navigator.getInstalledRelatedApps().then((apps) => {
        if (apps && apps.length > 0) {
          setIsStandalone(true);
        } else {
          // If 0 apps found, app was uninstalled or never installed
          setIsStandalone(false);
        }
      }).catch(() => {});
    }

    // Check if dismissed in this session
    if (sessionStorage.getItem('srmart_pwa_dismissed') === 'true') {
      setIsDismissed(true);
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
      e.preventDefault();
      setDeferredPrompt(e);
      // The browser ONLY fires beforeinstallprompt if the app is NOT installed!
      setIsStandalone(false);
      setIsDismissed(false);
      try {
        sessionStorage.removeItem('srmart_pwa_dismissed');
      } catch (err) {}
    };

    const handleAppInstalled = () => {
      setIsStandalone(true);
      setIsDismissed(true);
      setDeferredPrompt(null);
      try {
        sessionStorage.setItem('srmart_pwa_dismissed', 'true');
      } catch (e) {}
    };

    // Re-check when user switches back to browser tab after uninstalling from home screen
    const handleVisibilityOrFocus = () => {
      checkStandalone();
      if ('getInstalledRelatedApps' in navigator) {
        navigator.getInstalledRelatedApps().then((apps) => {
          if (!apps || apps.length === 0) {
            setIsStandalone(false);
          }
        }).catch(() => {});
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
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
    sessionStorage.setItem('srmart_pwa_dismissed', 'true');
  };

  // Do not render if installed or dismissed in current session
  // On mobile (Android / iOS) or when deferredPrompt is available, show banner!
  const isMobile = isAndroid || isIOS;
  if (isStandalone || isDismissed || (!deferredPrompt && !isMobile)) {
    return null;
  }

  return (
    <div className="fixed bottom-20 sm:bottom-6 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-sm z-40 animate-fadeIn">
      <div className="bg-[#0f110d]/95 backdrop-blur-xl border border-[#70D100]/40 rounded-2xl p-3.5 shadow-[0_10px_35px_rgba(0,0,0,0.6)] flex items-center justify-between gap-3 text-white">
        
        {/* App Icon + Information */}
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/images/pwa-192x192.png"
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
