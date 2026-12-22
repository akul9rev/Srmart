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

const PLAN_ORDER = ['urgent', 'spotlight', 'spotlight_ext'];
const OPEN_BOOST_SESSION_KEY = 'srmart_open_boost_modal';

export function getPersistedOpenBoostListingId() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(OPEN_BOOST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.path === window.location.pathname && parsed?.listingId) {
      return String(parsed.listingId);
    }
  } catch {}
  return null;
}

const PLAN_ROW_META = {
  urgent: {
    label: 'Urgent',
    shortBenefit: 'Stand out to attract more buyers · Found under Urgent sort',
    benefit: 'Blue animated border & Urgent tag help your item stand out and convert faster. Easily seen under Urgent sorting.',
    activeBenefits: [
      'Blue animated border & Urgent tag on your listing card',
      'Appears under the Urgent sort filter in Browse',
      'Higher visibility to help your item sell faster',
    ],
  },
  spotlight: {
    label: 'Spotlight',
    shortBenefit: 'Sells most · Gold card & Home feature. If more than 6 Spotlights are active, Home rotates every 5 mins.',
    benefit: 'Most popular — golden card & title animation on Home and Browse. If more than 6 Spotlights are active, Home rotates every 5 mins.',
    activeBenefits: [
      'Featured in the Home page Spotlight showcase',
      'Gold card styling & animated title on Home and Browse',
      'Fair 5-minute Home rotation if 6+ Spotlights are active',
    ],
  },
  spotlight_ext: {
    label: 'Spotlight Extended',
    shortBenefit: 'All Spotlight features & golden styling for 5 full days',
    benefit: 'All Spotlight features (Home rotation, golden card & title animation) extended to 5 full days.',
    activeBenefits: [
      'Featured in the Home page Spotlight showcase for 5 full days',
      'Gold card styling & animated title on Home and Browse',
      'Fair 5-minute Home rotation if 6+ Spotlights are active',
    ],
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
 * Shared compact Boost checkout dialog (~860px desktop / compact mobile)
 * with plan rows on the left and a single live buyer-facing listing card on the right.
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

  const [selectedPlanId, setSelectedPlanId] = useState('spotlight');
  const [phase, setPhase] = useState('idle'); // idle | creating | checkout | verifying | success
  const [canForceCancel, setCanForceCancel] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [cancelNotice, setCancelNotice] = useState('');
  const [pendingVerification, setPendingVerification] = useState(null);
  const [availability, setAvailability] = useState(null);
  const [activatedResult, setActivatedResult] = useState(null);

  const isProcessing = phase === 'creating' || phase === 'checkout' || phase === 'verifying';

  useModalFocusTrap(isOpen, modalRef, () => {
    if (!isProcessing || canForceCancel) {
      handlePrimaryClose();
    }
  });

  const availRequestRef = useRef(0);
  const activeSessionRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      activeSessionRef.current += 1;
    };
  }, []);

  const refreshAvailability = async (targetListing) => {
    if (!targetListing?.id && !targetListing?.category) return;
    const reqSeq = ++availRequestRef.current;
    try {
      const data = await fetchBoostPlanAvailability(targetListing);
      if (!isMountedRef.current || reqSeq !== availRequestRef.current) return;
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
    activeSessionRef.current += 1;
    availRequestRef.current += 1;
    if (isOpen && listing) {
      setAvailability(null);
      setErrorMsg('');
      setCancelNotice('');
      setPhase('idle');
      setCanForceCancel(false);
      setActivatedResult(null);
      submittingRef.current = false;

      const pending = listing.id ? getPendingBoostVerification(listing.id) : null;
      setPendingVerification(pending);
      const active = getActiveBoostInfo(listing);
      const activePlanId = active.isActive && active.tier && BOOST_PLANS[active.tier] ? active.tier : null;
      setSelectedPlanId((pending?.planId && BOOST_PLANS[pending.planId]) ? pending.planId : (activePlanId || 'spotlight'));

      try {
        if (listing.id && typeof window !== 'undefined') {
          window.sessionStorage.setItem(
            OPEN_BOOST_SESSION_KEY,
            JSON.stringify({ path: window.location.pathname, listingId: String(listing.id) })
          );
        }
      } catch {}

      refreshAvailability(listing);
    }
    return () => {
      activeSessionRef.current += 1;
      if (stuckTimerRef.current) {
        clearTimeout(stuckTimerRef.current);
        stuckTimerRef.current = null;
      }
    };
  }, [isOpen, listing?.id]);

  const selectedPlan = BOOST_PLANS[selectedPlanId] || BOOST_PLANS.spotlight;

  if (!isOpen || !listing || typeof document === 'undefined') return null;

  const activeBoost = getActiveBoostInfo(listing);
  const projection = getProjectedBoostExpiry(listing, selectedPlan.id);
  const selectedPlanAvail = availability?.[selectedPlan.id] || null;
  const isSelectedUnavailable = Boolean(selectedPlanAvail && selectedPlanAvail.available === false);
  const isUnavailableListing = String(listing.status || 'available').toLowerCase() !== 'available' || Boolean(listing.isSold || listing.sold_at || listing.isDeleted);

  const listingSlugOrId = listing.slug || listing.id;
  const listingHref = listingSlugOrId ? `/product/${listingSlugOrId}` : '/';

  const safePrice = Number.isFinite(Number(listing.price)) ? Number(listing.price) : 0;
  const previewTitle = (typeof listing.title === 'string' ? listing.title.trim() : '') || 'Item';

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
    const sessionToken = ++activeSessionRef.current;
    setPhase('verifying');
    setCanForceCancel(false);
    clearTimer();
    stuckTimerRef.current = setTimeout(() => {
      if (isMountedRef.current && activeSessionRef.current === sessionToken) {
        setCanForceCancel(true);
      }
    }, 15000);

    try {
      const payload = await verifyBoostPayment(pendingVerification, { retries: 1 });
      if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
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
      if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
      clearTimer();
      if (err?.paymentRefunded || ['partial_refund', 'failed'].includes(err?.refundState)) setPendingVerification(null);
      if (err?.pendingVerification) {
        setPendingVerification(err.pendingVerification);
      }
      setPhase('idle');
      setErrorMsg(err?.message || 'Verification failed again. Tap Retry verification without paying twice.');
    } finally {
      if (isMountedRef.current && activeSessionRef.current === sessionToken) {
        submittingRef.current = false;
        setCanForceCancel(false);
      }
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

    const sessionToken = ++activeSessionRef.current;
    const checkoutListingId = listing?.id || null;
    const checkoutUserId = user?.id || null;
    try {
      await startBoostCheckout({
        listing,
        planId: selectedPlan.id,
        user,
        onStageChange: (stage) => {
          if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
          if (stage === 'checkout') setPhase('checkout');
          else if (stage === 'verifying') setPhase('verifying');
        },
        onSuccess: (payload, proof) => {
          const resolvedPlan = BOOST_PLANS[payload?.boostTier || selectedPlan.id] || selectedPlan;
          const enrichedPayload = {
            ...payload,
            listingId: payload?.listingId || checkoutListingId,
            checkoutUserId,
          };
          if (!isMountedRef.current || activeSessionRef.current !== sessionToken) {
            onBoostSuccess?.(enrichedPayload, resolvedPlan);
            return;
          }
          clearTimer();
          submittingRef.current = false;
          setCanForceCancel(false);
          setPendingVerification(null);
          setActivatedResult({
            plan: resolvedPlan,
            boostedUntil: payload?.boostedUntil || null,
            paymentId: proof?.razorpay_payment_id || null,
          });
          setPhase('success');
          onBoostSuccess?.(enrichedPayload, resolvedPlan);
        },
        onDismiss: () => {
          if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
          clearTimer();
          submittingRef.current = false;
          setPhase('idle');
          setCanForceCancel(false);
          setCancelNotice('Checkout cancelled — no payment was made.');
        },
        onError: (err) => {
          if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
          clearTimer();
          submittingRef.current = false;
          setPhase('idle');
          setCanForceCancel(false);
          if (err?.paymentRefunded || ['partial_refund', 'failed'].includes(err?.refundState)) setPendingVerification(null);
          if (err?.pendingVerification) {
            setPendingVerification(err.pendingVerification);
          }
          if (err?.status === 409) {
            try {
        if (listing.id && typeof window !== 'undefined') {
          window.sessionStorage.setItem(
            OPEN_BOOST_SESSION_KEY,
            JSON.stringify({ path: window.location.pathname, listingId: String(listing.id) })
          );
        }
      } catch {}

      refreshAvailability(listing);
          }
          setErrorMsg(err?.message || 'Could not complete Boost payment. Please try again.');
        },
      });
    } catch (err) {
      if (!isMountedRef.current || activeSessionRef.current !== sessionToken) return;
      clearTimer();
      submittingRef.current = false;
      setPhase('idle');
      setCanForceCancel(false);
      setErrorMsg(err?.message || 'Could not start Razorpay Checkout. Please try again.');
    }
  };

  const handlePrimaryClose = () => {
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(OPEN_BOOST_SESSION_KEY);
      }
    } catch {}
    activeSessionRef.current += 1;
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
    if (phase === 'creating') return 'Preparing checkout...';
    if (phase === 'checkout') return 'Complete in Razorpay...';
    if (phase === 'verifying') return 'Verifying payment...';
    if (pendingVerification) return 'Retry verification';
    if (isUnavailableListing) return 'Listing unavailable';
    if (isSelectedUnavailable) return 'Plan unavailable';
    if (projection?.isSamePlanRenewal) {
      return `Extend ${selectedPlan.durationLabel} · ₹${selectedPlan.priceInr}`;
    }
    return `Boost for ₹${selectedPlan.priceInr}`;
  };

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="boost-listing-modal-title"
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5 animate-fadeIn"
      onClick={() => {
        if (!isProcessing || canForceCancel) handlePrimaryClose();
      }}
    >
      <div
        className="relative bg-[#0f110d] text-[#F7F7F5] border border-white/12 rounded-[20px] sm:rounded-[22px] w-full max-w-[860px] max-h-[calc(100dvh-1rem)] sm:max-h-[92vh] overflow-y-auto overscroll-contain shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 sm:px-6 sm:py-4 border-b border-white/10">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2
                id="boost-listing-modal-title"
                className="text-base sm:text-xl font-semibold tracking-tight text-[#F7F7F5] leading-tight"
              >
                {phase === 'success'
                  ? 'Boost activated'
                  : activeBoost.isActive
                    ? 'Manage listing boost'
                    : 'Boost your listing'}
              </h2>
              {phase !== 'success' && activeBoost.isActive && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[#171914] border border-white/15 text-[#F7F7F5]/90">
                  <span className="sm:hidden">
                    {activeBoost.plan.name} · {formatRemainingDuration(activeBoost.boostedUntilMs) || formatDateTime(activeBoost.boostedUntilMs)}
                  </span>
                  <span className="hidden sm:inline">
                    {activeBoost.plan.name} expires {formatDateTime(activeBoost.boostedUntilMs)}
                    {Number.isFinite(activeBoost.boostedUntilMs) && (
                      <span className="text-white/50">
                        {' '}({formatRemainingDuration(activeBoost.boostedUntilMs)})
                      </span>
                    )}
                  </span>
                </span>
              )}
            </div>
            {phase === 'idle' && !activeBoost.isActive && (
              <p className="hidden sm:block text-xs text-white/55 mt-0.5">
                Give your listing extra visibility.
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={isProcessing && !canForceCancel}
            onClick={handlePrimaryClose}
            className="w-8 h-8 sm:w-9 sm:h-9 -mr-1 rounded-full flex items-center justify-center text-white/60 hover:text-[#F7F7F5] hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40 shrink-0"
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
          <div className="p-5 sm:p-7">
            <div className="max-w-md mx-auto bg-[#171914] border border-white/12 rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-3">
                <span className="w-9 h-9 rounded-full bg-[#70D100]/15 border border-[#70D100]/45 text-[#70D100] flex items-center justify-center shrink-0">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-[#F7F7F5]">
                    {activatedResult.plan.name} is active
                  </h3>
                  <p className="text-xs text-white/60 truncate">
                    {listing.title} · ₹{safePrice.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-3 bg-[#141612] border border-white/10 rounded-xl p-3.5 text-xs">
                <div>
                  <dt className="text-white/50">Plan</dt>
                  <dd className="font-medium text-[#F7F7F5] mt-0.5">{activatedResult.plan.name}</dd>
                </div>
                <div>
                  <dt className="text-white/50">Expires</dt>
                  <dd className="font-medium text-[#F7F7F5] mt-0.5">
                    {activatedResult.boostedUntil
                      ? formatDateTime(activatedResult.boostedUntil)
                      : `${activatedResult.plan.durationLabel} from now`}
                  </dd>
                </div>
              </dl>

              <div className="bg-[#141612] border border-white/10 rounded-xl p-3.5 space-y-2">
                <p className="text-[11px] font-medium uppercase tracking-wider text-white/50">
                  What&apos;s active now
                </p>
                <ul className="space-y-1.5 text-xs text-white/85">
                  {(PLAN_ROW_META[activatedResult.plan.id]?.activeBenefits || []).map((benefitText) => (
                    <li key={benefitText} className="flex items-start gap-2">
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="text-[#70D100] shrink-0 mt-0.5"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{benefitText}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex items-center justify-end gap-2.5">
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
          </div>
        ) : (
          <div className="p-3.5 sm:p-6">
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_310px] gap-3 sm:gap-6 items-start">
              {/* LEFT ON DESKTOP / BOTTOM ON MOBILE: 3 Plan Rows + Checkout */}
              <div className="order-2 md:order-1 flex flex-col justify-between gap-2.5 sm:gap-3.5 min-w-0">
                <div
                  className="space-y-1.5 sm:space-y-2.5"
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
                    const rowMeta = PLAN_ROW_META[planKey];
                    const isUrgentPlan = plan.id === 'urgent';
                    const selected = selectedPlanId === plan.id;
                    const planAvail = availability?.[plan.id] || null;
                    const rowUnavailable = isUnavailableListing || Boolean(planAvail && planAvail.available === false);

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
                        className={`w-full text-left rounded-xl px-3 py-2 sm:px-4 sm:py-3 border transition-all cursor-pointer focus:outline-none focus-visible:ring-2 ${
                          isUrgentPlan ? 'focus-visible:ring-[#60A5FA]' : 'focus-visible:ring-amber-400'
                        } ${
                          rowUnavailable
                            ? selected
                              ? 'bg-[#171914]/70 border-red-400/50 opacity-85'
                              : 'bg-[#141612] border-white/10 opacity-60 hover:opacity-85'
                            : selected
                              ? isUrgentPlan
                                ? 'bg-[#60A5FA]/[0.10] border-[#60A5FA]'
                                : 'bg-amber-400/[0.08] border-amber-400'
                              : 'bg-[#171914] border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div className="space-y-1">
                          {/* Top Row: Radio + Icon + Name on left, Price & Duration on right */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                                  selected
                                    ? isUrgentPlan
                                      ? 'border-[#60A5FA]'
                                      : 'border-amber-400'
                                    : 'border-white/30'
                                }`}
                                aria-hidden="true"
                              >
                                {selected && (
                                  <span
                                    className={`w-2 h-2 rounded-full ${
                                      isUrgentPlan ? 'bg-[#60A5FA]' : 'bg-amber-400'
                                    }`}
                                  />
                                )}
                              </span>
                              <span className="inline-flex items-center gap-1.5 text-[13px] sm:text-sm font-medium text-[#F7F7F5] min-w-0">
                                {isUrgentPlan ? (
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" className="text-[#60A5FA] shrink-0" aria-hidden="true">
                                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                                  </svg>
                                ) : (
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" className="text-amber-400 shrink-0" aria-hidden="true">
                                    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z" />
                                  </svg>
                                )}
                                <span className="truncate">{rowMeta.label}</span>
                              </span>
                              {rowUnavailable && (
                                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-red-500/15 text-red-300 border border-red-400/35 shrink-0">
                                  Unavailable
                                </span>
                              )}
                            </div>

                            <p className="text-xs sm:text-sm font-semibold leading-none tabular-nums text-[#F7F7F5] whitespace-nowrap shrink-0">
                              ₹{plan.priceInr} · <span className="font-normal text-white/60">{plan.durationLabel}</span>
                            </p>
                          </div>

                          {/* Full-Width Description (uses full width including space below price) */}
                          <p className="pl-6 text-[11px] sm:text-xs text-white/65 leading-snug">
                            <span className="sm:hidden">{rowMeta.shortBenefit}</span>
                            <span className="hidden sm:inline">{rowMeta.benefit}</span>
                          </p>

                          {rowUnavailable && (
                            <p className="pl-6 text-[11px] text-red-300 leading-snug">
                              {isUnavailableListing
                                ? 'Only available listings can be boosted.'
                                : planAvail?.reason || `All ${plan.slotCap} spots in ${listing.category || 'this category'} are filled.`}
                              {!isUnavailableListing && planAvail?.nextAvailableAt && (
                                <span className="text-white/75">
                                  {' '}Next opens {formatDateTime(planAvail.nextAvailableAt)}.
                                </span>
                              )}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Alerts / Active Renewal or Plan Change Summary */}
                {pendingVerification && (
                  <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-400/40 text-[11px] text-amber-200 flex items-center justify-between gap-2">
                    <span className="truncate">
                      Payment <span className="font-mono">{pendingVerification.razorpay_payment_id}</span> pending verification.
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
                  <p role="status" className="px-3 py-1.5 rounded-xl bg-white/[0.05] border border-white/12 text-[11px] text-white/80">
                    {cancelNotice}
                  </p>
                )}

                {errorMsg && (
                  <p role="alert" className="px-3 py-1.5 rounded-xl bg-red-500/15 border border-red-500/40 text-[11px] text-red-200">
                    {errorMsg}
                  </p>
                )}

                {activeBoost.isActive && projection && !isSelectedUnavailable && !isUnavailableListing && (
                  <p className="text-[10.5px] sm:text-[11px] text-white/75 leading-snug px-0.5">
                    {projection.isSamePlanRenewal
                      ? `New expiry: ${formatDateTime(projection.projectedUntilMs)}`
                      : `Replaces ${activeBoost.plan.name} (${formatRemainingDuration(activeBoost.boostedUntilMs)}) for ${selectedPlan.durationLabel} from now.`}
                  </p>
                )}

                {/* Checkout Action & Payment Terms */}
                <div className="space-y-1.5 pt-0.5 pb-[env(safe-area-inset-bottom,0px)]">
                  <button
                    type="button"
                    disabled={
                      isProcessing ||
                      (!pendingVerification && (isSelectedUnavailable || isUnavailableListing))
                    }
                    onClick={handleCheckout}
                    className="w-full py-2.5 sm:py-3 px-5 rounded-full text-sm font-semibold bg-[#70D100] hover:bg-[#7ce600] text-black transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {isProcessing && (
                      <span className="w-3.5 h-3.5 rounded-full border-2 border-black/30 border-t-black animate-spin" aria-hidden="true" />
                    )}
                    <span>{getPrimaryCtaLabel()}</span>
                  </button>

                  <p className="text-[10px] sm:text-[11px] text-white/50 text-center leading-tight">
                    <span className="sm:hidden">Razorpay · Instant · Non-refundable</span>
                    <span className="hidden sm:inline">One-time payment via Razorpay · Instant activation · Non-refundable</span>
                  </p>
                </div>
              </div>

              {/* RIGHT ON DESKTOP / TOP ON MOBILE: Animated Placement Preview */}
              <div className="order-1 md:order-2 flex flex-col w-full max-w-[272px] sm:max-w-[310px] md:max-w-none mx-auto">
                <p className="text-xs font-medium text-white/75 mb-1.5 sm:mb-2">
                  How buyers see your listing
                </p>

                {/* Fixed-Size Animated Placement Stage (compact phone proportions on mobile) */}
                <div className="rounded-2xl bg-[#141612] border border-white/10 p-2.5 sm:p-3.5 h-[168px] sm:h-[212px] overflow-hidden flex flex-col justify-center">
                  {selectedPlan.id === 'urgent' && (
                    <div
                      key="urgent"
                      className="space-y-1.5 [--card-h:54px] sm:[--card-h:72px] [--g:6px] sm:[--g:8px]"
                      aria-hidden="true"
                    >
                      <div className="h-3.5 sm:h-4 flex items-center justify-between text-[10px] sm:text-[11px] text-white/60 px-0.5">
                        <span>Browse Feed</span>
                        <span className="text-[#60A5FA] font-medium">Stand out in Browse.</span>
                      </div>
                      <div className="grid grid-cols-3 gap-[var(--g)]">
                        {Array.from({ length: 6 }).map((_, idx) => {
                          if (idx === 4) {
                            return (
                              <div
                                key={idx}
                                className="relative overflow-hidden rounded-lg sm:rounded-xl bg-[#171914] border-2 border-[#60A5FA]/55 p-1.5 sm:p-2 h-[var(--card-h)] flex flex-col justify-end shadow-[0_4px_18px_rgba(96,165,250,0.32)]"
                              >
                                <div
                                  className="pointer-events-none absolute left-1/2 top-1/2 w-[260%] aspect-square z-0 animate-urgent-orbit"
                                  style={{
                                    background:
                                      'conic-gradient(from 0deg, rgba(96,165,250,0.22) 0deg 185deg, #3B82F6 230deg, #60A5FA 290deg, #BFDBFE 334deg, #EFF6FF 350deg, #60A5FA 358deg, rgba(96,165,250,0.22) 360deg)',
                                  }}
                                />
                                <div className="pointer-events-none absolute inset-[2px] rounded-[6px] sm:rounded-[9px] bg-[#171914] z-[1]" />
                                <div className="absolute top-[5px] left-[5px] sm:top-[6px] sm:left-[6px] z-20 inline-flex items-center gap-[3px] sm:gap-1 px-1.5 py-[2.5px] sm:px-2 sm:py-[3px] rounded-full bg-gradient-to-r from-[#0b1930]/95 to-[#10264a]/95 border border-[#60A5FA]/80 shadow-[0_2px_8px_rgba(59,130,246,0.4)]">
                                  <svg width="7.5" height="7.5" viewBox="0 0 24 24" fill="currentColor" className="text-[#60A5FA] animate-pulse shrink-0 sm:w-[9px] sm:h-[9px]" aria-hidden="true">
                                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                                  </svg>
                                  <span className="text-[6.5px] sm:text-[8.5px] font-bold uppercase tracking-wider text-white leading-none">
                                    Urgent
                                  </span>
                                </div>
                                <span className="relative z-10 text-[9.5px] sm:text-[11px] font-medium text-white truncate">
                                  {previewTitle}
                                </span>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={idx}
                              className="rounded-lg sm:rounded-xl bg-white/[0.04] border border-white/8 p-1 sm:p-1.5 h-[var(--card-h)] flex flex-col justify-between opacity-55"
                            >
                              <div className="flex-1 rounded-[4px] bg-white/[0.05] mb-1" />
                              <span className="w-2/3 h-1 sm:h-1.5 rounded-full bg-white/15" />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {(selectedPlan.id === 'spotlight' || selectedPlan.id === 'spotlight_ext') && (
                    <div
                      key={selectedPlan.id}
                      className="relative h-full w-full overflow-hidden [--card-h:52px] sm:[--card-h:68px] [--g:6px] sm:[--g:8px] animate-spotlight-viewport"
                      aria-hidden="true"
                    >
                      {/* 2-screen phone-like track: LEFT screen = SRMART Homepage, RIGHT screen = Browse */}
                      <div className="w-[200%] h-full flex animate-spotlight-pages">
                        {/* LEFT SCREEN: Miniature SRMART Off-White Homepage + Rotating Golden 6-Card Spotlight */}
                        <div className="relative w-1/2 shrink-0 h-full rounded-xl bg-[#F3F4EE] shadow-[inset_0_1px_0_rgba(255,255,255,0.65),0_8px_24px_rgba(245,158,11,0.12)] p-1.5 flex flex-col overflow-hidden">
                          {/* Overhead GOLDEN stage spotlight cones shining across Homepage */}
                          <div className="pointer-events-none absolute -inset-x-2 -top-2 bottom-0 bg-[radial-gradient(ellipse_70%_95%_at_50%_-8%,rgba(251,191,36,0.48),rgba(245,158,11,0.14)_45%,transparent_72%),radial-gradient(ellipse_55%_80%_at_80%_-10%,rgba(253,230,138,0.34),transparent_68%)] animate-spotlight-stage-cone" />

                          {/* Homepage Header centered like SRMART Homepage */}
                          <div className="relative h-3.5 sm:h-4 mb-1 sm:mb-1.5 flex items-center justify-center gap-1.5 text-[9.5px] sm:text-[11px] px-0.5">
                            <span className="inline-flex items-center gap-1 font-bold text-black tracking-tight">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#3F7700]" />
                              Homepage
                            </span>
                            <span className="text-[8.5px] sm:text-[10px] font-semibold text-[#3F7700]">
                              · Explore Campus
                            </span>
                          </div>

                          {/* 6 Dark SRMART Product Cards on Off-White Homepage (Spot #2 <-> Spot #3 rotate smoothly) */}
                          <div className="relative grid grid-cols-3 gap-[var(--g)]">
                            {Array.from({ length: 6 }).map((_, idx) => (
                              <div
                                key={idx}
                                className={`rounded-lg sm:rounded-xl bg-[#141612] border border-black/15 border-t-amber-400/60 shadow-[0_4px_12px_rgba(0,0,0,0.18)] p-1 sm:p-1.5 h-[var(--card-h)] flex flex-col justify-between ${
                                  idx === 1 ? 'invisible' : ''
                                } ${idx === 2 ? 'animate-spotlight-rotate-peer' : ''}`}
                              >
                                <div className="flex-1 rounded-[4px] sm:rounded-md bg-white/[0.07] mb-1" />
                                <div className="flex items-center justify-between gap-1">
                                  <span className="w-2/3 h-1 sm:h-1.5 rounded-full bg-white/25" />
                                  <span className="w-1/4 h-1 sm:h-1.5 rounded-full bg-amber-300/75" />
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* RIGHT SCREEN: Browse Feed (Subtle Golden Browse styling) */}
                        <div className="w-1/2 shrink-0 h-full rounded-xl bg-[#141612] p-1.5 flex flex-col">
                          <div className="h-3.5 sm:h-4 mb-1 sm:mb-1.5 flex items-center justify-between text-[9.5px] sm:text-[11px] px-0.5 text-white/60">
                            <span>Browse Feed</span>
                            <span className="text-amber-300 font-medium">Golden Browse</span>
                          </div>

                          <div className="h-[110px] sm:h-[144px] overflow-hidden">
                            <div className="grid grid-cols-3 gap-[var(--g)] animate-spotlight-track">
                              {Array.from({ length: 36 }).map((_, idx) => {
                                const isDockSlot = idx === 1 || idx === 35;
                                return (
                                  <div
                                    key={idx}
                                    className={`rounded-lg sm:rounded-xl bg-white/[0.04] border border-white/8 p-1 sm:p-1.5 h-[var(--card-h)] flex flex-col justify-between opacity-55 ${
                                      isDockSlot ? 'invisible' : ''
                                    }`}
                                  >
                                    <div className="flex-1 rounded-[4px] bg-white/[0.05] mb-1" />
                                    <span className="w-2/3 h-1 sm:h-1.5 rounded-full bg-white/15" />
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Floating Item card: ultra-fast #99 -> Top-tier -> rotates into Homepage Showcase in radiant Gold */}
                      <div className="absolute top-[24px] sm:top-[28px] left-[calc(6px+(100%-12px+var(--g))/3)] w-[calc((100%-12px-var(--g)*2)/3)] h-[var(--card-h)] z-10 animate-spotlight-card">
                        <span className="pointer-events-none absolute left-1/2 top-full -ml-3 sm:-ml-4 w-6 sm:w-8 h-9 sm:h-12 bg-gradient-to-b from-amber-400/50 via-amber-400/15 to-transparent blur-[1px] animate-spotlight-trail" />
                        <span className="pointer-events-none absolute inset-0 rounded-lg sm:rounded-xl border-2 border-amber-400 shadow-[0_0_16px_rgba(251,191,36,0.55)] animate-spotlight-win-ring" />

                        {/* Layer 1: Standard Browse card */}
                        <div className="relative w-full h-full rounded-lg sm:rounded-xl bg-[#171914] border border-white/15 p-1.5 sm:p-2 flex flex-col justify-end">
                          <span className="text-[9.5px] sm:text-[11px] font-medium text-white/75 truncate">
                            {previewTitle}
                          </span>
                        </div>

                        {/* Layer 2: Golden Spotlight card in Browse (matches real card orbiting border, diagonal sheen & gold title) */}
                        <div className="absolute inset-0 overflow-hidden rounded-lg sm:rounded-xl bg-[#1a160d] border-2 border-amber-400/65 shadow-[0_6px_18px_rgba(245,158,11,0.34)] p-1.5 sm:p-2 flex flex-col justify-between animate-spotlight-browse-layer">
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute left-1/2 top-1/2 w-[260%] aspect-square z-0 animate-spotlight-orbit"
                            style={{
                              background:
                                'conic-gradient(from 0deg, rgba(245,158,11,0.22) 0deg 185deg, #D97706 230deg, #FBBF24 290deg, #FDE68A 334deg, #FFFBEB 350deg, #F59E0B 358deg, rgba(245,158,11,0.22) 360deg)',
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-[2px] rounded-[6px] sm:rounded-[9px] bg-[#1a160d] z-[1]"
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-[2px] overflow-hidden rounded-[6px] sm:rounded-[9px] z-[15] mix-blend-screen"
                          >
                            <div
                              className="absolute -inset-[65%] w-[85%] h-[250%] animate-spotlight-card-sweep"
                              style={{
                                background:
                                  'linear-gradient(90deg, transparent 0%, rgba(251,191,36,0.03) 30%, rgba(255,251,235,0.13) 50%, rgba(251,191,36,0.03) 70%, transparent 100%)',
                              }}
                            />
                          </div>
                          <span className="relative z-20 overflow-hidden inline-block w-fit px-1 sm:px-1.5 py-0.5 rounded-full bg-gradient-to-r from-amber-300 via-amber-400 to-amber-500 text-black text-[7px] sm:text-[8.5px] font-bold uppercase tracking-wider leading-none shadow-sm">
                            <span className="pointer-events-none absolute inset-y-0 w-5 bg-gradient-to-r from-transparent via-white/60 to-transparent animate-spotlight-beam" />
                            Spotlight
                          </span>
                          <span className="relative z-10 text-[9.5px] sm:text-[11px] font-semibold truncate animate-spotlight-title">
                            {previewTitle}
                          </span>
                        </div>

                        {/* Layer 3: Radiant Golden Spotlight Card rotating in Home slot (matches real card animation) */}
                        <div className="absolute inset-0 overflow-hidden rounded-lg sm:rounded-xl bg-[#1a160d] border-2 border-amber-400/75 shadow-[0_6px_20px_rgba(245,158,11,0.42)] p-1.5 sm:p-2 flex flex-col justify-between animate-spotlight-hero-layer">
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute left-1/2 top-1/2 w-[260%] aspect-square z-0 animate-spotlight-orbit"
                            style={{
                              background:
                                'conic-gradient(from 0deg, rgba(245,158,11,0.22) 0deg 185deg, #D97706 230deg, #FBBF24 290deg, #FDE68A 334deg, #FFFBEB 350deg, #F59E0B 358deg, rgba(245,158,11,0.22) 360deg)',
                            }}
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-[2px] rounded-[6px] sm:rounded-[9px] bg-[#1a160d] z-[1]"
                          />
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-[2px] overflow-hidden rounded-[6px] sm:rounded-[9px] z-[15] mix-blend-screen"
                          >
                            <div
                              className="absolute -inset-[65%] w-[85%] h-[250%] animate-spotlight-card-sweep"
                              style={{
                                background:
                                  'linear-gradient(90deg, transparent 0%, rgba(251,191,36,0.03) 30%, rgba(255,251,235,0.13) 50%, rgba(251,191,36,0.03) 70%, transparent 100%)',
                              }}
                            />
                          </div>
                          <span className="relative z-20 overflow-hidden inline-block w-fit px-1 sm:px-1.5 py-0.5 rounded-full bg-gradient-to-r from-amber-300 via-amber-400 to-amber-500 text-black text-[7px] sm:text-[8.5px] font-extrabold uppercase tracking-wider leading-none shadow-sm">
                            <span className="pointer-events-none absolute inset-y-0 w-5 bg-gradient-to-r from-transparent via-white/60 to-transparent animate-spotlight-beam" />
                            Spotlight
                          </span>
                          <span className="relative z-10 text-[9.5px] sm:text-[11px] font-semibold truncate animate-spotlight-title">
                            {previewTitle}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
