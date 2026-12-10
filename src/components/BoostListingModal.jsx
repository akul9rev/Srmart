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
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-md flex items-center justify-center p-2.5 sm:p-4 animate-fadeIn overflow-y-auto"
      onClick={() => {
        if (!submittingRef.current && !isProcessing) onClose?.();
      }}
    >
      <div
        className="relative bg-[#0d0f0b] text-white border border-white/15 rounded-[22px] sm:rounded-[26px] p-3.5 sm:p-5 max-w-4xl w-full shadow-[0_24px_80px_rgba(0,0,0,0.85)] space-y-3 my-auto max-h-[96dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Header + Selected Listing Chip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/10 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-[#70D100]/15 border border-[#70D100]/40 text-[#70D100] flex items-center justify-center shrink-0">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
              </svg>
            </span>
            <div className="min-w-0">
              <h3 id="boost-listing-modal-title" className="font-unica text-lg sm:text-xl text-white uppercase tracking-wider leading-none">
                {activeBoost.isActive ? 'Upgrade or Renew Boost' : 'Boost Listing'}
              </h3>
              <p className="text-[11px] text-white/50 mt-0.5 truncate">
                Get seen first by SRM buyers on Home &amp; Browse
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#151812] border border-white/10 max-w-[260px]">
              <img
                src={getOptimizedImageUrl(thumbRaw)}
                alt={listing.title || 'Listing'}
                className="w-6 h-6 rounded-full object-cover border border-white/15 shrink-0"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = '/images/placeholder.svg';
                }}
              />
              <span className="text-xs text-white/85 font-medium truncate">{listing.title}</span>
              <span className="text-xs font-unica text-[#70D100] shrink-0">
                ₹{(Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0).toLocaleString('en-IN')}
              </span>
            </div>

            {activeBoost.isActive && (
              <span className="px-2.5 py-1 rounded-full bg-[#70D100]/12 border border-[#70D100]/35 text-[10px] text-[#70D100] font-semibold shrink-0">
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

        {/* Horizontal 3-Column Pricing Plan Grid (Fits Without Scroll on Desktop/Laptop) */}
        <div
          className="grid grid-cols-1 md:grid-cols-3 gap-2.5 sm:gap-3 items-stretch"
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
                className={`group relative flex flex-col justify-between text-left rounded-2xl p-3 sm:p-4 border transition-all duration-150 cursor-pointer ${
                  selected
                    ? isUrgentTier
                      ? 'bg-[#171611] border-amber-400 shadow-[0_0_24px_rgba(251,191,36,0.14)]'
                      : isSpotlightTier
                        ? 'bg-[#131810] border-[#70D100] ring-1 ring-[#70D100]/30 shadow-[0_0_28px_rgba(112,209,0,0.18)]'
                        : 'bg-[#131810] border-[#70D100] shadow-[0_0_24px_rgba(112,209,0,0.16)]'
                    : isPopular
                      ? 'bg-[#131611] border-white/20 hover:border-[#70D100]/60'
                      : 'bg-[#121410] border-white/10 hover:border-white/25'
                }`}
              >
                <div className="space-y-2.5 w-full">
                  {/* Tier Label + Badge */}
                  <div className="flex items-center justify-between gap-1.5">
                    <span
                      className={`text-[10px] font-bold uppercase tracking-widest ${
                        isUrgentTier ? 'text-amber-300' : 'text-[#70D100]'
                      }`}
                    >
                      {meta.eyebrow}
                    </span>
                    <span
                      className={`text-[9px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider shrink-0 ${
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

                  {/* Plan Title + Inline Price */}
                  <div className="flex items-baseline justify-between gap-2 md:block">
                    <h4 className="text-sm sm:text-base font-bold text-white tracking-tight">
                      {plan.name}
                    </h4>
                    <div className="md:mt-1 flex items-baseline gap-1.5">
                      <span
                        className={`font-unica text-2xl sm:text-3xl leading-none ${
                          isUrgentTier ? 'text-amber-300' : 'text-[#70D100]'
                        }`}
                      >
                        ₹{plan.priceInr}
                      </span>
                      <span className="text-[11px] text-white/50 font-medium">
                        {meta.period}
                      </span>
                    </div>
                  </div>

                  {/* Compact Perks Checklist */}
                  <ul className="space-y-1.5 pt-2.5 border-t border-white/10">
                    {meta.perks.map((perk) => (
                      <li key={perk} className="flex items-center gap-1.5 text-[11px] sm:text-xs text-white/80 leading-tight">
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={`shrink-0 ${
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

                {/* Selection Indicator Pill */}
                <div
                  className={`mt-3 w-full py-1.5 px-2.5 rounded-xl text-center text-[10px] font-bold uppercase tracking-wider transition-all border ${
                    selected
                      ? isUrgentTier
                        ? 'bg-amber-400 text-black border-amber-300'
                        : 'bg-[#70D100] text-black border-[#70D100]'
                      : 'bg-white/5 text-white/65 border-white/10 group-hover:bg-white/10 group-hover:text-white'
                  }`}
                >
                  {selected ? `✓ Selected • ₹${plan.priceInr}` : `Choose ${plan.name}`}
                </div>
              </button>
            );
          })}
        </div>

        {pendingVerification && (
          <div className="p-2.5 px-3.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 leading-snug flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-amber-300">Payment received — verification pending</span>
            <span className="text-[11px] text-amber-100/80 font-mono">
              {pendingVerification.razorpay_payment_id} (tap Retry Verification without paying twice)
            </span>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="p-2.5 px-3.5 rounded-xl bg-red-500/15 border border-red-500/40 text-xs text-red-200 leading-snug">
            {errorMsg}
          </div>
        )}

        {activeBoost.isActive && TIER_RANK[selectedPlan.id] <= TIER_RANK[activeBoost.tier] && (
          <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2 leading-snug">
            {TIER_RANK[selectedPlan.id] === TIER_RANK[activeBoost.tier]
              ? `Active ${activeBoost.plan.name} detected — purchasing again extends its expiry from your current end time.`
              : `Your active ${activeBoost.plan.name} perks stay active — selecting ${selectedPlan.name} extends duration without downgrading priority.`}
          </p>
        )}

        {/* Compact Footer Action Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2.5 border-t border-white/10">
          <p className="text-[10.5px] text-white/45">
            Secured by Razorpay · Instant activation · Non-refundable once applied.
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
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
              className="px-4 py-2 rounded-full text-white/75 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
            >
              {canForceCancel ? 'Cancel Wait' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={isProcessing}
              onClick={handleCheckout}
              className={`px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 ${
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
                    : `Pay ₹${selectedPlan.priceInr} & Activate`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
