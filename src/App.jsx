import { useSEO } from './hooks/useSEO';
import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import Navbar from './components/Navbar';
import ChatLauncher from './components/ChatLauncher';
import MobileNav from './components/MobileNav';
import Footer from './components/Footer';
import Toast from './components/Toast';
import { supabase } from './lib/supabaseClient';
import { MarketplaceProvider, useMarketplace } from './context/MarketplaceContext';
import { useScrollRestoration } from './hooks/useScrollRestoration';
import { consumePoppedModalHistory } from './hooks/useModalFocusTrap';
import ErrorBoundary from './components/ErrorBoundary';
import { useIsAppView } from './utils/deviceDetection';
import { syncExistingPushSubscription } from './services/pushService';

const lazyRoute = (importer) => lazy(async () => {
  const mod = await importer();
  if (!mod?.default) throw new Error('Chunk module missing default export');
  return mod;
});

const routeImporters = {
  home: () => import('./pages/HomePage'),
  browse: () => import('./pages/BrowsePage'),
  process: () => import('./pages/ProcessPage'),
  publish: () => import('./pages/PublishPage'),
  myspace: () => import('./pages/MySpacePage'),
  product: () => import('./pages/ProductDetailPage'),
  auth: () => import('./pages/AuthPage'),
  privacy: () => import('./pages/PrivacyPage'),
  terms: () => import('./pages/TermsPage'),
  refund: () => import('./pages/RefundPolicyPage'),
  contact: () => import('./pages/ContactPage'),
  chatDrawer: () => import('./components/ChatDrawer'),
  userProfileModal: () => import('./components/UserProfileModal'),
  installPwaBanner: () => import('./components/InstallPwaBanner'),
};

// Reuse the same module request for preload and first render. Once warmed, render
// synchronously instead of asking React.lazy to suspend for an already-loaded chunk.
const routeModules = new Map();
const routeRequests = new Map();
function loadRouteModule(key) {
  if (routeModules.has(key)) return Promise.resolve(routeModules.get(key));
  if (!routeRequests.has(key)) {
    const request = routeImporters[key]().then(mod => {
      if (!mod?.default) throw new Error('Chunk module missing default export');
      routeModules.set(key, mod);
      return mod;
    }).finally(() => routeRequests.delete(key));
    routeRequests.set(key, request);
  }
  return routeRequests.get(key);
}
function createRouteComponent(key) {
  const LazyComponent = lazyRoute(() => loadRouteModule(key));
  return function LoadableRoute(props) {
    // Keep the selected component type stable for this mount so a later
    // provider update cannot remount an already-open editor or page.
    const Component = useRef(routeModules.get(key)?.default || LazyComponent).current;
    return <Component {...props} />;
  };
}
const HomePage = createRouteComponent('home');
const BrowsePage = createRouteComponent('browse');
const ProcessPage = createRouteComponent('process');
const PublishPage = createRouteComponent('publish');
const MySpacePage = createRouteComponent('myspace');
const ProductDetailPage = createRouteComponent('product');
const AuthPage = createRouteComponent('auth');
const PrivacyPage = createRouteComponent('privacy');
const TermsPage = createRouteComponent('terms');
const RefundPolicyPage = createRouteComponent('refund');
const ContactPage = createRouteComponent('contact');
const UserProfileModal = lazyRoute(routeImporters.userProfileModal);
const InstallPwaBanner = lazyRoute(routeImporters.installPwaBanner);

