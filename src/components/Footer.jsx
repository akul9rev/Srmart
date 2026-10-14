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
  const [isModalOpen, setIsModalOpen] = React.useState(false);

  const email = 'reck16148@gmail.com';
  const subject = encodeURIComponent('SRMART Feedback & Suggestions');
  const mailtoUrl = `mailto:${email}?subject=${subject}`;
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${email}&su=${subject}`;

  const copyToClipboard = () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(email);
      }
    } catch (err) {}
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  const handleFeedbackClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    copyToClipboard();
    setIsModalOpen(true);
  };

  return (
    <>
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
              <button
                type="button"
                onClick={handleFeedbackClick}
                className="inline-flex items-center gap-1.5 text-white/50 hover:text-[#70D100] transition-colors cursor-pointer group"
                title="Send feedback or suggestions"
              >
                <span>💡</span>
                <span className="text-white/50 group-hover:text-white/80">Feedback:</span>
                <span className="text-[#70D100] font-mono underline group-hover:no-underline">
                  {email}
                </span>
                {copied && (
                  <span className="text-[10px] text-black bg-[#70D100] px-1.5 py-0.5 rounded-full font-sans font-bold animate-fadeIn">
                    Copied!
                  </span>
                )}
              </button>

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

      {/* Interactive Feedback & Suggestions Modal */}
      {isModalOpen && (
        <div 
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setIsModalOpen(false)}
        >
          <div 
            className="relative w-full max-w-md bg-[#121411] rounded-3xl border border-white/15 p-6 sm:p-7 text-white shadow-2xl space-y-5 animate-fadeIn"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <span className="text-xl">💡</span>
                <h3 className="font-unica text-2xl uppercase tracking-wider text-white">
                  Feedback & Suggestions
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer text-sm font-bold"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <p className="text-white/70 text-xs sm:text-sm leading-relaxed">
              Found a bug, have an idea, or want to suggest a new feature for SRMART? We'd love to hear from you!
            </p>

            {/* Email display & 1-click copy */}
            <div className="flex items-center justify-between gap-3 p-3 bg-black/60 border border-white/10 rounded-2xl">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[#70D100] text-sm">✉️</span>
                <span className="font-mono text-xs sm:text-sm text-white/90 truncate select-all">
                  {email}
                </span>
              </div>
              <button
                type="button"
                onClick={copyToClipboard}
                className="px-3 py-1.5 bg-white/10 hover:bg-white/20 active:scale-95 text-white text-xs font-semibold rounded-xl transition-all cursor-pointer flex-shrink-0 flex items-center gap-1.5"
              >
                {copied ? (
                  <span className="text-[#70D100] flex items-center gap-1 font-bold">✓ Copied!</span>
                ) : (
                  <span>Copy</span>
                )}
              </button>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-2.5 pt-1">
              <a
                href={gmailUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setIsModalOpen(false)}
                className="w-full py-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(112,209,0,0.25)] hover:scale-[1.01]"
              >
                <span>Compose in Gmail (Web)</span>
                <span>↗</span>
              </a>

              <a
                href={mailtoUrl}
                onClick={() => setIsModalOpen(false)}
                className="w-full py-2.5 bg-white/5 hover:bg-white/10 text-white/80 hover:text-white font-medium text-xs rounded-xl border border-white/10 transition-all cursor-pointer flex items-center justify-center gap-2 text-center"
              >
                <span>Open Default Mail App</span>
              </a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
