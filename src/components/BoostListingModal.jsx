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
    badge: '7 Days',
    period: '/ 7 days',
    perks: [
      'Urgent badge on card',
      'Warm amber highlight rim',
      'Active for 7 full days',
    ],
  },
  quick: {
    eyebrow: 'Priority Feed',
    badge: 'Most Popular',
    period: '/ 24 hrs',
    perks: [
      'Priority rank in Browse',
      '6-spot Home showcase eligible',
      'Max 3 active per category',
    ],
  },
  spotlight: {
    eyebrow: 'Max Reach',
    badge: 'Flagship',
    period: '/ 72 hrs',
    perks: [
      '#1 Tier top-of-Browse rank',
      'Featured in Home showcase',
      'Exclusive 2-slot cap + glow',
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
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 animate-fadeIn overflow-y-auto"
      onClick={() => {
        if (!submittingRef.current && !isProcessing) onClose?.();
      }}
    >
      <div
        className="relative bg-[#0b0d09] text-white border border-white/15 rounded-[20px] sm:rounded-[26px] p-3.5 sm:p-5 max-w-4xl w-full shadow-[0_24px_80px_rgba(0,0,0,0.88),inset_0_1px_0_0_rgba(255,255,255,0.08)] space-y-2.5 sm:space-y-3.5 my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Single Compact Header Bar + Selected Listing Chip */}
        <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-[#70D100]/15 border border-[#70D100]/40 text-[#70D100] flex items-center justify-center shrink-0">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
              </svg>
            </span>
            <div className="min-w-0">
              <h3 id="boost-listing-modal-title" className="font-unica text-base sm:text-xl text-white uppercase tracking-wider leading-none">
                {activeBoost.isActive ? 'Upgrade or Renew Boost' : 'Boost Your Listing'}
              </h3>
              <p className="text-[10.5px] sm:text-[11px] text-white/50 mt-0.5 truncate">
                Get seen first by verified SRM buyers
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto shrink-0">
            <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/[0.04] border border-white/10 max-w-[260px]">
              <img
                src={getOptimizedImageUrl(thumbRaw)}
                alt={listing.title || 'Listing'}
                className="w-5 h-5 rounded-full object-cover border border-white/15 shrink-0"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = '/images/placeholder.svg';
                }}
              />
              <span className="text-[11.5px] text-white/90 font-medium truncate">{listing.title}</span>
              <span className="text-xs font-unica text-[#70D100] shrink-0">
                ₹{(Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0).toLocaleString('en-IN')}
              </span>
            </div>

            {activeBoost.isActive && (
              <span className="px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full bg-[#70D100]/12 border border-[#70D100]/35 text-[9.5px] sm:text-[10px] text-[#70D100] font-semibold">
                {activeBoost.plan.name} active
              </span>
            )}

            <button
              type="button"
              disabled={isProcessing && !canForceCancel}
              onClick={() => {
                submittingRef.current = false;
                setIsProcessing(false);
                onClose?.();
              }}
              className="text-white/50 hover:text-white w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center transition-colors cursor-pointer text-xs disabled:opacity-40 shrink-0"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Claude / OpenAI Horizontal Pricing Columns (Zero Scroll on Desktop & Mobile) */}
        <div
          className="grid grid-cols-1 md:grid-cols-3 gap-2 sm:gap-3 items-stretch"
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
                className={`group relative flex flex-col justify-between text-left rounded-xl sm:rounded-2xl p-2.5 sm:p-4 border transition-all duration-150 cursor-pointer ${
                  selected
                    ? isUrgentTier
                      ? 'bg-gradient-to-b from-amber-500/[0.08] to-white/[0.02] border-amber-400 shadow-[inset_0_1px_0_0_rgba(251,191,36,0.35),0_8px_24px_rgba(251,191,36,0.14)]'
                      : isSpotlightTier
                        ? 'bg-gradient-to-b from-[#70D100]/[0.11] to-white/[0.02] border-[#70D100] shadow-[inset_0_1px_0_0_rgba(163,255,68,0.4),0_10px_28px_rgba(112,209,0,0.18)]'
                        : 'bg-gradient-to-b from-[#70D100]/[0.09] to-white/[0.02] border-[#70D100] shadow-[inset_0_1px_0_0_rgba(112,209,0,0.35),0_8px_24px_rgba(112,209,0,0.16)]'
                    : isPopular
                      ? 'bg-white/[0.035] border-white/20 hover:border-[#70D100]/55 hover:bg-white/[0.05]'
                      : 'bg-white/[0.02] border-white/10 hover:border-white/25 hover:bg-white/[0.04]'
                }`}
              >
                <div className="space-y-1.5 md:space-y-2.5 w-full">
                  {/* Top Row: Eyebrow + Badge */}
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={`text-[9.5px] sm:text-[10px] font-bold uppercase tracking-widest ${
                        isUrgentTier ? 'text-amber-300' : 'text-[#70D100]'
                      }`}
                    >
                      {meta.eyebrow}
                    </span>
                    <span
                      className={`text-[8.5px] sm:text-[9px] px-1.5 sm:px-2 py-0.5 rounded-full font-bold uppercase tracking-wider shrink-0 ${
                        isPopular
                          ? 'bg-[#70D100] text-black'
                          : isSpotlightTier
                            ? 'bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/45'
                            : 'bg-amber-400/15 text-amber-300 border border-amber-400/35'
                      }`}
                    >
                      {meta.badge}
                    </span>
                  </div>

                  {/* Plan Name + Price (Compact horizontal on mobile, clean Claude/OpenAI stack on desktop) */}
                  <div className="flex items-baseline justify-between gap-2 md:block">
                    <h4 className="text-sm sm:text-base font-semibold text-white tracking-tight">
                      {plan.name}
                    </h4>
                    <div className="md:mt-1 flex items-baseline gap-1 shrink-0">
                      <span
                        className={`text-xl sm:text-3xl font-bold tracking-tight tabular-nums leading-none ${
                          isUrgentTier ? 'text-amber-300' : 'text-white'
                        }`}
                      >
                        ₹{plan.priceInr}
                      </span>
                      <span className="text-[10.5px] sm:text-[11px] text-white/45 font-medium">
                        {meta.period}
                      </span>
                    </div>
                  </div>

                  {/* Perks List (Ultra-compact 1-row tags on small mobile, clean checkmark list on desktop) */}
                  <p className="md:hidden text-[10.5px] text-white/65 truncate">
                    {meta.perks.join(' · ')}
                  </p>

                  <ul className="hidden md:block space-y-1.5 pt-2.5 border-t border-white/10">
                    {meta.perks.map((perk) => (
                      <li key={perk} className="flex items-center gap-2 text-[11.5px] text-white/80 leading-tight">
                        <span
                          className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 ${
                            isUrgentTier
                              ? 'bg-amber-400/15 text-amber-300'
                              : 'bg-[#70D100]/15 text-[#70D100]'
                          }`}
                          aria-hidden="true"
                        >
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        </span>
                        <span>{perk}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Inside-Card Claude/OpenAI Action Pill (Desktop) */}
                <div
                  className={`hidden md:block mt-3 w-full py-1.5 px-2.5 rounded-lg text-center text-[10.5px] font-semibold tracking-wide transition-all border ${
                    selected
                      ? isUrgentTier
                        ? 'bg-amber-400 text-black border-amber-300 shadow-xs'
                        : 'bg-[#70D100] text-black border-[#70D100] shadow-xs'
                      : 'bg-white/[0.04] text-white/70 border-white/10 group-hover:bg-white/[0.09] group-hover:text-white'
                  }`}
                >
                  {selected ? `Selected • ₹${plan.priceInr}` : `Choose ${plan.name}`}
                </div>
              </button>
            );
          })}
        </div>

        {pendingVerification && (
          <div className="p-2 px-3 rounded-xl bg-amber-500/15 border border-amber-400/40 text-[11px] text-amber-200 leading-snug flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-amber-300">Payment received — verification pending</span>
            <span className="text-[10.5px] text-amber-100/80 font-mono">
              {pendingVerification.razorpay_payment_id} (tap Retry Verification without paying twice)
            </span>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="p-2 px-3 rounded-xl bg-red-500/15 border border-red-500/40 text-[11px] text-red-200 leading-snug">
            {errorMsg}
          </div>
        )}

        {activeBoost.isActive && TIER_RANK[selectedPlan.id] <= TIER_RANK[activeBoost.tier] && (
          <p className="text-[10.5px] text-amber-300/90 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-1.5 leading-snug">
            {TIER_RANK[selectedPlan.id] === TIER_RANK[activeBoost.tier]
              ? `Active ${activeBoost.plan.name} detected — renewing extends expiry from your current end time.`
              : `Your active ${activeBoost.plan.name} perks stay active — selecting ${selectedPlan.name} extends duration without downgrading priority.`}
          </p>
        )}

        {/* Compact Footer Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-white/10">
          <p className="text-[10px] sm:text-[10.5px] text-white/45">
            Secured by Razorpay (UPI, Cards, NetBanking) · Instant activation · Non-refundable.
          </p>

          <div className="flex items-center justify-end gap-2 shrink-0">
            {pendingVerification && (
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => {
                  clearPendingBoostVerification(listing.id);
                  setPendingVerification(null);
                  setErrorMsg('');
                }}
                className="px-3 py-2 rounded-full text-white/55 hover:text-white bg-white/5 hover:bg-white/10 font-semibold uppercase text-[10px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
              >
                Discard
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
              className="px-4 py-2 rounded-full text-white/75 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[10.5px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
            >
              {canForceCancel ? 'Cancel Wait' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleCheckout}
              className={`px-5 py-2 font-bold uppercase text-[10.5px] tracking-wider rounded-full transition-all cursor-pointer shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 ${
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
                    : `Pay ₹${selectedPlan.priceInr} & Boost →`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
