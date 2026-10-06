import React, { useEffect } from 'react';
import ProductCard from './ProductCard';

export default function CoverCardPreviewModal({
  isOpen,
  onClose,
  formData = {},
  currentUser = null,
}) {
  // Lock body scroll while modal is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  if (!isOpen) return null;

  // Build high-fidelity product object using actual user inputs or clean dummy defaults
  const dummyTitle =
    formData?.category === 'Flat Deals'
      ? '2 BHK Semi-Furnished Flat in Estancia'
      : formData?.category === 'Books'
      ? 'Higher Engineering Mathematics - B.S. Grewal'
      : formData?.category === 'Bike & Scooty'
      ? 'TVS Jupiter 110cc - Excellent Condition'
      : 'Casio FX-991ES Plus Scientific Calculator';

  const dummyPrice = formData?.category === 'Flat Deals' ? 12000 : 499;

  const dummyDesc =
    formData?.category === 'Flat Deals'
      ? 'Spacious well-lit flat with balcony, modular kitchen, geyser and 24/7 security near SRM University.'
      : 'Barely used, in excellent working condition. Clean and ready for use. Pickup available on campus.';

  const previewProduct = {
    id: 'cover-card-preview',
    title: formData?.title?.trim() || dummyTitle,
    price:
      formData?.price !== '' &&
      formData?.price !== undefined &&
      formData?.price !== null &&
      !isNaN(Number(formData?.price))
        ? Number(formData.price)
        : dummyPrice,
    category: formData?.category || 'Calculators',
    condition: formData?.condition || 'Like New',
    description: formData?.description?.trim() || dummyDesc,
    pickupLocation: formData?.pickupLocation?.trim() || 'Java Green / Tech Park',
    negotiable: formData?.negotiable !== undefined ? Boolean(formData.negotiable) : true,
    brokerage: formData?.brokerage,
    securityDeposit: formData?.securityDeposit,
    peopleCount: formData?.peopleCount || (formData?.category === 'Flat Deals' ? '2 BHK' : null),
    status: 'active',
    images: [formData?.coverImage || '/images/placeholder.svg'],
    image: formData?.coverImage || '/images/placeholder.svg',
    seller: {
      id: currentUser?.id || 'preview-user',
      name:
        (currentUser?.name && currentUser.name !== 'SRM Student' ? currentUser.name : null) ||
        currentUser?.full_name ||
        'SRM Student',
      avatar: currentUser?.avatar || null,
      avatar_url: currentUser?.avatar || null,
      year: currentUser?.year || currentUser?.year_of_study || '2nd Year',
    },
    seller_id: currentUser?.id || 'preview-user',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[360px] sm:max-w-[390px] bg-[#0c0e09] border border-white/15 rounded-[22px] shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-[#12150e]">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-white tracking-wide flex items-center gap-1.5">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#70D100" strokeWidth="2.3">
                <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              Cover Preview
            </h3>
            <span className="text-[10px] font-semibold uppercase tracking-wider bg-[#70D100]/20 text-[#70D100] px-2 py-0.5 rounded-full border border-[#70D100]/30">
              Card View
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/60 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer text-sm font-bold"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Info Note */}
        <div className="px-4 pt-3 pb-1 text-[11px] text-white/50 text-center">
          How this listing card appears to students on the marketplace feed:
        </div>

        {/* Live Card Preview */}
        <div className="p-3 sm:p-4 flex items-center justify-center">
          <div className="w-full pointer-events-auto">
            <ProductCard product={previewProduct} onNavigate={() => {}} />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-3 border-t border-white/10 bg-[#090b07]">
          <span className="text-[10px] text-white/40">
            {formData?.coverImage ? 'Using current cover photo' : 'Using default cover'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-1.5 bg-[#70D100] hover:bg-[#5eb000] text-black text-xs font-bold rounded-lg transition-all cursor-pointer shadow active:scale-95"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
