import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import ProductCard from './ProductCard';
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

const PLACEMENT_PREVIEW_COPY = {
  urgent: {
    frameTitle: 'Browse feed · Standard order',
    badgeText: 'Amber badge',
    note: 'Appears in normal Browse and search order with an amber Urgent badge on your card.',
  },
  quick: {
    frameTitle: 'Browse · Priority placement',
    badgeText: 'Home showcase eligible',
    note: 'Ranks above standard and Urgent listings in Browse and enters the 6-spot Home showcase pool.',
  },
  spotlight: {
    frameTitle: 'Home showcase & top Browse',
    badgeText: 'Top tier',
    note: 'Ranks in the top Browse tier above Quick Boost and receives featured placement on Home.',
  },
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
 * End-to-end SRMART Boost Listing dialog:
 * - Desktop (~1,000 px): two-column layout with real Buyer preview on the left & compact plan rows on the right
 * - Mobile (375 px / 390 px): full-height bottom sheet with compact preview, scrollable plans, and sticky safe-area footer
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
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [activatedResult, setActivatedResult] = useState(null);

  const isProcessing = phase === 'creating' || phase === 'checkout' || phase === 'verifying';

  useModalFocusTrap(isOpen, modalRef, () => {
    if (!isProcessing || canForceCancel) {
      submittingRef.current = false;
      setPhase('idle');
      onClose?.();
    }
  });

  // Load latest slot availability for the listing category whenever opened
  const refreshAvailability = async (targetListing) => {
    if (!targetListing?.id && !targetListing?.category) return;
    setAvailabilityLoading(true);
    try {
      const data = await fetchBoostPlanAvailability(targetListing);
      if (data?.plans) {
        setAvailability(data.plans);
      }
    } catch {
      // Leave availability null so transient availability fetch failures do not block checkout
    } finally {
      setAvailabilityLoading(false);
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

  // Compute live preview listing object mirroring what buyers see on Browse & Home
  const selectedPlan = BOOST_PLANS[selectedPlanId] || BOOST_PLANS.quick;
  const previewListing = useMemo(() => {
    if (!listing) return null;
    const futureIso = new Date(Date.now() + (selectedPlan.durationHours || 24) * 3600 * 1000).toISOString();
    return {
      ...listing,
      status: 'available',
      isSold: false,
      sold_at: null,
      isDeleted: false,
      boost_tier: selectedPlan.id,
      boosted_until: futureIso,
    };
  }, [listing, selectedPlan.id, selectedPlan.durationHours]);

  if (!isOpen || !listing || typeof document === 'undefined') return null;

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
  const frameCopy = PLACEMENT_PREVIEW_COPY[selectedPlan.id] || PLACEMENT_PREVIEW_COPY.quick;

  const clearTimer = () => {
    if (stuckTimerRef.current) {
      clearTimeout(stuckTimerRef.current);
      stuckTimerRef.current = null;
    }
  };

  const handleRetryVerification = async () => {
    if (submittingRef.current || isProcessing || !pendingVerification) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg("You're offline. Connect to Wi-Fi or mobile data and tap Retry verification.");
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
      setErrorMsg(err?.message || 'Verification failed again. Your payment ID is saved safely — please retry shortly.');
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
      setErrorMsg("You're offline. Reconnect to Wi-Fi or mobile data to start Razorpay checkout.");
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

  // Primary CTA label (matches prompt specs for first purchase, renewal, plan switch, retry, and loading)
  const getPrimaryCtaLabel = () => {
    if (phase === 'creating') return 'Preparing checkout...';
    if (phase === 'checkout') return 'Complete payment in Razorpay...';
    if (phase === 'verifying') return 'Verifying payment...';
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
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-md flex items-end md:items-center justify-center p-0 md:p-6 animate-fadeIn"
      onClick={() => {
        if (!isProcessing || canForceCancel) handlePrimaryClose();
      }}
    >
      <div
        className="relative bg-[#0f110d] text-[#F7F7F5] border-t md:border border-white/12 rounded-t-[24px] md:rounded-[22px] w-full max-w-[1000px] max-h-[94dvh] md:max-h-[90vh] flex flex-col overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="shrink-0 flex items-start justify-between gap-4 px-4 py-3.5 sm:px-6 sm:py-4 border-b border-white/10 bg-[#0f110d]">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2
                id="boost-listing-modal-title"
                className="text-lg sm:text-xl font-semibold tracking-tight text-[#F7F7F5]"
              >
                {phase === 'success'
                  ? 'Boost activated'
                  : activeBoost.isActive
                    ? 'Manage listing boost'
                    : 'Boost your listing'}
              </h2>
              {phase !== 'success' && activeBoost.isActive && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#171914] border border-white/15 text-[#F7F7F5]">
                  <span className="w-1.5 h-1.5 rounded-full bg-white/70" aria-hidden="true" />
                  <span>
                    Active: {activeBoost.plan.name} · expires {formatDateTime(activeBoost.boostedUntilMs)}
                  </span>
                  <span className="text-white/50">
                    ({formatRemainingDuration(activeBoost.boostedUntilMs)})
                  </span>
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-white/60">
              {phase === 'success'
                ? 'Your listing visibility upgrade is live for campus buyers.'
                : activeBoost.isActive
                  ? 'Extend your current plan or switch to another placement tier.'
                  : 'Give more SRM buyers a chance to see your listing'}
            </p>
          </div>

          <button
            type="button"
            disabled={isProcessing && !canForceCancel}
            onClick={handlePrimaryClose}
            className="w-10 h-10 -mr-1.5 -mt-1 rounded-full flex items-center justify-center text-white/65 hover:text-[#F7F7F5] hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
            aria-label="Close boost dialog"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Scrollable Body */}
        {phase === 'success' && activatedResult ? (
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 sm:p-8">
            <div className="max-w-lg mx-auto bg-[#171914] border border-white/12 rounded-[20px] p-5 sm:p-6 space-y-5">
              <div className="flex items-start gap-3.5">
                <span className="w-10 h-10 rounded-full bg-[#70D100]/15 border border-[#70D100]/45 text-[#70D100] flex items-center justify-center shrink-0">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-semibold text-[#F7F7F5]">
                    {activatedResult.plan.name} is now active
                  </h3>
                  <p className="text-xs sm:text-sm text-white/65 mt-0.5 truncate">
                    {listing.title} · ₹{safePrice.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#141612] border border-white/10 rounded-xl p-4 text-xs sm:text-sm">
                <div>
                  <dt className="text-white/50 text-xs">Activated plan</dt>
                  <dd className="font-medium text-[#F7F7F5] mt-0.5">{activatedResult.plan.name}</dd>
                </div>
                <div>
                  <dt className="text-white/50 text-xs">Active until</dt>
                  <dd className="font-medium text-[#F7F7F5] mt-0.5">
                    {activatedResult.boostedUntil
                      ? formatDateTime(activatedResult.boostedUntil)
                      : `${activatedResult.plan.durationLabel} from confirmation`}
                  </dd>
                </div>
                {activatedResult.paymentId && (
                  <div className="sm:col-span-2 pt-2 border-t border-white/10">
                    <dt className="text-white/50 text-xs">Payment reference</dt>
                    <dd className="font-mono text-xs text-white/80 mt-0.5">{activatedResult.paymentId}</dd>
                  </div>
                )}
              </dl>

              <p className="text-xs text-white/60 leading-relaxed">
                Your listing now uses {activatedResult.plan.name} rules across SRMART feeds. Refresh or open the listing page anytime to view it as buyers do.
              </p>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={handlePrimaryClose}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-full text-sm font-medium text-white/80 hover:text-[#F7F7F5] bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer"
                >
                  Done
                </button>
                <a
                  href={listingHref}
                  onClick={handleViewListingClick}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-6 py-2.5 rounded-full text-sm font-semibold bg-[#70D100] hover:bg-[#7ce600] text-black transition-colors cursor-pointer"
                >
                  <span>View listing</span>
                  <span aria-hidden="true">→</span>
                </a>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,380px)_minmax(0,1fr)] gap-4 md:gap-6 items-start">
              {/* LEFT COLUMN (Desktop) / TOP COMPACT PREVIEW (Mobile): Buyer Preview */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-[#F7F7F5]">
                    Buyer preview
                  </span>
                  <span className="text-[11px] text-white/50">
                    Illustrative · {selectedPlan.name}
                  </span>
                </div>

                {/* Mobile Compact Preview Frame (< md) */}
                <div className="md:hidden rounded-[18px] bg-[#141612] border border-white/10 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-white/65">
                    <span className="font-medium truncate">{frameCopy.frameTitle}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                      selectedPlan.id === 'urgent'
                        ? 'bg-amber-400/15 text-amber-300 border border-amber-400/35'
                        : 'bg-white/10 text-white/80 border border-white/10'
                    }`}>
                      {frameCopy.badgeText}
                    </span>
                  </div>

                  <div className={`flex items-center gap-3 p-2.5 rounded-2xl bg-[#171914] border ${
                    selectedPlan.id === 'urgent'
                      ? 'border-amber-400/50'
                      : selectedPlan.id === 'spotlight'
                        ? 'border-[#70D100]/80'
                        : 'border-[#70D100]/50'
                  }`}>
                    <div className="relative w-16 h-16 rounded-xl overflow-hidden bg-[#12140f] border border-white/10 shrink-0">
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
                        className={`absolute top-1 left-1 px-1.5 py-0.5 rounded-full text-[8px] font-bold uppercase tracking-wider ${
                          selectedPlan.id === 'urgent'
                            ? 'bg-amber-400 text-black'
                            : selectedPlan.id === 'spotlight'
                              ? 'bg-black/85 text-white border border-[#70D100]/75'
                              : 'bg-[#70D100] text-black'
                        }`}
                      >
                        {selectedPlan.id === 'urgent' ? 'Urgent' : selectedPlan.id === 'spotlight' ? 'Spotlight' : 'Boosted'}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-[10px] uppercase tracking-wider text-white/55 truncate">
                        {listing.category || 'Campus'} {listing.condition ? `· ${listing.condition}` : ''}
                      </p>
                      <p className="text-sm font-medium text-[#F7F7F5] truncate">{listing.title}</p>
                      <p className="font-unica text-lg text-[#F7F7F5] leading-tight">
                        ₹{safePrice.toLocaleString('en-IN')}
                        {listing.category === 'Flat Deals' && (
                          <span className="font-supreme text-[11px] text-white/60"> / mo</span>
                        )}
                      </p>
                    </div>
                  </div>

                  <p className="text-[11px] text-white/55 leading-relaxed">
                    {frameCopy.note}
                  </p>
                </div>

                {/* Desktop Actual Card + Recognizable Browse / Home Frame (md+) */}
                <div className="hidden md:block rounded-[18px] bg-[#141612] border border-white/10 p-3 space-y-2.5">
                  {/* Recognizable Frame Chrome */}
                  <div className="flex items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-white/30 shrink-0" aria-hidden="true" />
                      <span className="text-xs font-medium text-white/85 truncate">
                        {frameCopy.frameTitle}
                      </span>
                    </div>
                    <span
                      className={`text-[10.5px] px-2 py-0.5 rounded-full font-medium shrink-0 border ${
                        selectedPlan.id === 'urgent'
                          ? 'bg-amber-400/15 text-amber-300 border-amber-400/35'
                          : 'bg-white/[0.06] text-white/80 border-white/12'
                      }`}
                    >
                      {frameCopy.badgeText}
                    </span>
                  </div>

                  {/* Off-White SRMART Feed Stage Matching Live Browse & Home */}
                  <div className="rounded-[14px] bg-[#F7F7F5] border border-black/10 p-3 space-y-2">
                    {selectedPlan.id === 'spotlight' && (
                      <div className="flex items-center justify-between text-[10.5px] font-medium text-black/65 px-1">
                        <span>Explore Campus Listings</span>
                        <span className="text-[#3F7700]">Featured tier</span>
                      </div>
                    )}

                    {selectedPlan.id === 'urgent' && (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-black/[0.06] text-[10.5px] text-black/55">
                        <span>Browse · {listing.category || 'Campus'}</span>
                        <span>Organic order</span>
                      </div>
                    )}

                    {/* Reused Live ProductCard Component */}
                    <div className="max-w-[260px] mx-auto">
                      <ProductCard
                        product={previewListing}
                        ownerProfile={user}
                        previewOnly
                      />
                    </div>

                    {selectedPlan.id !== 'urgent' && (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-black/[0.06] text-[10.5px] text-black/55">
                        <span>
                          {selectedPlan.id === 'spotlight'
                            ? 'Quick Boost & standard items follow below'
                            : 'Standard & Urgent listings follow below'}
                        </span>
                        <span className="shrink-0">Lower rank</span>
                      </div>
                    )}
                  </div>

                  <p className="text-xs text-white/60 leading-relaxed px-0.5">
                    {frameCopy.note}
                  </p>
                </div>
              </div>

              {/* RIGHT COLUMN: Selectable Plan Rows, Availability, Rules Disclosure, and Alerts */}
              <div className="space-y-3.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-[#F7F7F5]">
                    Choose a boost plan
                  </span>
                  {availabilityLoading && (
                    <span className="text-[11px] text-white/45">Checking category spots...</span>
                  )}
                </div>

                {/* Plan Rows Radio Group */}
                <div
                  className="space-y-2.5"
                  role="radiogroup"
                  aria-label="Boost plans"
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
                        className={`w-full text-left rounded-2xl p-3.5 sm:p-4 border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#70D100] ${
                          rowUnavailable
                            ? selected
                              ? 'bg-[#171914]/70 border-red-400/50 opacity-85'
                              : 'bg-[#141612] border-white/10 opacity-65 hover:opacity-85'
                            : selected
                              ? 'bg-[#70D100]/[0.08] border-[#70D100]'
                              : 'bg-[#171914] border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          {/* Radio Indicator */}
                          <span
                            className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                              selected
                                ? 'border-[#70D100] bg-[#70D100]/15'
                                : 'border-white/30 bg-transparent'
                            }`}
                            aria-hidden="true"
                          >
                            {selected && <span className="w-2 h-2 rounded-full bg-[#70D100]" />}
                          </span>

                          {/* Plan Details */}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm sm:text-base font-medium text-[#F7F7F5]">
                                {plan.name}
                              </span>

                              {plan.id === 'urgent' && (
                                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-amber-400/15 text-amber-300 border border-amber-400/35">
                                  Urgent badge
                                </span>
                              )}

                              {isRecommended && !rowUnavailable && (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                                    selected
                                      ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/45'
                                      : 'bg-white/[0.07] text-white/80 border-white/12'
                                  }`}
                                >
                                  Recommended
                                </span>
                              )}

                              {isCurrentActivePlan && (
                                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-white/10 text-white/85 border border-white/15">
                                  Current plan
                                </span>
                              )}

                              {rowUnavailable && (
                                <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-red-500/15 text-red-300 border border-red-400/35">
                                  Unavailable
                                </span>
                              )}
                            </div>

                            <p className="text-xs sm:text-sm text-white/65 leading-snug">
                              {plan.description}
                            </p>

                            {rowUnavailable && (
                              <p className="text-xs text-red-300/95 pt-0.5 leading-snug">
                                {isUnavailableListing
                                  ? 'Only active, available listings can be boosted.'
                                  : planAvail?.reason || `Currently full in ${listing.category || 'this category'}.`}
                                {!isUnavailableListing && planAvail?.nextAvailableAt && (
                                  <span className="text-white/75">
                                    {' '}Next spot opens {formatDateTime(planAvail.nextAvailableAt)}.
                                  </span>
                                )}
                              </p>
                            )}
                          </div>

                          {/* Price + Duration */}
                          <div className="text-right shrink-0 pl-2">
                            <p className={`text-base sm:text-lg font-semibold leading-none tabular-nums ${
                              selected && !rowUnavailable ? 'text-[#70D100]' : 'text-[#F7F7F5]'
                            }`}>
                              ₹{plan.priceInr}
                            </p>
                            <p className="text-xs text-white/55 mt-1">
                              {plan.durationLabel}
                            </p>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Active Boost Renewal / Plan Change Explanation (Verified Against Backend SQL) */}
                {activeBoost.isActive && projection && !isSelectedUnavailable && !isUnavailableListing && (
                  <div className="rounded-xl bg-[#141612] border border-white/12 px-3.5 py-2.5 text-xs text-white/75 leading-relaxed">
                    {projection.isSamePlanRenewal ? (
                      <>
                        <span className="font-medium text-[#F7F7F5]">
                          Extending {selectedPlan.name}:
                        </span>{' '}
                        adds {selectedPlan.durationLabel} to your current expiry. New expiry:{' '}
                        <span className="font-medium text-[#F7F7F5]">
                          {formatDateTime(projection.projectedUntilMs)}
                        </span>
                        {projection.isCappedExtension && ' (extension base capped at 23 days ahead)'}.
                      </>
                    ) : (
                      <>
                        <span className="font-medium text-[#F7F7F5]">
                          Changing from {activeBoost.plan.name} to {selectedPlan.name}:
                        </span>{' '}
                        activates {selectedPlan.name} for {selectedPlan.durationLabel} immediately and replaces the remaining{' '}
                        {formatRemainingDuration(activeBoost.boostedUntilMs)} on your {activeBoost.plan.name} (unused time does not roll over).
                      </>
                    )}
                  </div>
                )}

                {/* Placement Details Disclosure */}
                <div className="rounded-xl bg-[#141612] border border-white/10 overflow-hidden">
                  <button
                    type="button"
                    aria-expanded={showPlacementDetails}
                    onClick={() => setShowPlacementDetails((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-white/80 hover:text-[#F7F7F5] hover:bg-white/[0.03] transition-colors cursor-pointer"
                  >
                    <span>Placement details</span>
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={`text-white/55 transition-transform duration-150 ${showPlacementDetails ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>

                  {showPlacementDetails && (
                    <div className="px-3.5 pb-3 pt-1 text-xs text-white/60 space-y-2 border-t border-white/8 leading-relaxed">
                      <p>
                        <span className="text-white/85 font-medium">Category limits:</span> Urgent Tag has no slot cap. Quick Boost is limited to 4 active or reserved listings per category; Spotlight is limited to 3 per category{listing.category ? ` (checking ${listing.category})` : ''}.
                      </p>
                      <p>
                        <span className="text-white/85 font-medium">Browse &amp; search ranking:</span> Spotlight ranks above Quick Boost, and both rank above standard and Urgent Tag listings in Browse. Up to 4 boosted listings appear at the top of Browse before organic listings interleave every 3 items; during active searches, paid tiers add a relevance bonus. Peers sharing the same tier rotate every 15 minutes.
                      </p>
                      <p>
                        <span className="text-white/85 font-medium">Home showcase:</span> Home displays the top 6 Recommended listings matching the active view, so Quick Boost and Spotlight gain strong eligibility when competing in their category.
                      </p>
                      <p>
                        <span className="text-white/85 font-medium">Renewals &amp; plan changes:</span> Renewing the same plan extends from your current expiry (up to 23 days ahead plus plan duration). Switching plans takes effect immediately for the new plan’s duration and replaces remaining time on the prior boost.
                      </p>
                    </div>
                  )}
                </div>

                {/* Pending Verification / Cancellation / Error Alerts */}
                {pendingVerification && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs text-amber-200 leading-relaxed space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-amber-300">
                        Payment received — verification pending
                      </p>
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={() => {
                          clearPendingBoostVerification(listing.id);
                          setPendingVerification(null);
                          setErrorMsg('');
                        }}
                        className="text-[11px] text-amber-200/80 hover:text-white underline cursor-pointer disabled:opacity-50"
                      >
                        Discard pending proof
                      </button>
                    </div>
                    <p className="text-[11px] text-amber-100/80">
                      Payment ID: <span className="font-mono">{pendingVerification.razorpay_payment_id}</span>. Tap Retry verification below to activate without paying twice.
                    </p>
                  </div>
                )}

                {cancelNotice && !errorMsg && (
                  <div role="status" className="p-3 rounded-xl bg-white/[0.05] border border-white/15 text-xs text-white/80 leading-relaxed">
                    {cancelNotice}
                  </div>
                )}

                {errorMsg && (
                  <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-xs text-red-200 leading-relaxed">
                    {errorMsg}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Sticky Safe-Area Checkout Footer */}
        {phase !== 'success' && (
          <div className="shrink-0 border-t border-white/10 bg-[#0f110d] px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs sm:text-sm font-medium text-[#F7F7F5]">
                  {pendingVerification
                    ? `Pending verification · Payment ₹${(BOOST_PLANS[pendingVerification.planId] || selectedPlan).priceInr}`
                    : `${selectedPlan.name} · ₹${selectedPlan.priceInr} one-time (${selectedPlan.durationLabel})`}
                </p>
                <p className="text-[11px] text-white/55 leading-snug">
                  Processed securely in INR via Razorpay (UPI, Cards, NetBanking). Instant activation, non-refundable once applied.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={isProcessing && !canForceCancel}
                  onClick={handlePrimaryClose}
                  className="px-4 py-2.5 rounded-full text-xs sm:text-sm font-medium text-white/80 hover:text-[#F7F7F5] bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer disabled:opacity-45"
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
                  className="flex-1 sm:flex-initial px-5 sm:px-6 py-2.5 rounded-full text-xs sm:text-sm font-semibold bg-[#70D100] hover:bg-[#7ce600] text-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  {isProcessing && (
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-black/30 border-t-black animate-spin" aria-hidden="true" />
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
