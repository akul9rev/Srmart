import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import {
  BOOST_PLANS,
  getActiveBoostInfo,
  getProjectedBoostExpiry,
  fetchBoostPlanAvailability,
  startBoostCheckout,
  getPendingBoostVerification,
  verifyBoostPayment,
  clearPendingBoostVerification,
} from '../services/paymentService';
import { getOptimizedImageUrl } from '../utils/cdnUtils';

const PLAN_ORDER = ['urgent', 'quick', 'spotlight'];

const PLAN_PREVIEW_LINE = {
  urgent: 'Shows an amber Urgent badge in Browse and search',
  quick: 'Higher Browse rank + eligible for Home showcase',
  spotlight: 'Top Browse tier + featured Home showcase highlight',
};

function formatDateTime(msOrIso) {
  if (!msOrIso) return '';
  const d = typeof msOrIso === 'number' ? new Date(msOrIso) : new Date(msOrIso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRemainingDuration(untilMs, nowMs = Date.now()) {
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return '';
  const totalMinutes = Math.max(1, Math.round((untilMs - nowMs) / 60000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h left` : `${days}d left`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m left` : `${hours}h left`;
  return `${mins}m left`;
}

/**
 * Simple, compact single-screen Boost Listing popup (~540px wide, zero scroll).
 */
export default function BoostListingModal({
  isOpen,
  listing,
  user,
  onClose,
  onBoostSuccess,
  onViewListing,
}) {
  const modalRef = useRef(null);
  const submittingRef = useRef(false);
  const stuckTimerRef = useRef(null);

  const [selectedPlanId, setSelectedPlanId] = useState('quick');
  const [phase, setPhase] = useState('idle'); // idle | creating | checkout | verifying | success
  const [canForceCancel, setCanForceCancel] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [cancelNotice, setCancelNotice] = useState('');
  const [pendingVerification, setPendingVerification] = useState(null);
  const [showPlacementDetails, setShowPlacementDetails] = useState(false);
  const [availability, setAvailability] = useState(null);
  const [activatedResult, setActivatedResult] = useState(null);

  const isProcessing = phase === 'creating' || phase === 'checkout' || phase === 'verifying';

  useModalFocusTrap(isOpen, modalRef, () => {
    if (!isProcessing || canForceCancel) {
      submittingRef.current = false;
      setPhase('idle');
      onClose?.();
    }
  });

  const refreshAvailability = async (targetListing) => {
    if (!targetListing?.id && !targetListing?.category) return;
    try {
      const data = await fetchBoostPlanAvailability(targetListing);
      if (data?.plans) {
        setAvailability(data.plans);
      }
    } catch {
      // Transient availability check errors never block checkout
    }
  };

  useEffect(() => {
    if (stuckTimerRef.current) {
      clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
    if (isOpen && listing) {
      setErrorMsg('');
      setCancelNotice('');
      setPhase('idle');
      setCanForceCancel(false);
      setActivatedResult(null);
      setShowPlacementDetails(false);
      submittingRef.current = false;

      const pending = listing.id ? getPendingBoostVerification(listing.id) : null;
      setPendingVerification(pending);
      const active = getActiveBoostInfo(listing);
      setSelectedPlanId(pending?.planId || (active.isActive && active.tier ? active.tier : 'quick'));

      refreshAvailability(listing);
    }
    return () => {
      if (stuckTimerRef.current) {
        clearTimeout(stuckTimerRef.current);
        stuckTimerRef.current = null;
      }
    };
  }, [isOpen, listing?.id]);

  if (!isOpen || !listing || typeof document === 'undefined') return null;

  const selectedPlan = BOOST_PLANS[selectedPlanId] || BOOST_PLANS.quick;
  const activeBoost = getActiveBoostInfo(listing);
  const projection = getProjectedBoostExpiry(listing, selectedPlan.id);
  const selectedPlanAvail = availability?.[selectedPlan.id] || null;
  const isSelectedUnavailable = Boolean(selectedPlanAvail && selectedPlanAvail.available === false);
  const isUnavailableListing = String(listing.status || 'available').toLowerCase() !== 'available';

  const listingSlugOrId = listing.slug || listing.id;
  const listingHref = listingSlugOrId ? `/product/${listingSlugOrId}` : '/';

  const thumbRaw =
    listing.specifications?.coverViewImages?.[0] ||
    listing.specifications?.coverViewImages?.['0'] ||
    listing.cover_image_url ||
    listing.coverImage ||
    listing.specifications?.coverImage ||
    (Array.isArray(listing.images) && (typeof listing.images[0] === 'string' ? listing.images[0] : listing.images[0]?.image_url)) ||
    listing.image ||
    '/images/placeholder.svg';

  const safePrice = Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0;

  const clearTimer = () => {
    if (stuckTimerRef.current) {
      clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
  };

  const handleRetryVerification = async () => {
    if (submittingRef.current || isProcessing || !pendingVerification) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg("You're offline. Reconnect and tap Retry verification.");
      return;
    }

    setErrorMsg('');
    setCancelNotice('');
    submittingRef.current = true;
    setPhase('verifying');
    setCanForceCancel(false);
    clearTimer();
    stuckTimerRef.current = setTimeout(() => setCanForceCancel(true), 15000);

    try {
      const payload = await verifyBoostPayment(pendingVerification, { retries: 1 });
      clearTimer();
      const plan = BOOST_PLANS[pendingVerification.planId] || selectedPlan;
      setPendingVerification(null);
      setActivatedResult({
        plan,
        boostedUntil: payload?.boostedUntil || null,
        paymentId: pendingVerification.razorpay_payment_id,
      });
      setPhase('success');
      onBoostSuccess?.(payload, plan);
    } catch (err) {
      clearTimer();
      if (err?.pendingVerification) {
        setPendingVerification(err.pendingVerification);
      }
      setPhase('idle');
      setErrorMsg(err?.message || 'Verification failed again. Tap Retry verification without paying twice.');
    } finally {
      submittingRef.current = false;
      setCanForceCancel(false);
    }
  };

  const handleCheckout = async () => {
    if (pendingVerification) {
      await handleRetryVerification();
      return;
    }
    if (submittingRef.current || isProcessing || isSelectedUnavailable || isUnavailableListing) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg("You're offline. Reconnect to start Razorpay checkout.");
      return;
    }

    setErrorMsg('');
    setCancelNotice('');
    submittingRef.current = true;
    setPhase('creating');
    setCanForceCancel(false);
    clearTimer();
    stuckTimerRef.current = setTimeout(() => setCanForceCancel(true), 20000);

    try {
      await startBoostCheckout({
        listing,
        planId: selectedPlan.id,
        user,
        onStageChange: (stage) => {
          if (stage === 'checkout') setPhase('checkout');
          else if (stage === 'verifying') setPhase('verifying');
        },
        onSuccess: (payload, proof) => {
          clearTimer();
          submittingRef.current = false;
          setCanForceCancel(false);
          setPendingVerification(null);
          const resolvedPlan = BOOST_PLANS[payload?.boostTier || selectedPlan.id] || selectedPlan;
          setActivatedResult({
            plan: resolvedPlan,
            boostedUntil: payload?.boostedUntil || null,
            paymentId: proof?.razorpay_payment_id || null,
          });
          setPhase('success');
          onBoostSuccess?.(payload, resolvedPlan);
        },
        onDismiss: () => {
          clearTimer();
          submittingRef.current = false;
          setPhase('idle');
          setCanForceCancel(false);
          setCancelNotice('Checkout cancelled — no payment was made.');
        },
        onError: (err) => {
          clearTimer();
          submittingRef.current = false;
          setPhase('idle');
          setCanForceCancel(false);
          if (err?.pendingVerification) {
            setPendingVerification(err.pendingVerification);
          }
          if (err?.status === 409) {
            refreshAvailability(listing);
          }
          setErrorMsg(err?.message || 'Could not complete Boost payment. Please try again.');
        },
      });
    } catch (err) {
      clearTimer();
      submittingRef.current = false;
      setPhase('idle');
      setCanForceCancel(false);
      setErrorMsg(err?.message || 'Could not start Razorpay Checkout. Please try again.');
    }
  };

  const handlePrimaryClose = () => {
    clearTimer();
    submittingRef.current = false;
    setPhase('idle');
    onClose?.();
  };

  const handleViewListingClick = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    handlePrimaryClose();
    onViewListing?.(listingHref);
  };

  const getPrimaryCtaLabel = () => {
    if (phase === 'creating') return 'Preparing...';
    if (phase === 'checkout') return 'Pay in Razorpay...';
    if (phase === 'verifying') return 'Verifying...';
    if (pendingVerification) return 'Retry verification';
    if (isUnavailableListing) return 'Listing unavailable';
    if (isSelectedUnavailable) return 'Spot unavailable';
    if (projection?.isSamePlanRenewal) {
      return `Extend ${selectedPlan.durationLabel} · ₹${selectedPlan.priceInr}`;
    }
    if (projection?.isPlanChange) {
      return `Switch & pay ₹${selectedPlan.priceInr}`;
    }
    return `Pay ₹${selectedPlan.priceInr} & boost`;
  };

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="boost-listing-modal-title"
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fadeIn"
      onClick={() => {
        if (!isProcessing || canForceCancel) handlePrimaryClose();
      }}
    >
      <div
        className="relative bg-[#0f110d] text-[#F7F7F5] border-t sm:border border-white/12 rounded-t-[22px] sm:rounded-[22px] w-full max-w-[540px] max-h-[94dvh] flex flex-col overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.85)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5 sm:px-5 sm:pt-4 sm:pb-3 border-b border-white/10">
          <div className="min-w-0">
            <h2
              id="boost-listing-modal-title"
              className="text-base sm:text-lg font-semibold tracking-tight text-[#F7F7F5] leading-tight"
            >
              {phase === 'success'
                ? 'Boost activated'
                : activeBoost.isActive
                  ? 'Manage listing boost'
                  : 'Boost your listing'}
            </h2>
            <p className="text-[11.5px] text-white/55 mt-0.5 truncate">
              {phase === 'success'
                ? 'Your listing visibility upgrade is live.'
                : activeBoost.isActive
                  ? `Active: ${activeBoost.plan.name} · expires ${formatDateTime(activeBoost.boostedUntilMs)} (${formatRemainingDuration(activeBoost.boostedUntilMs)})`
                  : 'Give more SRM buyers a chance to see your listing'}
            </p>
          </div>

          <button
            type="button"
            disabled={isProcessing && !canForceCancel}
            onClick={handlePrimaryClose}
            className="w-9 h-9 -mr-1 rounded-full flex items-center justify-center text-white/60 hover:text-[#F7F7F5] hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            aria-label="Close boost dialog"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Body */}
        {phase === 'success' && activatedResult ? (
          <div className="p-4 sm:p-5 space-y-4">
            <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-[#171914] border border-white/12">
              <span className="w-9 h-9 rounded-full bg-[#70D100]/15 border border-[#70D100]/45 text-[#70D100] flex items-center justify-center shrink-0">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-[#F7F7F5]">{activatedResult.plan.name} is active</p>
                <p className="text-xs text-white/60 truncate">{listing.title} · ₹{safePrice.toLocaleString('en-IN')}</p>
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-3 bg-[#141612] border border-white/10 rounded-xl p-3.5 text-xs">
              <div>
                <dt className="text-white/50">Plan</dt>
                <dd className="font-medium text-[#F7F7F5] mt-0.5">{activatedResult.plan.name}</dd>
              </div>
              <div>
                <dt className="text-white/50">Active until</dt>
                <dd className="font-medium text-[#F7F7F5] mt-0.5">
                  {activatedResult.boostedUntil
                    ? formatDateTime(activatedResult.boostedUntil)
                    : `${activatedResult.plan.durationLabel} from now`}
                </dd>
              </div>
              {activatedResult.paymentId && (
                <div className="col-span-2 pt-2 border-t border-white/10">
                  <dt className="text-white/50">Payment ID</dt>
                  <dd className="font-mono text-[11px] text-white/80 mt-0.5">{activatedResult.paymentId}</dd>
                </div>
              )}
            </dl>

            <div className="flex items-center justify-end gap-2.5 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))]">
              <button
                type="button"
                onClick={handlePrimaryClose}
                className="px-4 py-2 rounded-full text-xs font-medium text-white/80 hover:text-[#F7F7F5] bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer"
              >
                Done
              </button>
              <a
                href={listingHref}
                onClick={handleViewListingClick}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full text-xs font-semibold bg-[#70D100] hover:bg-[#7ce600] text-black transition-colors cursor-pointer"
              >
                <span>View listing</span>
                <span aria-hidden="true">→</span>
              </a>
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-3.5 space-y-2.5">
            {/* Compact Live Listing Preview */}
            <div
              className={`flex items-center gap-3 p-2.5 rounded-2xl bg-[#171914] border transition-colors ${
                selectedPlan.id === 'urgent'
                  ? 'border-amber-400/50'
                  : selectedPlan.id === 'spotlight'
                    ? 'border-[#70D100]/75'
                    : 'border-[#70D100]/45'
              }`}
            >
              <div className="relative w-12 h-12 rounded-xl overflow-hidden bg-[#12140f] border border-white/10 shrink-0">
                <img
                  src={getOptimizedImageUrl(thumbRaw)}
                  alt={listing.title || 'Listing preview'}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    e.currentTarget.onerror = null;
                    e.currentTarget.src = '/images/placeholder.svg';
                  }}
                />
                <span
                  className={`absolute top-1 left-1 px-1.5 py-0.5 rounded-full text-[8px] font-bold leading-tight ${
                    selectedPlan.id === 'urgent'
                      ? 'bg-amber-400 text-black'
                      : selectedPlan.id === 'spotlight'
                        ? 'bg-black/85 text-[#F7F7F5] border border-[#70D100]/75'
                        : 'bg-[#70D100] text-black'
                  }`}
                >
                  {selectedPlan.id === 'urgent' ? 'Urgent' : selectedPlan.id === 'spotlight' ? 'Spotlight' : 'Boosted'}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs sm:text-sm font-medium text-[#F7F7F5] truncate">{listing.title}</p>
                  <span className="text-xs sm:text-sm font-semibold text-[#F7F7F5] shrink-0 tabular-nums">
                    ₹{safePrice.toLocaleString('en-IN')}
                  </span>
                </div>
                <p className="text-[11px] text-white/55 truncate mt-0.5">
                  Buyer preview · {PLAN_PREVIEW_LINE[selectedPlan.id]}
                </p>
              </div>
            </div>

            {/* 3 Simple Plan Rows */}
            <div
              className="space-y-2"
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
                  if (cancelNotice) setCancelNotice('');
                }
              }}
            >
              {PLAN_ORDER.map((planKey) => {
                const plan = BOOST_PLANS[planKey];
                const selected = selectedPlanId === plan.id;
                const planAvail = availability?.[plan.id] || null;
                const rowUnavailable = isUnavailableListing || Boolean(planAvail && planAvail.available === false);
                const isCurrentActivePlan = activeBoost.isActive && activeBoost.tier === plan.id;
                const isRecommended = plan.id === 'quick';

                return (
                  <button
                    key={plan.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-disabled={rowUnavailable}
                    onClick={() => {
                      setSelectedPlanId(plan.id);
                      if (errorMsg) setErrorMsg('');
                      if (cancelNotice) setCancelNotice('');
                    }}
                    className={`w-full text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#70D100] ${
                      rowUnavailable
                        ? selected
                          ? 'bg-[#171914]/70 border-red-400/50 opacity-85'
                          : 'bg-[#141612] border-white/10 opacity-65 hover:opacity-85'
                        : selected
                          ? 'bg-[#70D100]/[0.08] border-[#70D100]'
                          : 'bg-[#171914] border-white/10 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                          selected ? 'border-[#70D100] bg-[#70D100]/15' : 'border-white/30'
                        }`}
                        aria-hidden="true"
                      >
                        {selected && <span className="w-2 h-2 rounded-full bg-[#70D100]" />}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium text-[#F7F7F5]">{plan.name}</span>
                          {plan.id === 'urgent' && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-400/15 text-amber-300 border border-amber-400/35">
                              Urgent badge
                            </span>
                          )}
                          {isRecommended && !rowUnavailable && (
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${
                                selected
                                  ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/45'
                                  : 'bg-white/[0.07] text-white/75 border-white/12'
                              }`}
                            >
                              Recommended
                            </span>
                          )}
                          {isCurrentActivePlan && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-white/80">
                              Current
                            </span>
                          )}
                          {rowUnavailable && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-red-500/15 text-red-300 border border-red-400/35">
                              Unavailable
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-white/60 leading-snug mt-0.5 truncate">
                          {plan.description}
                        </p>
                        {rowUnavailable && (
                          <p className="text-[11px] text-red-300 mt-0.5 leading-snug">
                            {isUnavailableListing
                              ? 'Only available listings can be boosted.'
                              : planAvail?.reason || `Currently full in ${listing.category || 'this category'}.`}
                            {!isUnavailableListing && planAvail?.nextAvailableAt && (
                              <span className="text-white/75">
                                {' '}Next opens {formatDateTime(planAvail.nextAvailableAt)}.
                              </span>
                            )}
                          </p>
                        )}
                      </div>

                      <div className="text-right shrink-0">
                        <p className={`text-sm sm:text-base font-semibold leading-none tabular-nums ${
                          selected && !rowUnavailable ? 'text-[#70D100]' : 'text-[#F7F7F5]'
                        }`}>
                          ₹{plan.priceInr}
                        </p>
                        <p className="text-[11px] text-white/50 mt-1">{plan.durationLabel}</p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Extension / Switch Notice */}
            {activeBoost.isActive && projection && !isSelectedUnavailable && !isUnavailableListing && (
              <p className="rounded-xl bg-[#141612] border border-white/10 px-3 py-2 text-[11px] text-white/75 leading-snug">
                {projection.isSamePlanRenewal
                  ? `Extends ${selectedPlan.name} by ${selectedPlan.durationLabel}. New expiry: ${formatDateTime(projection.projectedUntilMs)}.`
                  : `Switching replaces your ${activeBoost.plan.name} (${formatRemainingDuration(activeBoost.boostedUntilMs)}) with ${selectedPlan.name} for ${selectedPlan.durationLabel} starting now.`}
              </p>
            )}

            {/* Minimal Placement Details Disclosure */}
            <div>
              <button
                type="button"
                aria-expanded={showPlacementDetails}
                onClick={() => setShowPlacementDetails((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] text-white/55 hover:text-[#F7F7F5] transition-colors cursor-pointer"
              >
                <span>Placement details</span>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`transition-transform duration-150 ${showPlacementDetails ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {showPlacementDetails && (
                <div className="mt-1.5 rounded-xl bg-[#141612] border border-white/10 px-3 py-2 text-[11px] text-white/60 space-y-1 leading-relaxed">
                  <p>
                    Urgent Tag has no cap; Quick Boost caps at 4 and Spotlight caps at 3 active/reserved listings per category.
                  </p>
                  <p>
                    Spotlight ranks above Quick Boost and organic listings in Browse (top 4 lead before organic interleaving; peers rotate every 15 min) and enters the 6-spot Home showcase.
                  </p>
                </div>
              )}
            </div>

            {/* Alerts */}
            {pendingVerification && (
              <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/40 text-[11px] text-amber-200 flex items-center justify-between gap-2">
                <span className="truncate">
                  Payment <span className="font-mono">{pendingVerification.razorpay_payment_id}</span> pending — tap Retry.
                </span>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    clearPendingBoostVerification(listing.id);
                    setPendingVerification(null);
                    setErrorMsg('');
                  }}
                  className="text-amber-200/80 hover:text-white underline shrink-0 cursor-pointer"
                >
                  Discard
                </button>
              </div>
            )}

            {cancelNotice && !errorMsg && (
              <p role="status" className="px-3 py-2 rounded-xl bg-white/[0.05] border border-white/12 text-[11px] text-white/80">
                {cancelNotice}
              </p>
            )}

            {errorMsg && (
              <p role="alert" className="px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/40 text-[11px] text-red-200">
                {errorMsg}
              </p>
            )}
          </div>
        )}

        {/* Sticky Safe-Area Footer */}
        {phase !== 'success' && (
          <div className="shrink-0 border-t border-white/10 bg-[#0f110d] px-4 pt-2.5 pb-[max(0.85rem,env(safe-area-inset-bottom,0px))] sm:px-5 sm:py-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#F7F7F5] truncate">
                  {pendingVerification
                    ? `Retry ₹${(BOOST_PLANS[pendingVerification.planId] || selectedPlan).priceInr}`
                    : `${selectedPlan.name} · ₹${selectedPlan.priceInr} (${selectedPlan.durationLabel})`}
                </p>
                <p className="text-[10.5px] text-white/45 truncate">
                  Secured by Razorpay · Non-refundable once applied
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isProcessing && !canForceCancel}
                  onClick={handlePrimaryClose}
                  className="px-3.5 py-2 rounded-full text-xs font-medium text-white/75 hover:text-[#F7F7F5] bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer disabled:opacity-45"
                >
                  {canForceCancel ? 'Cancel wait' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={
                    isProcessing ||
                    (!pendingVerification && (isSelectedUnavailable || isUnavailableListing))
                  }
                  onClick={handleCheckout}
                  className="px-4 sm:px-5 py-2 rounded-full text-xs sm:text-sm font-semibold bg-[#70D100] hover:bg-[#7ce600] text-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-1.5 whitespace-nowrap"
                >
                  {isProcessing && (
                    <span className="w-3 h-3 rounded-full border-2 border-black/30 border-t-black animate-spin" aria-hidden="true" />
                  )}
                  <span>{getPrimaryCtaLabel()}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
