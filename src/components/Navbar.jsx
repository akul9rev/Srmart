import React, { useState } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { isGoogleAvatar } from '../utils/avatarUtils';

export default function Navbar({ currentPath, onNavigate }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { currentUser, openAuthModal, toggleChatDrawer, unreadUsersCount, unreadConversationsCount } = useMarketplace();
  const unreadCount = (unreadUsersCount !== undefined ? unreadUsersCount : unreadConversationsCount) || 0;

  const handleNav = (path, e) => {
    if (e) e.preventDefault();
    onNavigate(path);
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
      onNavigate('/');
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
          className="flex items-center gap-2.5 flex-shrink-0 cursor-pointer group"
        >
          <img 
            alt="SRMART Logo" 
            src="/images/logo-icon.png?v=origin-v2" 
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
            onClick={(e) => handleNav('/browse', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap ${
              currentPath === '/browse' 
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            Browse
          </a>
          <a 
            href="/publish" 
            onClick={(e) => handleNav('/publish', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap ${
              currentPath === '/publish' || currentPath === '/sell'
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            Sell Item
          </a>
          <a 
            href="/myspace" 
            onClick={(e) => handleNav('/myspace', e)}
            className={`transition-colors cursor-pointer whitespace-nowrap ${
              currentPath === '/myspace' || currentPath === '/saved'
                ? 'text-[#70D100] font-semibold' 
                : 'text-[#535353] hover:text-black'
            }`}
          >
            MySpace
          </a>
        </div>

        {/* Right Auth / Profile & Messages (Visible on Desktop & Mobile) */}
        <div className="flex items-center gap-3 sm:gap-4 flex-shrink-0">
          {currentUser && (
            <button
              onClick={() => toggleChatDrawer()}
              title="Messages"
              aria-label="Messages"
              className="hidden md:flex relative p-2 rounded-full text-black hover:text-[#3F7700] hover:bg-black/5 transition-all cursor-pointer items-center justify-center"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="-rotate-12">
                <path d="M22 2L11 13" />
                <path d="M22 2L15 22L11 13L2 9L22 2Z" />
              </svg>
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-1 min-w-[17px] h-[17px] px-1 flex items-center justify-center text-[10px] font-bold text-black bg-[#70D100] rounded-full shadow-sm">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
          )}

          {currentUser ? (
            <button 
              onClick={(e) => handleNav('/myspace', e)}
              title={currentUser.name || 'Account'}
              aria-label="Account profile"
              className="w-8 h-8 sm:w-8.5 sm:h-8.5 md:w-9 md:h-9 rounded-full bg-black border-2 border-black hover:border-[#70D100] transition-all cursor-pointer select-none overflow-hidden relative flex items-center justify-center flex-shrink-0 shadow-sm hover:scale-105 active:scale-95"
            >
              {currentUser.avatar && !isGoogleAvatar(currentUser.avatar) ? (
                <img
                  src={currentUser.avatar}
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
                {currentUser.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'U'}
              </span>
            </button>
          ) : (
            <button 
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



