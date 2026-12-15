import React from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { useIsAppView } from '../utils/deviceDetection';
import { preloadRoute } from '../App';

export default function ChatLauncher({ buttonRef }) {
  const { toggleChatDrawer, unreadUsersCount, unreadConversationsCount } = useMarketplace();
  const isAppView = useIsAppView();
  const unreadCount = (unreadUsersCount ?? unreadConversationsCount) || 0;
  return (
      <button
        ref={buttonRef}
        type="button"
        onPointerEnter={() => preloadRoute('/messages')}
        onPointerDown={() => preloadRoute('/messages')}
        onClick={toggleChatDrawer}
        aria-label="Open messages"
        className={`${isAppView ? 'hidden' : 'hidden md:flex'} fixed bottom-6 right-6 z-40 items-center justify-center w-12 h-12 sm:w-14 sm:h-14 bg-[#0f110d] text-white border border-[#70D100]/60 rounded-full shadow-2xl hover:border-[#70D100] hover:scale-105 hover:shadow-[0_0_25px_rgba(112,209,0,0.35)] transition-all duration-300 ease-out cursor-pointer group`}
      >
        <div className="relative flex items-center justify-center">
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="text-[#70D100] -rotate-12 group-hover:rotate-0 group-hover:scale-110 transition-all duration-300"
          >
            <path d="M22 2L11 13" />
            <path d="M22 2L15 22L11 13L2 9L22 2Z" />
          </svg>

          {unreadCount > 0 && (
            <span className="absolute -top-3 -right-3 min-w-[20px] h-5 px-1.5 flex items-center justify-center text-[10px] font-bold font-mono text-black bg-[#70D100] rounded-full border-2 border-[#0f110d] shadow-lg">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </div>
      </button>

  );
}
