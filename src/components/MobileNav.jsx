import React from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { preloadRoute } from '../App';
import { useIsAppView } from '../utils/deviceDetection';
import { afterChatHistorySettles } from '../utils/chatDrawerHistory';

export default function MobileNav({ currentPath, onNavigate, isProductPage = false }) {
  const { unreadUsersCount, unreadConversationsCount, isChatDrawerOpen, toggleChatDrawer, currentUser, setSelectedCategory } = useMarketplace();
  const isAppView = useIsAppView();
  const unreadCount = (unreadUsersCount !== undefined ? unreadUsersCount : unreadConversationsCount) || 0;

  const navPath = currentPath || (typeof window !== 'undefined' ? (window.location.pathname + window.location.search) : '/');
  const cleanPath = (navPath.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/').toLowerCase();

  const navItems = [
    {
      id: 'home',
      label: 'Home',
      path: '/',
      icon: (active) => (
        <svg width="20" height="20" viewBox="0 0 24 24" fill={active ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
          <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          <polyline points="9 22 9 12 15 12 15 22" />
        </svg>
      ),
    },
    {
      id: 'browse',
      label: 'Browse',
      path: '/browse',
      icon: (active) => (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? "2.5" : "2"}>
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      ),
    },
    {
      id: 'publish',
      label: 'Sell',
      path: '/publish',
      isPlus: true,
      icon: () => (
        <div className="w-10 h-10 rounded-full bg-[#70D100] text-black font-bold flex items-center justify-center shadow-[0_0_15px_rgba(112,209,0,0.4)] -translate-y-2 border-2 border-[#0f110d] active:scale-95 transition-transform">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </div>
      ),
    },
    {
      id: 'myspace',
      label: 'MySpace',
      path: '/myspace',
      icon: (active) => (
        currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? (
          <div className={`w-5 h-5 rounded-full overflow-hidden border ${active ? 'border-[#70D100] ring-1 ring-[#70D100]' : 'border-white/30'} flex-shrink-0 relative`}>
            <img
              src={getOptimizedImageUrl(currentUser.avatar)}
              alt="Profile"
              className="w-full h-full object-cover"
              onError={(e) => {
                e.target.style.display = 'none';
                if (e.target.nextElementSibling) {
                  e.target.nextElementSibling.style.display = 'block';
                }
              }}
            />
            <svg
              style={{ display: 'none' }}
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill={active ? 'currentColor' : 'none'}
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </div>
        ) : (
          <svg width="20" height="20" viewBox="0 0 24 24" fill={active ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
        )
      ),
    },
    {
      id: 'messages',
      label: 'Chat',
      isChat: true,
      icon: () => (
        <div className="relative">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="-rotate-12">
            <path d="M22 2L11 13" />
            <path d="M22 2L15 22L11 13L2 9L22 2Z" />
          </svg>
          {unreadCount > 0 && (
            <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 flex items-center justify-center text-[10px] font-bold text-black bg-[#70D100] rounded-full">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </div>
      ),
    },
  ];

  const handleNav = (path, e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    afterChatHistorySettles(() => navigateTo(path));
  };

  const navigateTo = (path) => {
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
  };

  return (
    <div className={`${isProductPage ? (isAppView ? 'hidden md:flex' : 'hidden') : (isAppView ? 'flex' : 'md:hidden flex')} fixed bottom-0 inset-x-0 z-40 bg-[#0f110d]/95 backdrop-blur-xl border-t border-white/10 px-3 pt-1.5 mobile-safe-bottom items-center justify-around shadow-[0_-4px_20px_rgba(0,0,0,0.15)]`}>
      {/* Safe area bleed to eliminate any white gap below the bar on mobile web browsers */}
      <div className="absolute top-full inset-x-0 h-40 bg-[#0f110d] pointer-events-none" />
      {navItems.map((item) => {
        if (item.isPlus) {
          return (
            <button
              key={item.id}
              onClick={(e) => handleNav(item.path, e)}
              className="flex flex-col items-center justify-center text-center cursor-pointer touch-manipulation group"
              aria-label="Sell an item"
            >
              {item.icon()}
              <span className="text-[10px] font-medium text-white/70 group-hover:text-white -mt-1 font-unica tracking-wider">
                {item.label}
              </span>
            </button>
          );
        }

        if (item.isChat) {
          return (
            <button
              key={item.id}
              onPointerDown={() => preloadRoute('/messages')}
              onClick={() => afterChatHistorySettles(toggleChatDrawer)}
              className={`flex flex-col items-center justify-center text-center cursor-pointer py-1 px-3 touch-manipulation transition-colors ${isChatDrawerOpen ? 'text-[#70D100]' : 'text-white/70'}`}
              aria-label={isChatDrawerOpen ? 'Close messages' : 'Open messages'}
              aria-expanded={isChatDrawerOpen}
            >
              {item.icon()}
              <span className="text-[10px] font-medium font-unica tracking-wider mt-1">
                {item.label}
              </span>
            </button>
          );
        }

        const rawCurrent = currentPath || (typeof window !== 'undefined' ? (window.location.pathname + window.location.search) : '/');
        const cleanCurrent = (rawCurrent.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/').toLowerCase();
        const isActive = item.id === 'home'
          ? cleanCurrent === '/'
          : item.id === 'browse'
          ? (cleanCurrent === '/browse' || cleanCurrent.startsWith('/browse/'))
          : item.id === 'publish'
          ? (cleanCurrent === '/publish' || cleanCurrent === '/sell' || cleanCurrent === '/post' || cleanCurrent.startsWith('/publish/') || cleanCurrent.startsWith('/sell/'))
          : item.id === 'myspace'
          ? (cleanCurrent === '/myspace' || cleanCurrent === '/saved' || cleanCurrent === '/profile' || cleanCurrent === '/my-items' || cleanCurrent === '/myitems' || cleanCurrent.startsWith('/myspace/'))
          : (cleanCurrent === item.path || (item.path !== '/' && cleanCurrent.startsWith(item.path)));

        return (
          <button
            key={item.id}
            onTouchStart={() => {
              if (item.path) preloadRoute(item.path);
            }}
            onMouseEnter={() => {
              if (item.path) preloadRoute(item.path);
            }}
            onClick={(e) => {
              if (item.path === '/browse') {
                setSelectedCategory?.('All');
                try {
                  sessionStorage.removeItem('srmart_selected_category');
                } catch {}
              }
              handleNav(item.path, e);
            }}
            className={`flex flex-col items-center justify-center text-center cursor-pointer py-1 px-3 touch-manipulation transition-colors ${
              isActive ? 'text-[#70D100]' : 'text-white/60 hover:text-white'
            }`}
          >
            {item.icon(isActive)}
            <span className={`text-[10px] font-medium font-unica tracking-wider mt-1 ${
              isActive ? 'text-[#70D100]' : 'text-white/60'
            }`}>
              {item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
