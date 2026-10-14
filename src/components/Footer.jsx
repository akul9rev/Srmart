import React from 'react';

export default function Footer({ onNavigate }) {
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

  const [copied, setCopied] = React.useState(false);

  const handleFeedbackClick = (e) => {
    e.preventDefault();
    e.stopPropagation();

    const email = 'reck16148@gmail.com';
    const subject = encodeURIComponent('SRMART Feedback & Suggestions');
    const mailtoUrl = `mailto:${email}?subject=${subject}`;
    const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${email}&su=${subject}`;

    // 1. Copy email address to clipboard as immediate fail-safe
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(email);
      }
    } catch (err) {}

    setCopied(true);
    setTimeout(() => setCopied(false), 3000);

    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile) {
      window.location.href = mailtoUrl;
    } else {
      // On desktop website: open Gmail compose in a new tab (always works in web browsers)
      const win = window.open(gmailUrl, '_blank', 'noopener,noreferrer');
      // If popup was blocked or user prefers local mail client, fallback to mailto
      if (!win) {
        window.location.href = mailtoUrl;
      }
    }
  };

  return (
    <footer className="hidden md:block bg-[#0b0d10] text-white relative z-10 border-t border-white/10 font-supreme">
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
                src="/images/logo-icon.png?v=origin-v2" 
                alt="SRMART Logo" 
                className="w-10 h-10 sm:w-11 sm:h-11 object-contain brightness-0 invert group-hover:scale-105 transition-transform" 
              />
              <span className="font-unica text-2xl sm:text-3xl text-white tracking-wider uppercase font-bold">
                SR<span className="text-[#70D100]">MART</span>
              </span>
            </a>
          </div>

          {/* Minimal Links */}
          <div className="flex items-center gap-6 sm:gap-8 font-unica text-base sm:text-lg text-white/70">
            <a 
              href="/browse" 
              onClick={(e) => handleNav('/browse', e)}
              className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
            >
              Browse
            </a>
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

        {/* Bottom Row: Copyright, Feedback & Location */}
        <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-white/40">
          <p>
            © 2026 SR<span className="text-[#70D100]">MART</span>. Peer-to-peer campus marketplace built for SRM students.
          </p>

          <div className="flex flex-wrap items-center gap-5 sm:gap-6">
            <a
              href="mailto:reck16148@gmail.com?subject=SRMART%20Feedback%20%26%20Suggestions"
              onClick={handleFeedbackClick}
              className="inline-flex items-center gap-1.5 text-white/50 hover:text-[#70D100] transition-colors cursor-pointer group"
              title="Send feedback or suggestions (Click to email / copy)"
            >
              <span>💡</span>
              <span className="text-white/50 group-hover:text-white/80">Feedback:</span>
              <span className="text-[#70D100] font-mono underline group-hover:no-underline">
                reck16148@gmail.com
              </span>
              {copied && (
                <span className="text-[10px] text-black bg-[#70D100] px-1.5 py-0.5 rounded-full font-sans font-bold animate-fadeIn">
                  Copied!
                </span>
              )}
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
  );
}
