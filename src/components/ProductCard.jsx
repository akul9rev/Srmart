import React, { useRef, useEffect, useLayoutEffect, memo } from 'react';
import { sanitizeAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl, getResponsiveListingSources } from '../utils/cdnUtils';
import { listingService } from '../services/listingService';
import { preloadRoute } from '../App';
import { getCachedProfile } from '../context/MarketplaceContext';
import { getActiveBoostInfo } from '../services/paymentService';

// All Spotlight effects use the same document timeline origin, not a card's
// mount time. Rejoining that clock after an offscreen pause prevents drift.
const spotlightAnimationNames = new Set(['urgentBorderOrbit', 'spotlightCardDiagonalSweep', 'spotlightBeamSweep']);
function syncSpotlightAnimations(card) {
  if (!card || card.dataset.spotlight !== 'true' || card.classList.contains('boost-animation-paused')) return;
  const effects = card.querySelectorAll('.animate-spotlight-orbit, .animate-spotlight-card-sweep, .animate-spotlight-beam');
  for (const effect of effects) {
    if (typeof effect.getAnimations !== 'function') continue;
    for (const animation of effect.getAnimations()) {
      if (spotlightAnimationNames.has(animation.animationName)) {
        animation.startTime = 0;
      }
    }
  }
}

let boostObserver;
function observeBoostCard(node) {
  if (!node || typeof IntersectionObserver === 'undefined') return () => {};
  boostObserver ||= new IntersectionObserver(entries => {
    entries.forEach(entry => {
      const card = entry.target;
      card.classList.toggle('boost-animation-paused', !entry.isIntersecting);
      if (entry.isIntersecting) syncSpotlightAnimations(card);
    });
  });
  boostObserver.observe(node);
  return () => {
    boostObserver.unobserve(node);
    node.classList.remove('boost-animation-paused');
  };
}

