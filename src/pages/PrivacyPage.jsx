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
            <h2 className="text-base sm:text-lg font-bold text-white">1. Account Information We Collect</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              When you register or sign in with Google or email/password, we store your account ID, email address, display name, and optional campus profile details (department, year of study, and profile photo). Your email address is kept private and is not exposed publicly on marketplace listings.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">2. Listings, Photos &amp; Chat Messages</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              When you publish an item, its title, price, description, pickup location, and uploaded photos are visible to marketplace visitors. Direct messages and chat images are restricted to conversation participants using Supabase Row-Level Security (RLS) and private Realtime channels.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">3. Automatic Photo Cleanup &amp; Retention</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              To protect privacy and conserve storage, photos attached to listings marked as sold are automatically purged from cloud storage after a 7-day grace period, unless you relist the item. You can also edit or permanently delete your active listings at any time from MySpace.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">4. Paid Boosts &amp; Razorpay Payment Processing</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              When you purchase an optional promotional listing Boost, payments are processed securely in INR through Razorpay. SRMART does not store your raw card numbers, UPI PINs, or netbanking passwords; we store only the Razorpay order ID, payment ID, verification signature status, and boost activation window for accounting and support.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">5. Local Browser Storage &amp; Security</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              SRMART uses browser storage (<code className="text-[#70D100]">localStorage</code>, <code className="text-[#70D100]">sessionStorage</code>, and <code className="text-[#70D100]">IndexedDB</code>) to keep you signed in, cache listings for fast browsing, and preserve unsaved listing drafts across refreshes. We do not sell your personal data or run third-party ad trackers.
            </p>
          </section>

          <section className="space-y-2">
            <h2 className="text-base sm:text-lg font-bold text-white">6. Your Controls &amp; Contact</h2>
            <p className="text-sm text-white/75 leading-relaxed">
              You can update your profile, delete your listings, unsend messages, or delete your account from <a href="/myspace" onClick={(e) => handleNav('/myspace', e)} className="text-[#70D100] underline hover:no-underline">MySpace</a>. For privacy questions or data requests, email{' '}
              <a href="mailto:support@srmart.in" className="text-[#70D100] underline hover:no-underline">support@srmart.in</a> or visit our{' '}
              <a href="/contact" onClick={(e) => handleNav('/contact', e)} className="text-[#70D100] underline hover:no-underline">Contact Us</a> page.
            </p>
          </section>
        </article>
      </div>
    </div>
  );
}
