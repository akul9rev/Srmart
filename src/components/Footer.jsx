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
                src="/images/logo-icon.png" 
                alt="SRMART Logo" 
                className="w-10 h-10 sm:w-11 sm:h-11 object-contain brightness-0 invert group-hover:scale-105 transition-transform" 
              />
              <span className="font-unica text-2xl sm:text-3xl text-white tracking-wider uppercase font-bold">
                SR<span className="text-[#70D100]">MART</span>
              </span>
            </a>
          </div>

          {/* Primary Links */}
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
              href="/process" 
              onClick={(e) => handleNav('/process', e)}
              className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
            >
              Safety Guide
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

        {/* Middle Row: Popular SRM Categories & Campus Hubs */}
        <div className="py-7 border-b border-white/10 text-xs text-white/60 space-y-4">
          <div>
            <span className="text-white/40 uppercase tracking-widest block mb-2.5 font-semibold text-[10px]">Popular SRM Campus Categories:</span>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-white/75">
              <a href="/browse?category=Calculators" onClick={(e) => handleNav('/browse?category=Calculators', e)} className="hover:text-[#70D100] transition-colors">SRM Calculators (fx-991CW)</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Cycles" onClick={(e) => handleNav('/browse?category=Cycles', e)} className="hover:text-[#70D100] transition-colors">SRM Used Cycles</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Lab%20%26%20Uniforms" onClick={(e) => handleNav('/browse?category=Lab%20%26%20Uniforms', e)} className="hover:text-[#70D100] transition-colors">SRM Lab Coats &amp; Aprons</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Books" onClick={(e) => handleNav('/browse?category=Books', e)} className="hover:text-[#70D100] transition-colors">SRM Engineering Books &amp; Drafters</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Furniture" onClick={(e) => handleNav('/browse?category=Furniture', e)} className="hover:text-[#70D100] transition-colors">SRM Hostel Mattresses &amp; Tables</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Electronics" onClick={(e) => handleNav('/browse?category=Electronics', e)} className="hover:text-[#70D100] transition-colors">SRM Electronics &amp; Accessories</a>
              <span className="text-white/20">•</span>
              <a href="/browse?category=Projects" onClick={(e) => handleNav('/browse?category=Projects', e)} className="hover:text-[#70D100] transition-colors">SRM Engineering Projects</a>
            </div>
          </div>

          <div className="pt-2 text-[11px] text-white/45 flex flex-wrap gap-x-3 gap-y-1">
            <span className="text-white/30">Campus Meetup Points:</span>
            <span>Java Green</span>
            <span className="text-white/20">•</span>
            <span>Tech Park</span>
            <span className="text-white/20">•</span>
            <span>Arch Gate</span>
            <span className="text-white/20">•</span>
            <span>University Building (UB)</span>
            <span className="text-white/20">•</span>
            <span>Clock Tower</span>
            <span className="text-white/20">•</span>
            <span>SRM Hostels (KTR, Ramapuram, Vadapalani)</span>
          </div>
        </div>

        {/* Bottom Row: Copyright & Location */}
        <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-white/40">
          <p>
            © 2026 SR<span className="text-[#70D100]">MART</span>. The #1 peer-to-peer campus marketplace for SRM students.
          </p>
          <p className="flex items-center gap-1.5 text-white/50">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            SRMIST Kattankulathur, Ramapuram &amp; Vadapalani • Chennai
          </p>
        </div>

      </div>
    </footer>
  );
}
