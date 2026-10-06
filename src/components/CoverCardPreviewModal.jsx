import React, { useEffect } from 'react';
import { sanitizeAvatar } from '../utils/avatarUtils';

export default function CoverCardPreviewModal({
  isOpen,
  onClose,
  onOpenAdjust,
  // Props can be passed directly or inside formData
  coverImage: propCoverImage,
  coverConfig: propCoverConfig,
  itemTitle: propItemTitle,
  itemPrice: propItemPrice,
  itemCategory: propItemCategory,
  itemDescription: propItemDescription,
  sellerName: propSellerName,
  sellerAvatar: propSellerAvatar,
  imagesCount: propImagesCount = 1,
  condition: propCondition,
  formData = {},
  currentUser = null,
}) {
  // Lock body scroll and handle Escape key while modal is open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // Resolve values prioritizing direct props, then formData, then fallback basic generic terms
  const rawTitle = propItemTitle ?? formData?.title;
  const title = (rawTitle && String(rawTitle).trim()) ? String(rawTitle).trim() : 'Item Name';

  const rawPrice = propItemPrice ?? formData?.price;
  const hasValidPrice =
    rawPrice !== '' &&
    rawPrice !== undefined &&
    rawPrice !== null &&
    !isNaN(Number(rawPrice));
  const price = hasValidPrice ? Number(rawPrice) : 0;

  const rawCategory = propItemCategory ?? formData?.category;
  const category = (rawCategory && String(rawCategory).trim()) ? String(rawCategory).trim() : 'Category';

  const rawCondition = propCondition ?? formData?.condition;
  const condition = (rawCondition && String(rawCondition).trim()) ? String(rawCondition).trim() : 'Condition';

  const rawDescription = propItemDescription ?? formData?.description;
  const description = (rawDescription && String(rawDescription).trim()) ? String(rawDescription).trim() : 'Item Description';

  const pickupLocation = formData?.pickupLocation?.trim() || 'Campus Location';
  const coverImage = propCoverImage || formData?.coverImage || '/images/placeholder.svg';
  const isNegotiable = formData?.negotiable !== undefined ? Boolean(formData.negotiable) : true;

  const resolvedSellerName =
    propSellerName ||
    (currentUser?.name && currentUser.name !== 'SRM Student' ? currentUser.name : null) ||
    currentUser?.full_name ||
    'Seller Name';
  const rawAvatar = propSellerAvatar || currentUser?.avatar || currentUser?.avatar_url || null;
  const sellerAvatar = sanitizeAvatar(rawAvatar);
  const sellerInitial = resolvedSellerName ? resolvedSellerName.trim().charAt(0).toUpperCase() : 'S';

  const crop = propCoverConfig?.crop || null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/80 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[260px] sm:max-w-[275px] bg-[#0c0e09] border border-white/15 rounded-[18px] shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Header with Title and Top-Right Cross Button */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-white/10 bg-[#12150e]">
          <div className="flex items-center gap-1.5 min-w-0">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#70D100" strokeWidth="2.3" className="flex-shrink-0">
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <h3 className="text-xs font-bold text-white tracking-wide truncate">
              Cover Preview
            </h3>
          </div>

          {/* Cross Button on Right Top Corner */}
          <button
            type="button"
            onClick={onClose}
            className="w-6 h-6 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-all cursor-pointer text-xs font-bold flex-shrink-0 active:scale-95 ml-1.5"
            aria-label="Close"
            title="Close"
          >
            ✕
          </button>
        </div>

        {/* Live Marketplace Feed Card (Reduced Size, All Details Included) */}
        <div className="p-2.5 flex flex-col items-center justify-center space-y-2">
          <div className="w-full rounded-[14px] bg-[#171914] border border-white/10 p-2.5 flex flex-col space-y-1.5 shadow-md">
            {/* Square Cover Photo with Heart Icon & Photo Count */}
            <div className="relative w-full aspect-square rounded-[10px] overflow-hidden bg-black/60 border border-white/5 flex-shrink-0">
              <img
                src={coverImage}
                alt={title}
                className="w-full h-full object-cover"
                style={
                  crop
                    ? {
                        objectPosition: `${crop.x * 100}% ${crop.y * 100}%`,
                      }
                    : undefined
                }
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = '/images/placeholder.svg';
                }}
              />

              {/* Photo Count Badge */}
              {imagesCount > 1 && (
                <div className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white/90 text-[8.5px] font-mono shadow-xs">
                  1/{imagesCount}
                </div>
              )}

              {/* Heart Badge */}
              <div className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/50 backdrop-blur-md border border-white/15 text-white/70 shadow-xs">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
              </div>
            </div>

            {/* Category & Condition */}
            <div className="flex items-center justify-between gap-1 text-[9px] uppercase tracking-wider font-unica pt-0.5">
              <span className="text-[#70D100] font-medium tracking-wide truncate">
                {category}
              </span>
              <span className="text-white/50 normal-case tracking-normal truncate font-sans">
                • {condition}
              </span>
            </div>

            {/* Title & Price */}
            <div className="space-y-0.5">
              <h4 className="font-medium text-xs text-white truncate leading-snug">
                {title}
              </h4>
              <div className="flex items-baseline gap-1 min-w-0">
                <span className="font-unica text-base text-[#70D100] tracking-wide font-normal flex-shrink-0">
                  ₹{price.toLocaleString('en-IN')}
                </span>
                {category === 'Flat Deals' && (
                  <span className="text-[9px] text-white/70 font-sans flex-shrink-0">
                    / mo
                  </span>
                )}
                {isNegotiable && (
                  <span className="text-[9px] font-sans font-medium text-[#70D100]/90 truncate">
                    (Negotiable)
                  </span>
                )}
              </div>
            </div>

            {/* Description / Flat Deal Tags */}
            {category === 'Flat Deals' && (formData?.brokerage !== undefined || formData?.peopleCount) ? (
              <div className="flex items-center gap-1 flex-wrap pt-0.5">
                {(formData?.brokerage !== undefined && formData?.brokerage !== null && formData?.brokerage !== '') && (
                  <span className="text-[8.5px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                    {Number(formData.brokerage) === 0 || String(formData.brokerage).toLowerCase().includes('zero')
                      ? 'Zero Brokerage'
                      : !isNaN(Number(formData.brokerage))
                        ? `₹${Number(formData.brokerage).toLocaleString('en-IN')} Brokerage`
                        : formData.brokerage}
                  </span>
                )}
                {formData?.peopleCount && (
                  <span className="text-[8.5px] px-1.5 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                    {formData.peopleCount}
                  </span>
                )}
              </div>
            ) : (
              <p className="text-[10px] text-white/60 line-clamp-1 leading-relaxed">
                {description}
              </p>
            )}

            {/* Seller Owner & Location Footer */}
            <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-white/10 text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0 flex-1 truncate">
                <div className="w-4 h-4 rounded-full bg-[#70D100] text-black font-bold flex items-center justify-center text-[8px] flex-shrink-0 aspect-square overflow-hidden shadow-xs">
                  {sellerAvatar ? (
                    <img
                      src={sellerAvatar}
                      alt={resolvedSellerName}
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
                    {sellerInitial}
                  </span>
                </div>
                <span className="truncate text-white font-medium text-[10px]">
                  {resolvedSellerName}
                </span>
              </div>

              <div className="flex items-center gap-1 text-[9.5px] text-white/70 truncate flex-shrink-0 justify-end">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="text-[#70D100] flex-shrink-0">
                  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                  <circle cx="12" cy="10" r="3" />
                </svg>
                <span className="truncate max-w-[85px]">
                  {pickupLocation ? pickupLocation.split('/')[0].trim() : 'Campus Location'}
                </span>
              </div>
            </div>
          </div>

          {/* Optional Action Button: Adjust Framing */}
          {onOpenAdjust && (
            <button
              type="button"
              onClick={onOpenAdjust}
              className="w-full py-2 px-3 rounded-xl bg-white/5 hover:bg-[#70D100]/15 text-white/80 hover:text-[#70D100] border border-white/15 hover:border-[#70D100]/40 transition-all text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98]"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span>Adjust Cover Framing</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
