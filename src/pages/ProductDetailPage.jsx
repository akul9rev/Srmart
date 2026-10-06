import React, { useState, useEffect, useMemo } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { listingService } from '../services/listingService';
import ProductCard from '../components/ProductCard';
import { useSEO } from '../hooks/useSEO';
import { normalizeError } from '../utils/errorHandler';
import { sanitizeAvatar } from '../utils/avatarUtils';

export default function ProductDetailPage({ slug, onNavigate }) {
  const {
    getProductBySlug,
    products,
    savedProductIds,
    toggleSaveProduct,
    toggleSoldStatus,
    updateProduct,
    deleteListing,
    openChatForProduct,
    submitReport,
    openAuthModal,
    currentUser,
    isSupabaseConfigured,
    toggleChatDrawer,
    openOwnerRequestsForProduct,
    setSelectedCategory,
    openUserProfileModal,
  } = useMarketplace();

  const initialProduct = getProductBySlug(slug);
  const [asyncProduct, setAsyncProduct] = useState(null);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState(null);

  const fetchListing = () => {
    if (!slug || initialProduct) return;
    setFetching(true);
    setFetchError(null);
    listingService
      .getListingBySlug(slug)
      .then((fetched) => {
        if (fetched) {
          setAsyncProduct(fetched);
          setFetchError(null);
        } else {
          setAsyncProduct(null);
        }
      })
      .catch((err) => {
        console.error('Error fetching listing by slug:', err);
        const normalized = normalizeError(err, 'listing');
        setFetchError(normalized.message || "Couldn't load listing. Please check your connection and try again.");
      })
      .finally(() => setFetching(false));
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setSelectedImageIndex(0);
    setAsyncProduct(null);
    setFetchError(null);
  }, [slug]);

  useEffect(() => {
    if (!initialProduct && isSupabaseConfigured && slug && !asyncProduct && !fetching) {
      fetchListing();
    }
  }, [slug, initialProduct, isSupabaseConfigured]);

  const liveProduct = getProductBySlug(slug);
  const product = liveProduct || asyncProduct || initialProduct;

  // Live listener for real-time updates while on this product's page
  useEffect(() => {
    const handleLiveSync = (e) => {
      const data = e.detail;
      if (data?.action === 'UPDATE' && data.listing) {
        const matchesThis =
          data.listing.id === product?.id ||
          data.listing.slug === product?.slug ||
          data.listing.slug === slug ||
          data.listing.id === slug;
        if (matchesThis) {
          setAsyncProduct((prev) => (prev ? { ...prev, ...data.listing } : data.listing));
        }
      }
    };

    window.addEventListener('srmart_listing_sync', handleLiveSync);
    return () => window.removeEventListener('srmart_listing_sync', handleLiveSync);
  }, [slug, product?.id, product?.slug]);

  const isOwner = Boolean(
    currentUser?.id &&
    product &&
    (
      (product.seller?.id && currentUser.id === product.seller.id) ||
      (product.seller_id && currentUser.id === product.seller_id)
    )
  );

  const displaySellerName =
    (product?.seller?.name && product.seller.name !== 'SRM Student' ? product.seller.name : null) ||
    product?.specifications?.seller_name ||
    (product?.seller_id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' || product?.seller?.id === '60b26985-1f59-4ebf-9536-ea5da07d9a90' ? 'reck' : null) ||
    (isOwner && (currentUser?.name || currentUser?.full_name)) ||
    product?.seller?.name ||
    'reck';

  const displaySellerYear =
    (product?.seller?.year && product.seller.year !== 'Student' ? product.seller.year : null) ||
    product?.specifications?.seller_year ||
    (isOwner && (currentUser?.year || currentUser?.year_of_study)) ||
    product?.seller?.year ||
    'Student';

  const displaySellerDepartment =
    (product?.seller?.department && product.seller.department !== 'Engineering' ? product.seller.department : null) ||
    product?.specifications?.seller_department ||
    (isOwner && currentUser?.department) ||
    product?.seller?.department ||
    'Engineering';

  const rawSellerAvatar = (isOwner && currentUser?.avatar) || product?.seller?.avatar || product?.seller?.avatar_url || null;
  const sellerAvatar = sanitizeAvatar(rawSellerAvatar);

  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportReason, setReportReason] = useState('Spam or misleading information');
  const [reportDescription, setReportDescription] = useState('');
  const [toastMessage, setToastMessage] = useState(null);
  const [confirmSoldModalOpen, setConfirmSoldModalOpen] = useState(false);
  const [confirmDeleteModalOpen, setConfirmDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const isSaved = product ? savedProductIds.includes(product.id) : false;
  const isSold = product?.status === 'sold';
  const productImages = product?.images && product.images.length > 0 
    ? product.images 
    : product?.image 
      ? [product.image] 
      : ['/images/placeholder.svg'];
  const activeImage = productImages[selectedImageIndex] || productImages[0];

  const productSchema = useMemo(() => {
    if (!product || !product.title) return null;
    return {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      description: product.description || `Buy ${product.title} on SRMART`,
      image: productImages && productImages[0] && !productImages[0].includes('placeholder.svg') ? [productImages[0]] : undefined,
      category: product.category,
      itemCondition: product.condition === 'Brand New' ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition',
      offers: {
        '@type': 'Offer',
        price: Number(product.price) || 0,
        priceCurrency: 'INR',
        availability: isSold ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
        url: `https://srmart.pages.dev/product/${product.slug || slug}`,
      },
    };
  }, [product, slug, productImages, isSold]);

  useSEO({
    title: product ? `${product.title} — SRM Mart | SRMART Campus Marketplace Chennai` : 'Listing Details — SRM Mart | SRMART',
    description: product?.description ? product.description.slice(0, 155) : 'View student listing details on SRM Mart (SRMART), the campus marketplace for SRM students in Chennai & Kattankulathur.',
    canonicalPath: `/product/${slug}`,
    image: activeImage && !activeImage.includes('placeholder.svg') ? activeImage : undefined,
    noindex: false,
    keywords: product ? `${product.title}, srm mart ${product.title}, srmart, srm marketplace, srm market, srm campus marketplace, srm, srm chennai, srmist kattankulathur, buy ${product.title} srm, srm second hand` : undefined,
    structuredData: productSchema,
  });

  const [cardAspectRatio, setCardAspectRatio] = useState(null);
  const [isPortrait, setIsPortrait] = useState(false);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [touchStartX, setTouchStartX] = useState(null);

  useEffect(() => {
    if (!activeImage) return;
    const img = new Image();
    const handleOrientation = () => {
      if (img.naturalWidth && img.naturalHeight) {
        const rawRatio = img.naturalWidth / img.naturalHeight;
        setCardAspectRatio(Math.max(0.4, Math.min(2.5, rawRatio)));
        setIsPortrait(img.naturalHeight > img.naturalWidth);
      }
    };
    img.onload = handleOrientation;
    img.src = activeImage;
    if (img.complete && img.naturalWidth) {
      handleOrientation();
    }
  }, [activeImage]);

  useEffect(() => {
    if (!isLightboxOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsLightboxOpen(false);
      if (e.key === 'ArrowLeft') {
        setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : productImages.length - 1));
      }
      if (e.key === 'ArrowRight') {
        setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : 0));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [isLightboxOpen, productImages.length]);

  const handleTouchStart = (e) => {
    setTouchStartX(e.touches[0].clientX);
  };

  const handleTouchEnd = (e) => {
    if (touchStartX === null) return;
    const diff = touchStartX - e.changedTouches[0].clientX;
    if (Math.abs(diff) > 40) {
      if (diff > 0) {
        setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : 0));
      } else {
        setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : productImages.length - 1));
      }
    }
    setTouchStartX(null);
  };

  // Related products from same category (excluding current product)
  const relatedProducts = product
    ? products
        .filter((p) => p.category === product.category && p.id !== product.id)
        .slice(0, 4)
    : [];

  const handleConfirmDelete = async () => {
    if (!product || isDeleting) return;
    const itemTitle = product.title || 'Item';
    const itemId = product.id;
    setIsDeleting(true);
    setConfirmDeleteModalOpen(false);
    try {
      await deleteListing(itemId);
      sessionStorage.setItem('myspace_toast', JSON.stringify({
        type: 'success',
        title: 'Listing Deleted',
        text: `"${itemTitle}" was successfully removed from your listings.`,
        tab: 'my-items',
      }));
      setIsDeleting(false);
      if (onNavigate) {
        onNavigate('/myspace?tab=my-items');
      } else {
        window.history.pushState({}, '', '/myspace?tab=my-items');
        window.dispatchEvent(new Event('popstate'));
      }
    } catch (err) {
      console.error('Error deleting listing:', err);
      setIsDeleting(false);
      showToast(`Could not delete "${itemTitle}". Please try again.`);
    }
  };

  const handleEditListing = () => {
    if (!product) return;
    const editId = product.id || product.slug;
    onNavigate(`/publish?edit=${editId}`);
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setSelectedImageIndex(0);
  }, [slug]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const [submittingReport, setSubmittingReport] = useState(false);

  const handleShare = () => {
    if (!product) return;
    const shareData = {
      title: product.title,
      text: `Check out this ${product.title} on SRMART`,
      url: window.location.href,
    };
    if (navigator.share) {
      navigator.share(shareData).catch(() => {});
    } else {
      navigator.clipboard.writeText(window.location.href);
      showToast('Link copied to clipboard! Share with your friends');
    }
  };

  const handleOpenReportModal = () => {
    if (!currentUser) {
      openAuthModal();
      return;
    }
    setReportModalOpen(true);
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    if (!currentUser) {
      setReportModalOpen(false);
      openAuthModal();
      return;
    }
    if (!product || !product.id) {
      showToast("Listing error: Cannot submit report.");
      return;
    }

    setSubmittingReport(true);
    try {
      const res = await submitReport(product.id, reportReason, reportDescription);
      if (res && res.success !== false) {
        setReportModalOpen(false);
        setReportDescription('');
        showToast('Report submitted! Our campus moderation team will review it within 24 hours.');
      } else {
        showToast(res?.error || "Couldn't submit the report. Please try again.");
      }
    } catch (err) {
      showToast(err?.message || "Couldn't submit the report. Please try again.");
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleConfirmMarkSold = async () => {
    if (!product) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast("You're offline. Please check your connection and try again.");
      setConfirmSoldModalOpen(false);
      return;
    }
    try {
      await toggleSoldStatus(product.id);
      setConfirmSoldModalOpen(false);
      showToast(product.status === 'sold' ? 'Listing re-marked as Available! Photo cleanup has been cancelled.' : 'Listing marked as sold. Its photos will be automatically removed after 7 days. You can relist it anytime before then.');
    } catch (err) {
      setConfirmSoldModalOpen(false);
      showToast("Failed to update listing status. Please try again.");
    }
  };

  if (isDeleting) {
    return (
      <div className="min-h-screen bg-off-white pt-36 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="bg-[#0f110d] text-white p-8 rounded-[28px] border border-white/15 max-w-sm w-full shadow-2xl space-y-4 animate-fadeIn">
          <div className="w-12 h-12 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto" />
          <h3 className="font-unica text-xl uppercase tracking-wider text-white">Removing Listing...</h3>
          <p className="text-white/60 text-xs leading-relaxed">
            Deleting item from the campus marketplace and redirecting to your listings...
          </p>
        </div>
      </div>
    );
  }

  if (fetching && !product) {
    return (
      <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="w-10 h-10 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-dark-grey text-sm font-medium">Loading listing details...</p>
      </div>
    );
  }

  if (fetchError && !product) {
    return (
      <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="max-w-md w-full mx-auto bg-[#0f110d] text-white rounded-[24px] border border-red-500/30 p-8 shadow-2xl space-y-4 animate-fadeIn">
          <div className="w-12 h-12 rounded-xl bg-red-500/15 border border-red-500/40 text-red-400 flex items-center justify-center mx-auto text-xl font-bold">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <line x1="12" y1="8" x2="12" y2="12"/>
              <line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
          </div>
          <h2 className="text-xl font-unica uppercase tracking-wider text-white">Couldn't Load Listing</h2>
          <p className="text-white/60 text-xs sm:text-sm">
            {fetchError}
          </p>
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={fetchListing}
              className="w-full sm:w-auto px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/browse')}
              className="w-full sm:w-auto px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white/90 font-medium text-xs uppercase tracking-wider rounded-full border border-white/15 transition-all cursor-pointer"
            >
              Browse Marketplace
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="max-w-md w-full mx-auto bg-[#0f110d] text-white rounded-[24px] border border-white/15 p-8 shadow-2xl space-y-4 animate-fadeIn">
          <div className="w-12 h-12 rounded-xl bg-white/10 border border-white/15 text-white/70 flex items-center justify-center mx-auto text-xl font-bold">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
          </div>
          <h2 className="text-xl font-unica uppercase tracking-wider text-white">Listing Not Found</h2>
          <p className="text-white/60 text-xs sm:text-sm">
            This listing may have been removed or is no longer available on the campus marketplace.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => onNavigate('/browse')}
              className="px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
            >
              Browse Other Listings
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-off-white pt-24 sm:pt-28 lg:pt-32 pb-24 relative">
      
      {/* Toast Alert Notification */}
      {toastMessage && (
        <div className="fixed top-24 left-1/2 -translate-x-1/2 z-50 bg-[#171914] text-white border border-[#70D100] px-6 py-3 rounded-full shadow-2xl flex items-center gap-3 animate-fadeIn text-xs sm:text-sm font-medium">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-[#70D100]">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <span>{toastMessage}</span>
        </div>
      )}





      {/* Standardized Mark Sold / Re-List Confirmation Modal */}
      {confirmSoldModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-unica text-xl text-white uppercase tracking-wider">
                {isSold ? 'Re-List Listing' : 'Mark As Sold'}
              </h3>
              <button
                onClick={() => setConfirmSoldModalOpen(false)}
                className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Content Body */}
            <div className="space-y-4 text-xs">
              <p className="text-white/80 leading-relaxed">
                {isSold
                  ? 'Are you sure you want to re-list this item? It will become AVAILABLE on the campus marketplace so buyers can chat with you.'
                  : 'Are you sure you want to mark this item as SOLD? Its photos will be automatically removed after 7 days. You can relist it anytime before then.'}
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setConfirmSoldModalOpen(false)}
                  className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmMarkSold}
                  className={`px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md ${
                    isSold
                      ? 'bg-[#70D100] text-black hover:bg-[#70D100]/90'
                      : 'bg-red-500 text-white hover:bg-red-600'
                  }`}
                >
                  {isSold ? 'Re-List Item' : 'Mark Sold'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Listing Confirmation Modal */}
      {confirmDeleteModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-unica text-xl text-red-400 uppercase tracking-wider">
                Delete Listing
              </h3>
              <button
                onClick={() => setConfirmDeleteModalOpen(false)}
                className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Content Body */}
            <div className="space-y-4 text-xs">
              <p className="text-white/80 leading-relaxed">
                Are you sure you want to permanently delete <strong className="text-white">"{product.title}"</strong>? This item will be removed permanently from SRMART.
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteModalOpen(false)}
                  className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleConfirmDelete}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Compact Aesthetic Report Modal Popup */}
      {reportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-unica text-xl text-white uppercase tracking-wider">
                Report Listing
              </h3>
              <button
                onClick={() => setReportModalOpen(false)}
                className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSubmitReport} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-white/60 mb-2 font-mono text-[11px] uppercase tracking-wider">
                  Reason for report
                </label>
                <div className="space-y-1.5">
                  {[
                    'Spam or misleading information',
                    'Inappropriate content or language',
                    'Prohibited or counterfeit item',
                    'Fake listing or scam',
                    'Other campus safety concern',
                  ].map((reason) => (
                    <label
                      key={reason}
                      onClick={() => setReportReason(reason)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border cursor-pointer transition-all ${
                        reportReason === reason
                          ? 'bg-[#70D100]/10 border-[#70D100] text-white'
                          : 'bg-[#171914] border-white/10 text-white/70 hover:border-white/20 hover:text-white'
                      }`}
                    >
                      <input
                        type="radio"
                        name="reportReason"
                        checked={reportReason === reason}
                        onChange={() => setReportReason(reason)}
                        className="w-3.5 h-3.5 accent-[#70D100] cursor-pointer"
                      />
                      <span className="font-medium text-xs">{reason}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-white/60 mb-1 font-mono text-[11px] uppercase tracking-wider">
                  Description *
                </label>
                <textarea
                  value={reportDescription}
                  onChange={(e) => setReportDescription(e.target.value)}
                  placeholder="Please describe the reason for reporting this item..."
                  rows="2"
                  required
                  className="w-full bg-[#171914] border border-white/15 rounded-lg p-2.5 text-white placeholder:text-white/30 outline-none focus:border-[#70D100] resize-none text-xs transition-colors"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setReportModalOpen(false)}
                  className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReport}
                  className="px-5 py-2 bg-[#70D100] text-black font-bold uppercase text-[11px] tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submittingReport ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* FULL-SIZE IMAGE LIGHTBOX POPUP MODAL WITH MULTI-IMAGE SCROLL */}
      {isLightboxOpen && (
        <div 
          className="fixed inset-0 z-50 bg-black/95 backdrop-blur-md flex flex-col items-center justify-between p-3 sm:p-6 animate-fadeIn select-none"
          onClick={() => setIsLightboxOpen(false)}
        >
          {/* Header Controls */}
          <div 
            className="w-full max-w-5xl flex items-center justify-between z-10 py-2 px-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5">
              <span className="font-unica text-lg sm:text-xl text-white tracking-wider truncate max-w-[180px] sm:max-w-md">
                {product.title}
              </span>
              {productImages.length > 1 && (
                <span className="text-[11px] font-mono text-[#70D100] bg-white/10 px-2.5 py-1 rounded-full border border-white/15">
                  {selectedImageIndex + 1} / {productImages.length}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setIsLightboxOpen(false)}
              className="text-white/70 hover:text-white p-2.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 backdrop-blur-md transition-all cursor-pointer flex items-center justify-center shadow-lg"
              aria-label="Close image popup"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {/* Central Image Viewport with Previous & Next Navigation */}
          <div 
            className="relative w-full max-w-5xl flex-1 flex items-center justify-center my-auto min-h-0"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {/* Previous Button */}
            {productImages.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : productImages.length - 1));
                }}
                className="absolute left-2 sm:left-4 z-20 p-3 sm:p-3.5 rounded-full bg-black/60 hover:bg-black/90 text-white/80 hover:text-white border border-white/20 backdrop-blur-md transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95"
                aria-label="Previous image"
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
            )}

            {/* Main Pop-up Image */}
            <div className="relative max-h-[72vh] sm:max-h-[78vh] max-w-full flex items-center justify-center p-2">
              <img
                src={activeImage}
                alt={`${product.title} - View ${selectedImageIndex + 1}`}
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = '/images/placeholder.svg';
                }}
                className="max-h-[72vh] sm:max-h-[78vh] max-w-full w-auto h-auto object-contain rounded-2xl shadow-2xl border border-white/10"
              />
            </div>

            {/* Next Button */}
            {productImages.length > 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : 0));
                }}
                className="absolute right-2 sm:right-4 z-20 p-3 sm:p-3.5 rounded-full bg-black/60 hover:bg-black/90 text-white/80 hover:text-white border border-white/20 backdrop-blur-md transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95"
                aria-label="Next image"
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            )}
          </div>

          {/* Footer Multiple Images Scrollable Strip */}
          {productImages.length > 1 && (
            <div 
              className="w-full max-w-2xl z-10 py-2 px-2"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2.5 overflow-x-auto scrollbar-none py-2 px-3 bg-black/60 backdrop-blur-md rounded-2xl border border-white/15 mx-auto justify-start sm:justify-center">
                {productImages.map((img, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedImageIndex(idx)}
                    className={`relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
                      selectedImageIndex === idx
                        ? 'border-[#70D100] scale-105 shadow-[0_0_12px_rgba(112,209,0,0.5)]'
                        : 'border-white/20 opacity-50 hover:opacity-100 hover:border-white/50'
                    }`}
                  >
                    <img
                      src={img}
                      alt={`Thumbnail ${idx + 1}`}
                      onError={(e) => {
                        e.target.onerror = null;
                        e.target.src = '/images/placeholder.svg';
                      }}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Mobile Quick Back Navigation */}
        <div className="flex sm:hidden items-center justify-between gap-3 mb-4">
          <button
            onClick={() => onNavigate('/browse')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/5 hover:bg-black/10 text-black text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer active:scale-95"
            aria-label="Back to browse"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            <span>Back</span>
          </button>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#70D100] px-2.5 py-0.5 rounded-full bg-[#70D100]/15 border border-[#70D100]/30 truncate max-w-[160px]">
            {product.category}
          </span>
        </div>

        {/* Desktop Breadcrumb Navigation */}
        <div className="hidden sm:flex items-center gap-2 text-xs text-dark-grey/80 mb-6 font-medium">
          <button onClick={() => onNavigate('/browse')} className="hover:text-black transition-colors cursor-pointer">
            Marketplace
          </button>
          <span>/</span>
          <button
            onClick={() => {
              setSelectedCategory(product.category);
              onNavigate('/browse');
            }}
            className="text-black/50 hover:text-black transition-colors cursor-pointer"
          >
            {product.category}
          </button>
          <span>/</span>
          <span className="text-black truncate max-w-[200px]">{product.title}</span>
        </div>

        {/* MAIN PRODUCT DETAIL GRID */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start mb-16">
          
          {/* LEFT: GALLERY (7 columns on desktop) */}
          <div className="lg:col-span-7 space-y-4">
            {/* Main Display Image */}
            <div 
              onClick={() => setIsLightboxOpen(true)}
              style={
                cardAspectRatio
                  ? {
                      aspectRatio: `${cardAspectRatio}`,
                      width: cardAspectRatio < 1.0 
                        ? `min(100%, calc(min(82vh, 760px) * ${cardAspectRatio}))` 
                        : cardAspectRatio <= 1.08
                        ? `min(100%, calc(min(75vh, 560px) * ${cardAspectRatio}))`
                        : `min(100%, calc(min(72vh, 520px) * ${cardAspectRatio}))`,
                      maxHeight: cardAspectRatio < 1.0 ? '82vh' : cardAspectRatio <= 1.08 ? '75vh' : '72vh',
                    }
                  : { maxHeight: '75vh' }
              }
              className={`relative mx-auto rounded-[22px] overflow-hidden bg-[#0c0e0a] border border-white/10 shadow-2xl group transition-all duration-300 ease-out cursor-zoom-in flex items-center justify-center ${
                !cardAspectRatio ? 'w-full' : ''
              }`}
            >
              <img
                src={activeImage}
                alt={product.title}
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.target;
                  if (naturalHeight && naturalWidth) {
                    const rawRatio = naturalWidth / naturalHeight;
                    setCardAspectRatio(Math.max(0.4, Math.min(2.5, rawRatio)));
                    setIsPortrait(naturalHeight > naturalWidth);
                  }
                }}
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = '/images/placeholder.svg';
                }}
                className="w-full h-full object-contain block transition-transform duration-500 group-hover:scale-[1.015]"
              />

              {/* Multiple Images Counter Pill */}
              {productImages.length > 1 && (
                <div className="absolute top-3.5 left-3.5 z-20 bg-black/65 backdrop-blur-md text-white/90 text-[11px] font-mono font-medium px-2.5 py-1 rounded-full border border-white/20 shadow-md pointer-events-none">
                  {selectedImageIndex + 1} / {productImages.length}
                </div>
              )}

              {/* Forward and Backward Navigation Arrows */}
              {productImages.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : productImages.length - 1));
                    }}
                    className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100"
                    aria-label="Previous image"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : 0));
                    }}
                    className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100"
                    aria-label="Next image"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </button>
                </>
              )}

              {/* Click to expand hover badge */}
              <div className="absolute bottom-3.5 right-3.5 z-10 opacity-0 group-hover:opacity-100 transition-opacity bg-black/60 backdrop-blur-md text-white text-[11px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5 border border-white/20 shadow-md pointer-events-none">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                </svg>
                <span>Click to Expand</span>
              </div>

              {isSold && (
                <div className="absolute inset-0 z-20 bg-black/60 backdrop-blur-sm flex items-center justify-center">
                  <span className="font-unica text-4xl text-red-400 uppercase tracking-widest px-6 py-2 border-2 border-red-400 rounded-xl rotate-[-6deg]">
                    SOLD OUT
                  </span>
                </div>
              )}
            </div>

            {/* Thumbnail Row */}
            {productImages.length > 1 && (
              <div className={`flex gap-3 overflow-x-auto pb-2 scrollbar-none ${isPortrait ? 'max-w-[500px] mx-auto' : ''}`}>
                {productImages.map((img, idx) => (
                  <button
                    key={idx}
                    onClick={() => setSelectedImageIndex(idx)}
                    className={`relative w-20 h-20 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
                      selectedImageIndex === idx
                        ? 'border-[#70D100] scale-105 shadow-md'
                        : 'border-black/10 opacity-60 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={img}
                      alt={`Thumbnail ${idx + 1}`}
                      onError={(e) => {
                        e.target.onerror = null;
                        e.target.src = '/images/placeholder.svg';
                      }}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* RIGHT: DETAILS & ACTIONS (5 columns on desktop) */}
          <div className="lg:col-span-5 bg-[#0f110d] rounded-2xl lg:rounded-[24px] border border-white/15 p-4 sm:p-5 lg:p-8 text-white shadow-xl lg:shadow-2xl space-y-3.5 lg:space-y-6">
            
            {/* Category, Share, Report Menu & Status */}
            <div className="flex items-center justify-between gap-2">
              <span className="px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[11px] lg:text-xs font-semibold uppercase tracking-wider bg-white/10 text-white/90 border border-white/20">
                {product.category}
              </span>

              <div className="flex items-center gap-1.5 lg:gap-2">
                {/* 🔗 Share Listing Button */}
                <button
                  onClick={handleShare}
                  className="p-1.5 lg:p-2 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white border border-white/15 transition-all cursor-pointer shadow-sm group"
                  title="Share listing"
                  aria-label="Share listing"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="group-hover:scale-110 transition-transform">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                </button>

                {/* Direct Report Icon Button - ONLY for non-owners */}
                {!isOwner && (
                  <button
                    onClick={handleOpenReportModal}
                    className="p-1.5 lg:p-2 rounded-full bg-white/10 hover:bg-red-500/20 text-white/80 hover:text-red-400 border border-white/15 hover:border-red-500/40 transition-all cursor-pointer shadow-sm group"
                    title="Report listing"
                    aria-label="Report listing"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="group-hover:scale-110 transition-transform">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                      <line x1="4" y1="22" x2="4" y2="15" />
                    </svg>
                  </button>
                )}

                <span className={`px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[11px] lg:text-xs font-semibold uppercase tracking-wider border ${
                  isSold 
                    ? 'bg-red-500/20 text-red-400 border-red-500/40' 
                    : 'bg-[#70D100]/20 text-[#70D100] border-[#70D100]/40'
                }`}>
                  {isSold ? 'Sold' : product.condition}
                </span>
              </div>
            </div>

            {/* Title & Price */}
            <div>
              <h1 className="text-xl sm:text-2xl lg:text-3xl font-semibold lg:font-medium leading-snug lg:leading-tight text-white mb-1.5 lg:mb-3">
                {product.title}
              </h1>
              <div className="font-unica text-3xl sm:text-4xl text-[#70D100] font-normal flex items-baseline">
                <span>₹{product.price.toLocaleString('en-IN')}</span>
                {product.category === 'Flat Deals' && (
                  <span className="text-sm text-white/70 font-sans tracking-normal ml-2 font-normal">
                    / month (Rent)
                  </span>
                )}
                {product.negotiable && (
                  <span className="text-xs text-white/50 font-supreme ml-2.5 font-normal">
                    (Negotiable)
                  </span>
                )}
              </div>

              {/* Flat Deals Quick Info Chips */}
              {product.category === 'Flat Deals' && (
                <div className="flex flex-wrap items-center gap-1.5 mt-2 pt-1">
                  {(product.brokerage !== undefined && product.brokerage !== null) && (
                    <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                      Number(product.brokerage) === 0 || String(product.brokerage).toLowerCase().includes('zero') || String(product.brokerage).toLowerCase().includes('no')
                        ? 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40'
                        : 'bg-white/10 text-white/80 border border-white/15'
                    }`}>
                      {Number(product.brokerage) === 0 || String(product.brokerage).toLowerCase().includes('zero') || String(product.brokerage).toLowerCase().includes('no')
                        ? 'Zero Brokerage'
                        : !isNaN(Number(product.brokerage))
                          ? `Brokerage: ₹${Number(product.brokerage).toLocaleString('en-IN')}`
                          : product.brokerage}
                    </span>
                  )}
                  {product.securityDeposit !== undefined && product.securityDeposit !== null && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                      Security: {product.securityDeposit === 0 ? 'Nil' : `₹${product.securityDeposit.toLocaleString('en-IN')}`}
                    </span>
                  )}
                  {product.peopleCount && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/10 text-white/80 border border-white/15">
                      {product.peopleCount}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Description */}
            <div className="pt-2 border-t border-white/10">
              <h4 className="text-[10px] lg:text-xs uppercase tracking-wider text-white/40 lg:text-white/50 mb-1 lg:mb-2 font-mono lg:font-sans font-medium">Description</h4>
              <p className="text-xs sm:text-sm lg:text-sm text-white/80 leading-relaxed whitespace-pre-line">
                {product.description}
              </p>
            </div>

            {/* Seller Info Card */}
            <div
              onClick={() => openUserProfileModal({ ...product.seller, id: product.seller?.id || product.seller_id, name: displaySellerName, year: displaySellerYear, department: displaySellerDepartment, avatar: sellerAvatar })}
              className="bg-[#171914] hover:bg-[#1f221a] transition-all rounded-xl lg:rounded-2xl p-2.5 sm:p-3 lg:p-4 border border-white/10 hover:border-[#70D100]/40 flex items-center justify-between cursor-pointer group shadow-sm"
              title="Click to view seller profile"
            >
              <div className="flex items-center gap-2.5 lg:gap-3 min-w-0">
                <div className="w-8 h-8 lg:w-10 lg:h-10 rounded-full bg-[#70D100]/20 text-[#70D100] font-bold text-sm lg:text-base flex items-center justify-center border border-[#70D100]/30 select-none overflow-hidden relative flex-shrink-0 group-hover:scale-105 transition-transform">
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
                <div className="min-w-0">
                  <h4 className="font-medium text-xs sm:text-sm lg:text-sm text-white group-hover:text-[#70D100] transition-colors truncate">
                    {displaySellerName}
                  </h4>
                </div>
              </div>
              <span className="text-[9px] lg:text-[10px] uppercase font-bold tracking-wider text-[#70D100] px-2.5 py-1 lg:px-3 lg:py-1.5 rounded-full bg-[#70D100]/10 border border-[#70D100]/20 group-hover:bg-[#70D100] group-hover:text-black transition-all whitespace-nowrap shrink-0">
                View Profile
              </span>
            </div>

            {/* Core Info Badges - Clean Date Logic */}
            <div className="grid grid-cols-2 gap-2 lg:gap-3 text-xs">
              <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">
                  {product.category === 'Flat Deals' ? 'Flat Location' : 'Pickup Location'}
                </span>
                <span className="font-medium lg:font-semibold text-xs sm:text-sm text-white truncate block mt-0.5">{product.pickupLocation || (product.category === 'Flat Deals' ? 'Flat Location' : 'Main Campus')}</span>
              </div>
              
              {/* Only show Listed Date, or show Last Updated if listing was edited */}
              <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">
                  {product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? 'Last Updated' : 'Listed Date'}
                </span>
                <span className={`font-medium lg:font-semibold text-xs sm:text-sm block mt-0.5 ${product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? 'text-[#70D100]' : 'text-white'}`}>
                  {product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? product.lastUpdated : (product.listedDate || 'Recently')}
                </span>
              </div>
            </div>

            {/* CTAs */}
            <div>
              {/* MOBILE WEB APP: Compact streamlined action row */}
              <div className="block lg:hidden pt-1.5">
                {isOwner ? (
                  <div className="space-y-2">
                    <button
                      onClick={() => openOwnerRequestsForProduct(product)}
                      className="w-full py-2.5 sm:py-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs sm:text-sm rounded-xl uppercase tracking-wider transition-all cursor-pointer shadow-lg flex items-center justify-center gap-2 active:scale-[0.99]"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                      </svg>
                      <span>View Requests</span>
                    </button>

                    <div className="flex gap-2">
                      <button
                        onClick={handleEditListing}
                        className="flex-1 py-2 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/40 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                        title="Edit listing details"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                        <span>Edit</span>
                      </button>

                      <button
                        onClick={() => setConfirmSoldModalOpen(true)}
                        className="flex-1 py-2 bg-white/5 text-white/90 hover:text-white border border-white/20 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                        title="Mark item status"
                      >
                        <span>{isSold ? 'Re-List' : 'Mark Sold'}</span>
                      </button>

                      <button
                        onClick={() => setConfirmDeleteModalOpen(true)}
                        className="px-3.5 py-2 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                        title="Delete listing permanently"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    {!isSold ? (
                      <button
                        onClick={() => openChatForProduct(product)}
                        className="flex-1 py-2.5 sm:py-3 px-4 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs sm:text-sm rounded-xl uppercase tracking-wider transition-all cursor-pointer shadow-lg flex items-center justify-center gap-2 active:scale-[0.99]"
                      >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                        </svg>
                        <span>Chat with Seller</span>
                      </button>
                    ) : (
                      <button
                        disabled
                        className="flex-1 py-2.5 sm:py-3 px-4 bg-white/10 text-white/40 font-semibold text-xs sm:text-sm rounded-xl uppercase tracking-wider cursor-not-allowed text-center"
                      >
                        Item Sold
                      </button>
                    )}

                    <button
                      onClick={() => toggleSaveProduct(product.id)}
                      className={`py-2.5 sm:py-3 px-3.5 sm:px-4 rounded-xl text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer border flex items-center justify-center gap-1.5 shrink-0 active:scale-[0.98] ${
                        isSaved
                          ? 'bg-white text-black border-white shadow-md'
                          : 'bg-white/5 text-white border-white/20 hover:bg-white/10'
                      }`}
                      title={isSaved ? "Saved" : "Save Item"}
                      aria-label={isSaved ? "Saved" : "Save Item"}
                    >
                      <span className="text-sm">{isSaved ? '♥' : '♡'}</span>
                      <span className="hidden sm:inline">{isSaved ? 'Saved' : 'Save'}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* DESKTOP WEBSITE: Original spacious stacked layout */}
              <div className="hidden lg:block space-y-3 pt-2">
                {isOwner ? (
                  <button
                    onClick={() => openOwnerRequestsForProduct(product)}
                    className="w-full py-4 bg-[#70D100] text-black font-semibold text-sm rounded-[39px] uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-xl flex items-center justify-center gap-2"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>View Requests</span>
                  </button>
                ) : !isSold ? (
                  <button
                    onClick={() => openChatForProduct(product)}
                    className="w-full py-4 bg-[#70D100] text-black font-semibold text-sm rounded-[39px] uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-xl flex items-center justify-center gap-2"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    </svg>
                    <span>Chat with Seller</span>
                  </button>
                ) : (
                  <button
                    disabled
                    className="w-full py-4 bg-white/10 text-white/40 font-semibold text-sm rounded-[39px] uppercase tracking-wider cursor-not-allowed text-center"
                  >
                    Item Sold
                  </button>
                )}

                {/* Action Buttons Row */}
                {isOwner ? (
                  <div className="flex gap-2.5">
                    <button
                      onClick={handleEditListing}
                      className="flex-1 py-3 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/40 rounded-[39px] text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                      title="Edit listing details"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                      </svg>
                      <span>Edit</span>
                    </button>

                    <button
                      onClick={() => setConfirmSoldModalOpen(true)}
                      className="flex-1 py-3 bg-white/5 text-white/90 hover:text-white border border-white/20 rounded-[39px] text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                      title="Mark item status"
                    >
                      <span>{isSold ? 'Re-List' : 'Mark Sold'}</span>
                    </button>

                    <button
                      onClick={() => setConfirmDeleteModalOpen(true)}
                      className="px-4 py-3 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 rounded-[39px] text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                      title="Delete listing permanently"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                      </svg>
                      <span>Delete</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-3">
                    <button
                      onClick={() => toggleSaveProduct(product.id)}
                      className={`w-full py-3 rounded-[39px] text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer border flex items-center justify-center gap-2 ${
                        isSaved
                          ? 'bg-white text-black border-white'
                          : 'bg-white/5 text-white border-white/20 hover:bg-white/10'
                      }`}
                    >
                      <span>{isSaved ? '♥ Saved' : '♡ Save Item'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

          </div>
        </div>

        {/* SPECIFICATIONS & DETAILS TABLE (Dynamic according to Item Category) */}
        <div className="bg-white rounded-[24px] border border-black/10 p-6 sm:p-10 mb-16 shadow-md">
          <h3 className="text-xl sm:text-2xl font-medium text-black mb-6">
            Item Specifications
          </h3>

          <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6 text-sm">
            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">Category</span>
              <span className="font-semibold text-black">{product.category}</span>
            </div>

            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">Condition</span>
              <span className="font-semibold text-black">{product.condition}</span>
            </div>

            {/* Dynamic Specifications */}
            {product.brand && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Brand</span>
                <span className="font-semibold text-black">{product.brand}</span>
              </div>
            )}

            {product.model && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Model</span>
                <span className="font-semibold text-black">{product.model}</span>
              </div>
            )}

            {(product.projectCourse || product.projectType) && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Project Course</span>
                <span className="font-semibold text-black">{product.projectCourse || product.projectType}</span>
              </div>
            )}

            {product.components && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Components</span>
                <span className="font-semibold text-black">{product.components}</span>
              </div>
            )}

            {product.projectStatus && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Project Status</span>
                <span className="font-semibold text-black">{product.projectStatus}</span>
              </div>
            )}

            {(product.gearCount || product.engine) && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Engine Capacity</span>
                <span className="font-semibold text-black">{product.gearCount || product.engine}</span>
              </div>
            )}

            {product.age && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Age</span>
                <span className="font-semibold text-black">{product.age}</span>
              </div>
            )}

            {product.material && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Material</span>
                <span className="font-semibold text-black">{product.material}</span>
              </div>
            )}

            {product.dimensions && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Dimensions</span>
                <span className="font-semibold text-black">{product.dimensions}</span>
              </div>
            )}

            {product.size && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Size</span>
                <span className="font-semibold text-black">{product.size}</span>
              </div>
            )}

            {product.usageDuration && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Usage</span>
                <span className="font-semibold text-black">{product.usageDuration}</span>
              </div>
            )}

            {product.accessories && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Accessories</span>
                <span className="font-semibold text-black">{product.accessories}</span>
              </div>
            )}

            {/* Flat Deals Specifications */}
            {product.category === 'Flat Deals' && (
              <>
                {(product.brokerage !== undefined && product.brokerage !== null) && (
                  <div>
                    <span className="text-dark-grey/60 text-xs block uppercase font-medium">Brokerage</span>
                    <span className="font-semibold text-black">
                      {Number(product.brokerage) === 0 || String(product.brokerage).toLowerCase().includes('zero') || String(product.brokerage).toLowerCase().includes('no')
                        ? 'Zero Brokerage'
                        : !isNaN(Number(product.brokerage))
                          ? `₹${Number(product.brokerage).toLocaleString('en-IN')}`
                          : product.brokerage}
                    </span>
                  </div>
                )}

                {product.securityDeposit !== undefined && product.securityDeposit !== null && (
                  <div>
                    <span className="text-dark-grey/60 text-xs block uppercase font-medium">Security Deposit</span>
                    <span className="font-semibold text-black">
                      {product.securityDeposit === 0 ? 'Nil' : `₹${product.securityDeposit.toLocaleString('en-IN')}`}
                    </span>
                  </div>
                )}

                {product.peopleCount && (
                  <div>
                    <span className="text-dark-grey/60 text-xs block uppercase font-medium">BHK Configuration</span>
                    <span className="font-semibold text-black">{product.peopleCount}</span>
                  </div>
                )}
              </>
            )}

            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">
                {product.category === 'Flat Deals' ? 'Flat Location' : 'Pickup Spot'}
              </span>
              <span className="font-semibold text-black">{product.pickupLocation || (product.category === 'Flat Deals' ? 'Flat Location' : 'Main Campus')}</span>
            </div>

            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">
                {product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? 'Last Updated' : 'Listed Date'}
              </span>
              <span className={`font-semibold ${product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? 'text-[#3F7700]' : 'text-black'}`}>
                {product.isEdited || (product.lastUpdated && product.lastUpdated !== product.listedDate) ? product.lastUpdated : (product.listedDate || 'Recently')}
              </span>
            </div>
            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">Negotiable</span>
              <span className="font-semibold text-black">{product.negotiable ? 'Yes' : 'No'}</span>
            </div>
          </div>
        </div>

        {/* RELATED PRODUCTS ("More Like This") */}
        {relatedProducts.length > 0 && (
          <div>
            <div className="mb-8">
              <h3 className="text-2xl sm:text-3xl font-medium text-black">
                More like <span className="text-[#3F7700]">this</span>
              </h3>
              <p className="text-dark-grey text-sm mt-1">
                Other pre-loved items in {product.category}.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-6">
              {relatedProducts.map((relProd) => (
                <ProductCard key={relProd.id} product={relProd} onNavigate={onNavigate} />
              ))}
            </div>
          </div>
        )}

      </div>

      {/* STICKY MOBILE CONVERSION BAR (Visible on Mobile Screens Only) */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0f110d]/95 backdrop-blur-xl border-t border-white/10 px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-3 shadow-[0_-10px_30px_rgba(0,0,0,0.6)]">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-white/50 uppercase tracking-wider font-unica flex items-center gap-1.5">
            <span>Price</span>
            {product.negotiable && <span className="text-[#70D100] font-sans font-normal">(Neg)</span>}
          </div>
          <div className="font-unica text-2xl text-[#70D100] font-normal truncate">
            ₹{product.price.toLocaleString('en-IN')}
            {product.category === 'Flat Deals' && (
              <span className="text-xs text-white/60 font-sans ml-1">/mo</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={() => toggleSaveProduct(product.id)}
            className={`p-3 rounded-full border transition-all cursor-pointer ${
              isSaved
                ? 'bg-[#70D100] text-black border-[#70D100] shadow-[0_0_12px_rgba(112,209,0,0.4)]'
                : 'bg-white/10 text-white border-white/20 hover:bg-white/20'
            }`}
            aria-label={isSaved ? 'Unsave item' : 'Save item'}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill={isSaved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
              <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
            </svg>
          </button>

          {isOwner ? (
            <button
              onClick={() => openOwnerRequestsForProduct(product)}
              className="px-5 py-3 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg flex items-center gap-1.5 active:scale-95"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span>Requests</span>
            </button>
          ) : !isSold ? (
            <button
              onClick={() => openChatForProduct(product)}
              className="px-6 py-3 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg flex items-center gap-1.5 active:scale-95"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span>Chat Seller</span>
            </button>
          ) : (
            <button
              disabled
              className="px-6 py-3 bg-white/10 text-white/40 font-bold text-xs rounded-full uppercase tracking-wider cursor-not-allowed"
            >
              Sold Out
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
