import React from 'react';
import { useSEO } from '../hooks/useSEO';

export default function RefundPolicyPage({ onNavigate }) {
  useSEO({
    title: 'Refund & Cancellation Policy — Srmart',
    description: 'Cancellation and refund terms for SRMART optional listing boost and promotional services.',
    canonicalPath: '/refund-policy',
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
              Refund &amp; Cancellation Policy
            </h1>
            <p className="text-white/70 text-sm leading-relaxed">
              This policy explains cancellations and refunds for paid digital promotional services (such as Listing Boosts) purchased on SRMART.
            </p>
          </header>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">1. Listing Boosts</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Listing boosts activate immediately upon payment and are non-refundable once applied.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. Failed or Duplicate Charges</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              If an amount was debited for a failed or duplicate Razorpay transaction without boost activation, it is refunded to your original payment method.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Peer-to-Peer Sales &amp; Support</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART does not handle payments between buyers and sellers for physical items. For payment issues, reach out via{' '}
              <a href="/contact" onClick={(e) => handleNav('/contact', e)} className="text-[#70D100] underline hover:no-underline">
                Contact Us
              </a>
              .
            </p>
          </section>
        </article>
      </div>
    </div>
  );
}
