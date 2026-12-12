import React from 'react';
import { useSEO } from '../hooks/useSEO';

export default function PrivacyPage({ onNavigate }) {
  useSEO({
    title: 'Privacy Policy — Srmart',
    description: 'How SRMART collects, uses, stores, and protects student account, listing, photo, and chat data.',
    canonicalPath: '/privacy',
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
              Privacy Policy
            </h1>
            <p className="text-white/70 text-sm leading-relaxed">
              SRMART is a peer-to-peer campus marketplace built for SRM students. This policy explains what information we collect, how it is used, and how you control your data.
            </p>
          </header>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">1. Information We Use</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              We store only the basic account details needed to run your profile, listings, and in-app chat. Your email is kept private and is not shown on public listings.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. Listings &amp; Messages</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Published listings are visible to marketplace visitors. Direct messages are visible only to the participants of that conversation.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Payments</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              Optional listing boost payments are processed through Razorpay. SRMART does not store card, UPI, or banking credentials.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">4. Your Controls</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              You can edit or delete your listings, unsend messages, or manage your account in{' '}
              <a href="/myspace" onClick={(e) => handleNav('/myspace', e)} className="text-[#70D100] underline hover:no-underline">MySpace</a>. For help, visit{' '}
              <a href="/contact" onClick={(e) => handleNav('/contact', e)} className="text-[#70D100] underline hover:no-underline">Contact Us</a>.
            </p>
          </section>
        </article>
      </div>
    </div>
  );
}