export const preloadRoute = (path) => {
  if (!path || typeof path !== 'string') return Promise.resolve();
  const clean = (path.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/').toLowerCase();
  let key = null;
  if (clean === '/') key = 'home';
  else if (clean.startsWith('/product/')) key = 'product';
  else if (clean === '/browse') key = 'browse';
  else if (clean === '/publish' || clean === '/sell' || clean === '/post') key = 'publish';
  else if (clean === '/myspace' || clean === '/saved' || clean === '/profile' || clean === '/my-items' || clean === '/myitems') key = 'myspace';
  else if (clean === '/login' || clean === '/register' || clean === '/signup' || clean === '/auth' || clean === '/forgot-password') key = 'auth';
  else if (clean === '/process') key = 'process';
  else if (clean === '/privacy' || clean === '/privacy-policy' || clean === '/privacy.html' || clean === '/legal/privacy') key = 'privacy';
  else if (clean === '/terms' || clean === '/terms-of-service') key = 'terms';
  else if (clean === '/refund-policy' || clean === '/cancellation-policy' || clean === '/refund') key = 'refund';
  else if (clean === '/contact' || clean === '/contact-us') key = 'contact';
  else if (clean === '/messages') key = 'chatDrawer';
  return key ? loadRouteModule(key).catch(() => {}) : Promise.resolve();
};

// Show the drawer immediately, even while its larger JS bundle is loading.
// The real drawer retains its existing message state and focus/history behavior.
function ChatLoadingPanel({ isAppView, error, onClose, onRetry }) {
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/25" onClick={onClose} />
      <section role="dialog" aria-modal="true" aria-label="Messages" aria-busy={!error}
        className={`fixed inset-x-0 bottom-0 top-10 z-50 flex flex-col bg-[#0f110d] text-white rounded-t-[28px] border border-white/15 shadow-2xl ${isAppView ? 'w-full' : 'sm:inset-x-auto sm:top-6 sm:bottom-6 sm:right-6 sm:w-[410px] sm:rounded-[24px]'}`}>
        <header className="p-5 flex items-center justify-between border-b border-white/10">
          <h2 className="font-unica text-2xl uppercase tracking-wider">Messages</h2>
          <button type="button" onClick={onClose} aria-label="Close messages" className="w-10 h-10 rounded-full bg-white/5 text-white/70">✕</button>
        </header>
        <div className="flex-1 flex flex-col items-center justify-center gap-4 px-6 text-sm text-white/65" role="status">
          <span>{error ? 'Could not open messages.' : 'Opening messages…'}</span>
          {error && <>
            <button type="button" onClick={onRetry} className="px-5 py-2 rounded-full bg-[#70D100] text-black font-bold">Try again</button>
            {navigator.onLine !== false && <button type="button" onClick={() => window.location.reload()} className="text-xs underline text-white/60">Reload page</button>}
          </>}
        </div>
      </section>
    </>
  );
}
function ChatDrawerHost({ isOpen, hasOpened, isAppView, onClose, onNavigate, launcherRef }) {
  const [loaded, setLoaded] = useState(() => routeModules.get('chatDrawer') || null);
  const [loadError, setLoadError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!hasOpened || loaded) return;
    let cancelled = false;
    loadRouteModule('chatDrawer').then(mod => {
      if (!cancelled) { setLoaded(mod); setLoadError(null); }
    }).catch(err => { if (!cancelled) setLoadError(err); });
    return () => { cancelled = true; };
  }, [hasOpened, loaded, attempt]);
  const Drawer = loaded?.default || (hasOpened ? routeModules.get('chatDrawer')?.default : null);
  const retry = () => { setLoadError(null); setAttempt(n => n + 1); };
  if (Drawer) {
    return <ErrorBoundary key={attempt} renderFallback={() => isOpen ? <ChatLoadingPanel isAppView={isAppView} error onClose={onClose} onRetry={retry} /> : null}>
      <Drawer onNavigate={onNavigate} openMessagesBtnRef={launcherRef} />
    </ErrorBoundary>;
  }
  return isOpen ? <ChatLoadingPanel isAppView={isAppView} error={loadError} onClose={onClose} onRetry={retry} /> : null;
}

// Preload the initial landing route chunk immediately while #app-splash is visible
const initialRoutePromise = typeof window !== 'undefined'
  ? preloadRoute(window.location.pathname)
  : Promise.resolve();

function RouteReadySignal({ onReady }) {
  useEffect(() => {
    onReady?.();
  }, [onReady]);
  return null;
}

const AUTH_ROUTES = new Set(['/login', '/register', '/signup', '/auth', '/forgot-password']);
const normalizeRoutePath = (path) => {
  const clean = String(path || '/').split('?')[0];
  return clean.length > 1 ? clean.replace(/\/+$/, '').toLowerCase() : (clean || '/');
};
const isAuthRoutePath = (path) => AUTH_ROUTES.has(normalizeRoutePath(path));

function NotFoundPage({ onNavigate, pathname }) {
  useSEO({ title: 'Page not found | SRMART', description: 'This page could not be found on SRMART.', canonicalPath: pathname, noindex: true });
  return (
    <section className="mx-auto max-w-xl px-6 py-28 text-center">
      <h1 className="text-3xl font-bold">Page not found</h1>
      <p className="mt-3">This page may have moved or the link may be out of date.</p>
      <a href="/browse" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onNavigate('/browse');
      }} className="mt-6 inline-block rounded-full bg-[#70D100] px-5 py-3 font-bold text-black">
        Browse marketplace
      </a>
    </section>
  );
}

