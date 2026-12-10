import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import {
  BOOST_PLANS,
  getActiveBoostInfo,
  startBoostCheckout,
  getPendingBoostVerification,
  verifyBoostPayment,
  clearPendingBoostVerification,
} from '../services/paymentService';
import { getOptimizedImageUrl } from '../utils/cdnUtils';

const PLAN_ORDER = ['urgent', 'quick', 'spotlight'];
const TIER_RANK = { urgent: 1, quick: 2, spotlight: 3 };

const PLAN_META = {
  urgent: {
    eyebrow: 'Fast Sale',
    badge: null,
    period: 'for 7 days',
    accent: 'amber',
    perks: [
      'Glowing URGENT badge on card',
      'Warm amber card accent rim',
      'Active for 7 full days',
    ],
  },
  quick: {
    eyebrow: 'Priority Feed',
    badge: 'Most Popular',
    period: 'for 24 hours',
    accent: 'lime',
    perks: [
      'Priority ranking in Browse',
      'Eligible for 6-spot Home showcase',
      'Neon green Boosted card highlight',
      'Capped at 3 per category',
    ],
  },
  spotlight: {
    eyebrow: 'Maximum Reach',
    badge: 'Flagship',
    period: 'for 72 hours',
    accent: 'spotlight',
    perks: [
      '#1 Tier priority at top of Browse',
      'Featured in 6-spot Home showcase',
      'Spotlight aura rim & corner badge',
      'Exclusive 2-slot category cap',
    ],
  },
};

/**
 * Shared accessible modal allowing listing owners to choose a paid Boost plan
 * and launch Razorpay Checkout cleanly from ProductDetailPage, MySpacePage, or PublishPage.
 */
