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

const PLAN_BADGES = {
  urgent: 'Best value for quick sales',
  quick: 'Most popular',
  spotlight: 'Maximum visibility',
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
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 animate-fadeIn overflow-y-auto"
      onClick={() => {
        if (!submittingRef.current && !isProcessing) onClose?.();
      }}
    >
      <div
        className="bg-[#0f110d] text-white border border-white/15 rounded-[24px] p-5 sm:p-6 max-w-md w-full shadow-2xl space-y-4 my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-full bg-[#70D100]/15 border border-[#70D100]/40 text-[#70D100] flex items-center justify-center text-sm">
              ⚡
            </span>
            <h3 id="boost-listing-modal-title" className="font-unica text-xl text-white uppercase tracking-wider">
              {activeBoost.isActive ? 'Upgrade or Renew Boost' : 'Boost Listing'}
            </h3>
          </div>
          <button
            type="button"
            disabled={isProcessing && !canForceCancel}
            onClick={() => {
              submittingRef.current = false;
              setIsProcessing(false);
              onClose?.();
            }}
            className="text-white/50 hover:text-white p-1.5 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm disabled:opacity-40"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Listing Summary */}
        <div className="flex items-center gap-3 p-3 rounded-xl bg-[#171914] border border-white/10">
          <img
            src={getOptimizedImageUrl(thumbRaw)}
            alt={listing.title || 'Listing'}
            className="w-12 h-12 rounded-lg object-cover border border-white/10 shrink-0"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = '/images/placeholder.svg';
            }}
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs sm:text-sm font-semibold text-white truncate">{listing.title}</p>
            <p className="text-xs font-unica text-[#70D100]">
              ₹{(Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0).toLocaleString('en-IN')}
            </p>
          </div>
        </div>

        {activeBoost.isActive && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[#70D100]/10 border border-[#70D100]/30 text-xs text-[#70D100] flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              {activeBoost.plan.name} active
            </span>
            <span className="text-[11px] text-white/70 font-mono">
              Until {new Date(activeBoost.boostedUntilMs).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
        )}

        {/* Plan Selector */}
        <div
          className="space-y-2.5"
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
            const selected = selectedPlanId === plan.id;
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
                className={`w-full text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                  selected
                    ? 'bg-[#70D100]/15 border-[#70D100] shadow-[0_0_20px_rgba(112,209,0,0.12)]'
                    : 'bg-[#171914] border-white/10 hover:border-white/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-white">{plan.name}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 font-mono">
                        {plan.durationLabel}
                      </span>
                      {plan.id === 'quick' && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#70D100] text-black font-bold uppercase tracking-wider">
                          {PLAN_BADGES[plan.id]}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-white/65 mt-1 leading-relaxed">{plan.description}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-unica text-xl text-[#70D100]">₹{plan.priceInr}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {pendingVerification && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 leading-relaxed space-y-1">
            <p className="font-semibold text-amber-300">
              Payment received — verification pending
            </p>
            <p className="text-[11px] text-amber-100/80">
              Payment ID: <span className="font-mono">{pendingVerification.razorpay_payment_id}</span>. Tap Retry Verification to activate your Boost without paying twice.
            </p>
          </div>
        )}

        {errorMsg && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-xs text-red-200 leading-relaxed">
            {errorMsg}
          </div>
        )}

        {activeBoost.isActive && TIER_RANK[selectedPlan.id] <= TIER_RANK[activeBoost.tier] && (
          <p className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2 leading-relaxed">
            {TIER_RANK[selectedPlan.id] === TIER_RANK[activeBoost.tier]
              ? `You already have an active ${activeBoost.plan.name}. Purchasing again extends its expiry from your current end time.`
              : `Your active ${activeBoost.plan.name} perks stay active—selecting ${selectedPlan.name} extends duration without downgrading existing priority.`}
          </p>
        )}

        <p className="text-[11px] text-white/45 leading-relaxed">
          Processed securely in INR via Razorpay (UPI, Cards, NetBanking). Boosts activate immediately upon confirmation and are non-refundable once applied.
        </p>

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-white/10">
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
            className="px-4 py-2.5 rounded-full text-white/70 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
          >
            {canForceCancel ? 'Cancel Wait' : 'Cancel'}
          </button>
          <button
            type="button"
            disabled={isProcessing}
            onClick={handleCheckout}
            className="px-5 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            <span>
              {isProcessing
                ? (pendingVerification ? 'Verifying...' : 'Opening Checkout...')
                : pendingVerification
                  ? 'Retry Verification'
                  : `Pay ₹${selectedPlan.priceInr} & Boost`}
            </span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
