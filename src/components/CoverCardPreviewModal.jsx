import React, { useEffect } from 'react';

export default function CoverCardPreviewModal({
  isOpen,
  onClose,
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

  // Generic basic fallback terms when user has not yet entered details
  const hasValidPrice =
    formData?.price !== '' &&
    formData?.price !== undefined &&
    formData?.price !== null &&
    !isNaN(Number(formData?.price));

  const title = formData?.title?.trim() || 'Item Name';
  const price = hasValidPrice ? Number(formData.price) : 0;
  const category = formData?.category?.trim() || 'Category';
  const condition = formData?.condition?.trim() || 'Condition';
  const coverImage = formData?.coverImage || '/images/placeholder.svg';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-black/80 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[245px] sm:max-w-[255px] bg-[#0c0e09] border border-white/15 rounded-[18px] shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 my-auto"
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

        {/* Compact Feed Card Replica (Clean, Reduced Size, Short Length) */}
        <div className="p-2.5 flex items-center justify-center">
          <div className="w-full rounded-[14px] bg-[#171914] border border-white/10 p-2.5 flex flex-col space-y-1.5 shadow-md">
            {/* Square Cover Photo */}
            <div className="relative w-full aspect-square rounded-[10px] overflow-hidden bg-black/60 border border-white/5">
              <img
                src={coverImage}
                alt={title}
                className="w-full h-full object-cover"
              />
              <div className="absolute top-1.5 right-1.5 p-1 rounded-full bg-black/50 backdrop-blur-md border border-white/15 text-white/70">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
                </svg>
              </div>
            </div>

            {/* Category & Condition */}
            <div className="flex items-center justify-between gap-1 text-[9px] uppercase tracking-wider font-unica pt-0.5">
              <span className="text-[#70D100] font-medium truncate">
                {category}
              </span>
              <span className="text-white/50 normal-case tracking-normal truncate font-sans">
                • {condition}
              </span>
            </div>

            {/* Title & Price */}
            <div className="space-y-0.5">
              <h4 className="font-medium text-xs text-white truncate leading-tight">
                {title}
              </h4>
              <div className="flex items-baseline gap-1">
                <span className="font-unica text-base text-[#70D100] tracking-wide font-normal">
                  ₹{price.toLocaleString('en-IN')}
                </span>
                {formData?.negotiable !== false && (
                  <span className="text-[9px] font-sans text-white/40">
                    (Negotiable)
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
