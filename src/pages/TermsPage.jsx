import React from 'react';
import { useSEO } from '../hooks/useSEO';

export default function TermsPage({ onNavigate }) {
  useSEO({
    title: 'Terms & Conditions — Srmart',
    description: 'Terms and conditions for buying, selling, and using optional listing boost services on SRMART.',
    canonicalPath: '/terms',
  });

  const handleNav = (path, e) => {
    if (e) e.preventDefault();
    if (onNavigate) {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-off-white font-supreme pt-28 sm:pt-36 lg:pt-40 pb-24 px-4">
      <div className="max-w-3xl mx-auto">
        <div className="mb-6 flex items-center justify-between gap-3">
          <a
            href="/"
            onClick={(e) => handleNav('/', e)}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-black bg-white hover:bg-black hover:text-[#70D100] px-4 py-2 rounded-full border border-black/15 shadow-sm transition-all cursor-pointer"
          >
            ← Back to Marketplace
          </a>
          <span className="text-xs font-mono text-black/50 uppercase tracking-wider">
            Last updated: Dec 2026
          </span>
        </div>

        <article className="bg-[#0f110d] text-white rounded-[28px] border border-white/15 p-6 sm:p-10 shadow-2xl space-y-6">
          <header className="space-y-2 border-b border-white/10 pb-5">
            <span className="inline-block text-[11px] font-mono uppercase tracking-widest text-[#70D100]">
              SRMART Campus Marketplace
            </span>
            <h1 className="font-unica text-3xl sm:text-4xl uppercase tracking-wider text-white">
              Terms &amp; Conditions
            </h1>
            <p className="text-white/70 text-sm leading-relaxed">
              By accessing or using SRMART, you agree to these Terms &amp; Conditions governing peer-to-peer campus listings and optional promotional services.
            </p>
          </header>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">1. Platform Role</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART is a peer-to-peer student classifieds platform. Users meet directly to inspect items and complete transactions; SRMART does not own, ship, or hold funds for listed items.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. Acceptable Use</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Listings must be accurate and lawful. Prohibited, counterfeit, stolen, or spam content may be removed and accounts suspended.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Optional Listing Boosts</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Basic browsing, listing, and chatting are free. Optional visibility boosts are processed via Razorpay and are governed by our{' '}
              <a href="/refund-policy" onClick={(e) => handleNav('/refund-policy', e)} className="text-[#70D100] underline hover:no-underline">
                Refund Policy
              </a>
              .
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">4. Contact</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              For support, visit our{' '}
              <a href="/contact" onClick={(e) => handleNav('/contact', e)} className="text-[#70D100] underline hover:no-underline">
                Contact Us
              </a>{' '}
              page.
            </p>
          </section>
        </article>
      </div>
    </div>
  );
}
