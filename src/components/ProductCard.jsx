import React, { useState, useEffect, useRef } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { sanitizeAvatar } from '../utils/avatarUtils';

export default function ProductCard({ product, onNavigate }) {
  const { savedProductIds, toggleSaveProduct, currentUser, openUserProfileModal } = useMarketplace();

  const handleMouseMove = (e) => {
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    card.style.setProperty('--mouse-x', `${x}px`);
    card.style.setProperty('--mouse-y', `${y}px`);
  };

  const handleClick = () => {
    if (onNavigate) {
      onNavigate(`/product/${product.slug || product.id}`);
    } else {
      window.history.pushState({}, '', `/product/${product.slug || product.id}`);
      window.dispatchEvent(new Event('popstate'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const isSaved = savedProductIds?.includes(product?.id);
  const isSold = product?.status === 'sold';

  // Seamless image transition state: prioritize dedicated cover crop for cards, falling back to main image
  const incomingImage =
    product?.coverImage ||
    product?.specifications?.coverImage ||
    product?.cover_image ||
    product?.specifications?.cover_image ||
    product?.image ||
    (product?.images && product?.images[0]);
  const isIncomingValid = Boolean(incomingImage && !incomingImage.includes('placeholder.svg'));
  const [displayImage, setDisplayImage] = useState(incomingImage || '/images/placeholder.svg');
  const lastValidImageRef = useRef(isIncomingValid ? incomingImage : null);

  useEffect(() => {
    if (!incomingImage) return;

    // Never downgrade an existing valid image to a placeholder
    if (incomingImage.includes('placeholder.svg')) {
      if (lastValidImageRef.current) {
        setDisplayImage(lastValidImageRef.current);
      }
      return;
    }

    lastValidImageRef.current = incomingImage;

    if (displayImage === incomingImage) return;

    // Preload new image in background so previous image stays visible until new image is ready
    let cancelled = false;
    const preload = new Image();
    preload.src = incomingImage;
    preload.onload = () => {
      if (!cancelled) {
        setDisplayImage(incomingImage);
      }
    };
    preload.onerror = () => {
      // Keep previous valid image
    };

    return () => {
      cancelled = true;
    };
  }, [incomingImage, displayImage]);

  const isOwner = Boolean(
    currentUser && (
      (product.seller?.id && currentUser.id === product.seller.id) ||
      (product.seller_id && currentUser.id === product.seller_id) ||
      (product.seller?.email && currentUser.email && product.seller.email.toLowerCase() === currentUser.email.toLowerCase()) ||
      ((currentUser.name || currentUser.full_name) && (product.seller?.name || product.specifications?.seller_name) && (
        (currentUser.name || currentUser.full_name).trim().toLowerCase() === (product.seller?.name || product.specifications?.seller_name).trim().toLowerCase() ||
        (currentUser.name || currentUser.full_name).toLowerCase().includes((product.seller?.name || product.specifications?.seller_name).toLowerCase()) ||
        (product.seller?.name || product.specifications?.seller_name).toLowerCase().includes((currentUser.name || currentUser.full_name).toLowerCase())
      ))
    )
  );

  const displaySellerName =
    (product.seller?.name && product.seller.name !== 'SRM Student' ? product.seller.name : null) ||
    product.specifications?.seller_name ||
    (product.seller_id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' || product.seller?.id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' ? 'reck' : null) ||
    (isOwner && (currentUser?.name || currentUser?.full_name)) ||
    product.seller?.name ||
    'reck';

  const displaySellerYear =
    (product.seller?.year && product.seller.year !== 'Student' ? product.seller.year : null) ||
    product.specifications?.seller_year ||
    (isOwner && (currentUser?.year || currentUser?.year_of_study)) ||
    product.seller?.year ||
    'Student';

  const rawSellerAvatar = (isOwner && currentUser?.avatar) || product.seller?.avatar || product.seller?.avatar_url || null;
  const sellerAvatar = sanitizeAvatar(rawSellerAvatar);

  const displaySellerDepartment =
    (product.seller?.department && product.seller.department !== 'Engineering')
      ? product.seller.department
      : (product.specifications?.seller_department || product.seller?.department || 'Engineering');

  // Flat Deals special tags
  const isFlatDeal = product.category === 'Flat Deals';

  const rawBrokerage = product.brokerage ?? product.specifications?.brokerage;
  const isZeroBrokerage =
    rawBrokerage === 0 ||
    rawBrokerage === '0' ||
    rawBrokerage === undefined ||
    rawBrokerage === null ||
    String(rawBrokerage).toLowerCase().includes('zero') ||
    String(rawBrokerage).toLowerCase().includes('no');

  const brokerageText = isZeroBrokerage
    ? 'Zero Brokerage'
    : !isNaN(Number(rawBrokerage))
    ? `₹${Number(rawBrokerage).toLocaleString('en-IN')} Brokerage`
    : `${rawBrokerage} Brokerage`;

  const rawSecurity = product.securityDeposit ?? product.specifications?.securityDeposit ?? product.security_deposit;
  const isZeroSecurity =
    rawSecurity === 0 ||
    rawSecurity === '0' ||
    String(rawSecurity).toLowerCase().includes('nil') ||
    String(rawSecurity).toLowerCase().includes('zero') ||
    String(rawSecurity).toLowerCase().includes('no');

  const securityText = (rawSecurity !== undefined && rawSecurity !== null && rawSecurity !== '')
    ? (isZeroSecurity ? 'Nil Security' : `Security: ₹${Number(rawSecurity).toLocaleString('en-IN')}`)
    : (product.peopleCount || product.specifications?.peopleCount || null);

  return (
    <div
      onMouseMove={handleMouseMove}
      onClick={handleClick}
      className="group relative rounded-[16px] md:rounded-[22px] bg-[#171914] border border-white/10 p-3 md:p-6 flex flex-col md:justify-between transition-all duration-300 hover:border-[#70D100]/60 hover:-translate-y-1 shadow-lg hover:shadow-2xl cursor-pointer md:h-full overflow-hidden"
    >
      {/* EduRent Radial Ambient Glow on Hover */}
      <div 
        className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none"
        style={{
          background: 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.14) 0%, transparent 65%)'
        }}
      />

      <div className="relative z-10 space-y-2 md:space-y-3.5">
        {/* Product Image Container (Universal 1:1 Square Ratio - Edge-to-Edge Filled for All Images) */}
        <div className="relative aspect-square w-full overflow-hidden rounded-[12px] md:rounded-[18px] bg-[#12140f] border border-white/10">
          <img
            src={displayImage || incomingImage || '/images/placeholder.svg'}
            alt={`${product.title} - ${product.category || 'Item'} on SRMART`}
            onError={(e) => {
              if (lastValidImageRef.current && lastValidImageRef.current !== displayImage) {
                setDisplayImage(lastValidImageRef.current);
              } else {
                e.target.onerror = null;
                e.target.src = '/images/placeholder.svg';
              }
            }}
            className={`w-full h-full object-cover transition-transform duration-500 group-hover:scale-105 ${
              isSold ? 'opacity-40 grayscale' : ''
            }`}
            loading="lazy"
            decoding="async"
            width="400"
            height="400"
          />

          {/* Sold Overlay Banner */}
          {isSold && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 backdrop-blur-xs">
              <span className="px-2.5 py-0.5 sm:px-3.5 sm:py-1 bg-red-500/90 text-white font-unica text-xs sm:text-sm uppercase tracking-widest rounded border border-red-400/40">
                Sold Out
              </span>
            </div>
          )}

          {/* Minimal Save / Heart Button */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleSaveProduct(product.id);
            }}
            className={`absolute top-2 right-2 md:top-3 md:right-3 p-1.5 md:p-2.5 rounded-full backdrop-blur-md border transition-all duration-200 z-20 cursor-pointer ${
              isSaved
                ? 'bg-[#70D100] text-black border-[#70D100] scale-105 shadow-[0_0_12px_rgba(112,209,0,0.4)]'
                : 'bg-black/50 text-white/80 hover:text-white border-white/15 hover:bg-black/70 hover:scale-105'
            }`}
            aria-label={isSaved ? 'Unsave item' : 'Save item'}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" className="md:w-[15px] md:h-[15px]">
              <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
            </svg>
          </button>
        </div>

        {/* Category & Condition Header */}
        <div className="flex items-center justify-between gap-1 text-[10px] md:text-xs uppercase tracking-wider font-unica pt-0.5">
          <span className="text-[#70D100] font-medium tracking-widest truncate">
            {product.category}
          </span>
          <span className="text-white/60 normal-case tracking-normal truncate font-sans">
            • {product.condition}
          </span>
        </div>

        {/* Title & Price Section */}
        <div className="space-y-1 md:space-y-1">
          <h3 className="font-medium text-[16px] sm:text-[18px] md:text-[22px] text-white group-hover:text-[#70D100] transition-colors leading-snug truncate md:line-clamp-2 md:whitespace-normal">
            {product.title}
          </h3>
          <div className="flex items-baseline gap-1.5 min-w-0 overflow-hidden">
            <span className="font-unica text-lg md:text-3xl text-[#70D100] tracking-wide font-normal flex-shrink-0">
              ₹{product.price.toLocaleString('en-IN')}
            </span>
            {product.category === 'Flat Deals' && (
              <span className="text-xs md:text-sm text-white/70 font-sans tracking-normal flex-shrink-0 font-normal">
                / mo
              </span>
            )}
            {product.negotiable && (
              <span 
                className="inline-block md:hidden text-[10px] font-sans font-medium text-[#70D100] tracking-normal truncate min-w-0 select-none"
                title="Negotiable"
              >
                (Negotiable)
              </span>
            )}
          </div>
        </div>

        {/* Desktop Website View (100% Original & Locked) */}
        <div className="hidden md:block space-y-2">
          {product.category === 'Flat Deals' && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {(product.brokerage !== undefined && product.brokerage !== null) && (
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                  Number(product.brokerage) === 0 || String(product.brokerage).toLowerCase().includes('zero') || String(product.brokerage).toLowerCase().includes('no')
                    ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40'
                    : 'bg-white/10 text-white/80 border border-white/15'
                }`}>
                  {Number(product.brokerage) === 0 || String(product.brokerage).toLowerCase().includes('zero') || String(product.brokerage).toLowerCase().includes('no')
                    ? 'Zero Brokerage'
                    : !isNaN(Number(product.brokerage))
                      ? `₹${Number(product.brokerage).toLocaleString('en-IN')} Brokerage`
                      : product.brokerage}
                </span>
              )}
              {product.peopleCount && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                  {product.peopleCount}
                </span>
              )}
            </div>
          )}
          <p className="text-[11px] sm:text-sm text-white/60 line-clamp-1 leading-relaxed">
            {product.description}
          </p>
        </div>

        {/* Mobile Web App View */}
        <div className="block md:hidden pt-0.5">
          {isFlatDeal ? (
            <div className="flex items-center min-w-0 overflow-hidden h-[19px]">
              <span className="inline-flex items-center text-[9.5px] font-sans font-medium px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15 truncate max-w-full">
                {brokerageText}
              </span>
            </div>
          ) : product.description ? (
            <p
              className="text-[11px] text-white/60 truncate leading-relaxed h-[19px] flex items-center"
              title={product.description}
            >
              {product.description}
            </p>
          ) : (
            <p className="text-[11px] text-white/40 italic truncate h-[19px] flex items-center">
              Verified campus listing
            </p>
          )}
        </div>
      </div>

      {/* Seller Owner & Location Footer (Hidden on Mobile Web App, Locked on Desktop Website) */}
      <div className="hidden md:flex relative z-10 pt-2.5 mt-2.5 md:pt-3 md:mt-3.5 border-t border-white/10 items-center justify-between gap-1.5 md:gap-2 text-[11px] md:text-xs">
        <div 
          onClick={(e) => {
            e.stopPropagation();
            if (openUserProfileModal) {
              openUserProfileModal({
                ...product.seller,
                id: product.seller?.id || product.seller_id,
                name: displaySellerName,
                year: displaySellerYear,
                department: displaySellerDepartment,
                avatar: sellerAvatar,
              });
            }
          }}
          className="flex items-center gap-1.5 min-w-0 flex-1 truncate cursor-pointer hover:opacity-90 group/seller"
          title="Click to view seller profile"
        >
          <div className="w-5 h-5 rounded-full bg-[#70D100] text-black font-bold flex items-center justify-center text-[9px] sm:text-[10px] flex-shrink-0 aspect-square shadow-xs select-none overflow-hidden relative group-hover/seller:scale-105 transition-transform">
            {sellerAvatar ? (
              <img
                src={sellerAvatar}
                alt={displaySellerName}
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
              {displaySellerName ? displaySellerName.trim().charAt(0).toUpperCase() : 'R'}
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
          <span className="truncate max-w-[70px] sm:max-w-[120px]">{product.pickupLocation ? product.pickupLocation.split('/')[0].trim() : 'Campus'}</span>
        </div>
      </div>
    </div>
  );
}