export default function BoostListingModal({
  isOpen,
  listing,
  user,
  onClose,
  onBoostSuccess,
}) {
  const modalRef = useRef(null);
  const submittingRef = useRef(false);
  const stuckTimerRef = useRef(null);
  const [selectedPlanId, setSelectedPlanId] = useState('quick');
  const [isProcessing, setIsProcessing] = useState(false);
  const [canForceCancel, setCanForceCancel] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [pendingVerification, setPendingVerification] = useState(null);

  useModalFocusTrap(isOpen, modalRef, () => {
    if ((!submittingRef.current && !isProcessing) || canForceCancel) {
      submittingRef.current = false;
      setIsProcessing(false);
      onClose?.();
    }
  });

  useEffect(() => {
    if (stuckTimerRef.current) {
      clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
    if (isOpen) {
      setErrorMsg('');
      setIsProcessing(false);
      setCanForceCancel(false);
      submittingRef.current = false;
      const pending = listing?.id ? getPendingBoostVerification(listing.id) : null;
      setPendingVerification(pending);
      const active = getActiveBoostInfo(listing);
      setSelectedPlanId(pending?.planId || (active.isActive && active.tier ? active.tier : 'quick'));
    }
    return () => {
      if (stuckTimerRef.current) {
        clearTimeout(stuckTimerRef.current);
        stuckTimerRef.current = null;
      }
    };
  }, [isOpen, listing?.id]);

  if (!isOpen || !listing || typeof document === 'undefined') return null;

  const activeBoost = getActiveBoostInfo(listing);
  const selectedPlan = BOOST_PLANS[selectedPlanId] || BOOST_PLANS.quick;
  const thumbRaw =
    listing.specifications?.coverViewImages?.[0] ||
    listing.specifications?.coverViewImages?.['0'] ||
    listing.cover_image_url ||
    listing.coverImage ||
    listing.specifications?.coverImage ||
    (Array.isArray(listing.images) && (typeof listing.images[0] === 'string' ? listing.images[0] : listing.images[0]?.image_url)) ||
    listing.image ||
    '/images/placeholder.svg';

  const handleRetryVerification = async () => {
    if (submittingRef.current || isProcessing || !pendingVerification) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg("You're offline. Connect to Wi-Fi or mobile data and tap Retry Verification.");
      return;
    }

    setErrorMsg('');
    submittingRef.current = true;
    setIsProcessing(true);
    try {
      const payload = await verifyBoostPayment(pendingVerification, { retries: 1 });
      const plan = BOOST_PLANS[pendingVerification.planId] || selectedPlan;
      setPendingVerification(null);
      onBoostSuccess?.(payload, plan);
      onClose?.();
    } catch (err) {
      if (err?.pendingVerification) {
        setPendingVerification(err.pendingVerification);
      }
      setErrorMsg(err?.message || 'Verification failed again. Your payment ID is saved safely—please retry shortly.');
    } finally {
      submittingRef.current = false;
      setIsProcessing(false);
    }
  };

  const handleCheckout = async () => {
    if (pendingVerification) {
      await handleRetryVerification();
      return;
    }
    if (submittingRef.current || isProcessing) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg("You're offline. Reconnect to start Razorpay checkout.");
      return;
    }

    setErrorMsg('');
    submittingRef.current = true;
    setIsProcessing(true);
    setCanForceCancel(false);
    if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
    stuckTimerRef.current = setTimeout(() => setCanForceCancel(true), 20000);

    try {
      await startBoostCheckout({
        listing,
        planId: selectedPlan.id,
        user,
        onSuccess: (payload) => {
          if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
          submittingRef.current = false;
          setIsProcessing(false);
          setCanForceCancel(false);
          setPendingVerification(null);
          onBoostSuccess?.(payload, selectedPlan);
          onClose?.();
        },
        onDismiss: () => {
          if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
          submittingRef.current = false;
          setIsProcessing(false);
          setCanForceCancel(false);
        },
        onError: (err) => {
          if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
          submittingRef.current = false;
          setIsProcessing(false);
          setCanForceCancel(false);
          if (err?.pendingVerification) {
            setPendingVerification(err.pendingVerification);
          }
          setErrorMsg(err?.message || 'Could not complete Boost payment. Please try again.');
        },
      });
    } catch (err) {
      if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
      submittingRef.current = false;
      setIsProcessing(false);
      setCanForceCancel(false);
      setErrorMsg(err?.message || 'Could not start Razorpay Checkout. Please try again.');
    }
  };

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="boost-listing-modal-title"
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-md flex items-start sm:items-center justify-center p-3 sm:p-5 animate-fadeIn overflow-y-auto"
      onClick={() => {
        if (!submittingRef.current && !isProcessing) onClose?.();
      }}
    >
      <div
        className="relative bg-[#0d0f0b] text-white border border-white/15 rounded-[24px] sm:rounded-[28px] p-4 sm:p-7 max-w-4xl w-full shadow-[0_24px_80px_rgba(0,0,0,0.85)] space-y-5 my-auto overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Subtle top ambient light */}
        <div className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-96 h-40 rounded-full bg-[#70D100]/12 blur-3xl" />

        {/* Header */}
        <div className="relative flex items-start justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-start gap-3">
            <span className="w-9 h-9 rounded-xl bg-[#70D100]/15 border border-[#70D100]/40 text-[#70D100] flex items-center justify-center shrink-0 shadow-[0_0_20px_rgba(112,209,0,0.18)]">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
              </svg>
            </span>
            <div>
              <h3 id="boost-listing-modal-title" className="font-unica text-xl sm:text-2xl text-white uppercase tracking-wider leading-tight">
                {activeBoost.isActive ? 'Upgrade or Renew Boost' : 'Boost Your Listing'}
              </h3>
              <p className="text-xs text-white/55 mt-0.5">
                Choose a visibility tier — get seen first by verified SRM campus buyers.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isProcessing && !canForceCancel}
            onClick={() => {
              submittingRef.current = false;
              setIsProcessing(false);
              onClose?.();
            }}
            className="text-white/50 hover:text-white w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer text-sm disabled:opacity-40 shrink-0"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Listing Summary Bar */}
        <div className="relative flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4 rounded-2xl bg-[#151812] border border-white/10">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <img
              src={getOptimizedImageUrl(thumbRaw)}
              alt={listing.title || 'Listing'}
              className="w-11 h-11 rounded-xl object-cover border border-white/15 shrink-0"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/images/placeholder.svg';
              }}
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs sm:text-sm font-semibold text-white truncate">{listing.title}</p>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="text-sm font-unica text-[#70D100]">
                  ₹{(Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0).toLocaleString('en-IN')}
                </span>
                {listing.category && (
                  <span className="text-[11px] text-white/45 truncate">• {listing.category}</span>
                )}
              </div>
            </div>
          </div>

          {activeBoost.isActive && (
            <div className="px-3 py-1.5 rounded-full bg-[#70D100]/12 border border-[#70D100]/35 text-[11px] text-[#70D100] flex items-center gap-2 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#70D100] animate-pulse" aria-hidden="true" />
              <span className="font-semibold">{activeBoost.plan.name} active</span>
              <span className="text-white/60 font-mono text-[10px]">
                until {new Date(activeBoost.boostedUntilMs).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          )}
        </div>

        {/* Horizontal 3-Column Pricing Plan Grid (Claude / OpenAI Style) */}
        <div
          className="relative grid grid-cols-1 md:grid-cols-3 gap-3.5 items-stretch"
          role="radiogroup"
          aria-label="Select a boost plan"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
              e.preventDefault();
              const curIdx = Math.max(0, PLAN_ORDER.indexOf(selectedPlanId));
              const delta = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : -1;
              const nextPlanId = PLAN_ORDER[(curIdx + delta + PLAN_ORDER.length) % PLAN_ORDER.length];
              setSelectedPlanId(nextPlanId);
              if (errorMsg) setErrorMsg('');
            }
          }}
        >
          {PLAN_ORDER.map((planKey) => {
            const plan = BOOST_PLANS[planKey];
            const meta = PLAN_META[planKey];
            const selected = selectedPlanId === plan.id;
            const isPopular = plan.id === 'quick';
            const isSpotlightTier = plan.id === 'spotlight';
            const isUrgentTier = plan.id === 'urgent';

            return (
              <button
                key={plan.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  setSelectedPlanId(plan.id);
                  if (errorMsg) setErrorMsg('');
                }}
                className={`group relative flex flex-col justify-between text-left rounded-2xl p-4 sm:p-5 border transition-all duration-200 cursor-pointer overflow-hidden ${
                  selected
                    ? isUrgentTier
                      ? 'bg-gradient-to-b from-[#231b0e] via-[#171813] to-[#121410] border-amber-400 shadow-[0_0_32px_rgba(251,191,36,0.16)] md:-translate-y-0.5'
                      : isSpotlightTier
                        ? 'bg-gradient-to-b from-[#1c2812] via-[#161b12] to-[#121410] border-[#70D100] ring-1 ring-amber-300/35 shadow-[0_0_36px_rgba(112,209,0,0.22)] md:-translate-y-0.5'
                        : 'bg-gradient-to-b from-[#172312] via-[#151912] to-[#121410] border-[#70D100] shadow-[0_0_34px_rgba(112,209,0,0.20)] md:-translate-y-0.5'
                    : isPopular
                      ? 'bg-gradient-to-b from-[#161c12] to-[#121410] border-white/20 hover:border-[#70D100]/60'
                      : 'bg-[#131610] border-white/10 hover:border-white/25 hover:bg-[#161a13]'
                }`}
              >
                {/* Top accent bar */}
                {selected && (
                  <div
                    className={`pointer-events-none absolute inset-x-0 top-0 h-[3px] ${
                      isUrgentTier
                        ? 'bg-gradient-to-r from-amber-300 via-amber-400 to-amber-300'
                        : isSpotlightTier
                          ? 'bg-gradient-to-r from-amber-300 via-[#70D100] to-amber-300'
                          : 'bg-[#70D100]'
                    }`}
                  />
                )}

                <div className="space-y-3.5 w-full">
                  {/* Tier Header & Badge */}
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[10px] font-bold uppercase tracking-widest ${
                        isUrgentTier
                          ? 'text-amber-300/90'
                          : isSpotlightTier
                            ? 'text-amber-200/90'
                            : 'text-[#70D100]'
                      }`}
                    >
                      {meta.eyebrow}
                    </span>

                    {meta.badge ? (
                      <span
                        className={`text-[9.5px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider shrink-0 ${
                          isPopular
                            ? 'bg-[#70D100] text-black shadow-xs'
                            : 'bg-gradient-to-r from-[#70D100]/25 to-amber-300/25 text-amber-200 border border-[#70D100]/50'
                        }`}
                      >
                        {meta.badge}
                      </span>
                    ) : (
                      <span className="text-[9.5px] px-2 py-0.5 rounded-full bg-white/8 text-white/65 border border-white/10 font-mono shrink-0">
                        {plan.durationLabel}
                      </span>
                    )}
                  </div>

                  {/* Plan Title + Big Price Block */}
                  <div>
                    <h4 className="text-base sm:text-lg font-bold text-white tracking-tight">
                      {plan.name}
                    </h4>
                    <div className="mt-2 flex items-baseline gap-1.5">
                      <span
                        className={`font-unica text-3xl sm:text-4xl leading-none ${
                          isUrgentTier ? 'text-amber-300' : 'text-[#70D100]'
                        }`}
                      >
                        ₹{plan.priceInr}
                      </span>
                      <span className="text-xs text-white/50 font-medium">
                        {meta.period}
                      </span>
                    </div>
                    <p className="text-xs text-white/60 mt-2 leading-relaxed">
                      {plan.description}
                    </p>
                  </div>

                  {/* Feature Checklist */}
                  <ul className="space-y-2 pt-3 border-t border-white/10">
                    {meta.perks.map((perk) => (
                      <li key={perk} className="flex items-start gap-2 text-xs text-white/80 leading-snug">
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={`mt-0.5 shrink-0 ${
                            isUrgentTier ? 'text-amber-400' : 'text-[#70D100]'
                          }`}
                          aria-hidden="true"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        <span>{perk}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Inline Selection Pill (Claude/OpenAI Column CTA Feel) */}
                <div
                  className={`mt-5 w-full py-2 px-3 rounded-xl text-center text-[11px] font-bold uppercase tracking-wider transition-all border ${
                    selected
                      ? isUrgentTier
                        ? 'bg-amber-400 text-black border-amber-300 shadow-sm'
                        : 'bg-[#70D100] text-black border-[#70D100] shadow-sm'
                      : 'bg-white/5 text-white/70 border-white/10 group-hover:bg-white/10 group-hover:text-white'
                  }`}
                >
                  {selected ? `✓ Selected • ₹${plan.priceInr}` : `Choose ${plan.name}`}
                </div>
              </button>
            );
          })}
        </div>

        {pendingVerification && (
          <div className="p-3.5 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 leading-relaxed space-y-1">
            <p className="font-semibold text-amber-300">
              Payment received — verification pending
            </p>
            <p className="text-[11px] text-amber-100/80">
              Payment ID: <span className="font-mono">{pendingVerification.razorpay_payment_id}</span>. Tap Retry Verification to activate your Boost without paying twice.
            </p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="p-3.5 rounded-2xl bg-red-500/15 border border-red-500/40 text-xs text-red-200 leading-relaxed">
            {errorMsg}
          </div>
        )}

        {activeBoost.isActive && TIER_RANK[selectedPlan.id] <= TIER_RANK[activeBoost.tier] && (
          <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3.5 py-2.5 leading-relaxed">
            {TIER_RANK[selectedPlan.id] === TIER_RANK[activeBoost.tier]
              ? `You already have an active ${activeBoost.plan.name}. Purchasing again extends its expiry from your current end time.`
              : `Your active ${activeBoost.plan.name} perks stay active—selecting ${selectedPlan.name} extends duration without downgrading existing priority.`}
          </p>
        )}

        {/* Footer Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-white/10">
          <p className="text-[11px] text-white/45 leading-relaxed">
            Secured by Razorpay (UPI, Cards, NetBanking). Instant activation · non-refundable.
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2.5 shrink-0">
            {pendingVerification && (
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => {
                  clearPendingBoostVerification(listing.id);
                  setPendingVerification(null);
                  setErrorMsg('');
                }}
                className="px-3.5 py-2.5 rounded-full text-white/55 hover:text-white bg-white/5 hover:bg-white/10 font-semibold uppercase text-[10px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
              >
                Discard Pending
              </button>
            )}
            <button
              type="button"
              disabled={isProcessing && !canForceCancel}
              onClick={() => {
                submittingRef.current = false;
                setIsProcessing(false);
                onClose?.();
              }}
              className="px-4 py-2.5 rounded-full text-white/75 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
            >
              {canForceCancel ? 'Cancel Wait' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleCheckout}
              className={`px-6 py-2.5 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 ${
                selectedPlan.id === 'urgent' && !pendingVerification
                  ? 'bg-amber-400 hover:bg-amber-300 text-black'
                  : 'bg-[#70D100] hover:bg-[#7ce600] text-black'
              }`}
            >
              <span>
                {isProcessing
                  ? (pendingVerification ? 'Verifying...' : 'Opening Checkout...')
                  : pendingVerification
                    ? 'Retry Verification'
                    : `Pay ₹${selectedPlan.priceInr} & Activate ${selectedPlan.name}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