function ProductCardComponent({
  product,
  onNavigate,
  isSaved: propIsSaved = false,
  isOwner: propIsOwner = false,
  ownerProfile = null,
  onToggleSave,
  onOpenProfile,
  priority = false,
  previewOnly = false,
  surface = 'listing',
}) {
  const onToggleSaveRef = useRef(onToggleSave);
  onToggleSaveRef.current = onToggleSave;

  const onOpenProfileRef = useRef(onOpenProfile);
  onOpenProfileRef.current = onOpenProfile;

  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;

  const rafRef = useRef(null);
  const cardRef = useRef(null);
  const prefetchTimerRef = useRef(null);
  const mountedAtRef = useRef(Date.now());

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      clearTimeout(prefetchTimerRef.current);
    };
  }, []);

  const boostInfo = getActiveBoostInfo(product);
  const isAnimated = Boolean(boostInfo.isSpotlight || boostInfo.hasActiveUrgent);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    card.classList.remove('boost-animation-paused');
    syncSpotlightAnimations(card);
    if (isAnimated && !previewOnly) return observeBoostCard(card);
  }, [isAnimated, boostInfo.isSpotlight, previewOnly, product?.id]);

  if (!product) return null;

  const handleMouseMove = (e) => {
    const clientX = e.clientX;
    const clientY = e.clientY;
    const card = e.currentTarget;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mouse-x', `${clientX - rect.left}px`);
      card.style.setProperty('--mouse-y', `${clientY - rect.top}px`);
    });
  };

  const isSaved = Boolean(propIsSaved);
  const isOwner = Boolean(propIsOwner);
  const isSold = product?.status === 'sold' || product?.status === 'archived';
  const isUnavailable = product?.status === 'deleted' || product?.status === 'hidden' || product?.status === 'unavailable' || Boolean(product?.isDeleted);
  const isInactive = isSold || isUnavailable;
  const pickupLocation = String(product?.pickupLocation || product?.pickup_location || '').trim();


  const listingHref = !previewOnly && !isUnavailable && (product.slug || product.id)
    ? `/product/${encodeURIComponent(product.slug || product.id)}` : null;

  const handleClick = (e) => {
    if (!listingHref || e?.defaultPrevented || e?.metaKey || e?.ctrlKey || e?.shiftKey || e?.altKey || (e?.button ?? 0) !== 0) return;
    if (e?.currentTarget !== e?.target && e?.target?.closest?.('button, a') && e.currentTarget.tagName !== 'A') return;
    e?.preventDefault();
    // Ignore pointer click-through immediately after a route transition.
    if (e?.detail > 0 && Date.now() - mountedAtRef.current < 350) return;
    try {
      const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
      const pathname = window.location.pathname || '/';
      if (pathname === '/browse') {
        sessionStorage.setItem('srmart_browse_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/browse', currentY);
      } else if (pathname === '/' || pathname === '') {
        sessionStorage.setItem('srmart_home_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/', currentY);
      } else if (pathname === '/myspace') {
        sessionStorage.setItem('srmart_myspace_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/myspace', currentY);
      }
      if (!pathname.startsWith('/product/')) {
        sessionStorage.setItem('srmart_prev_path', window.location.pathname + window.location.search);
      }
      sessionStorage.setItem('srmart_returning_from_product', 'true');
    } catch (e) { }
    if (typeof onNavigateRef.current === 'function') {
      onNavigateRef.current(listingHref);
    } else {
      window.history.pushState({}, '', listingHref);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  // Derive primary image (canonical cover_image_url first for feed/detail consistency, then custom crop / gallery fallback)
  const rawCoverView =
    product?.specifications?.coverViewImages?.[0] ||
    product?.specifications?.coverViewImages?.['0'] ||
    null;

  const rawFirstGallery = product?.images?.[0];
  const rawFallback =
    product?.cover_image_url ||
    product?.coverImage ||
    product?.specifications?.coverImage ||
    rawCoverView ||
    rawFirstGallery ||
    product?.cover_image ||
    product?.specifications?.cover_image ||
    product?.image;

  const rawPrimary = (!previewOnly && product?.cardThumbnail) || product?.cover_image_url || product?.coverImage || rawCoverView || rawFallback;
  const resolvedPrimary = typeof rawPrimary === 'string' ? rawPrimary : (rawPrimary?.image_url || '/images/placeholder.svg');
  const resolvedFallbackCandidate = typeof rawFallback === 'string' ? rawFallback : (rawFallback?.image_url || '');
  const resolvedGalleryCandidate = typeof rawFirstGallery === 'string' ? rawFirstGallery : (rawFirstGallery?.image_url || '');
  const rawSecondaryFallback =
    (resolvedFallbackCandidate && resolvedFallbackCandidate !== resolvedPrimary ? resolvedFallbackCandidate : '') ||
    (resolvedGalleryCandidate && resolvedGalleryCandidate !== resolvedPrimary ? resolvedGalleryCandidate : '') ||
    resolvedFallbackCandidate ||
    '/images/placeholder.svg';

  const displayImage = getOptimizedImageUrl(resolvedPrimary);
  const fallbackUrl = getOptimizedImageUrl(rawSecondaryFallback);
  const responsiveSources = !previewOnly ? getResponsiveListingSources(displayImage) : undefined;

  const sellerId = product?.seller_id || product?.seller?.id;
  const cachedProfile = sellerId ? getCachedProfile(sellerId) : null;
  const effectiveOwner = isOwner ? ownerProfile : null;

  const displaySellerName =
    (product?.seller?.name && product.seller.name !== 'SRM Student' ? product.seller.name : null) ||
    (effectiveOwner?.name || effectiveOwner?.full_name || null) ||
    (cachedProfile?.name && cachedProfile.name !== 'SRM Student' ? cachedProfile.name : null) ||
    (cachedProfile?.full_name && cachedProfile.full_name !== 'SRM Student' ? cachedProfile.full_name : null) ||
    (product?.specifications?.seller_name && product.specifications.seller_name !== 'SRM Student' ? product.specifications.seller_name : null) ||
    product?.specifications?.seller_name ||
    product?.seller?.name ||
    'SRM Student';

  const displaySellerYear =
    (product?.seller?.year && product.seller.year !== 'Student' && product.seller.year !== '—' ? product.seller.year : null) ||
    (effectiveOwner?.year || effectiveOwner?.year_of_study || null) ||
    (cachedProfile?.year && cachedProfile.year !== 'Student' && cachedProfile.year !== '—' ? cachedProfile.year : null) ||
    (cachedProfile?.year_of_study && cachedProfile.year_of_study !== 'Student' && cachedProfile.year_of_study !== '—' ? cachedProfile.year_of_study : null) ||
    (product?.specifications?.seller_year && product.specifications.seller_year !== 'Student' && product.specifications.seller_year !== '—' ? product.specifications.seller_year : null) ||
    product?.seller?.year ||
    product?.specifications?.seller_year ||
    'Student';

  const rawSellerAvatar =
    effectiveOwner?.avatar ||
    product?.seller?.avatar ||
    product?.seller?.avatar_url ||
    cachedProfile?.avatar ||
    cachedProfile?.avatar_url ||
    null;
  const sellerAvatar = getOptimizedImageUrl(sanitizeAvatar(rawSellerAvatar));

  const displaySellerDepartment =
    (product?.seller?.department && product.seller.department !== 'Engineering' && product.seller.department !== '—' ? product.seller.department : null) ||
    (effectiveOwner?.department || null) ||
    (cachedProfile?.department && cachedProfile.department !== 'Engineering' && cachedProfile.department !== '—' ? cachedProfile.department : null) ||
    (product?.specifications?.seller_department && product.specifications.seller_department !== 'Engineering' && product.specifications.seller_department !== '—' ? product.specifications.seller_department : null) ||
    (product?.seller?.department && product.seller.department !== 'Engineering' ? product.seller.department : '—');

  const activeTier = boostInfo.isActive && !isUnavailable ? boostInfo.tier : null;
  const isSpotlightTier = Boolean(boostInfo.isSpotlight && !isUnavailable);
  const hasUrgentBoost = Boolean(boostInfo.hasActiveUrgent && !isUnavailable);
  const isHomeShowcase = surface === 'home';

  // Spotlight & Spotlight Extended get the full golden card + orbiting gold border + diagonal sheen + title glint in both Home & Browse; Urgent gets electric-blue (#60A5FA) orbiting border & Urgent pill.
  const showAnySpotlight = Boolean(isSpotlightTier);
  const showUrgentCard = Boolean(hasUrgentBoost && !showAnySpotlight);
  const showLegacyQuick = Boolean(!isHomeShowcase && !showUrgentCard && activeTier === 'quick');
  const isFlatDeal = product.category === 'Flat Deals';
  const safePrice = Number.isFinite(Number(product?.price)) ? Number(product.price) : 0;

  const rawBrokerage = product.brokerage ?? product.specifications?.brokerage;
  const isZeroBrokerage =
    rawBrokerage === 0 ||
    rawBrokerage === '0' ||
    rawBrokerage === undefined ||
    rawBrokerage === null ||
    String(rawBrokerage).trim() === '' ||
    String(rawBrokerage).toLowerCase().includes('zero') ||
    String(rawBrokerage).toLowerCase().includes('no');

  const brokerageText = isZeroBrokerage
    ? 'Zero Brokerage'
    : !isNaN(Number(rawBrokerage))
      ? `₹${Number(rawBrokerage).toLocaleString('en-IN')} Brokerage`
      : `${rawBrokerage} Brokerage`;

  const rawPeopleCount = product.peopleCount ?? product.specifications?.peopleCount;
  const flatConfigText = rawPeopleCount
    ? String(rawPeopleCount).replace(/\s*\([^)]*member[^)]*\)/i, '').trim()
    : '';

  const cardClassName = `group relative ${previewOnly ? 'rounded-[16px] p-3' : 'rounded-[16px] md:rounded-[22px] p-3 md:p-6'} flex flex-col justify-between transition-[border-color,transform,box-shadow] duration-200 ${showUrgentCard
    ? 'bg-[#171914] border-2 border-[#60A5FA]/55 shadow-[0_10px_34px_rgba(59,130,246,0.34)] md:hover:border-[#93C5FD] md:hover:shadow-[0_14px_44px_rgba(96,165,250,0.5)]'
    : showAnySpotlight
      ? 'bg-[#1a160d] border-2 border-amber-400/65 shadow-[0_10px_34px_rgba(245,158,11,0.34)] md:hover:border-amber-300 md:hover:shadow-[0_14px_44px_rgba(251,191,36,0.48)]'
      : showLegacyQuick
        ? 'bg-[#161913] border border-[#70D100]/50 shadow-[inset_0_1px_0_0_rgba(112,209,0,0.22),0_6px_22px_rgba(112,209,0,0.11)] md:hover:border-[#70D100]/85'
        : 'bg-[#171914] border border-white/10 shadow-lg md:hover:border-[#70D100]/60 md:hover:shadow-2xl'
    } ${isUnavailable ? "cursor-default opacity-75" : previewOnly ? "cursor-default" : "md:hover:-translate-y-1 cursor-pointer"} h-full overflow-hidden`;

  const showFlatBadgesByPrice = isFlatDeal && surface === 'browse' && !previewOnly;
  const mobileFlatBadges = isFlatDeal && (
    <div className="flex flex-wrap items-center gap-1 min-w-0 md:hidden">
      <span className={`inline-flex items-center max-w-full text-[9.5px] leading-tight font-sans font-medium px-2 py-0.5 rounded-full ${isZeroBrokerage
        ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40'
        : 'bg-white/10 text-white/80 border border-white/15'
        }`}>
        <span className="truncate">{brokerageText}</span>
      </span>
      {flatConfigText && (
        <span className="inline-flex items-center max-w-full text-[9.5px] leading-tight font-sans font-medium px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
          <span className="truncate">{flatConfigText}</span>
        </span>
      )}
    </div>
  );

  const cardInner = (
    <>
      {/* Orbiting Gold Perimeter Line + Warm Dark Mask + Diagonal Satin Sheen for Spotlight Cards (Home & Browse) */}
      {showAnySpotlight && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 w-[185%] aspect-square z-0 animate-spotlight-orbit"
            style={{
              background:
                'conic-gradient(from 0deg, rgba(245,158,11,0.22) 0deg 185deg, #D97706 230deg, #FBBF24 290deg, #FDE68A 334deg, #FFFBEB 350deg, #F59E0B 358deg, rgba(245,158,11,0.22) 360deg)',
            }}
          />
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-[3px] ${previewOnly ? 'rounded-[13px]' : 'rounded-[13px] md:rounded-[19px]'} bg-[#1a160d] z-[1]`}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-[3px] overflow-hidden rounded-[13px] md:rounded-[19px] z-[15]"
          >
            <div
              className="absolute -inset-[65%] w-[85%] h-[250%] animate-spotlight-card-sweep"
              style={{
                background:
                  'linear-gradient(90deg, transparent 0%, rgba(251,191,36,0.03) 30%, rgba(255,251,235,0.13) 50%, rgba(251,191,36,0.03) 70%, transparent 100%)',
              }}
            />
          </div>
        </>
      )}

      {/* Orbiting Electric Blue (#60A5FA) Perimeter Line + Matte Black Card Mask for Urgent Cards */}
      {showUrgentCard && (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-1/2 w-[185%] aspect-square z-0 animate-urgent-orbit"
            style={{
              background:
                'conic-gradient(from 0deg, rgba(96,165,250,0.22) 0deg 185deg, #3B82F6 230deg, #60A5FA 290deg, #BFDBFE 334deg, #EFF6FF 350deg, #60A5FA 358deg, rgba(96,165,250,0.22) 360deg)',
            }}
          />
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-[3px] ${previewOnly ? 'rounded-[13px]' : 'rounded-[13px] md:rounded-[19px]'} bg-[#171914] z-[1]`}
          />
        </>
      )}

      {/* Radial Ambient Glow on Hover */}
      <div
        className="absolute inset-0 opacity-0 md:group-hover:opacity-100 transition-opacity duration-300 pointer-events-none z-[2]"
        style={{
          background: showUrgentCard
            ? 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(96, 165, 250, 0.2) 0%, transparent 65%)'
            : showAnySpotlight
              ? 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(251, 191, 36, 0.14) 0%, transparent 65%)'
              : 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.14) 0%, transparent 65%)'
        }}
      />

      <div className={`relative z-10 ${previewOnly ? 'space-y-2' : 'space-y-2 md:space-y-3.5'}`}>
        {/* Product Image Container (Universal 1:1 Square Ratio - Edge-to-Edge Filled for All Images) */}
        <div className={`relative ${previewOnly ? 'aspect-[16/10] sm:aspect-[4/3] rounded-[12px]' : 'aspect-square rounded-[12px] md:rounded-[18px]'} w-full overflow-hidden bg-[#12140f] ${showAnySpotlight ? 'border border-amber-400/35' : 'border border-white/10'}`}>
          <img
            key={displayImage || '/images/placeholder.svg'}
            src={displayImage || '/images/placeholder.svg'}
            srcSet={responsiveSources}
            sizes={responsiveSources ? '(max-width: 639px) 45vw, (max-width: 1023px) 30vw, 320px' : undefined}
            alt={`${product?.title || 'Item'} - ${product?.category || 'Item'} on SRMART`}
            onError={(e) => {
              if (e.currentTarget.hasAttribute('srcset')) {
                e.currentTarget.removeAttribute('srcset');
                e.currentTarget.removeAttribute('sizes');
                e.currentTarget.src = displayImage || '/images/placeholder.svg';
                return;
              }
              if (fallbackUrl && e.currentTarget.src !== fallbackUrl && !e.currentTarget.dataset.fallbackTried) {
                e.currentTarget.dataset.fallbackTried = 'true';
                e.currentTarget.src = fallbackUrl;
              } else {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/images/placeholder.svg';
              }
            }}
            className={`w-full h-full object-cover transition-transform duration-300 md:group-hover:scale-105 ${isInactive ? 'opacity-40 grayscale' : 'opacity-100'
              }`}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding="async"
            width="400"
            height="400"
          />

          {/* Sold / Deleted Overlay Banner */}
          {isInactive && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/70 pointer-events-none">
              <span className={`px-2.5 py-0.5 sm:px-3.5 sm:py-1 font-unica text-xs sm:text-sm uppercase tracking-widest rounded border ${isSold ? "bg-red-500/90 text-white border-red-400/40" : "bg-zinc-700/90 text-white/90 border-white/20"}`}>
                {isSold ? 'Sold Out' : 'Deleted'}
              </span>
            </div>
          )}

          {/* Top-Left Readable Floating Urgent Pill Badge */}
          {showUrgentCard && !isInactive && (
            <div className="pointer-events-none select-none absolute top-2 left-2 md:top-3 md:left-3 z-20 max-w-[calc(100%-3rem)] md:max-w-[calc(100%-3.5rem)]">
              <span className="inline-flex items-center gap-1 md:gap-2 px-2 py-1 md:px-3.5 md:py-1.5 md:min-h-[34px] rounded-full bg-gradient-to-r from-[#0b1930]/95 via-[#10264a]/95 to-[#091529]/95 border border-[#60A5FA]/80 shadow-[0_4px_14px_rgba(37,99,235,0.4),inset_0_1px_0_rgba(191,219,254,0.25)] md:shadow-[0_6px_20px_rgba(37,99,235,0.45),inset_0_1px_0_rgba(191,219,254,0.28)]">
                <svg
                  width="9"
                  height="9"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  className="text-[#60A5FA] drop-shadow-[0_0_7px_rgba(96,165,250,0.95)] animate-pulse shrink-0 md:w-3.5 md:h-3.5"
                  aria-hidden="true"
                >
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
                <span className="font-sans text-[9px] sm:text-[9.5px] md:text-[13px] font-bold uppercase tracking-[0.08em] md:tracking-[0.12em] text-white leading-none">
                  Urgent
                </span>
              </span>
            </div>
          )}

          {/* Photo Boost Badge (Home Showcase Spotlight or legacy active Quick Boost) */}
          {(showAnySpotlight || showLegacyQuick) && !isInactive && (
            <div className="absolute top-2 left-2 md:top-3 md:left-3 z-20 flex flex-wrap items-center gap-1 pointer-events-none select-none max-w-[calc(100%-3rem)]">
              <span
                className={`relative overflow-hidden inline-flex items-center gap-1 px-2 py-0.5 md:px-2.5 md:py-1 rounded-full text-[9px] md:text-[10px] font-bold uppercase tracking-wider ${showAnySpotlight
                  ? 'bg-gradient-to-r from-amber-300 via-amber-400 to-amber-500 text-black border border-amber-200/80 shadow-[0_4px_14px_rgba(245,158,11,0.38)]'
                  : 'bg-[#70D100] text-black border border-[#a8ff47]/60 shadow-[0_4px_14px_rgba(112,209,0,0.35)]'
                  }`}
              >
                {showAnySpotlight && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-7 bg-gradient-to-r from-transparent via-white/60 to-transparent animate-spotlight-beam"
                    style={{
                      animationDuration: '6.4s',
                    }}
                  />
                )}
                {showAnySpotlight ? (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="text-black shrink-0" aria-hidden="true">
                    <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z" />
                  </svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="text-black shrink-0" aria-hidden="true">
                    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                  </svg>
                )}
                <span>{showAnySpotlight ? 'Spotlight' : 'Boosted'}</span>
              </span>
            </div>
          )}

          {/* Minimal Save / Heart Button */}
          {!previewOnly && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleSaveRef.current?.(product?.id || product?.slug, product);
              }}
              className={`absolute top-2 right-2 md:top-3 md:right-3 p-2 md:p-2.5 min-w-[32px] min-h-[32px] flex items-center justify-center rounded-full border transition-all duration-200 z-30 cursor-pointer touch-manipulation ${isSaved
                ? 'bg-[#70D100] text-black border-[#70D100] scale-105 shadow-[0_0_12px_rgba(112,209,0,0.4)]'
                : 'bg-black/70 text-white/85 hover:text-white border-white/15 hover:bg-black/85 hover:scale-105'
                }`}
              aria-label={isSaved ? 'Unsave item' : 'Save item'}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" className="md:w-[15px] md:h-[15px]">
                <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
              </svg>
            </button>
          )}
        </div>

        {/* Category & Condition Header */}
        <div className="flex items-center justify-between gap-1 text-[10px] md:text-xs uppercase tracking-wider font-unica pt-0.5">
          <span className="text-[#70D100] font-medium tracking-widest truncate">
            {product.category === 'Textbooks & Notes' ? 'Books' : product.category}
          </span>
          {product.condition && (
            <span className="text-white/60 normal-case tracking-normal truncate font-sans">
              • {product.condition}
            </span>
          )}
        </div>

        {/* Title & Price Section */}
        <div className="space-y-1 md:space-y-1">
          <h3
            className={`font-medium ${previewOnly ? 'text-base leading-snug line-clamp-1' : 'text-[16px] sm:text-[18px] md:text-[22px] leading-snug truncate md:line-clamp-2 md:whitespace-normal'} ${showAnySpotlight ? 'animate-spotlight-title' : 'text-white group-hover:text-[#70D100]'} transition-colors`}
          >
            {listingHref ? (
              <a href={listingHref} onClick={handleClick} className="focus-visible:outline focus-visible:outline-[#70D100]">
                {product.title}
              </a>
            ) : product.title}
          </h3>
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
            <span className={`font-unica ${previewOnly ? 'text-2xl' : 'text-lg md:text-3xl'} text-[#70D100] tracking-wide font-normal flex-shrink-0`}>
              ₹{safePrice.toLocaleString('en-IN')}
            </span>
            {product.category === 'Flat Deals' && (
              <span className="text-xs md:text-sm text-white/70 font-sans tracking-normal flex-shrink-0 font-normal">
                / mo
              </span>
            )}
            {product.negotiable && (
              <span
                className="inline-block text-[10px] md:text-xs font-sans font-medium text-[#70D100] tracking-normal select-none"
                title="Negotiable"
              >
                <span className="sm:hidden">(Neg)</span>
                <span className="hidden sm:inline">(Negotiable)</span>
              </span>
            )}
          </div>
          {showFlatBadgesByPrice && mobileFlatBadges}
        </div>

        {/* Desktop Website View (Aligned description across all categories) */}
        <div className="hidden md:block space-y-2">
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 min-h-[22px]">
            {product.category === 'Flat Deals' ? (
              <>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${isZeroBrokerage
                  ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40'
                  : 'bg-white/10 text-white/80 border border-white/15'
                  }`}>
                  {brokerageText}
                </span>
                {product.peopleCount && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                    {product.peopleCount}
                  </span>
                )}
              </>
            ) : (
              <>
                {product.brand && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                    {product.brand}
                  </span>
                )}
              </>
            )}
          </div>
          <p className="text-[11px] sm:text-sm text-white/60 line-clamp-1 leading-relaxed">
            {product.short_description || product.description}
          </p>
        </div>

        {/* Mobile Web App View */}
        <div className={`block md:hidden ${showFlatBadgesByPrice ? "pt-2" : "pt-0.5"}`}>
          {!showFlatBadgesByPrice && mobileFlatBadges}
          <div className="flex min-w-0 items-center gap-1 text-[11px] leading-[19px] text-white/80"
            title={pickupLocation || undefined}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="shrink-0 text-[#70D100]" aria-hidden="true">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            <span className="sr-only">Pickup: </span>
            <span className="truncate">{pickupLocation || 'Pickup to be arranged'}</span>
          </div>
        </div>
      </div>

      {/* Seller Owner & Location Footer */}
      <div className={`hidden md:flex relative z-10 ${previewOnly ? 'pt-2 mt-2 text-[11px]' : 'pt-2.5 mt-2.5 md:pt-3 md:mt-3.5 text-[11px] md:text-xs'} border-t border-white/10 items-center justify-between gap-1.5 md:gap-2`}>
        <div
          role={previewOnly ? undefined : 'button'}
          tabIndex={previewOnly ? undefined : 0}
          aria-label={previewOnly ? undefined : `View seller profile of ${displaySellerName}`}
          onClick={previewOnly ? undefined : (e) => {
            e.stopPropagation();
            if (onOpenProfileRef.current) {
              onOpenProfileRef.current({
                ...product.seller,
                id: product.seller?.id || product.seller_id,
                name: displaySellerName,
                year: displaySellerYear,
                department: displaySellerDepartment,
                avatar: sellerAvatar,
              });
            }
          }}
          onKeyDown={previewOnly ? undefined : (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
              e.preventDefault();
              if (onOpenProfileRef.current) {
                onOpenProfileRef.current({
                  ...product.seller,
                  id: product.seller?.id || product.seller_id,
                  name: displaySellerName,
                  year: displaySellerYear,
                  department: displaySellerDepartment,
                  avatar: sellerAvatar,
                });
              }
            }
          }}
          className={`flex items-center gap-1.5 min-w-0 flex-1 truncate ${previewOnly ? '' : 'cursor-pointer hover:opacity-90 group/seller'}`}
          title={previewOnly ? undefined : 'Click to view seller profile'}
        >
          <div className="w-5 h-5 rounded-full bg-[#70D100] text-black font-bold flex items-center justify-center text-[9px] sm:text-[10px] flex-shrink-0 aspect-square shadow-xs select-none overflow-hidden relative group-hover/seller:scale-105 transition-transform">
            {sellerAvatar ? (
              <img
                src={sellerAvatar}
                alt={displaySellerName}
                loading="lazy"
                decoding="async"
                width="20"
                height="20"
                className="w-full h-full object-cover"
                onError={(e) => {
                  e.target.style.display = 'none';
                  if (e.target.nextElementSibling) {
                    e.target.nextElementSibling.style.display = 'flex';
                  }
                }}
              />
            ) : null}
            <span
              style={{ display: sellerAvatar ? 'none' : 'flex' }}
              className="w-full h-full items-center justify-center leading-none"
            >
              {displaySellerName ? String(displaySellerName).trim().charAt(0).toUpperCase() : 'R'}
            </span>
          </div>
          <span className="truncate text-white font-medium text-[11px] sm:text-xs group-hover/seller:text-[#70D100] transition-colors">
            {displaySellerName}
          </span>
        </div>

        <div className="flex items-center gap-1 text-[10px] sm:text-xs text-white/70 truncate flex-shrink-0 justify-end">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="text-[#70D100] flex-shrink-0">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
            <circle cx="12" cy="10" r="3" />
          </svg>
          <span className="truncate max-w-[70px] sm:max-w-[120px]">
            {(product.pickupLocation || product.pickup_location)
              ? String(product.pickupLocation || product.pickup_location).split('/')[0].trim()
              : (product.category === 'Flat Deals' ? 'Flat Location' : 'Campus')}
          </span>
        </div>
      </div>
    </>
  );

  if (previewOnly) {
    return <div className={cardClassName} ref={cardRef} data-spotlight={showAnySpotlight}>{cardInner}</div>;
  }

  return (
    <div
      onMouseMove={handleMouseMove}
      onMouseEnter={() => {
        clearTimeout(prefetchTimerRef.current);
        const connection = navigator.connection;
        if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType || '')) return;
        prefetchTimerRef.current = setTimeout(() => {
          const targetSlug = product?.slug || product?.id;
          if (targetSlug && !isUnavailable) {
            preloadRoute(`/product/${targetSlug}`);
            listingService.prefetchListingBySlug(targetSlug);
          }
        }, 300);
      }}
      onMouseLeave={() => clearTimeout(prefetchTimerRef.current)}
      ref={cardRef}
      data-spotlight={showAnySpotlight}
      onClick={handleClick}
      className={cardClassName}
    >
      {cardInner}
    </div>
  );
}

function areCardsEqual(prevProps, nextProps) {
  if (prevProps.isSaved !== nextProps.isSaved) return false;
  if (prevProps.isOwner !== nextProps.isOwner) return false;
  if (prevProps.ownerProfile !== nextProps.ownerProfile) return false;
  if (prevProps.priority !== nextProps.priority) return false;
  if (prevProps.previewOnly !== nextProps.previewOnly) return false;
  if (prevProps.surface !== nextProps.surface) return false;

  const pA = prevProps.product;
  const pB = nextProps.product;
  if (pA === pB) return true;
  if (!pA || !pB) return false;

  const imgA = typeof pA.images?.[0] === 'string' ? pA.images[0] : pA.images?.[0]?.image_url;
  const imgB = typeof pB.images?.[0] === 'string' ? pB.images[0] : pB.images?.[0]?.image_url;

  return (
    String(pA.id || pA.slug) === String(pB.id || pB.slug) &&
    pA.title === pB.title &&
    pA.price === pB.price &&
    pA.status === pB.status &&
    pA.image === pB.image &&
    pA.coverImage === pB.coverImage &&
    pA.cover_image === pB.cover_image &&
    pA.cover_image_url === pB.cover_image_url &&
    imgA === imgB &&
    pA.specifications?.coverImage === pB.specifications?.coverImage &&
    pA.cardThumbnail === pB.cardThumbnail &&
    (pA.specifications?.coverViewImages?.[0] || pA.specifications?.coverViewImages?.['0']) === (pB.specifications?.coverViewImages?.[0] || pB.specifications?.coverViewImages?.['0']) &&
    pA.short_description === pB.short_description &&
    pA.description === pB.description &&
    pA.condition === pB.condition &&
    (pA.pickupLocation || pA.pickup_location) === (pB.pickupLocation || pB.pickup_location) &&
    pA.negotiable === pB.negotiable &&
    pA.category === pB.category &&
    (pA.brokerage ?? pA.specifications?.brokerage) === (pB.brokerage ?? pB.specifications?.brokerage) &&
    (pA.peopleCount ?? pA.specifications?.peopleCount) === (pB.peopleCount ?? pB.specifications?.peopleCount) &&
    pA.brand === pB.brand &&
    pA.boost_tier === pB.boost_tier &&
    pA.boosted_until === pB.boosted_until &&
    pA.hasUrgent === pB.hasUrgent &&
    (pA.urgent_until ?? pA.specifications?.urgent_until) === (pB.urgent_until ?? pB.specifications?.urgent_until) &&
    Boolean(pA.specifications?.includesUrgent) === Boolean(pB.specifications?.includesUrgent) &&
    Boolean(pA.specifications?.isBundle) === Boolean(pB.specifications?.isBundle) &&
    Boolean(pA.specifications?.canSplitBundle) === Boolean(pB.specifications?.canSplitBundle) &&
    (pA.specifications?.bundleItems?.length ?? 0) === (pB.specifications?.bundleItems?.length ?? 0) &&
    Boolean(pA.isDeleted) === Boolean(pB.isDeleted) &&
    pA.photos_purged === pB.photos_purged &&
    pA.specifications?.photos_purged === pB.specifications?.photos_purged &&
    pA.seller_id === pB.seller_id &&
    pA.seller?.id === pB.seller?.id &&
    pA.seller?.name === pB.seller?.name &&
    pA.seller?.avatar === pB.seller?.avatar &&
    pA.seller?.avatar_url === pB.seller?.avatar_url &&
    pA.seller?.year === pB.seller?.year &&
    pA.seller?.department === pB.seller?.department &&
    pA.specifications?.seller_name === pB.specifications?.seller_name &&
    pA.specifications?.seller_year === pB.specifications?.seller_year &&
    pA.specifications?.seller_department === pB.specifications?.seller_department
  );
}

const ProductCard = memo(ProductCardComponent, areCardsEqual);
export default ProductCard;




