import React, { useState } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { preloadRoute } from '../App';

export default function Navbar({ currentPath, onNavigate }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { currentUser, openAuthModal, setSelectedCategory } = useMarketplace();

  const navPath = currentPath || (typeof window !== 'undefined' ? (window.location.pathname + window.location.search) : '/');
  const cleanPath = (navPath.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/').toLowerCase();

  const isBrowseActive = cleanPath === '/browse' || cleanPath.startsWith('/browse/');
  const isSellActive = cleanPath === '/publish' || cleanPath === '/sell' || cleanPath === '/post' || cleanPath.startsWith('/publish/') || cleanPath.startsWith('/sell/');
  const isMySpaceActive = cleanPath === '/myspace' || cleanPath === '/saved' || cleanPath === '/profile' || cleanPath === '/my-items' || cleanPath === '/myitems' || cleanPath.startsWith('/myspace/');

  const handleNav = (path, e) => {
    if (e) e.preventDefault();
    if (path === '/browse') {
      setSelectedCategory?.('All');
      try {
        sessionStorage.removeItem('srmart_selected_category');
        sessionStorage.removeItem('srmart_search_query');
      } catch {}
      if (cleanPath === '/browse') {
        try {
          sessionStorage.removeItem('srmart_browse_scroll_pos');
          sessionStorage.removeItem('srmart_scroll_/browse');
        } catch {}
        window.dispatchEvent(new CustomEvent('srmart_refresh_browse'));
      }
    } else if (path === '/' || path === '') {
      if (cleanPath === '/' || cleanPath === '') {
        window.dispatchEvent(new CustomEvent('srmart_refresh_home'));
      }
    }
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
    setMobileMenuOpen(false);
  };

  const handleAuthClick = (e) => {
    if (e) e.preventDefault();
    openAuthModal();
    setMobileMenuOpen(false);
  };


  const handleHowItWorksClick = (e) => {
    if (e) e.preventDefault();
    setMobileMenuOpen(false);
    if (currentPath === '/') {
      const el = document.getElementById('how-it-works');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
      }
    } else {
      window.history.pushState({}, '', '/#how-it-works');
      handleNav('/');
      setTimeout(() => {
        const el = document.getElementById('how-it-works');
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 150);
    }
  };

  return (
    <nav className="hidden md:flex fixed top-3 sm:top-4 left-1/2 -translate-x-1/2 z-50 justify-center max-w-[92vw] w-auto">
      <div className="bg-white/95 backdrop-blur-[16px] rounded-full px-4 sm:px-8 md:px-10 lg:px-12 py-2 sm:py-2.5 flex items-center justify-between gap-3 sm:gap-6 md:gap-8 lg:gap-10 border border-white/80 shadow-[0_10px_35px_rgba(0,0,0,0.08)] transition-all">
        
        {/* Brand Logo */}
        <a 
          href="/" 
          onClick={(e) => handleNav('/', e)} 
          className="flex items-center gap-2.5 flex-shrink-0 cursor-pointer group outline-none focus:outline-none"
        >
          <img 
            alt="SRMART Logo" 
            src="/images/logo-icon.png?v=restore-2" 
            className="w-8 h-8 sm:w-8.5 sm:h-8.5 md:w-9 md:h-9 object-contain transition-transform group-hover:scale-105" 
          />
          <span className="font-unica text-2xl sm:text-[26px] leading-none text-black tracking-wider uppercase font-normal">
            SR<span className="text-[#70D100]">MART</span>
          </span>
        </a>

        {/* Center Links */}
        <div className="hidden md:flex items-center gap-5 lg:gap-8 font-unica text-lg lg:text-xl leading-none">
          <a 
            href="/browse" 
            onMouseEnter={() => preloadRoute('/browse')}
            onTouchStart={() => preloadRoute('/browse')}
            onClick={(e) => handleNav('/browse', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap outline-none focus:outline-none ${
              isBrowseActive 
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            Browse
          </a>
          <a 
            href="/publish" 
            onMouseEnter={() => preloadRoute('/publish')}
            onTouchStart={() => preloadRoute('/publish')}
            onClick={(e) => handleNav('/publish', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap outline-none focus:outline-none ${
              isSellActive
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            Sell Item
          </a>
          <a 
            href="/myspace" 
            onMouseEnter={() => preloadRoute('/myspace')}
            onTouchStart={() => preloadRoute('/myspace')}
            onClick={(e) => handleNav('/myspace', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap outline-none focus:outline-none ${
              isMySpaceActive
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            MySpace
          </a>
        </div>

        {/* Right Auth / Profile (Visible on Desktop & Mobile) */}
        <div className="flex items-center gap-3 sm:gap-4 flex-shrink-0">

          {currentUser ? (
            <button 
              onClick={(e) => handleNav('/myspace', e)}
              title={currentUser.name || 'Account'}
              aria-label="Account profile"
              className="w-8 h-8 sm:w-8.5 sm:h-8.5 md:w-9 md:h-9 rounded-full bg-black border-2 border-black hover:border-[#70D100] transition-all cursor-pointer select-none overflow-hidden relative flex items-center justify-center flex-shrink-0 shadow-sm hover:scale-105 active:scale-95"
            >
              {currentUser.avatar && !isGoogleAvatar(currentUser.avatar) ? (
                <img
                  src={getOptimizedImageUrl(currentUser.avatar)}
                  alt={currentUser.name || 'User'}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    e.target.style.display = 'none';
                    if (e.target.nextElementSibling) {
                      e.target.nextElementSibling.style.display = 'flex';
                    }
                  }}
                />
              ) : null}
              <span
                style={{ display: currentUser.avatar && !isGoogleAvatar(currentUser.avatar) ? 'none' : 'flex' }}
                className="w-full h-full items-center justify-center leading-none text-xs sm:text-sm font-unica font-bold bg-[#70D100] text-black"
              >
                {currentUser?.name ? String(currentUser.name).trim().charAt(0).toUpperCase() : 'U'}
              </span>
            </button>
          ) : (
            <button 
              onMouseEnter={() => preloadRoute('/login')}
              onClick={handleAuthClick}
              className="text-[11px] sm:text-xs uppercase font-semibold text-white bg-black px-4 sm:px-6 py-1.5 sm:py-2 rounded-full hover:bg-black/85 transition-all cursor-pointer shadow-sm tracking-wider flex-shrink-0"
            >
              Login
            </button>
          )}
        </div>
      </div>
    </nav>
  );
}