function AppShell({ currentPath, setCurrentPath, navigate, renderPage, isProductPage, registerNavGuard }) {
  const isAppView = useIsAppView();
  const { toast, showToast, dismissToast, isOnline, isAppInitializing, currentUser, isPasswordRecoveryMode, products, isChatDrawerOpen, toggleChatDrawer, refreshListings, loading } = useMarketplace();
  useEffect(() => {
    if (currentUser?.id) void syncExistingPushSubscription(currentUser.id);
  }, [currentUser?.id]);
  const chatLauncherRef = useRef(null);
  const [hasOpenedChat, setHasOpenedChat] = useState(isChatDrawerOpen);
  useEffect(() => { if (isChatDrawerOpen) setHasOpenedChat(true); }, [isChatDrawerOpen]);
  useScrollRestoration(currentPath, isAppInitializing);

  const cleanPath = normalizeRoutePath(currentPath);

  const isAuthRoute = AUTH_ROUTES.has(cleanPath);
  const isRecovery = isAuthRoute && (
    (isPasswordRecoveryMode && typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('isRecoveryTabOwner') === 'true' || sessionStorage.getItem('isPasswordRecovery') === 'true')) ||
    (typeof window !== 'undefined' && (
      window.location.search.includes('type=recovery') ||
      window.location.hash.includes('type=recovery') ||
      (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('isRecoveryTabOwner') === 'true' || sessionStorage.getItem('isPasswordRecovery') === 'true'))
    ))
  );

  const getSafeReturnPath = () => {
    try {
      if (typeof sessionStorage === 'undefined') return '/';
      const candidates = [
        sessionStorage.getItem('authRedirectUrl'),
        sessionStorage.getItem('srmart_auth_entry_path'),
        sessionStorage.getItem('srmart_prev_path'),
        sessionStorage.getItem('srmart_initial_open_page'),
      ];
      for (const cand of candidates) {
        if (cand && typeof cand === 'string') {
          if (!isAuthRoutePath(cand) && cand.startsWith('/') && !cand.startsWith('//') && !cand.includes('://')) {
            return cand;
          }
        }
      }
    } catch { }
    return '/';
  };

  useEffect(() => {
    if (currentUser && isAuthRoute && !isRecovery) {
      const safeReturn = getSafeReturnPath();
      const isGoogleAuthUser =
        currentUser?.app_metadata?.provider === 'google' ||
        currentUser?.identities?.some((id) => id.provider === 'google');
      const isIncompleteGoogleProfile =
        isGoogleAuthUser &&
        (!currentUser.department ||
          currentUser.department === 'Engineering' ||
          currentUser.department === '—' ||
          !currentUser.year ||
          currentUser.year === 'Student' ||
          currentUser.year === '—');
      try {
        sessionStorage.removeItem('authRedirectUrl');
      } catch (e) { }
      navigate(isIncompleteGoogleProfile ? '/myspace?edit=true' : safeReturn, { replace: true });
    }
  }, [currentUser, isAuthRoute, isRecovery, navigate]);

  // Warm essential screens and messages one at a time after boot. Skip costly
  // speculative downloads on data-saver / slow connections and hidden tabs.
  useEffect(() => {
    if (isAppInitializing) return;
    if (typeof window === 'undefined' || navigator.onLine === false) return;
    // Skip speculative background route/modal preloads for search crawlers so Googlebot
    // spends its render budget on the active page instead of aborting chunks with "Other error".
    if (/bot|googlebot|crawler|spider|robot|crawling|lighthouse/i.test(navigator.userAgent || '')) return;
    const connection = navigator.connection;
    if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '')) return;
    const queue = ['chatDrawer', 'browse', 'product', ...(currentUser ? ['myspace', 'publish'] : ['auth'])];
    let stopped = false;
    let idleId = null;
    let timer = null;
    const schedule = () => {
      if (stopped || !queue.length) return;
      const warm = () => {
        if (stopped) return;
        if (document.visibilityState !== 'visible') { timer = setTimeout(schedule, 1500); return; }
        loadRouteModule(queue.shift()).catch(() => {}).finally(() => {
          if (!stopped) timer = setTimeout(schedule, 350);
        });
      };
      if (typeof window.requestIdleCallback === 'function') idleId = window.requestIdleCallback(warm, { timeout: 2500 });
      else timer = setTimeout(warm, 500);
    };
    schedule();
    return () => { stopped = true; clearTimeout(timer); if (idleId !== null) window.cancelIdleCallback?.(idleId); };
  }, [isAppInitializing, Boolean(currentUser)]);

  // Ensure fresh page transitions start cleanly at top
  useEffect(() => {
    try {
      const prev = sessionStorage.getItem('srmart_prev_path') || '';
      const lastExited = sessionStorage.getItem('srmart_last_exited_path') || '';
      const isReturningFlag = sessionStorage.getItem('srmart_returning_from_product') === 'true';
      const isFromItem = (
        isReturningFlag ||
        prev.startsWith('/product/') ||
        prev.startsWith('/publish') ||
        lastExited.startsWith('/product/') ||
        lastExited.startsWith('/publish')
      );
      const hasSavedBrowseScroll = Boolean(
        Number(sessionStorage.getItem('srmart_browse_scroll_pos') || sessionStorage.getItem('srmart_scroll_/browse')) > 0
      );
      const hasSavedHomeScroll = Boolean(
        Number(sessionStorage.getItem('srmart_home_scroll_pos') || sessionStorage.getItem('srmart_scroll_/')) > 0
      );
      const hasSavedMySpaceScroll = Boolean(
        Number(sessionStorage.getItem('srmart_myspace_scroll_pos') || sessionStorage.getItem('srmart_scroll_/myspace')) > 0
      );

      const isReturningToPreserved = isFromItem && (
        (cleanPath === '/browse' && hasSavedBrowseScroll) ||
        ((cleanPath === '/' || cleanPath === '') && hasSavedHomeScroll) ||
        (cleanPath === '/myspace' && hasSavedMySpaceScroll)
      );

      if (isAuthRoute || !isReturningToPreserved) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        if (document.documentElement) document.documentElement.scrollTop = 0;
        if (document.body) document.body.scrollTop = 0;
        const root = document.getElementById('root');
        if (root) root.scrollTop = 0;

        const rAF = requestAnimationFrame(() => {
          window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
          if (document.documentElement) document.documentElement.scrollTop = 0;
          if (document.body) document.body.scrollTop = 0;
        });

        let timer = null;
        if (isAuthRoute) {
          timer = setTimeout(() => {
            window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
            if (document.documentElement) document.documentElement.scrollTop = 0;
            if (document.body) document.body.scrollTop = 0;
          }, 60);
        }

        return () => {
          cancelAnimationFrame(rAF);
          if (timer) clearTimeout(timer);
        };
      }
    } catch { }
  }, [cleanPath, isAuthRoute]);

  const isAuthPage = isAuthRoute && (!currentUser || isRecovery);
  const [isInitialRouteReady, setIsInitialRouteReady] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.resolve(initialRoutePromise).finally(() => {
      if (active) setIsInitialRouteReady(true);
    });
    return () => { active = false; };
  }, []);

  const isBooting = isAppInitializing || !isInitialRouteReady;
  const [isFirstRouteCommitted, setIsFirstRouteCommitted] = useState(false);

  const isCatalogRoute = cleanPath === '/' || cleanPath === '' || cleanPath === '/browse' || cleanPath.startsWith('/product/');
  const showFullOfflineFallback = !isOnline && (!Array.isArray(products) || products.length === 0) && !loading && isCatalogRoute;

  // Safety net: if !isBooting and offline fallback is shown (or Suspense takes >1.5s), allow splash to dismiss
  useEffect(() => {
    if (isBooting || isFirstRouteCommitted) return;
    if (showFullOfflineFallback) {
      setIsFirstRouteCommitted(true);
      return;
    }
    const fallbackTimer = setTimeout(() => setIsFirstRouteCommitted(true), 1500);
    return () => clearTimeout(fallbackTimer);
  }, [isBooting, isFirstRouteCommitted, showFullOfflineFallback]);

  // Smoothly fade out and remove the initial pitch-black HTML splash loader ONLY after the first page has actually committed to the DOM
  useEffect(() => {
    if (!isBooting && isFirstRouteCommitted) {
      const splash = document.getElementById('app-splash');
      if (splash) {
        splash.style.transition = 'opacity 0.15s ease';
        splash.style.opacity = '0';
        splash.style.pointerEvents = 'none';
        const timer = setTimeout(() => {
          if (splash && splash.parentNode) {
            splash.remove();
          }
        }, 160);
        return () => clearTimeout(timer);
      }
    }
  }, [isBooting, isFirstRouteCommitted]);

  if (isBooting) {
    return null;
  }

  const contentToRender = (currentUser && isAuthRoute && !isRecovery)
    ? renderPage(getSafeReturnPath())
    : renderPage();

  return (
    <div className={`min-h-screen min-h-[100dvh] flex flex-col justify-between ${isAuthPage ? 'bg-off-white text-black' : 'bg-off-white'} selection:bg-[#70D100]/30 selection:text-black font-supreme`}>
      {/* Global Toast Notification System */}
      <Toast toast={toast} onDismiss={dismissToast} />

      {!isOnline && (
        <div className="bg-[#171a14] text-white border-b border-amber-400/30 px-4 py-2 text-xs font-medium z-50 flex items-center justify-center gap-2.5 shadow-sm sticky top-0">
          <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse flex-shrink-0"></span>
          <span className="text-white/90">
            No internet connection{Array.isArray(products) && products.length > 0 ? ' — showing saved listings' : ''}
          </span>
          <button
            type="button"
            onClick={() => refreshListings(false, true)}
            className="ml-1 px-2.5 py-0.5 rounded-full bg-[#70D100] text-black text-[10px] font-bold uppercase tracking-wider hover:bg-[#7ce600] active:scale-95 transition-all cursor-pointer flex-shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {!isAuthPage && <Navbar currentPath={currentPath} onNavigate={navigate} />}
      <main className={`flex-1 ${isProductPage ? (isAppView ? 'pb-24' : 'pb-24 lg:pb-0') : (cleanPath === '/' ? 'pb-0' : (isAppView ? 'pb-24' : 'pb-24 md:pb-0'))}`}>
        <ErrorBoundary>
          {showFullOfflineFallback ? (
            <div className="min-h-[65vh] flex items-center justify-center px-4 py-12">
              <div className="max-w-md w-full bg-[#0f110d] text-white rounded-[24px] border border-white/15 p-8 shadow-2xl text-center space-y-4 animate-fadeIn">
                <div className="w-14 h-14 rounded-2xl bg-[#70D100]/10 border border-[#70D100]/30 text-[#70D100] flex items-center justify-center mx-auto">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="1" y1="1" x2="23" y2="23" />
                    <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" />
                    <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" />
                    <path d="M10.71 5.05A16 16 0 0 1 22.58 9" />
                    <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" />
                    <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
                    <line x1="12" y1="20" x2="12.01" y2="20" />
                  </svg>
                </div>
                <h2 className="text-xl font-unica uppercase tracking-wider text-white">No Internet Connection</h2>
                <p className="text-white/65 text-xs sm:text-sm leading-relaxed">
                  You appear to be offline. Check your Wi-Fi or mobile data connection and tap Retry to load campus listings.
                </p>
                <div className="pt-2 flex flex-col sm:flex-row gap-2.5 justify-center">
                  <button
                    type="button"
                    onClick={() => refreshListings(false, true)}
                    className="px-7 py-3 bg-[#70D100] hover:bg-[#7ce600] text-black font-bold text-xs uppercase tracking-wider rounded-full transition-all active:scale-95 cursor-pointer shadow-lg"
                  >
                    Try Again
                  </button>
                  {currentUser && (
                    <button
                      type="button"
                      onClick={() => navigate('/myspace')}
                      className="px-6 py-3 bg-white/10 hover:bg-white/15 text-white font-semibold text-xs uppercase tracking-wider rounded-full border border-white/15 transition-all cursor-pointer"
                    >
                      Open MySpace
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="min-h-[70vh] max-w-6xl mx-auto px-4 sm:px-6 py-8" aria-busy="true" aria-label="Loading page">
                  <div className="h-8 w-48 bg-black/10 rounded-xl mb-6" />
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                    <div className="h-56 bg-black/5 rounded-2xl border border-black/5" />
                    <div className="h-56 bg-black/5 rounded-2xl border border-black/5" />
                    <div className="h-56 bg-black/5 rounded-2xl border border-black/5 hidden md:block" />
                  </div>
                </div>
              }
            >
              {contentToRender}
              {!isFirstRouteCommitted && <RouteReadySignal onReady={() => setIsFirstRouteCommitted(true)} />}
            </Suspense>
          )}
        </ErrorBoundary>
      </main>
      {!isAuthPage && <MobileNav isProductPage={isProductPage} currentPath={currentPath} onNavigate={navigate} />}
      {!isAuthPage && <ChatLauncher buttonRef={chatLauncherRef} />}
      {!isAuthPage && (isChatDrawerOpen || hasOpenedChat) && (
        <ErrorBoundary>
          <ChatDrawerHost isOpen={isChatDrawerOpen} hasOpened={isChatDrawerOpen || hasOpenedChat} isAppView={isAppView} onClose={toggleChatDrawer} onNavigate={navigate} launcherRef={chatLauncherRef} />
        </ErrorBoundary>
      )}
      <ErrorBoundary>
        <Suspense fallback={null}>
          <UserProfileModal onNavigate={navigate} />
        </Suspense>
      </ErrorBoundary>
      {!isAuthPage && (
        <Footer currentPath={currentPath} onNavigate={navigate} isAppView={isAppView}>
          {(isAppView || ['/', '', '/browse'].includes(cleanPath)) && !isPasswordRecoveryMode && (
            <ErrorBoundary renderFallback={() => null}>
              <Suspense fallback={null}>
                <InstallPwaBanner
                  isAppView={isAppView}
                  showFooter={isAppView || !cleanPath || cleanPath === '/'}
                  allowFloating={!isChatDrawerOpen && !isAppInitializing && ['/', '', '/browse'].includes(cleanPath)}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </Footer>
      )}
    </div>
  );
}

export default function App() {
  const [currentPath, setCurrentPath] = useState(() => {
    if (typeof window !== 'undefined') {
      const hash = window.location.hash || '';
      const search = window.location.search || '';
      const full = (window.location.pathname + window.location.search) || '/';
      const isAuth = isAuthRoutePath(full);
      if (!isAuth) {
        try {
          sessionStorage.setItem('srmart_initial_open_page', full);
          sessionStorage.setItem('srmart_auth_entry_path', full);
        } catch { }
      }
      const urlParams = new URLSearchParams(search);
      const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
      const hasAuthError = Boolean(
        urlParams.get('error') || hashParams.get('error') ||
        urlParams.get('error_code') || hashParams.get('error_code')
      );
      const isRecoveryRequested = search.includes('type=recovery') || hash.includes('type=recovery');
      const hasRecoveryToken = hash.includes('access_token') || search.includes('access_token');
      const isTabInRecovery = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('isPasswordRecovery') === 'true';

      if (hasAuthError) {
        const isOtpExp =
          hashParams.get('error_code') === 'otp_expired' ||
          urlParams.get('error_code') === 'otp_expired' ||
          (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('expired');
        const isRecoveryContext =
          search.includes('type=recovery') || hash.includes('type=recovery') ||
          urlParams.get('error_code') === 'otp_expired' || hashParams.get('error_code') === 'otp_expired' ||
          (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('otp');

        const expMsg = isRecoveryContext
          ? (isOtpExp
            ? 'Your password reset link has expired (valid for 1 hour only). Please request a new one.'
            : 'This password reset link has already been used or is expired. Please sign in or request a new one.')
          : (hashParams.get('error_description') || urlParams.get('error_description') || 'Authentication was cancelled or failed. Please try again.');
        try {
          sessionStorage.setItem('srmart_login_flash_error', expMsg);
        } catch (e) { }
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState(null, '', '/login');
        }
        return '/login';
      }

      if (isRecoveryRequested) {
        try {
          sessionStorage.removeItem('srmart_has_exited_set_password');
        } catch (e) { }
        return '/login?type=recovery';
      }
      return full;
    }
    return '/';
  });

  const navGuardRef = React.useRef(null);
  const currentPathRef = React.useRef(currentPath);
  const bypassNextPopGuardRef = React.useRef(false);

  React.useEffect(() => {
    currentPathRef.current = currentPath;
  }, [currentPath]);

  const registerNavGuard = React.useCallback((guardFn) => {
    navGuardRef.current = guardFn;
    return () => {
      if (navGuardRef.current === guardFn) {
        navGuardRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    // Only clean up recovery flags if navigating to a non-auth route (e.g. user abandoned auth flow)
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const isRecoveryIncoming = (hash.includes('type=recovery') || search.includes('type=recovery')) && (hash.includes('access_token') || search.includes('access_token'));
    const isAuthRouteNow = isAuthRoutePath(window.location.pathname || '/');

    if (!isAuthRouteNow) {
      const activeRecovery =
        (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('isPasswordRecovery') === 'true');
      if (activeRecovery) {
        try {
          sessionStorage.setItem('srmart_has_exited_set_password', 'true');
        } catch (e) { }
        sessionStorage.removeItem('isPasswordRecovery');
        sessionStorage.removeItem('isRecoveryTabOwner');
        sessionStorage.removeItem('recoveryEmail');
        sessionStorage.removeItem('srmart_initial_recovery_token');
        localStorage.removeItem('srmart_active_recovery_token');
        localStorage.removeItem('srmart_active_recovery_session');
        localStorage.removeItem('srmart_recovery_in_progress');
        localStorage.removeItem('srmart_auth_session');
        try { supabase.auth.signOut({ scope: 'local' }); } catch (e) { }
      }
    }
  }, [currentPath]);

  useEffect(() => {
    // Only clean up recovery flags if navigating to a non-auth route (e.g. user abandoned auth flow)
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const isRecoveryIncoming = (hash.includes('type=recovery') || search.includes('type=recovery')) && (hash.includes('access_token') || search.includes('access_token'));
    const isAuthRouteNow = isAuthRoutePath(window.location.pathname || '/');
    if (isRecoveryIncoming || isAuthRouteNow) {
      // Handled by AuthPage
    }

    const handlePopState = () => {
      // Closing a modal/lightbox/crop overlay pops its ephemeral history state without leaving the active page
      if (consumePoppedModalHistory()) {
        return;
      }
      if (bypassNextPopGuardRef.current) {
        bypassNextPopGuardRef.current = false;
        const bypassedPath = (window.location.pathname + window.location.search) || '/';
        setCurrentPath(bypassedPath);
        return;
      }
      const exited = currentPathRef.current || window.location.pathname || '';
      try {
        sessionStorage.setItem('srmart_last_exited_path', exited);
      } catch { }
      const nextPath = (window.location.pathname + window.location.search) || '/';
      const cleanNext = nextPath.split('?')[0];

      // Check if user is currently authenticated
      const hasAuthSession = typeof localStorage !== 'undefined' && Boolean(
        localStorage.getItem('srmart_auth_session')
      );
      const isTabInActiveRecovery = typeof sessionStorage !== 'undefined' && (
        sessionStorage.getItem('isPasswordRecovery') === 'true' ||
        sessionStorage.getItem('isRecoveryTabOwner') === 'true'
      );
      const isUserAuthenticated = hasAuthSession && !isTabInActiveRecovery;

      const isAuthTarget = isAuthRoutePath(cleanNext);

      // IF USER IS ALREADY LOGGED IN:
      // Pressing back button into /login, /register, or recovery MUST NEVER LOG THEM OUT!
      if (isUserAuthenticated && isAuthTarget) {
        const safeReturn = exited && !isAuthRoutePath(exited)
          ? exited
          : '/browse';
        window.history.replaceState(null, '', safeReturn);
        setCurrentPath(safeReturn);
        return;
      }

      // CRITICAL SECURITY HARDENING: If popping back into type=recovery
      const isPoppedRecovery =
        isAuthTarget && (
          window.location.search.includes('type=recovery') ||
          window.location.hash.includes('type=recovery') ||
          nextPath.includes('type=recovery')
        );
      const hasExitedSetPassword = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('srmart_has_exited_set_password') === 'true';

      // Once user leaves set password page, never let popstate restore recovery! Throw them directly at login page!
      if (!isUserAuthenticated && hasExitedSetPassword && isPoppedRecovery) {
        try {
          sessionStorage.removeItem('srmart_initial_recovery_token');
          sessionStorage.removeItem('isPasswordRecovery');
          sessionStorage.removeItem('isRecoveryTabOwner');
          sessionStorage.removeItem('recoveryEmail');
          sessionStorage.removeItem('srmart_recovery_stage');
          sessionStorage.removeItem('srmart_login_flash_error');
          localStorage.removeItem('srmart_active_recovery_token');
          localStorage.removeItem('srmart_active_recovery_session');
        } catch (e) { }
        window.history.replaceState(null, '', '/login');
        setCurrentPath('/login');
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        return;
      }
      // isAuthTarget already declared above
      if (isAuthTarget) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        if (document.documentElement) document.documentElement.scrollTop = 0;
        if (document.body) document.body.scrollTop = 0;
      }
      if (navGuardRef.current) {
        const canLeave = navGuardRef.current(() => {
          bypassNextPopGuardRef.current = true;
          window.history.back();
          if (isAuthTarget) {
            window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
            if (document.documentElement) document.documentElement.scrollTop = 0;
            if (document.body) document.body.scrollTop = 0;
          }
        }, nextPath, { fromHistory: true });

        if (!canLeave) {
          window.history.pushState(null, '', currentPathRef.current);
          return;
        }
      }
      setCurrentPath(nextPath);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = (path, options = {}) => {
    if (!path || typeof path !== 'string') return;
    preloadRoute(path);
    const shouldReplace = Boolean(options && options.replace);
    const fullCurrent = window.location.pathname + window.location.search;
    if (fullCurrent === path && currentPath === path) {
      if (path === '/browse') {
        window.dispatchEvent(new CustomEvent('srmart_refresh_browse'));
      } else if (path === '/' || path === '') {
        window.dispatchEvent(new CustomEvent('srmart_refresh_home'));
      }
      return;
    }

    const currentClean = normalizeRoutePath(fullCurrent);
    const targetClean = normalizeRoutePath(path);
    const isCurrentAuth = AUTH_ROUTES.has(currentClean);
    const isTargetAuth = AUTH_ROUTES.has(targetClean);

    if (!isTargetAuth) {
      if (typeof sessionStorage !== 'undefined') {
        if (sessionStorage.getItem('isPasswordRecovery') === 'true' || fullCurrent.includes('type=recovery')) {
          sessionStorage.setItem('srmart_has_exited_set_password', 'true');
        }
        sessionStorage.removeItem('isPasswordRecovery');
        sessionStorage.removeItem('recoveryEmail');
      }
    }
    const isNavigatingToItem = targetClean.startsWith('/product/') || targetClean === '/publish' || targetClean === '/sell' || targetClean === '/post';
    const isReturningToPreserved = (currentClean.startsWith('/product/') || currentClean === '/publish' || currentClean === '/sell' || currentClean === '/post') && (
      targetClean === '/browse' || targetClean === '/' || targetClean === '/myspace'
    );

    try {
      const returnChatProduct = sessionStorage.getItem('srmart_return_to_chat_product_path');
      if (returnChatProduct && targetClean !== returnChatProduct) {
        sessionStorage.removeItem('srmart_return_to_chat_product_path');
        sessionStorage.removeItem('srmart_return_to_chat_conv');
      }
      sessionStorage.setItem('srmart_last_exited_path', fullCurrent);
      if (!isCurrentAuth) {
        if (!fullCurrent.startsWith('/product/')) {
          sessionStorage.setItem('srmart_prev_path', fullCurrent);
        }
        sessionStorage.setItem('srmart_auth_entry_path', fullCurrent);
        if (!sessionStorage.getItem('srmart_initial_open_page')) {
          sessionStorage.setItem('srmart_initial_open_page', fullCurrent);
        }
      }
      // ONLY save browse scroll if currently on /browse AND actively navigating into a product detail or publish page
      if (currentClean === '/browse' && isNavigatingToItem) {
        const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
        sessionStorage.setItem('srmart_scroll_/browse', currentY);
        sessionStorage.setItem('srmart_browse_scroll_pos', currentY);
      }
      // Save home scroll if currently on / AND actively navigating into a product detail or publish page
      if ((currentClean === '/' || currentClean === '') && isNavigatingToItem) {
        const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
        sessionStorage.setItem('srmart_scroll_/', currentY);
        sessionStorage.setItem('srmart_home_scroll_pos', currentY);
      }
      // Save myspace scroll if currently on /myspace AND actively navigating into a product detail or publish page
      if (currentClean === '/myspace' && isNavigatingToItem) {
        const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
        sessionStorage.setItem('srmart_scroll_/myspace', currentY);
        sessionStorage.setItem('srmart_myspace_scroll_pos', currentY);
      }
    } catch { }

    if (!isReturningToPreserved && !isNavigatingToItem) {
      try {
        sessionStorage.setItem(`srmart_scroll_${targetClean}`, '0');
        if (targetClean !== '/browse') {
          sessionStorage.removeItem('srmart_browse_scroll_pos');
          sessionStorage.removeItem('srmart_scroll_/browse');
        }
        if (targetClean !== '/' && targetClean !== '') {
          sessionStorage.removeItem('srmart_home_scroll_pos');
          sessionStorage.removeItem('srmart_scroll_/');
        }
        if (targetClean !== '/myspace') {
          sessionStorage.removeItem('srmart_myspace_scroll_pos');
          sessionStorage.removeItem('srmart_scroll_/myspace');
        }
      } catch { }
    }

    const effectiveReplace = shouldReplace || (isCurrentAuth && isTargetAuth);

    if (navGuardRef.current) {
      const canProceed = navGuardRef.current(() => {
        if (effectiveReplace) {
          window.history.replaceState({}, '', path);
        } else {
          window.history.pushState({}, '', path);
        }
        setCurrentPath(path);
        window.dispatchEvent(new CustomEvent('srmart_route_change', { detail: { path } }));
        if (isTargetAuth || !isReturningToPreserved) {
          window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
          if (document.documentElement) document.documentElement.scrollTop = 0;
          if (document.body) document.body.scrollTop = 0;
        }
      }, path);

      if (!canProceed) {
        return;
      }
    }

    if (isTargetAuth) {
      try {
        sessionStorage.removeItem(`srmart_scroll_${targetClean}`);
        sessionStorage.removeItem('srmart_scroll_/login');
        sessionStorage.removeItem('srmart_scroll_/register');
      } catch { }
    }

    if (effectiveReplace) {
      window.history.replaceState({}, '', path);
    } else {
      window.history.pushState({}, '', path);
    }
    window.dispatchEvent(new Event('srmart_route_change'));
    setCurrentPath(path);
    if (isTargetAuth || !isReturningToPreserved) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    }
  };

  const renderPage = (pathOverride) => {
    const targetPath = typeof pathOverride === 'string' ? pathOverride : currentPath;
    const rawCleanPath = (targetPath || '/').split('?')[0];
    const cleanPath = normalizeRoutePath(targetPath);

    if (cleanPath.startsWith('/product/')) {
      let rawSlug = rawCleanPath.replace(/^\/product\//i, '').replace(/\/+$/, '');
      try {
        rawSlug = decodeURIComponent(rawSlug);
      } catch (e) { }
      if (!rawSlug) {
        return <BrowsePage onNavigate={navigate} />;
      }
      return <ProductDetailPage slug={rawSlug} onNavigate={navigate} />;
    }

    switch (cleanPath) {
      case '/login':
      case '/register':
      case '/signup':
      case '/auth':
      case '/forgot-password':
        return <AuthPage currentPath={targetPath} onNavigate={navigate} />;
      case '/publish':
      case '/sell':
      case '/post':
        return <PublishPage onNavigate={navigate} currentPath={targetPath} registerNavGuard={registerNavGuard} />;
      case '/myspace':
      case '/saved':
      case '/profile':
      case '/my-items':
      case '/myitems':
        return <MySpacePage onNavigate={navigate} currentPath={targetPath} />;
      case '/process':
        return <ProcessPage onNavigate={navigate} />;
      case '/privacy':
      case '/privacy-policy':
      case '/privacy.html':
      case '/legal/privacy':
        return <PrivacyPage onNavigate={navigate} />;
      case '/terms':
      case '/terms-of-service':
        return <TermsPage onNavigate={navigate} />;
      case '/refund-policy':
      case '/cancellation-policy':
      case '/refund':
        return <RefundPolicyPage onNavigate={navigate} />;
      case '/contact':
      case '/contact-us':
        return <ContactPage onNavigate={navigate} />;
      case '/browse':
        return <BrowsePage onNavigate={navigate} />;
      case '/':
        return <HomePage onNavigate={navigate} />;
      default:
        return <NotFoundPage onNavigate={navigate} pathname={rawCleanPath} />;
    }
  };

  const cleanPath = (currentPath || '/').split('?')[0];
  const normalizedCleanPath = cleanPath.length > 1 ? cleanPath.replace(/\/+$/, '').toLowerCase() : cleanPath;
  const isProductPage = normalizedCleanPath.startsWith('/product/');

  useEffect(() => {
    if (normalizedCleanPath === '/product') {
      try {
        window.history.replaceState(null, '', '/browse');
      } catch (e) { }
      setCurrentPath('/browse');
      return;
    }
  }, [normalizedCleanPath]);

  return (
    <ErrorBoundary>
      <MarketplaceProvider>
        <AppShell
          currentPath={currentPath}
          setCurrentPath={setCurrentPath}
          navigate={navigate}
          registerNavGuard={registerNavGuard}
          renderPage={renderPage}
          isProductPage={isProductPage}
        />
      </MarketplaceProvider>
    </ErrorBoundary>
  );
}
