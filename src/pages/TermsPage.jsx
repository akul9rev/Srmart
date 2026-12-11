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
            <h2 className="text-base sm:text-lg font-bold text-white">1. Platform Role (Peer-to-Peer Classifieds)</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART is an online campus classifieds platform connecting SRM students to buy and sell used or new items directly in person. SRMART does not own, inspect, store, or ship listed items, and does not collect or hold item purchase money between buyers and sellers.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. User Eligibility &amp; Prohibited Listings</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Users must provide accurate listing details and honest pricing. Posting illegal, counterfeit, hazardous, adult/NSFW, stolen, or spam content is strictly prohibited and may result in immediate listing removal and permanent account suspension.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Optional Paid Listing Boosts &amp; Services</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Basic listing, browsing, and chatting on SRMART are free. Sellers may optionally purchase paid visibility upgrades (such as Urgent Tag at ₹9 for 7 days, Spotlight at ₹19 for 3 days, or Spotlight Extended at ₹29 for 5 days) processed securely via Razorpay in INR. Promotional fees apply solely to listing visibility and do not guarantee a sale.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">4. Refunds &amp; Cancellations</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              All paid Boost and promotional upgrades are governed by our{' '}
              <a href="/refund-policy" onClick={(e) => handleNav('/refund-policy', e)} className="text-[#70D100] underline hover:no-underline">
                Refund &amp; Cancellation Policy
              </a>
              .
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">5. Limitation of Liability, Jurisdiction &amp; Contact</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART is an independent student peer-to-peer platform and not an official university commerce entity; buyers and sellers are solely responsible for verifying item condition and completing safe, public campus meetups. These Terms are governed by the laws of India, with courts in Chengalpattu / Chennai, Tamil Nadu having jurisdiction. For support or disputes regarding promotional services, reach out via{' '}
              <a href="mailto:support@srmart.in" className="text-[#70D100] underline hover:no-underline">support@srmart.in</a> or our{' '}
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
