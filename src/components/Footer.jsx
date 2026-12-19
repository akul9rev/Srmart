import React from 'react';
import { useIsAppView } from '../utils/deviceDetection';

export default function Footer({ currentPath, onNavigate, children }) {
  const isAppView = useIsAppView();
  // Mount only one install handler across the two responsive footers.
  const [wide, setWide] = React.useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches);
  React.useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const sync = () => setWide(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const mobile = isAppView || !wide;
  const handleNav = (path, e) => {
    if (e) e.preventDefault();
    if (onNavigate) {
      onNavigate(path);
    } else {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const cleanPath = typeof currentPath === 'string' ? currentPath : '';
  const isProductRoute = cleanPath.toLowerCase().startsWith('/product/');
  const whatsappCommunityUrl = 'https://chat.whatsapp.com/YOUR_COMMUNITY_INVITE';

  return (
    <>
      {/* MOBILE FOOTER: Compact Campus Links & Legal Compliance (Visible across mobile routes) */}
      {!isProductRoute && (
        <footer 
          className={`${isAppView ? 'block' : 'block md:hidden'} bg-[#07080a] text-white border-t border-white/5 font-supreme pt-4 pb-20 px-4 select-none relative z-10`}
          style={{ paddingBottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="max-w-md mx-auto flex flex-wrap items-center justify-between gap-2">
            <a
              href="/"
              onClick={(e) => handleNav('/', e)}
              className="flex items-center gap-2 opacity-85 active:opacity-100 transition-opacity"
            >
              <img
                src="/images/logo-icon.png?v=restore-2"
                alt="SRMART Logo"
                className="w-5 h-5 object-contain brightness-0 invert opacity-80"
              />
              <span className="font-unica text-base tracking-wider uppercase font-semibold text-white">
                SR<span className="text-[#70D100]">MART</span>
              </span>
            </a>

            {mobile && children}
            <a
              href={whatsappCommunityUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.05] border border-white/10 active:border-[#25D366]/40 text-white/70 active:text-white text-xs font-sans transition-all"
              title="Join WhatsApp Community"
            >
              <svg viewBox="0 0 24 24" width="13.5" height="13.5" fill="currentColor" className="text-[#25D366] flex-shrink-0">
                <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.41a8.17 8.17 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.57 11.66c-.19-.09-1.12-.55-1.29-.62-.17-.06-.3-.09-.43.09-.13.19-.49.62-.6.75-.11.12-.22.14-.41.05-.19-.09-.8-.29-1.52-.94-.56-.5-.94-1.12-1.05-1.31-.11-.19-.01-.29.08-.38.09-.09.19-.22.28-.34.1-.11.13-.19.19-.31.06-.13.03-.24-.02-.33-.05-.09-.43-1.03-.59-1.41-.15-.37-.31-.32-.43-.33h-.37c-.13 0-.33.05-.5.24-.17.19-.66.65-.66 1.58 0 .93.68 1.83.77 1.96.1.13 1.34 2.05 3.25 2.87.45.2.81.31 1.08.4.46.15.87.12 1.2.08.37-.06 1.12-.46 1.28-.9.16-.45.16-.83.11-.91-.05-.08-.18-.13-.37-.22"/>
              </svg>
              <span className="hidden sm:inline">Feedback:</span>
              <span className="text-[#25D366] font-medium">Community ↗</span>
            </a>
          </div>
        </footer>
      )}

      {/* DESKTOP FOOTER: Standard Full Layout (md:block) */}
      <footer className={`${isAppView ? 'hidden' : 'hidden md:block'} bg-[#0b0d10] text-white relative z-10 border-t border-white/10 font-supreme`}>
        <div className="max-w-7xl mx-auto px-6 sm:px-10 py-10 sm:py-12">
          
          {/* Top Row: Brand & Quick Navigation */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-8 border-b border-white/10">
            
            {/* Logo */}
            <div className="flex items-center gap-3">
              <a 
                href="/" 
                onClick={(e) => handleNav('/', e)} 
                className="flex items-center gap-3 group cursor-pointer"
              >
                <img 
                  src="/images/logo-icon.png?v=restore-2" 
                  alt="SRMART Logo" 
                  className="w-10 h-10 sm:w-11 sm:h-11 object-contain brightness-0 invert group-hover:scale-105 transition-transform" 
                />
                <span className="font-unica text-2xl sm:text-3xl text-white tracking-wider uppercase font-bold">
                  SR<span className="text-[#70D100]">MART</span>
                </span>
              </a>
            </div>

            {/* Minimal Links */}
            <div className="flex flex-wrap items-center gap-4 lg:gap-8 font-unica text-base sm:text-lg text-white/70">
              <a 
                href="/browse" 
                onClick={(e) => handleNav('/browse', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                Browse
              </a>
              {!mobile && children}
              <a 
                href="/publish" 
                onClick={(e) => handleNav('/publish', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                Sell Item
              </a>
              <a 
                href="/myspace" 
                onClick={(e) => handleNav('/myspace', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider flex items-center gap-1"
              >
                MySpace
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className="text-[#70D100]">
                  <path d="M4.5 11.5L11.5 4.5M11.5 4.5H5.5M11.5 4.5V10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
            </div>

          </div>

          {/* Bottom Row: Copyright, Subtle WhatsApp Feedback & Location */}
          <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-white/40">
            <p>
              © 2026 SR<span className="text-[#70D100]">MART</span>. Peer-to-peer campus marketplace built for SRM students.
            </p>

            <div className="flex flex-wrap items-center gap-4 sm:gap-6">
              <a
                href="/privacy"
                onClick={(e) => handleNav('/privacy', e)}
                className="text-white/50 hover:text-[#70D100] transition-colors cursor-pointer"
              >
                Privacy Policy
              </a>
              <a
                href="/terms"
                onClick={(e) => handleNav('/terms', e)}
                className="text-white/50 hover:text-[#70D100] transition-colors cursor-pointer"
              >
                Terms
              </a>
              <a
                href="/refund-policy"
                onClick={(e) => handleNav('/refund-policy', e)}
                className="text-white/50 hover:text-[#70D100] transition-colors cursor-pointer"
              >
                Refund Policy
              </a>
              <a
                href="/contact"
                onClick={(e) => handleNav('/contact', e)}
                className="text-white/50 hover:text-[#70D100] transition-colors cursor-pointer"
              >
                Contact Us
              </a>
              <a
                href={whatsappCommunityUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-white/50 hover:text-[#25D366] transition-colors cursor-pointer group"
                title="Join WhatsApp Community for Feedback & Suggestions"
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" className="text-[#25D366] flex-shrink-0 group-hover:scale-110 transition-transform">
                  <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.41a8.17 8.17 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.57 11.66c-.19-.09-1.12-.55-1.29-.62-.17-.06-.3-.09-.43.09-.13.19-.49.62-.6.75-.11.12-.22.14-.41.05-.19-.09-.8-.29-1.52-.94-.56-.5-.94-1.12-1.05-1.31-.11-.19-.01-.29.08-.38.09-.09.19-.22.28-.34.1-.11.13-.19.19-.31.06-.13.03-.24-.02-.33-.05-.09-.43-1.03-.59-1.41-.15-.37-.31-.32-.43-.33h-.37c-.13 0-.33.05-.5.24-.17.19-.66.65-.66 1.58 0 .93.68 1.83.77 1.96.1.13 1.34 2.05 3.25 2.87.45.2.81.31 1.08.4.46.15.87.12 1.2.08.37-.06 1.12-.46 1.28-.9.16-.45.16-.83.11-.91-.05-.08-.18-.13-.37-.22"/>
                </svg>
                <span className="text-white/50 group-hover:text-white/80 transition-colors">Feedback:</span>
                <span className="text-[#25D366] font-medium underline group-hover:no-underline">
                  WhatsApp Community
                </span>
                <span className="text-[#25D366] text-xs">↗</span>
              </a>

              <p className="flex items-center gap-1.5 text-white/50">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
                Kattankulathur, Chennai Campus
              </p>
            </div>
          </div>

        </div>
      </footer>
    </>
  );
}
