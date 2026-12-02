import React from 'react';
import { useSEO } from '../hooks/useSEO';

export default function ContactPage({ onNavigate }) {
  useSEO({
    title: 'Contact Us — Srmart',
    description: 'Get in touch with SRMART campus support for account, listing, or payment assistance.',
    canonicalPath: '/contact',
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

  const supportEmail = import.meta.env.VITE_SUPPORT_EMAIL || 'support@srmart.pages.dev';
  const supportPhone = import.meta.env.VITE_SUPPORT_PHONE || '';
  const whatsappCommunityUrl = 'https://chat.whatsapp.com/YOUR_COMMUNITY_INVITE';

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
            Campus Support
          </span>
        </div>

        <article className="bg-[#0f110d] text-white rounded-[28px] border border-white/15 p-6 sm:p-10 shadow-2xl space-y-6">
          <header className="space-y-2 border-b border-white/10 pb-5">
            <span className="inline-block text-[11px] font-mono uppercase tracking-widest text-[#70D100]">
              SRMART Campus Marketplace
            </span>
            <h1 className="font-unica text-3xl sm:text-4xl uppercase tracking-wider text-white">
              Contact Us
            </h1>
            <p className="text-white/70 text-sm leading-relaxed">
              Need help with a listing, account verification, or a Boost payment? Reach our campus support team using the details below.
            </p>
          </header>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-[#70D100]">Support Email</p>
              <a
                href={`mailto:${supportEmail}`}
                className="text-sm sm:text-base font-semibold text-white hover:text-[#70D100] transition-colors break-all"
              >
                {supportEmail}
              </a>
              <p className="text-xs text-white/55">Typical response within 24–48 hours</p>
            </div>

            <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-[#70D100]">Operating Address</p>
              <p className="text-sm text-white/85 leading-relaxed">
                SRM Institute of Science and Technology, Kattankulathur, Chengalpattu, Tamil Nadu 603203
              </p>
            </div>

            {supportPhone && (
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 space-y-1.5">
                <p className="text-[11px] font-mono uppercase tracking-wider text-[#70D100]">Support Phone</p>
                <a
                  href={`tel:${supportPhone}`}
                  className="text-sm sm:text-base font-semibold text-white hover:text-[#70D100] transition-colors"
                >
                  {supportPhone}
                </a>
                <p className="text-xs text-white/55">Mon–Sat, 10:00 AM – 6:00 PM IST</p>
              </div>
            )}

            <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 space-y-1.5">
              <p className="text-[11px] font-mono uppercase tracking-wider text-[#70D100]">Community &amp; Feedback</p>
              <a
                href={whatsappCommunityUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#25D366] hover:underline"
              >
                SRMART WhatsApp Community ↗
              </a>
              <p className="text-xs text-white/55">Quick campus updates &amp; bug reports</p>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
