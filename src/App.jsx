import React, { useState, useEffect } from 'react';
import Navbar from './components/Navbar';
import MobileNav from './components/MobileNav';
import Footer from './components/Footer';
import HomePage from './pages/HomePage';
import BrowsePage from './pages/BrowsePage';
import ProcessPage from './pages/ProcessPage';
import PublishPage from './pages/PublishPage';
import MySpacePage from './pages/MySpacePage';
import ProductDetailPage from './pages/ProductDetailPage';
import AuthPage from './pages/AuthPage';
import ChatDrawer from './components/ChatDrawer';
import UserProfileModal from './components/UserProfileModal';
import InstallPwaBanner from './components/InstallPwaBanner';
import { MarketplaceProvider } from './context/MarketplaceContext';

export default function App() {
  const [currentPath, setCurrentPath] = useState(window.location.pathname || '/');
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [showOnlineToast, setShowOnlineToast] = useState(false);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setShowOnlineToast(true);
      const timer = setTimeout(() => setShowOnlineToast(false), 3200);
      return () => clearTimeout(timer);
    };
    const handleOffline = () => {
      setIsOnline(false);
      setShowOnlineToast(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    // Only clean up recovery flags if URL does not indicate an active password recovery flow
    const hash = window.location.hash || '';
    const search = window.location.search || '';
    const isRecoveryIncoming = hash.includes('type=recovery') || search.includes('type=recovery') || hash.includes('access_token');
    if (!isRecoveryIncoming) {
      sessionStorage.removeItem('isPasswordRecovery');
      sessionStorage.removeItem('recoveryEmail');
    }

    const handlePopState = () => {
      setCurrentPath(window.location.pathname || '/');
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = (path) => {
    if (!path) return;
    const fullCurrent = window.location.pathname + window.location.search;
    if (fullCurrent !== path) {
      window.history.pushState({}, '', path);
      setCurrentPath(path);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderPage = () => {
    const cleanPath = currentPath.split('?')[0];

    if (cleanPath.startsWith('/product/')) {
      const rawSlug = cleanPath.replace('/product/', '').replace(/\/+$/, '');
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
        return <AuthPage currentPath={cleanPath} onNavigate={navigate} />;
      case '/publish':
      case '/sell':
      case '/post':
        return <PublishPage onNavigate={navigate} currentPath={currentPath} />;
      case '/myspace':
      case '/saved':
      case '/profile':
      case '/my-items':
      case '/myitems':
        return <MySpacePage onNavigate={navigate} currentPath={currentPath} />;
      case '/process':
        return <ProcessPage onNavigate={navigate} />;
      case '/browse':
      case '/items':
      case '/marketplace':
        return <BrowsePage onNavigate={navigate} />;
      case '/':
      default:
        return <HomePage onNavigate={navigate} />;
    }
  };

  const cleanPath = currentPath.split('?')[0];
  const isAuthPage = cleanPath === '/login' || cleanPath === '/register' || cleanPath === '/signup' || cleanPath === '/auth' || cleanPath === '/forgot-password';
  const isProductPage = cleanPath.startsWith('/product/');

  return (
    <MarketplaceProvider>
      <div className={`min-h-screen flex flex-col justify-between ${isAuthPage ? 'bg-off-white text-black' : 'bg-off-white'} selection:bg-[#70D100]/30 selection:text-black font-supreme`}>
        {!isOnline && (
          <div className="bg-amber-500 text-black px-4 py-1.5 text-xs font-semibold text-center z-50 flex items-center justify-center gap-2 shadow-sm sticky top-0">
            <span className="w-2 h-2 rounded-full bg-black/70 animate-pulse"></span>
            You are currently offline. Changes will sync when reconnected.
          </div>
        )}
        {showOnlineToast && (
          <div className="bg-[#70D100] text-black px-4 py-1.5 text-xs font-semibold text-center z-50 flex items-center justify-center gap-2 shadow-sm sticky top-0 transition-all duration-300">
            <span className="w-2 h-2 rounded-full bg-black"></span>
            Back online! Connected to campus marketplace.
          </div>
        )}
        {!isAuthPage && <Navbar currentPath={currentPath} onNavigate={navigate} />}
        <main className={`flex-1 ${isProductPage ? 'pb-24 lg:pb-0' : 'pb-24 md:pb-0'}`}>
          {renderPage()}
        </main>
        {!isAuthPage && <MobileNav currentPath={currentPath} onNavigate={navigate} />}
        {!isAuthPage && <ChatDrawer onNavigate={navigate} />}
        <UserProfileModal onNavigate={navigate} />
        {!isAuthPage && <InstallPwaBanner />}
        {!isAuthPage && <Footer onNavigate={navigate} />}
      </div>
    </MarketplaceProvider>
  );
}

