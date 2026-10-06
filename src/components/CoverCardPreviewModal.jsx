import React, { useEffect } from 'react';
import ProductCard from './ProductCard';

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

  const previewProduct = {
    id: 'cover-card-preview',
    title: formData?.title?.trim() || 'Item Name',
    price: hasValidPrice ? Number(formData.price) : 0,
    category: formData?.category?.trim() || 'Category',
    condition: formData?.condition?.trim() || 'Condition',
    description: formData?.description?.trim() || 'Item Description',
    pickupLocation: formData?.pickupLocation?.trim() || 'Campus Location',
    negotiable: formData?.negotiable !== undefined ? Boolean(formData.negotiable) : true,
    brokerage: formData?.brokerage,
    securityDeposit: formData?.securityDeposit,
    peopleCount: formData?.peopleCount || null,
    status: 'active',
    images: [formData?.coverImage || '/images/placeholder.svg'],
    image: formData?.coverImage || '/images/placeholder.svg',
    seller: {
      id: currentUser?.id || 'preview-user',
      name:
        (currentUser?.name && currentUser.name !== 'SRM Student' ? currentUser.name : null) ||
        currentUser?.full_name ||
        'Seller Name',
      avatar: currentUser?.avatar || null,
      avatar_url: currentUser?.avatar || null,
      year: currentUser?.year || currentUser?.year_of_study || 'Student',
    },
    seller_id: currentUser?.id || 'preview-user',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[280px] sm:max-w-[305px] max-h-[92vh] bg-[#0c0e09] border border-white/15 rounded-[20px] shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Compact Header with Title and Top-Right Cross Button */}
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/10 bg-[#12150e] flex-shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#70D100" strokeWidth="2.3" className="flex-shrink-0">
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <h3 className="text-xs sm:text-sm font-bold text-white tracking-wide truncate">
              Cover Preview
            </h3>
          </div>

          {/* Cross Button on Right Top Corner */}
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-all cursor-pointer text-sm font-bold flex-shrink-0 active:scale-95 ml-2"
            aria-label="Close"
            title="Close"
          >
            ✕
          </button>
        </div>

        {/* Live Card Preview (compact sizing, zero scroll needed) */}
        <div className="p-2 sm:p-2.5 flex items-center justify-center overflow-hidden flex-shrink-0">
          <div className="w-full pointer-events-auto">
            <ProductCard product={previewProduct} onNavigate={() => {}} />
          </div>
        </div>
      </div>
    </div>
  );
}
