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
            <h2 className="text-base sm:text-lg font-bold text-white">1. Digital Promotional Services</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Listing Boosts and Spotlight upgrades are digital visibility services activated immediately upon payment confirmation. Once a Boost is applied to your listing, it cannot be cancelled or refunded, including if you mark the item as sold or delete the listing early.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. Failed or Duplicate Payments</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              If your bank account or UPI is debited for a failed transaction, or if you were charged twice for the same Boost order, the excess or failed amount will be refunded automatically or upon verification to your original payment method.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Refund Processing Timeline</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Approved refunds are initiated within 48 hours of verification and typically reflect in your original UPI, card, or bank account within <strong className="text-white">5–7 business days</strong>, depending on your bank&apos;s processing schedule.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">4. Peer-to-Peer Item Transactions</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART does not process payments for physical goods exchanged between students. Any price negotiation or return of physical items is handled directly between the buyer and seller.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">5. How to Request a Payment Review</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              For billing, refund, or grievance assistance (initial response within 48 hours), please share your Razorpay Payment ID / Order ID and registered email at{' '}
              <a href="mailto:support@srmart.in" className="text-[#70D100] underline hover:no-underline">support@srmart.in</a> or via our{' '}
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
