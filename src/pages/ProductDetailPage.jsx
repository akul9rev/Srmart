import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useMarketplace, getDeletedListingIds, getCachedProfile } from '../context/MarketplaceContext';
import { listingService } from '../services/listingService';
import ProductCard from '../components/ProductCard';
import { useSEO } from '../hooks/useSEO';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { normalizeError } from '../utils/errorHandler';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import { sanitizeAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import ImageLightboxModal from '../components/ImageLightboxModal';
import BoostListingModal from '../components/BoostListingModal';
import { getActiveBoostInfo } from '../services/paymentService';
import { featureService } from '../services/featureService';
import { supabase } from '../lib/supabaseClient';

export default function ProductDetailPage({ slug, onNavigate }) {
  const {
    getProductBySlug,
    products,
    setProducts,
    savedProductIds,
    toggleSaveProduct,
    toggleSoldStatus,
    toggleReservedStatus,
    updateProduct,
    applyListingBoost,
    deleteListing,
    openChatForProduct,
    askStillAvailable,
    submitReport,
    openAuthModal,
    currentUser,
    isSupabaseConfigured,
    toggleChatDrawer,
    openOwnerRequestsForProduct,
    setSelectedCategory,
    setSearchQuery,
    openUserProfileModal,
    isListingReported,
    refreshUserData,
    isOnline,
    refreshListings,
  } = useMarketplace();

  const initialProduct = getProductBySlug(slug);
  const [asyncProduct, setAsyncProduct] = useState(null);
  const [asyncRelatedProducts, setAsyncRelatedProducts] = useState([]);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState(null);
  const [fetchAttempted, setFetchAttempted] = useState(false);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportReason, setReportReason] = useState('Spam or misleading information');
  const [reportDescription, setReportDescription] = useState('');
  const [toastMessage, setToastMessage] = useState(null);
  const [confirmSoldModalOpen, setConfirmSoldModalOpen] = useState(false);
  const [confirmDeleteModalOpen, setConfirmDeleteModalOpen] = useState(false);
  const [boostModalOpen, setBoostModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isMarkingSold, setIsMarkingSold] = useState(false);
  const isMarkingSoldRef = useRef(false);
  const [cardAspectRatio, setCardAspectRatio] = useState(null);
  const [isPortrait, setIsPortrait] = useState(false);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [submittingReport, setSubmittingReport] = useState(false);
  const submittingReportRef = useRef(false);
  const [isDescExpanded, setIsDescExpanded] = useState(false);
  const [priceAlertTarget, setPriceAlertTarget] = useState('');
  const [existingPriceAlert, setExistingPriceAlert] = useState(null);
  const [isSavingAlert, setIsSavingAlert] = useState(false);
  const [isReserving, setIsReserving] = useState(false);
  const [isAskingAvail, setIsAskingAvail] = useState(false);
  const [savedSearchDone, setSavedSearchDone] = useState(false);
  const [isSavingSearch, setIsSavingSearch] = useState(false);
  const touchStartXRef = useRef(null);
  const touchStartYRef = useRef(null);

  const handleNav = (path) => {
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const handleBack = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    try {
      sessionStorage.setItem('srmart_returning_from_product', 'true');
      sessionStorage.setItem('srmart_last_exited_path', window.location.pathname);
      const isAuthPath = (p) => /^\/(login|register|signup|auth|forgot-password|reset-password)/i.test(String(p || '').split('?')[0]);
      const prev = sessionStorage.getItem('srmart_prev_path');
      if (prev && !prev.startsWith('/product/') && !isAuthPath(prev)) {
        handleNav(prev);
        return;
      }
    } catch {}

    handleNav('/browse');
  };

  const handleMarketplaceClick = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (typeof setSelectedCategory === 'function') {
      setSelectedCategory('All');
    }
    if (typeof setSearchQuery === 'function') {
      setSearchQuery('');
    }
    try {
      sessionStorage.removeItem('srmart_selected_category');
      sessionStorage.removeItem('srmart_search_query');
      sessionStorage.removeItem('srmart_browse_scroll_pos');
    } catch {}
    handleNav('/browse');
  };

  const handleCategoryClick = (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    const rawCat = product?.category && product.category !== 'Item' ? product.category : 'All';
    if (typeof setSelectedCategory === 'function') {
      setSelectedCategory(rawCat);
    }
    if (typeof setSearchQuery === 'function') {
      setSearchQuery('');
    }
    try {
      if (rawCat !== 'All') {
        sessionStorage.setItem('srmart_selected_category', rawCat);
      } else {
        sessionStorage.removeItem('srmart_selected_category');
      }
      sessionStorage.removeItem('srmart_search_query');
      sessionStorage.removeItem('srmart_browse_scroll_pos');
    } catch {}
    if (rawCat && rawCat !== 'All') {
      handleNav(`/browse?category=${encodeURIComponent(rawCat)}`);
    } else {
      handleNav('/browse');
    }
  };

  const detailRequest = useRef(0);
  const fetchListing = (bypassCache = false) => {
    if (!slug) return;
    const request = ++detailRequest.current;
    setFetching(true);
    setFetchError(null);
    listingService
      .getListingBySlug(slug, bypassCache)
      .then((fetched) => {
        if (request !== detailRequest.current) return;
        if (fetched && fetched.status !== 'deleted') {
          setAsyncProduct(fetched);
          setFetchError(null);
          if (fetched.id && typeof setProducts === 'function') {
            setProducts((prev) =>
              prev.map((p) =>
                p.id === fetched.id || p.slug === fetched.slug
                  ? { ...p, ...fetched, status: fetched.status }
                  : p
              )
            );
          }
        } else {
          setAsyncProduct(null);
          // If listing was deleted or purged from Supabase, evict from local feed so it doesn't linger
          if (typeof setProducts === 'function') {
            setProducts((prev) =>
              prev.filter((p) => p.slug !== slug && p.id !== slug && (!fetched || p.id !== fetched.id))
            );
          }
        }
      })
      .catch((err) => {
        if (request !== detailRequest.current) return;
        console.error('Error fetching listing by slug:', err);
        const normalized = normalizeError(err, 'listing');
        setFetchError(normalized.message || "Couldn't load listing. Please check your connection and try again.");
      })
      .finally(() => {
        if (request !== detailRequest.current) return;
        setFetching(false);
        setFetchAttempted(true);
      });
  };

  const prevSlugRef = useRef(slug);
  const safeDecode = (val) => {
    try {
      return decodeURIComponent(String(val));
    } catch {
      return String(val);
    }
  };

  useEffect(() => {
    return () => {
      try {
        sessionStorage.setItem('srmart_last_exited_path', window.location.pathname);
        sessionStorage.setItem('srmart_returning_from_product', 'true');
      } catch (e) {}
    };
  }, []);

  useEffect(() => {
    const isNewSlug = prevSlugRef.current !== slug;
    if (isNewSlug) {
      prevSlugRef.current = slug;
      window.scrollTo({ top: 0, behavior: 'instant' });
      setSelectedImageIndex(0);
      setCardAspectRatio(null);
      setIsDescExpanded(false);
      setAsyncProduct(null);
      setFetchError(null);
      setFetchAttempted(false);
    }
    const delIds = getDeletedListingIds();
    const cleanSlug = String(slug || '').toLowerCase();
    if (delIds.has(cleanSlug) || (slug && delIds.has(safeDecode(slug).toLowerCase()))) {
      setFetchAttempted(true);
      return;
    }
    if (isSupabaseConfigured && slug) {
      const activeLive = getProductBySlug(slug);
      const shouldBypass = Boolean(activeLive?.isEdited || isNewSlug);
      fetchListing(shouldBypass);
    } else {
      setFetchAttempted(true);
    }
    return () => { detailRequest.current += 1; };
  }, [slug, isSupabaseConfigured]);

  const liveProduct = getProductBySlug(slug);
  const isNotFoundInDb = Boolean(isSupabaseConfigured && fetchAttempted && !asyncProduct && !fetchError);
  const decodedSlug = slug ? safeDecode(slug).toLowerCase() : '';
  const slugLower = String(slug || '').toLowerCase();
  const matchesAsyncProduct = Boolean(
    asyncProduct && (
      String(asyncProduct.slug || '').toLowerCase() === slugLower ||
      String(asyncProduct.slug || '').toLowerCase() === decodedSlug ||
      String(asyncProduct.id || '').toLowerCase() === slugLower
    )
  );

  const rawProduct = isNotFoundInDb
    ? null
    : matchesAsyncProduct
      ? {
          ...asyncProduct,
          ...(liveProduct?.isEdited && liveProduct.images && liveProduct.images.length > 0
            ? {
                images: liveProduct.images,
                image: liveProduct.image,
                coverImage: liveProduct.coverImage,
                cover_image_url: liveProduct.cover_image_url || liveProduct.coverImage,
              }
            : {}),
          status: liveProduct?.status || asyncProduct.status,
          sold_at: liveProduct?.sold_at !== undefined ? liveProduct.sold_at : asyncProduct.sold_at,
          auto_delete_at: liveProduct?.auto_delete_at !== undefined ? liveProduct.auto_delete_at : asyncProduct.auto_delete_at,
          boost_tier: liveProduct?.boost_tier || asyncProduct.boost_tier || null,
          boosted_until: liveProduct?.boosted_until || asyncProduct.boosted_until || null,
          photos_purged: liveProduct?.photos_purged !== undefined ? liveProduct.photos_purged : asyncProduct.photos_purged,
          isDeleted: Boolean(asyncProduct.isDeleted || liveProduct?.isDeleted),
        }
      : (liveProduct || initialProduct);
  const deletedIds = getDeletedListingIds();
  const isDeletedLocally = Boolean(
    rawProduct?.isDeleted ||
    (slug && (deletedIds.has(String(slug).toLowerCase()) || deletedIds.has(safeDecode(slug).toLowerCase()))) ||
    (rawProduct?.id && deletedIds.has(String(rawProduct.id).toLowerCase())) ||
    (rawProduct?.slug && deletedIds.has(String(rawProduct.slug).toLowerCase()))
  );
  const product = isDeletedLocally ? null : rawProduct;

  const shouldShowUpdated = (prod) => {
    if (!prod) return false;
    const isSold = prod.status === 'sold' || prod.status === 'archived' || Boolean(prod.sold_at);
    if (isSold) return false; // Sold items always display listed date, never updated
    if (!prod.lastUpdated) return false;
    return Boolean(
      prod.isEdited ||
      prod.user_edited === true ||
      prod.specifications?.user_edited === true ||
      prod.specifications?.user_edited_at ||
      prod.specifications?.is_edited === true
    );
  };


  // Tab visibility revalidation: re-sync latest status whenever tab becomes active (throttled with 2-min cooldown)
  const lastVisibilityFetchRef = useRef(Date.now());
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && slug && isSupabaseConfigured) {
        const now = Date.now();
        if (now - lastVisibilityFetchRef.current < 300000) return;
        lastVisibilityFetchRef.current = now;
        listingService
          .getListingBySlug(slug, true)
          .then((fresh) => {
            if (fresh && fresh.id) {
              setAsyncProduct((prev) => (prev ? { ...prev, ...fresh } : fresh));
              if (typeof setProducts === 'function') {
                setProducts((prev) =>
                  prev.map((p) => (p.id === fresh.id || p.slug === fresh.slug ? { ...p, ...fresh } : p))
                );
              }
            }
          })
          .catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [slug, isSupabaseConfigured, setProducts]);

  // Live listener for real-time updates while on this product's page
  useEffect(() => {
    const handleLiveSync = (e) => {
      const data = e.detail;
      if (data?.action === 'DELETE') {
        const deletedId = String(data.listingId || '').toLowerCase();
        const matchesThis =
          deletedId === String(product?.id || '').toLowerCase() ||
          deletedId === String(product?.slug || '').toLowerCase() ||
          deletedId === String(slug || '').toLowerCase();
        if (matchesThis) {
          setAsyncProduct(null);
          setFetchError('This listing has been removed by the seller or campus moderation.');
        }
        // Purge immediately from related products ("More like this")
        setAsyncRelatedProducts((prev) =>
          (prev || []).filter((p) => p && String(p.id).toLowerCase() !== deletedId && String(p.slug || '').toLowerCase() !== deletedId)
        );
        return;
      }
      if (data?.action === 'STATUS' && data.listingId) {
        const idStr = String(data.listingId).toLowerCase();
        const matchesThis =
          idStr === String(product?.id || '').toLowerCase() ||
          idStr === String(product?.slug || '').toLowerCase() ||
          idStr === String(slug || '').toLowerCase();
        if (matchesThis) {
          setAsyncProduct((prev) => (prev ? {
            ...prev,
            status: data.status,
            sold_at: data.sold_at !== undefined ? data.sold_at : prev.sold_at,
            auto_delete_at: data.auto_delete_at !== undefined ? data.auto_delete_at : prev.auto_delete_at,
            photos_purged: data.photos_purged !== undefined ? data.photos_purged : prev.photos_purged,
          } : prev));
          if (typeof setProducts === 'function') {
            setProducts((prev) =>
              prev.map((p) => (p.id === data.listingId || p.slug === data.listingId ? {
                ...p,
                status: data.status,
                sold_at: data.sold_at !== undefined ? data.sold_at : p.sold_at,
                auto_delete_at: data.auto_delete_at !== undefined ? data.auto_delete_at : p.auto_delete_at,
                photos_purged: data.photos_purged !== undefined ? data.photos_purged : p.photos_purged,
              } : p))
            );
          }
        }
        // If status changed to sold, deleted, or hidden, purge immediately from "More like this"
        if (data.status === 'sold' || data.status === 'deleted' || data.status === 'hidden' || data.status === 'archived') {
          setAsyncRelatedProducts((prev) =>
            (prev || []).filter((p) => p && String(p.id).toLowerCase() !== idStr && String(p.slug || '').toLowerCase() !== idStr)
          );
        }
        return;
      }
      if (data?.action === 'UPDATE' && data.listing) {
        const item = data.listing;
        const matchesThis =
          String(item.id).toLowerCase() === String(product?.id || '').toLowerCase() ||
          String(item.slug || '').toLowerCase() === String(product?.slug || '').toLowerCase() ||
          String(item.slug || '').toLowerCase() === String(slug || '').toLowerCase() ||
          String(item.id).toLowerCase() === String(slug || '').toLowerCase();
        if (matchesThis) {
          setAsyncProduct((prev) => {
            if (!prev) return item;
            const rawFirst = Array.isArray(item.images) && item.images[0];
            const firstImg = typeof rawFirst === 'string' ? rawFirst : (rawFirst?.image_url || '');
            const hasNewImgs =
              Array.isArray(item.images) &&
              item.images.length > 0 &&
              firstImg &&
              !firstImg.includes('placeholder');
            const rawListingImg = item.image;
            const safeListingImg = typeof rawListingImg === 'string' ? rawListingImg : (rawListingImg?.image_url || firstImg || '');
            const safePrevImg = typeof prev.image === 'string' ? prev.image : (prev.image?.image_url || '');
            return {
              ...prev,
              ...item,
              images: hasNewImgs ? item.images : (prev.images || item.images),
              image: hasNewImgs ? (safeListingImg || firstImg) : (safePrevImg || safeListingImg),
            };
          });
        }
        // If the updated item is sold, deleted, or hidden, purge immediately from "More like this"
        const isSoldOrDeleted = item.status === 'sold' || item.status === 'deleted' || item.status === 'hidden' || item.status === 'archived' || Boolean(item.isDeleted) || Boolean(item.sold_at);
        if (isSoldOrDeleted) {
          setAsyncRelatedProducts((prev) =>
            (prev || []).filter((p) => p && String(p.id).toLowerCase() !== String(item.id).toLowerCase() && String(p.slug || '').toLowerCase() !== String(item.slug || '').toLowerCase())
          );
        } else {
          setAsyncRelatedProducts((prev) =>
            (prev || []).map((p) => (p && (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug))) ? { ...p, ...item } : p)
          );
        }
      }
    };

    window.addEventListener('srmart_listing_sync', handleLiveSync);
    return () => window.removeEventListener('srmart_listing_sync', handleLiveSync);
  }, [slug, product?.id, product?.slug, setProducts]);

  const isOwner = Boolean(
    currentUser?.id &&
    product &&
    (
      (product.seller?.id && (currentUser.id === product.seller.id || String(currentUser.id) === String(product.seller.id))) ||
      (product.seller_id && (currentUser.id === product.seller_id || String(currentUser.id) === String(product.seller_id)))
    )
  );

  const sellerId = product?.seller?.id || product?.seller_id;
  const cachedProfile = sellerId ? getCachedProfile(sellerId) : null;

  const displaySellerName =
    (product?.seller?.name && product.seller.name !== 'SRM Student' ? product.seller.name : null) ||
    (isOwner && (currentUser?.name || currentUser?.full_name)) ||
    (cachedProfile?.name && cachedProfile.name !== 'SRM Student' ? cachedProfile.name : null) ||
    (cachedProfile?.full_name && cachedProfile.full_name !== 'SRM Student' ? cachedProfile.full_name : null) ||
    (product?.specifications?.seller_name && product.specifications.seller_name !== 'SRM Student' ? product.specifications.seller_name : null) ||
    product?.seller?.name ||
    'SRM Student';

  const displaySellerYear =
    (product?.seller?.year && product.seller.year !== 'Student' && product.seller.year !== '—' ? product.seller.year : null) ||
    (isOwner && (currentUser?.year || currentUser?.year_of_study)) ||
    (cachedProfile?.year && cachedProfile.year !== 'Student' && cachedProfile.year !== '—' ? cachedProfile.year : null) ||
    (cachedProfile?.year_of_study && cachedProfile.year_of_study !== 'Student' && cachedProfile.year_of_study !== '—' ? cachedProfile.year_of_study : null) ||
    (product?.specifications?.seller_year && product.specifications.seller_year !== 'Student' && product.specifications.seller_year !== '—' ? product.specifications.seller_year : null) ||
    product?.seller?.year ||
    'Student';

  const displaySellerDepartment =
    (product?.seller?.department && product.seller.department !== 'Engineering' && product.seller.department !== '—' ? product.seller.department : null) ||
    (isOwner && currentUser?.department) ||
    (cachedProfile?.department && cachedProfile.department !== 'Engineering' && cachedProfile.department !== '—' ? cachedProfile.department : null) ||
    (product?.specifications?.seller_department && product.specifications.seller_department !== 'Engineering' && product.specifications.seller_department !== '—' ? product.specifications.seller_department : null) ||
    (product?.seller?.department && product.seller.department !== 'Engineering' ? product.seller.department : '—');

  const rawSellerAvatar =
    (isOwner && currentUser?.avatar) ||
    product?.seller?.avatar ||
    product?.seller?.avatar_url ||
    cachedProfile?.avatar ||
    cachedProfile?.avatar_url ||
    null;
  const sellerAvatar = getOptimizedImageUrl(sanitizeAvatar(rawSellerAvatar));

  const anyDetailModalOpen = Boolean(confirmSoldModalOpen || confirmDeleteModalOpen || reportModalOpen);
  const detailModalRef = useRef(null);

  useModalFocusTrap(anyDetailModalOpen, detailModalRef, () => {
    setConfirmSoldModalOpen(false);
    setConfirmDeleteModalOpen(false);
    setReportModalOpen(false);
  });

  const [detailClock, setDetailClock] = useState(() => Date.now());
  useEffect(() => {
    const isItemSold = product && (product.status === 'sold' || product.status === 'archived');
    if (!isItemSold) return;
    const t = setInterval(() => setDetailClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [product?.status, product?.sold_at]);

  const isPastGracePeriod = (p) => {
    if (!p) return false;
    const s = String(p.status || '').toLowerCase().trim();
    if (s !== 'sold' && s !== 'archived') return false;

    const isPurged = p.photos_purged === true ||
      p.photos_purged === 'true' ||
      p.specifications?.photos_purged === true ||
      p.specifications?.photos_purged === 'true';
    if (isPurged) return true;

    const now = Date.now();
    if (p.auto_delete_at && new Date(p.auto_delete_at).getTime() <= now) return true;
    if (p.sold_at && (now - new Date(p.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000) return true;

    const firstImg = Array.isArray(p.images) && p.images.length > 0
      ? (typeof p.images[0] === 'string' ? p.images[0] : (p.images[0]?.image_url || ''))
      : '';
    const cover = typeof p.coverImage === 'string' ? p.coverImage : (typeof p.cover_image_url === 'string' ? p.cover_image_url : '');
    const specCover = typeof p.specifications?.coverImage === 'string' ? p.specifications.coverImage : (typeof p.specifications?.cover_image === 'string' ? p.specifications.cover_image : '');
    const singleImg = typeof p.image === 'string' ? p.image : '';

    const hasPhotos = (firstImg && !firstImg.includes('placeholder')) ||
      (cover && !cover.includes('placeholder')) ||
      (specCover && !specCover.includes('placeholder')) ||
      (singleImg && !singleImg.includes('placeholder'));

    if (!hasPhotos && Boolean(p.sold_at) && (now - new Date(p.sold_at).getTime()) > 60000) return true;
    return false;
  };

  const isSaved = Boolean(
    product &&
    !isPastGracePeriod(product) &&
    (
      (product.id && (savedProductIds || []).some((id) => String(id).toLowerCase() === String(product.id).toLowerCase())) ||
      (product.slug && (savedProductIds || []).some((id) => String(id).toLowerCase() === String(product.slug).toLowerCase()))
    )
  );

  const isSold = Boolean(
    product &&
    (
      String(product.status || '').toLowerCase().trim() === 'sold' ||
      String(product.status || '').toLowerCase().trim() === 'archived'
    )
  );

  const expiredSold = isPastGracePeriod(product);
  const isReserved = !isSold && Boolean(product?.specifications?.reserved);
  const bundleItems = Array.isArray(product?.specifications?.bundleItems)
    ? product.specifications.bundleItems.map((b) => String(b || '').trim()).filter(Boolean)
    : [];
  const isBundle = Boolean(product?.specifications?.isBundle || bundleItems.length > 0);
  const canSplitBundle = Boolean(product?.specifications?.canSplitBundle);

  const findSimilarKeyword = useMemo(() => {
    const brand = String(product?.brand || product?.specifications?.brand || '').trim();
    if (brand && brand.length >= 2) return brand;
    const stopWords = new Set(['the', 'and', 'for', 'with', 'used', 'new', 'good', 'like', 'mint', 'sale', 'sell', 'selling', 'item', 'srm', 'campus', 'almost', 'rarely', 'condition']);
    const words = String(product?.title || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w));
    return words[0] || '';
  }, [product?.title, product?.brand, product?.specifications?.brand]);

  useEffect(() => {
    let active = true;
    if (!currentUser?.id || !product?.id || isOwner) {
      setExistingPriceAlert(null);
      return;
    }
    featureService.getMyPriceAlerts(currentUser.id).then((alerts) => {
      if (!active) return;
      const match = (alerts || []).find((a) => String(a.listing_id) === String(product.id));
      if (match) {
        setExistingPriceAlert(match);
        setPriceAlertTarget(String(match.target_price));
      } else {
        setExistingPriceAlert(null);
        const suggested = Math.max(10, Math.round((Number(product.price) || 100) * 0.8));
        setPriceAlertTarget((prev) => prev || String(suggested));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [currentUser?.id, product?.id, product?.price, isOwner]);
  const isProductReported = Boolean(
    (product?.id && isListingReported && isListingReported(product.id)) ||
    (product?.slug && isListingReported && isListingReported(product.slug))
  );

  // If listing is sold past 7 days, trigger background purge of photos
  useEffect(() => {
    if (product?.id && isSold && isOwner) {
      const alreadyPurged = Boolean(
        product.photos_purged === true ||
        product.photos_purged === 'true' ||
        product.specifications?.photos_purged === true ||
        product.specifications?.photos_purged === 'true'
      );
      if (alreadyPurged) return;

      const now = Date.now();
      const isExpired = Boolean(
        (product.auto_delete_at && new Date(product.auto_delete_at).getTime() <= now) ||
        (product.sold_at && (now - new Date(product.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
      );
      if (isExpired) {
        listingService.purgeImagesForListing(product.id).then((res) => {
          if (res && res.success && res.removedCount > 0) {
            refreshUserData?.();
          }
        }).catch(() => {});
      }
    }
  }, [product?.id, isSold, isOwner]);

  const incomingImages = useMemo(() => {
    if (expiredSold) {
      return ['/images/placeholder.svg'];
    }

    const rawList = Array.isArray(product?.images) ? product.images : [];
    const validGalleryImages = rawList
      .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')))
      .filter((u) => typeof u === 'string' && u.trim() && !u.includes('placeholder.svg') && !u.includes('placeholder'));

    let imgs = validGalleryImages.length > 0
      ? validGalleryImages
      : (() => {
          const candidates = [
            product?.cover_image_url,
            product?.coverImage,
            product?.image,
            product?.specifications?.coverImage,
            product?.specifications?.cover_image,
          ];
          for (const cand of candidates) {
            const str = typeof cand === 'string' ? cand : (cand?.image_url || '');
            if (str && str.trim() && !str.includes('placeholder')) {
              return [str];
            }
          }
          return ['/images/placeholder.svg'];
        })();

    return imgs.map((u) => (typeof u === 'string' ? getOptimizedImageUrl(u) : u));
  }, [product?.images, product?.image, product?.coverImage, product?.cover_image, product?.cover_image_url, product?.specifications?.coverImage, product?.specifications?.cover_image, expiredSold]);

  const hasRealIncomingImages = useMemo(() => {
    if (expiredSold) return false;
    return incomingImages.some((img) => img && typeof img === 'string' && !img.includes('placeholder.svg'));
  }, [incomingImages, expiredSold]);

  const productImages = expiredSold
    ? ['/images/placeholder.svg']
    : (hasRealIncomingImages ? incomingImages : ['/images/placeholder.svg']);

  const isAwaitingFullListing = Boolean(
    isSupabaseConfigured &&
    slug &&
    !fetchAttempted &&
    !matchesAsyncProduct &&
    !liveProduct?.isEdited &&
    !(Array.isArray(liveProduct?.images) && liveProduct.images.length > 1)
  );

  const safeImageIndex = Math.min(Math.max(0, selectedImageIndex), Math.max(0, productImages.length - 1));
  const activeImage = productImages[safeImageIndex] || productImages[0] || '/images/placeholder.svg';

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
    noindex: Boolean(!product && fetchAttempted),
    keywords: product ? `${product.title}, srm mart ${product.title}, srmart, srm marketplace, srm market, srm campus marketplace, srm, srm chennai, srmist kattankulathur, buy ${product.title} srm, srm second hand` : undefined,
    structuredData: productSchema,
  });

  useEffect(() => {
    if (!activeImage) return;
    let isCancelled = false;
    const img = new Image();
    const handleOrientation = () => {
      if (!isCancelled && img.naturalWidth && img.naturalHeight) {
        const rawRatio = img.naturalWidth / img.naturalHeight;
        setCardAspectRatio(Math.max(0.4, Math.min(2.5, rawRatio)));
        setIsPortrait(img.naturalHeight > img.naturalWidth);
      }
    };
    img.onload = handleOrientation;
    img.onerror = () => {};
    img.src = activeImage;
    if (img.complete && img.naturalWidth) {
      handleOrientation();
    }
    return () => {
      isCancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [activeImage]);

  // Fetch live active available listings in the same category from Supabase (only if memory has fewer than 3 items)
  useEffect(() => {
    if (!product?.category || !isSupabaseConfigured) {
      setAsyncRelatedProducts([]);
      return;
    }

    const targetCat = String(product.category || '').trim().toLowerCase();
    const currentId = String(product.id || '').toLowerCase();
    const currentSlug = String(product.slug || '').toLowerCase();

    const localCategoryMatches = (Array.isArray(products) ? products : []).filter((p) => {
      if (!p || !p.id) return false;
      const pId = String(p.id).toLowerCase();
      const pSlug = String(p.slug || '').toLowerCase();
      if (pId === currentId || (currentSlug && (pId === currentSlug || pSlug === currentSlug))) return false;
      if (String(p.category || '').trim().toLowerCase() !== targetCat) return false;
      const s = String(p.status || '').toLowerCase().trim();
      const isSold = s === 'sold' || s === 'archived' || Boolean(p.isSold) || Boolean(p.sold_at);
      const isDeleted = s === 'deleted' || s === 'hidden' || Boolean(p.isDeleted);
      return s === 'available' && !isSold && !isDeleted;
    });

    if (localCategoryMatches.length >= 3) {
      setAsyncRelatedProducts([]);
      return;
    }

    let isSubscribed = true;
    listingService
      .getRelatedListings(product.category, product.id || product.slug, 4)
      .then((res) => {
        if (isSubscribed && Array.isArray(res)) {
          setAsyncRelatedProducts(res);
        }
      })
      .catch(() => {});

    return () => {
      isSubscribed = false;
    };
  }, [product?.category, product?.id, product?.slug, products, isSupabaseConfigured]);

  // Related products from same category (strictly active, available items - NEVER sold, archived, or deleted)
  const relatedProducts = useMemo(() => {
    if (!product) return [];
    const currentId = String(product.id || '').toLowerCase();
    const currentSlug = String(product.slug || '').toLowerCase();
    const targetCat = String(product.category || '').trim().toLowerCase();

    // Map live store state from context to cross-reference latest real-time status
    const liveProductMap = new Map();
    (Array.isArray(products) ? products : []).forEach((p) => {
      if (p && p.id) liveProductMap.set(String(p.id).toLowerCase(), p);
      if (p && p.slug) liveProductMap.set(String(p.slug).toLowerCase(), p);
    });

    // Merge candidates: asyncRelatedProducts + products in context
    const candidateList = [
      ...(Array.isArray(asyncRelatedProducts) ? asyncRelatedProducts : []),
      ...(Array.isArray(products) ? products : []),
    ];

    const seenIds = new Set();
    const result = [];

    for (const rawItem of candidateList) {
      if (!rawItem || !rawItem.id) continue;
      const itemId = String(rawItem.id).toLowerCase();
      const itemSlug = String(rawItem.slug || '').toLowerCase();

      // Exclude current product
      if (
        itemId === currentId ||
        (currentSlug && (itemId === currentSlug || itemSlug === currentSlug)) ||
        (currentId && itemSlug === currentId)
      ) {
        continue;
      }

      // Avoid duplicates
      if (seenIds.has(itemId) || (itemSlug && seenIds.has(itemSlug))) {
        continue;
      }

      // Check live status from products context map if present (overrides stale async data)
      const liveItem = liveProductMap.get(itemId) || (itemSlug ? liveProductMap.get(itemSlug) : null) || rawItem;

      // Category match
      if (String(liveItem.category || '').trim().toLowerCase() !== targetCat) {
        continue;
      }

      // Strictly verify availability: reject sold, archived, deleted, or hidden items
      const s = String(liveItem.status || '').toLowerCase().trim();
      const isSold = s === 'sold' || s === 'archived' || Boolean(liveItem.isSold) || Boolean(liveItem.sold_at);
      const isDeleted = s === 'deleted' || s === 'hidden' || Boolean(liveItem.isDeleted);

      if (isSold || isDeleted || s !== 'available') {
        continue;
      }

      seenIds.add(itemId);
      if (itemSlug) seenIds.add(itemSlug);
      result.push(liveItem);
    }

    // Rank similar items by keyword/brand match before slicing to 4
    const curTokens = new Set(
      String(`${product.title || ''} ${product.brand || ''}`)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
    const scored = result.map((item) => {
      const text = String(`${item.title || ''} ${item.brand || ''} ${item.description || ''}`).toLowerCase();
      let score = 0;
      curTokens.forEach((tok) => {
        if (text.includes(tok)) score += 2;
      });
      if (item.specifications?.isBundle && product.specifications?.isBundle) score += 1;
      return { item, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 4).map((x) => x.item);
  }, [product, products, asyncRelatedProducts]);

  const isDeletingRef = useRef(false);

  const handleConfirmDelete = async () => {
    if (!product || isDeleting || isDeletingRef.current) return;
    if (!isOwner) {
      showToast('Unauthorized: You can only delete your own listings.');
      setConfirmDeleteModalOpen(false);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast("You're offline. Check your connection and try again.");
      return;
    }
    const itemTitle = product.title || 'Item';
    const itemId = product.id || product.slug;
    isDeletingRef.current = true;
    setIsDeleting(true);
    try {
      await deleteListing(itemId);
      setConfirmDeleteModalOpen(false);
      try {
        sessionStorage.setItem('myspace_toast', JSON.stringify({
          type: 'success',
          title: 'Listing Deleted',
          text: `"${itemTitle}" was successfully removed from your listings.`,
          tab: 'my-items',
        }));
      } catch (storageErr) {}
      isDeletingRef.current = false;
      setIsDeleting(false);
      handleNav('/myspace?tab=my-items');
    } catch (err) {
      console.error('Error deleting listing:', err);
      isDeletingRef.current = false;
      setIsDeleting(false);
      setConfirmDeleteModalOpen(false);
      const norm = normalizeError(err, 'listing');
      showToast(norm.message || `Could not delete "${itemTitle}". Please try again.`);
    }
  };

  const handleEditListing = () => {
    if (!product || !isOwner || (isSold && expiredSold)) return;
    const editId = product.id || product.slug;
    handleNav(`/publish?edit=${editId}`);
  };


  const toastTimeoutRef = useRef(null);

  const showToast = (msg) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToastMessage(msg);
    toastTimeoutRef.current = setTimeout(() => setToastMessage(null), 5500);
  };

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  const handleShare = async () => {
    if (!product) return;
    const shareData = {
      title: product.title,
      text: `Check out this ${product.title} on SRMART`,
      url: window.location.href,
    };
    if (navigator.share) {
      try {
        await navigator.share(shareData);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const copied = await copyTextToClipboard(window.location.href);
    if (copied) {
      showToast('Link copied to clipboard! Share with your friends');
    } else {
      showToast('Unable to copy link automatically. Copy it from your browser address bar.');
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
    if (!product || (!product.id && !product.slug)) {
      showToast("Listing error: Cannot submit report.");
      return;
    }

    const trimmedDesc = (reportDescription || '').trim();
    if (trimmedDesc.length < 2) {
      showToast("Please provide a description with at least 2 characters.");
      return;
    }
    if (trimmedDesc.length > 1000) {
      showToast("Report description cannot exceed 1000 characters.");
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast("You're offline. Connect to Wi-Fi or mobile data to submit a report.");
      return;
    }
    if (submittingReport || submittingReportRef.current) return;
    submittingReportRef.current = true;
    setSubmittingReport(true);
    try {
      const targetPayload = {
        listingId: product.id,
        slug: product.slug,
        reportedUserId: product.seller?.id || product.seller_id,
      };
      const res = await submitReport(targetPayload, reportReason, trimmedDesc);
      if (res && res.success !== false) {
        setReportModalOpen(false);
        setReportDescription('');
        showToast('Report submitted! Our campus moderation team will review it within 24 hours.');
      } else {
        const norm = normalizeError(res?.error || new Error('Submission failed'), 'general');
        showToast(norm.message || "Couldn't submit the report. Please try again.");
      }
    } catch (err) {
      const norm = normalizeError(err, 'general');
      showToast(norm.message || "Couldn't submit the report. Please try again.");
    } finally {
      submittingReportRef.current = false;
      setSubmittingReport(false);
    }
  };

  const handleConfirmMarkSold = async () => {
    if (!product || isMarkingSoldRef.current || isMarkingSold) return;
    if (!isOwner) {
      showToast('Unauthorized: You can only mark your own listings as sold.');
      setConfirmSoldModalOpen(false);
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast("You're offline. Please check your connection and try again.");
      setConfirmSoldModalOpen(false);
      return;
    }
    // Never relist an expired sold listing whose photos were deleted
    if (isSold && isPastGracePeriod(product)) {
      setConfirmSoldModalOpen(false);
      showToast('This item is sold. If you want to sell it again, please upload a new listing.');
      return;
    }
    isMarkingSoldRef.current = true;
    setIsMarkingSold(true);
    try {
      const nextStatus = isSold ? 'available' : 'sold';
      const now = new Date();
      const autoDelete = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const soldAtIso = nextStatus === 'sold' ? now.toISOString() : null;
      const autoDeleteIso = nextStatus === 'sold' ? autoDelete.toISOString() : null;

      await toggleSoldStatus(product, nextStatus);
      setAsyncProduct((prev) => (prev ? {
        ...prev,
        status: nextStatus,
        sold_at: soldAtIso,
        auto_delete_at: autoDeleteIso,
      } : prev));
      listingService.invalidateListingCache(product.id);
      if (product.slug) listingService.invalidateListingCache(product.slug);
      setConfirmSoldModalOpen(false);
      showToast(isSold ? 'Listing re-marked as Available!' : 'Listing marked as sold.');
    } catch (err) {
      setConfirmSoldModalOpen(false);
      showToast(err?.message || "Failed to update listing status. Please try again.");
    } finally {
      isMarkingSoldRef.current = false;
      setIsMarkingSold(false);
    }
  };

  const handleToggleReserved = async () => {
    if (!product || !isOwner || isSold || isReserving) return;
    setIsReserving(true);
    const nextReserved = !isReserved;
    try {
      const updated = await toggleReservedStatus(product, nextReserved);
      setAsyncProduct((prev) => (prev ? {
        ...prev,
        specifications: { ...(prev.specifications || {}), reserved: nextReserved },
      } : updated || prev));
      listingService.invalidateListingCache(product.id);
      if (product.slug) listingService.invalidateListingCache(product.slug);
      showToast(nextReserved ? 'Listing marked as Reserved! Buyers can still view it.' : 'Reservation cleared — listing is Available again.');
    } catch (err) {
      showToast(err?.message || 'Could not update reserved state. Please try again.');
    } finally {
      setIsReserving(false);
    }
  };

  const handleStillAvailable = async () => {
    if (!product || isAskingAvail) return;
    setIsAskingAvail(true);
    try {
      await askStillAvailable(product);
    } catch (err) {
      showToast(err?.message || 'Could not send message. Please try again.');
    } finally {
      setIsAskingAvail(false);
    }
  };

  const handleSavePriceAlert = async (e) => {
    e?.preventDefault?.();
    if (!product) return;
    if (!currentUser) {
      openAuthModal(window.location.pathname);
      return;
    }
    const numeric = Math.floor(Number(priceAlertTarget));
    if (!Number.isFinite(numeric) || numeric <= 0) {
      showToast('Enter a valid target price in ₹.');
      return;
    }
    if (numeric >= Number(product.price)) {
      showToast(`Target price should be below the current ₹${Number(product.price).toLocaleString('en-IN')} price.`);
      return;
    }
    setIsSavingAlert(true);
    try {
      const res = await featureService.upsertPriceAlert(currentUser.id, product.id, numeric);
      if (res.success) {
        setExistingPriceAlert(res.data || { listing_id: product.id, target_price: numeric });
        showToast(`Price-drop alert active! We'll alert you if price reaches ₹${numeric.toLocaleString('en-IN')} or lower.`);
      } else {
        showToast(res.error || 'Could not save price alert.');
      }
    } finally {
      setIsSavingAlert(false);
    }
  };

  const handleRemovePriceAlert = async () => {
    if (!currentUser?.id || !product?.id || isSavingAlert) return;
    setIsSavingAlert(true);
    try {
      const res = await featureService.removePriceAlert(currentUser.id, product.id);
      if (res.success) {
        setExistingPriceAlert(null);
        showToast('Price-drop alert removed.');
      } else {
        showToast(res.error || 'Could not remove price alert.');
      }
    } finally {
      setIsSavingAlert(false);
    }
  };

  const handleFindSimilar = () => {
    if (!product) return;
    const cat = product.category || 'All';
    if (typeof setSelectedCategory === 'function') setSelectedCategory(cat);
    if (typeof setSearchQuery === 'function') setSearchQuery(findSimilarKeyword);
    const params = new URLSearchParams();
    if (cat && cat !== 'All') params.set('category', cat);
    if (findSimilarKeyword) params.set('q', findSimilarKeyword);
    const qs = params.toString();
    handleNav(`/browse${qs ? `?${qs}` : ''}`);
  };

  const handleSaveSimilarSearch = async () => {
    if (!product || isSavingSearch) return;
    if (!currentUser) {
      openAuthModal(window.location.pathname);
      return;
    }
    setIsSavingSearch(true);
    try {
      const res = await featureService.saveSearchAlert(currentUser.id, {
        query: findSimilarKeyword || product.title?.split(/\s+/).slice(0, 2).join(' ') || '',
        category: product.category || 'All',
        maxPrice: Number(product.price) > 0 ? Number(product.price) : null,
      });
      if (res.success) {
        setSavedSearchDone(true);
        showToast('Search saved! You will get an alert when a similar item is listed.');
      } else {
        showToast(res.error || 'Could not save search.');
      }
    } finally {
      setIsSavingSearch(false);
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

  if (!product && (fetching || !fetchAttempted)) {
    return (
      <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="w-10 h-10 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
        <p className="text-dark-grey text-sm font-medium">Loading listing details...</p>
      </div>
    );
  }

  if (fetchError && !matchesAsyncProduct) {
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
              onClick={() => fetchListing(true)}
              className="w-full sm:w-auto px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={() => handleNav('/browse')}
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
    if (!isOnline) {
      return (
        <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
          <div className="max-w-md w-full mx-auto bg-[#0f110d] text-white rounded-[24px] border border-white/15 p-8 shadow-2xl space-y-4 animate-fadeIn">
            <div className="w-12 h-12 rounded-xl bg-[#70D100]/10 border border-[#70D100]/30 text-[#70D100] flex items-center justify-center mx-auto">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="1" y1="1" x2="23" y2="23"/>
                <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/>
                <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/>
                <path d="M10.71 5.05A16 16 0 0 1 22.58 9"/>
                <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/>
                <path d="M8.53 16.11a6 6 0 0 1 6.95 0"/>
                <line x1="12" y1="20" x2="12.01" y2="20"/>
              </svg>
            </div>
            <h2 className="text-xl font-unica uppercase tracking-wider text-white">No Internet Connection</h2>
            <p className="text-white/60 text-xs sm:text-sm">
              Connect to Wi-Fi or mobile data and tap Try Again to view this listing.
            </p>
            <div className="pt-2 flex flex-col sm:flex-row gap-2.5 justify-center">
              <button
                type="button"
                onClick={() => {
                  fetchListing(true);
                  refreshListings(false, true);
                }}
                className="px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
              >
                Try Again
              </button>
              <button
                type="button"
                onClick={() => handleNav('/browse')}
                className="px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white/90 font-medium text-xs uppercase tracking-wider rounded-full border border-white/15 transition-all cursor-pointer"
              >
                Browse Marketplace
              </button>
            </div>
          </div>
        </div>
      );
    }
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
              onClick={() => handleNav('/browse')}
              className="px-6 py-2.5 bg-[#70D100] hover:bg-[#7ce600] text-black font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer shadow-md"
            >
              Browse Other Listings
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (expiredSold && !isOwner) {
    return (
      <div className="min-h-screen bg-off-white pt-32 pb-20 text-center px-4 flex flex-col items-center justify-center">
        <div className="max-w-md w-full mx-auto bg-[#0f110d] text-white rounded-[24px] border border-white/15 p-8 shadow-2xl space-y-4 animate-fadeIn">
          <div className="w-12 h-12 rounded-xl bg-white/10 border border-white/15 text-white/70 flex items-center justify-center mx-auto text-xl font-bold">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
          </div>
          <h2 className="text-xl font-unica uppercase tracking-wider text-white">Listing Unavailable</h2>
          <p className="text-white/60 text-xs sm:text-sm">
            This item was sold and has been permanently removed from the campus marketplace.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => handleNav('/browse')}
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
    <div className="min-h-screen bg-off-white pt-safe-top-spacious sm:pt-28 lg:pt-32 pb-28 sm:pb-24 relative overflow-x-hidden">
      
      {/* Sleek Elongated Toast Notification Bar */}
      {toastMessage && (
        <div className="fixed top-20 sm:top-24 left-1/2 -translate-x-1/2 z-[100] w-[92vw] max-w-lg animate-fadeIn pointer-events-auto">
          <div className="bg-[#141712]/95 text-white border border-[#70D100]/60 px-4 py-3 sm:px-5 sm:py-3.5 rounded-2xl shadow-[0_16px_40px_rgba(0,0,0,0.8)] backdrop-blur-xl flex items-start sm:items-center justify-between gap-3 text-xs sm:text-sm font-medium">
            <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
              <span className="w-2 h-2 rounded-full bg-[#70D100] animate-pulse flex-shrink-0 mt-1 sm:mt-0 shadow-[0_0_8px_#70D100]" />
              <p className="leading-snug sm:leading-normal text-white/95 break-words">{toastMessage}</p>
            </div>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="text-white/40 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0 mt-0.5 sm:mt-0"
              aria-label="Dismiss notification"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      )}





      {/* Standardized Mark Sold / Re-List Confirmation Modal */}
      {confirmSoldModalOpen && (() => {
        const pastGrace = isPastGracePeriod(product);

        return (
          <div ref={detailModalRef} role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
            <div className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="font-unica text-xl text-white uppercase tracking-wider">
                  {isSold
                    ? pastGrace
                      ? 'Item Sold'
                      : 'Re-List Listing'
                    : 'Mark As Sold'}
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
                    ? pastGrace
                      ? `"${product?.title || 'This item'}" is sold. If you want to sell this item again, please upload it as a new listing.`
                      : `Are you sure you want to re-list "${product?.title || 'this item'}"? It will become AVAILABLE on the campus marketplace so buyers can chat with you.`
                    : `Are you sure you want to mark "${product?.title || 'this item'}" as SOLD?`}
                </p>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setConfirmSoldModalOpen(false)}
                    className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>

                  {isSold && pastGrace ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmSoldModalOpen(false);
                        handleNav('/publish');
                      }}
                      className="px-4 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full bg-[#70D100] text-black hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                    >
                      Sell as New Item
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isMarkingSold}
                      onClick={handleConfirmMarkSold}
                      className={`px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 ${
                        isSold
                          ? 'bg-[#70D100] text-black hover:bg-[#70D100]/90'
                          : 'bg-red-500 text-white hover:bg-red-600'
                      }`}
                    >
                      {isMarkingSold ? 'Updating...' : (isSold ? 'Re-List Item' : 'Mark Sold')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Delete Listing Confirmation Modal */}
      {confirmDeleteModalOpen && (
        <div ref={detailModalRef} role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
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
                Are you sure you want to permanently delete <strong className="text-white">"{product?.title || 'this item'}"</strong>? This item will be removed permanently from SRMART.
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
        <div ref={detailModalRef} role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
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
                <label htmlFor="report-listing-description" className="block text-white/60 mb-1 font-mono text-[11px] uppercase tracking-wider">
                  Description *
                </label>
                <textarea
                  id="report-listing-description"
                  value={reportDescription}
                  onChange={(e) => setReportDescription(e.target.value)}
                  placeholder="Please describe the reason for reporting this item (at least 2 characters)..."
                  rows="2"
                  minLength={2}
                  maxLength={1000}
                  required
                  aria-invalid={reportDescription.length > 0 && reportDescription.trim().length < 2}
                  aria-describedby="report-listing-description-hint"
                  className={`w-full bg-[#171914] border rounded-lg p-2.5 text-white placeholder:text-white/30 outline-none resize-none text-xs transition-colors ${
                    reportDescription.length > 0 && reportDescription.trim().length < 2
                      ? 'border-red-500/70 focus:border-red-500'
                      : 'border-white/15 focus:border-[#70D100]'
                  }`}
                />
                <p
                  id="report-listing-description-hint"
                  className={`mt-1 text-[11px] ${
                    reportDescription.length > 0 && reportDescription.trim().length < 2
                      ? 'text-red-400 font-medium'
                      : 'text-white/45'
                  }`}
                >
                  {reportDescription.trim().length < 2
                    ? 'At least 2 characters required.'
                    : `${reportDescription.trim().length} / 1000 characters`}
                </p>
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
                  disabled={submittingReport || reportDescription.trim().length < 2 || reportDescription.trim().length > 1000}
                  className="px-5 py-2 bg-[#70D100] text-black font-bold uppercase text-[11px] tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {submittingReport ? 'Submitting...' : 'Submit Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* FULLSCREEN IMAGE LIGHTBOX MODAL WITH ZOOM & THUMBNAILS DRAWER */}
      <ImageLightboxModal
        isOpen={isLightboxOpen}
        onClose={() => setIsLightboxOpen(false)}
        images={productImages}
        initialIndex={safeImageIndex}
        title={product?.title || ''}
        onIndexChange={setSelectedImageIndex}
      />

      {/* BOOST LISTING MODAL (Razorpay Checkout) */}
      <BoostListingModal
        isOpen={boostModalOpen}
        listing={product}
        user={currentUser}
        onClose={() => setBoostModalOpen(false)}
        onViewListing={() => setBoostModalOpen(false)}
        onBoostSuccess={(payload, plan) => {
          const boostTier = payload?.boostTier || plan?.id;
          const boostedUntil = payload?.boostedUntil || null;
          setAsyncProduct((prev) =>
            prev
              ? { ...prev, boost_tier: boostTier, boosted_until: boostedUntil, updated_at: new Date().toISOString() }
              : prev
          );
          if (typeof applyListingBoost === 'function') {
            applyListingBoost(product?.id, { boostTier, boostedUntil });
          }
          showToast(`${plan?.name || 'Boost'} activated for your listing!`);
        }}
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        {/* Mobile Quick Back Navigation */}
        <div className="flex sm:hidden items-center justify-between gap-3 mb-4">
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/5 hover:bg-black/10 text-black text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer active:scale-95"
            aria-label="Back"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            <span>Back</span>
          </button>
          <button
            type="button"
            onClick={handleCategoryClick}
            className="text-[11px] font-semibold uppercase tracking-wider text-[#70D100] px-2.5 py-0.5 rounded-full bg-[#70D100]/15 border border-[#70D100]/30 hover:bg-[#70D100]/25 transition-all truncate max-w-[160px] cursor-pointer active:scale-95"
            title={`Browse ${product?.category || 'all items'}`}
          >
            {product?.category || 'Item'}
          </button>
        </div>

        {/* Desktop Breadcrumb Navigation */}
        <div className="hidden sm:flex items-center gap-2.5 text-xs text-dark-grey/80 mb-6 font-medium select-none">
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/5 hover:bg-black/10 text-black text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer active:scale-95"
            aria-label="Back"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            <span>Back</span>
          </button>
          <span className="text-black/30">|</span>
          <button
            type="button"
            onClick={handleMarketplaceClick}
            className="hover:text-black hover:underline underline-offset-2 transition-colors cursor-pointer text-dark-grey/90"
          >
            Marketplace
          </button>
          <span className="text-black/30">/</span>
          <button
            type="button"
            onClick={handleCategoryClick}
            className="text-black/60 hover:text-black hover:underline underline-offset-2 transition-colors cursor-pointer"
          >
            {product?.category || 'All'}
          </button>
          <span className="text-black/30">/</span>
          <span className="text-black truncate max-w-[200px] font-semibold">{product?.title || 'Item'}</span>
        </div>

        {/* PERMANENT REPORTED LISTING BANNER */}
        {isProductReported && (
          <div className="mb-6 p-4 rounded-2xl bg-red-950/40 border border-red-500/35 text-red-200 text-xs sm:text-sm flex items-center justify-between gap-3 shadow-md animate-fadeIn">
            <div className="flex items-center gap-3 min-w-0">
              <span className="text-xl flex-shrink-0">🛡️</span>
              <div>
                <div className="font-bold text-red-300">Listing Reported by You</div>
                <div className="text-xs text-red-200/80 mt-0.5">
                  You reported this listing for campus community review. Our moderation team is actively reviewing it.
                </div>
              </div>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-mono font-medium bg-red-500/20 text-red-300 border border-red-500/40 flex-shrink-0">
              Under Review
            </span>
          </div>
        )}

        {/* EXPIRED SOLD LISTING NOTICE FOR SELLER */}
        {expiredSold && isOwner && (
          <div className="mb-6 p-4 sm:p-5 rounded-2xl bg-[#0f110d] border border-amber-500/30 text-amber-200 text-xs sm:text-sm shadow-xl flex items-center justify-between gap-4 animate-fadeIn">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 flex items-center justify-center flex-shrink-0 mt-0.5">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
              </div>
              <div>
                <p className="font-semibold text-white text-sm">Item Sold (7+ Days Ago)</p>
                <p className="text-white/60 text-xs mt-0.5 leading-relaxed">
                  This item was marked sold more than 7 days ago. Photos have been automatically removed.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* MAIN PRODUCT DETAIL GRID */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start mb-16">
          
          {/* LEFT: GALLERY (7 columns on desktop) */}
          <div className="lg:col-span-7 space-y-4">
            {/* Main Display Image */}
            <div 
              onClick={() => !expiredSold && setIsLightboxOpen(true)}
              onTouchStart={(e) => {
                if (e.touches && e.touches.length === 1) {
                  touchStartXRef.current = e.touches[0].clientX;
                  touchStartYRef.current = e.touches[0].clientY;
                }
              }}
              onTouchEnd={(e) => {
                if (touchStartXRef.current === null || !productImages || productImages.length <= 1) return;
                const endX = e.changedTouches?.[0]?.clientX;
                const endY = e.changedTouches?.[0]?.clientY;
                if (typeof endX === 'number' && typeof endY === 'number') {
                  const diffX = touchStartXRef.current - endX;
                  const diffY = touchStartYRef.current - endY;
                  if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 40) {
                    if (diffX > 0) {
                      setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : prev));
                    } else {
                      setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : prev));
                    }
                  }
                }
                touchStartXRef.current = null;
                touchStartYRef.current = null;
              }}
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
              className={`relative mx-auto rounded-[22px] overflow-hidden bg-[#0c0e0a] border border-white/10 shadow-2xl group transition-all duration-300 ease-out flex items-center justify-center ${
                !expiredSold ? 'cursor-zoom-in' : ''
              } ${
                !cardAspectRatio ? 'w-full min-h-[260px] sm:min-h-[380px]' : ''
              }`}
            >
              {isAwaitingFullListing ? (
                <div className="w-full h-full min-h-[260px] sm:min-h-[380px] flex flex-col items-center justify-center gap-3 bg-[#0c0e0a]">
                  <div className="w-8 h-8 border-2 border-[#70D100] border-t-transparent rounded-full animate-spin" />
                </div>
              ) : (
                <img
                  key={activeImage}
                  src={activeImage}
                  alt={product?.title || 'Item'}
                  fetchPriority="high"
                  decoding="async"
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
                    const fallback = (product?.cover_image_url && product.cover_image_url !== activeImage)
                      ? getOptimizedImageUrl(product.cover_image_url)
                      : '/images/placeholder.svg';
                    e.target.src = fallback;
                  }}
                  className="w-full h-full object-cover block transition-transform duration-500 group-hover:scale-[1.015]"
                />
              )}

              {/* Multiple Images Counter Pill */}
              {!expiredSold && productImages.length > 1 && (
                <div className="absolute top-3.5 left-3.5 z-20 bg-black/65 backdrop-blur-md text-white/90 text-[11px] font-mono font-medium px-2.5 py-1 rounded-full border border-white/20 shadow-md pointer-events-none">
                  {safeImageIndex + 1} / {productImages.length}
                </div>
              )}

              {/* Forward and Backward Navigation Arrows */}
              {!expiredSold && productImages.length > 1 && (
                <>
                  {safeImageIndex > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : 0));
                      }}
                      className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100 touch-manipulation"
                      aria-label="Previous image"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="15 18 9 12 15 6" />
                      </svg>
                    </button>
                  )}

                  {safeImageIndex < productImages.length - 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedImageIndex((prev) => (prev < productImages.length - 1 ? prev + 1 : productImages.length - 1));
                      }}
                      className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3 rounded-full bg-black/65 hover:bg-black/90 text-white/90 hover:text-white border border-white/25 backdrop-blur-md transition-all cursor-pointer shadow-xl hover:scale-110 active:scale-95 flex items-center justify-center opacity-85 hover:opacity-100 touch-manipulation"
                      aria-label="Next image"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </button>
                  )}
                </>
              )}

              {/* Click to expand button (keyboard & pointer accessible) */}
              {!expiredSold && (
                <button
                  type="button"
                  aria-label="Expand photo"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsLightboxOpen(true);
                  }}
                  className="absolute bottom-3.5 right-3.5 z-20 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#70D100] transition-opacity bg-black/75 hover:bg-black/90 backdrop-blur-md text-white text-[11px] font-semibold px-3 py-1.5 rounded-full flex items-center gap-1.5 border border-white/20 shadow-md cursor-pointer"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                  </svg>
                  <span>Expand & Zoom</span>
                </button>
              )}

              {isSold && (
                <div className="absolute inset-0 z-20 bg-black/60 backdrop-blur-sm flex items-center justify-center">
                  <span className="font-unica text-4xl text-red-400 uppercase tracking-widest px-6 py-2 border-2 border-red-400 rounded-xl rotate-[-6deg]">
                    SOLD OUT
                  </span>
                </div>
              )}
            </div>

            {/* Thumbnail Row */}
            {!expiredSold && productImages.length > 1 && (
              <div className={`flex gap-3 overflow-x-auto py-3 px-2.5 scrollbar-none ${isPortrait ? 'max-w-[500px] mx-auto' : ''}`}>
                {productImages.map((img, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedImageIndex(idx)}
                    className={`relative w-20 h-20 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer bg-[#0c0e0a] touch-manipulation ${
                      safeImageIndex === idx
                        ? 'border-[#70D100] scale-105 shadow-md'
                        : 'border-black/10 opacity-60 hover:opacity-100'
                    }`}
                  >
                    <img
                      src={img}
                      alt={`Thumbnail ${idx + 1}`}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        e.target.onerror = null;
                        const fallback = (product?.cover_image_url && product.cover_image_url !== img)
                          ? getOptimizedImageUrl(product.cover_image_url)
                          : '/images/placeholder.svg';
                        e.target.src = fallback;
                      }}
                      className="w-full h-full object-cover select-none"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* RIGHT: DETAILS & ACTIONS (5 columns on desktop) */}
          <div className="lg:col-span-5 bg-[#0f110d] rounded-2xl lg:rounded-[24px] border border-white/15 p-4 sm:p-5 lg:p-8 text-white shadow-xl lg:shadow-2xl space-y-3.5 lg:space-y-6 min-w-0 max-w-full overflow-hidden">
            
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
                    onClick={isProductReported ? () => showToast('You have already reported this listing. Our team is reviewing it.') : handleOpenReportModal}
                    className={`p-1.5 lg:p-2 rounded-full transition-all cursor-pointer shadow-sm group ${
                      isProductReported
                        ? 'bg-red-500/25 text-red-300 border border-red-500/50'
                        : 'bg-white/10 hover:bg-red-500/20 text-white/80 hover:text-red-400 border border-white/15 hover:border-red-500/40'
                    }`}
                    title={isProductReported ? 'Reported (Under Review)' : 'Report listing'}
                    aria-label={isProductReported ? 'Reported (Under Review)' : 'Report listing'}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill={isProductReported ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="group-hover:scale-110 transition-transform">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
                      <line x1="4" y1="22" x2="4" y2="15" />
                    </svg>
                  </button>
                )}

                {(() => {
                  const activeBoost = getActiveBoostInfo(product);
                  if (!activeBoost.isActive) return null;
                  const isSpot = activeBoost.tier === 'spotlight' || activeBoost.tier === 'spotlight_ext';
                  return (
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[10px] lg:text-[11px] font-bold uppercase tracking-wider border ${
                        activeBoost.tier === 'urgent'
                          ? 'bg-amber-400/20 text-amber-300 border-amber-400/50 shadow-[0_0_12px_rgba(251,191,36,0.18)]'
                          : isSpot
                            ? 'bg-[#0e130b] text-[#70D100] border-[#70D100]/70 shadow-[0_0_16px_rgba(112,209,0,0.22)]'
                            : 'bg-[#70D100]/20 text-[#70D100] border-[#70D100]/50 shadow-[0_0_12px_rgba(112,209,0,0.18)]'
                      }`}
                    >
                      {activeBoost.tier === 'urgent' ? (
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" aria-hidden="true" />
                      ) : isSpot ? (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" className="text-[#70D100]" aria-hidden="true">
                          <path d="M12 2l2.9 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l7.1-1.01L12 2z" />
                        </svg>
                      ) : (
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" className="text-[#70D100]" aria-hidden="true">
                          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                        </svg>
                      )}
                      <span>
                        {activeBoost.tier === 'urgent'
                          ? 'Urgent'
                          : activeBoost.tier === 'spotlight_ext'
                            ? 'Spotlight + Urgent'
                            : isSpot
                              ? 'Spotlight'
                              : 'Boosted'}
                      </span>
                    </span>
                  );
                })()}

                {isReserved && (
                  <span className="px-2.5 py-0.5 lg:px-3 lg:py-1 rounded-full text-[11px] lg:text-xs font-bold uppercase tracking-wider border bg-amber-400/20 text-amber-300 border-amber-400/50">
                    Reserved
                  </span>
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
              <h1 className="text-xl sm:text-2xl lg:text-3xl font-semibold lg:font-medium leading-snug lg:leading-tight text-white mb-1.5 lg:mb-3 break-words [overflow-wrap:anywhere]">
                {product?.title || 'Item'}
              </h1>
              <div className="font-unica text-3xl sm:text-4xl text-[#70D100] font-normal flex items-baseline">
                <span>₹{(Number.isFinite(Number(product?.price)) ? Number(product.price) : 0).toLocaleString('en-IN')}</span>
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

              {/* Reserved Notice Banner */}
              {isReserved && (
                <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-400/10 border border-amber-400/35 text-amber-200 text-xs flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0 animate-pulse" />
                  <span>Currently reserved for a buyer meetup. You can still message or set a price alert.</span>
                </div>
              )}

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
                      Security: {Number(product.securityDeposit ?? 0) === 0 || String(product.securityDeposit).toLowerCase().includes('nil') || String(product.securityDeposit).toLowerCase().includes('zero') || String(product.securityDeposit).toLowerCase().includes('no') ? 'Nil' : !isNaN(Number(product.securityDeposit)) ? `₹${Number(product.securityDeposit).toLocaleString('en-IN')}` : product.securityDeposit}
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
            <div className="pt-2 border-t border-white/10 min-w-0 max-w-full">
              <h4 className="text-[10px] lg:text-xs uppercase tracking-wider text-white/40 lg:text-white/50 mb-1 lg:mb-2 font-mono lg:font-sans font-medium">Description</h4>
              {(() => {
                const descText = product.description || product.short_description || '';
                const isLong = descText.length > 220 || descText.split('\n').length > 4;
                if (!isLong) {
                  return (
                    <p className="text-xs sm:text-sm lg:text-sm text-white/80 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere] [word-break:break-word] max-w-full">
                      {descText || (isSupabaseConfigured && !fetchAttempted ? 'Loading description…' : 'No description provided.')}
                    </p>
                  );
                }
                return (
                  <div>
                    <div className={`relative transition-all duration-300 ${isDescExpanded ? 'max-h-none overflow-visible' : 'max-h-24 sm:max-h-32 overflow-hidden'}`}>
                      <p className="text-xs sm:text-sm lg:text-sm text-white/80 leading-relaxed whitespace-pre-line break-words [overflow-wrap:anywhere] [word-break:break-word] max-w-full">
                        {descText}
                      </p>
                      {!isDescExpanded && (
                        <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#0f110d] via-[#0f110d]/90 to-transparent pointer-events-none" />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsDescExpanded(!isDescExpanded)}
                      className="mt-2 text-xs font-semibold text-[#70D100] hover:text-[#70D100]/80 transition-colors inline-flex items-center gap-1 cursor-pointer py-0.5 select-none"
                    >
                      <span>{isDescExpanded ? 'Show less' : 'Read full description'}</span>
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        className={`transition-transform duration-200 ${isDescExpanded ? 'rotate-180' : ''}`}
                      >
                        <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                  </div>
                );
              })()}
            </div>

            {/* Seller Info Card */}
            <button
              type="button"
              aria-label="View seller profile"
              onClick={() => openUserProfileModal({ ...product.seller, id: product.seller?.id || product.seller_id, name: displaySellerName, year: displaySellerYear, department: displaySellerDepartment, avatar: sellerAvatar })}
              className="w-full text-left bg-[#171914] hover:bg-[#1f221a] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#70D100] transition-all rounded-xl lg:rounded-2xl p-2.5 sm:p-3 lg:p-4 border border-white/10 hover:border-[#70D100]/40 flex items-center justify-between cursor-pointer group shadow-sm"
              title="Click to view seller profile"
            >
              <div className="flex items-center gap-2.5 lg:gap-3 min-w-0">
                <div className="w-8 h-8 lg:w-10 lg:h-10 rounded-full bg-[#70D100]/20 text-[#70D100] font-bold text-sm lg:text-base flex items-center justify-center border border-[#70D100]/30 select-none overflow-hidden relative flex-shrink-0 group-hover:scale-105 transition-transform">
                  {sellerAvatar ? (
                    <img
                      src={sellerAvatar}
                      alt={displaySellerName}
                      loading="lazy"
                      decoding="async"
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
            </button>

            {/* Core Info Badges - Clean Date Logic */}
            <div className="grid grid-cols-2 gap-2 lg:gap-3 text-xs">
              <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">
                  {product.category === 'Flat Deals' ? 'Flat Location' : 'Pickup Location'}
                </span>
                <span className="font-medium lg:font-semibold text-xs sm:text-sm text-white truncate block mt-0.5">{product.pickupLocation || product.pickup_location || (product.category === 'Flat Deals' ? 'Flat Location' : 'Main Campus')}</span>
              </div>
              
              {/* Only show Listed Date, or show Last Updated if listing was edited */}
              <div className="bg-[#171914] p-2.5 lg:p-3 rounded-xl border border-white/10">
                <span className="text-[10px] lg:text-xs text-white/40 block uppercase tracking-wider lg:normal-case lg:tracking-normal">
                  {shouldShowUpdated(product) ? 'Last Updated' : 'Listed Date'}
                </span>
                <span className={`font-medium lg:font-semibold text-xs sm:text-sm block mt-0.5 ${shouldShowUpdated(product) ? 'text-[#70D100]' : 'text-white'}`}>
                  {shouldShowUpdated(product) ? product.lastUpdated : (product.listedDate || 'Recently')}
                </span>
                {shouldShowUpdated(product) && product.listedDate && (
                  <span className="text-[10px] text-white/45 block mt-0.5">
                    Listed {product.listedDate}
                  </span>
                )}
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

                    <div className="flex flex-wrap gap-2">
                      {!(isSold && expiredSold) && (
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
                      )}

                      {!isSold && !expiredSold && (
                        <button
                          type="button"
                          disabled={isReserving}
                          onClick={handleToggleReserved}
                          className={`flex-1 py-2 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer border flex items-center justify-center gap-1 ${
                            isReserved
                              ? 'bg-amber-400 text-black border-amber-300'
                              : 'bg-amber-400/10 hover:bg-amber-400/20 text-amber-300 border-amber-400/35'
                          } disabled:opacity-50`}
                          title="Mark item as temporarily reserved"
                        >
                          <span>{isReserved ? 'Reserved ✓' : 'Reserve'}</span>
                        </button>
                      )}

                      {!(isSold && expiredSold) && (
                        <button
                          onClick={() => setConfirmSoldModalOpen(true)}
                          className="flex-1 py-2 bg-white/5 text-white/90 hover:text-white border border-white/20 rounded-lg text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                          title="Mark item status"
                        >
                          <span>{isSold ? 'Re-List' : 'Mark Sold'}</span>
                        </button>
                      )}

                      <button
                        onClick={() => setConfirmDeleteModalOpen(true)}
                        className={`${isSold && expiredSold ? 'w-full py-2.5 rounded-xl' : 'px-3.5 py-2 rounded-lg'} bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5`}
                        title="Delete listing permanently"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span>Delete</span>
                      </button>
                    </div>

                    {!isSold && !expiredSold && (() => {
                      const activeBoost = getActiveBoostInfo(product);
                      return (
                        <button
                          type="button"
                          onClick={() => setBoostModalOpen(true)}
                          className={`w-full py-2 rounded-xl text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5 border ${
                            activeBoost.isActive
                              ? 'bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border-[#70D100]/40'
                              : 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 border-amber-400/40'
                          }`}
                          title="Boost listing visibility"
                        >
                          <span>⚡</span>
                          <span>
                            {activeBoost.isActive
                              ? `${activeBoost.plan.name} Active • Extend Boost`
                              : 'Boost Listing (From ₹9)'}
                          </span>
                        </button>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      {!isSold ? (
                        <button
                          onClick={() => openChatForProduct(product)}
                          className="flex-1 py-2.5 sm:py-3 px-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs sm:text-sm rounded-xl uppercase tracking-wider transition-all cursor-pointer shadow-lg flex items-center justify-center gap-1.5 active:scale-[0.99]"
                        >
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                          </svg>
                          <span>Chat</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleFindSimilar}
                          className="flex-1 py-2.5 sm:py-3 px-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs rounded-xl uppercase tracking-wider transition-all cursor-pointer shadow-lg text-center"
                        >
                          Find Another Like This
                        </button>
                      )}

                      {!isSold && (
                        <button
                          type="button"
                          disabled={isAskingAvail}
                          onClick={handleStillAvailable}
                          className="py-2.5 sm:py-3 px-3 rounded-xl text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer border bg-[#70D100]/15 text-[#70D100] border-[#70D100]/40 hover:bg-[#70D100]/25 shrink-0 disabled:opacity-50"
                          title='Send 1-tap "Is this still available?"'
                        >
                          {isAskingAvail ? 'Sending…' : 'Still available?'}
                        </button>
                      )}

                      <button
                        onClick={() => toggleSaveProduct(product.id, product)}
                        className={`py-2.5 sm:py-3 px-3 rounded-xl text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer border flex items-center justify-center gap-1 shrink-0 active:scale-[0.98] ${
                          isSaved
                            ? 'bg-white text-black border-white shadow-md'
                            : 'bg-white/5 text-white border-white/20 hover:bg-white/10'
                        }`}
                        title={isSaved ? "Saved" : "Save Item"}
                        aria-label={isSaved ? "Saved" : "Save Item"}
                      >
                        <span className="text-sm">{isSaved ? '♥' : '♡'}</span>
                      </button>
                    </div>

                    {isSold && (
                      <button
                        type="button"
                        disabled={isSavingSearch || savedSearchDone}
                        onClick={handleSaveSimilarSearch}
                        className={`w-full py-2 rounded-xl text-[11px] font-semibold uppercase tracking-wider transition-all cursor-pointer border ${
                          savedSearchDone
                            ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/40'
                            : 'bg-white/5 text-white/85 border-white/15 hover:bg-white/10'
                        }`}
                      >
                        {savedSearchDone ? '✓ Search Alert Saved' : isSavingSearch ? 'Saving Search…' : '🔔 Notify Me When Similar Item Drops'}
                      </button>
                    )}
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
                  <div className="space-y-2.5">
                    <button
                      onClick={() => openChatForProduct(product)}
                      className="w-full py-4 bg-[#70D100] text-black font-semibold text-sm rounded-[39px] uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-xl flex items-center justify-center gap-2"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                      </svg>
                      <span>Chat with Seller</span>
                    </button>
                    <button
                      type="button"
                      disabled={isAskingAvail}
                      onClick={handleStillAvailable}
                      className="w-full py-3 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/40 rounded-[39px] text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <span>⚡</span>
                      <span>{isAskingAvail ? 'Sending…' : '1-Tap: "Is this still available?"'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="w-full py-2.5 px-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs font-semibold uppercase tracking-wider text-center">
                      This item is Sold Out
                    </div>
                    <button
                      type="button"
                      onClick={handleFindSimilar}
                      className="w-full py-3.5 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs rounded-[39px] uppercase tracking-wider transition-all cursor-pointer shadow-xl text-center"
                    >
                      Find Another Like This
                    </button>
                    <button
                      type="button"
                      disabled={isSavingSearch || savedSearchDone}
                      onClick={handleSaveSimilarSearch}
                      className={`w-full py-3 rounded-[39px] text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer border ${
                        savedSearchDone
                          ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/40'
                          : 'bg-white/5 text-white border-white/20 hover:bg-white/10'
                      }`}
                    >
                      {savedSearchDone ? '✓ Search Alert Saved' : isSavingSearch ? 'Saving…' : '🔔 Save Search for Similar Items'}
                    </button>
                  </div>
                )}

                {/* Action Buttons Row */}
                {isOwner ? (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-2">
                      {!(isSold && expiredSold) && (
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
                      )}

                      {!isSold && !expiredSold && (
                        <button
                          type="button"
                          disabled={isReserving}
                          onClick={handleToggleReserved}
                          className={`flex-1 py-3 rounded-[39px] text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer border flex items-center justify-center gap-1 ${
                            isReserved
                              ? 'bg-amber-400 text-black border-amber-300'
                              : 'bg-amber-400/10 hover:bg-amber-400/20 text-amber-300 border-amber-400/35'
                          } disabled:opacity-50`}
                          title="Mark listing as Reserved"
                        >
                          <span>{isReserved ? 'Reserved ✓' : 'Reserve'}</span>
                        </button>
                      )}

                      {!(isSold && expiredSold) && (
                        <button
                          onClick={() => setConfirmSoldModalOpen(true)}
                          className="flex-1 py-3 bg-white/5 text-white/90 hover:text-white border border-white/20 rounded-[39px] text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5"
                          title="Mark item status"
                        >
                          <span>{isSold ? 'Re-List' : 'Mark Sold'}</span>
                        </button>
                      )}

                      <button
                        onClick={() => setConfirmDeleteModalOpen(true)}
                        className={`${isSold && expiredSold ? 'w-full py-3.5 rounded-[39px]' : 'px-4 py-3 rounded-[39px]'} bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 text-[11px] font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-1.5`}
                        title="Delete listing permanently"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span>Delete</span>
                      </button>
                    </div>

                    {!isSold && !expiredSold && (() => {
                      const activeBoost = getActiveBoostInfo(product);
                      return (
                        <button
                          type="button"
                          onClick={() => setBoostModalOpen(true)}
                          className={`w-full py-3 rounded-[39px] text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 border ${
                            activeBoost.isActive
                              ? 'bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border-[#70D100]/40'
                              : 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 border-amber-400/40'
                          }`}
                          title="Boost listing visibility"
                        >
                          <span>⚡</span>
                          <span>
                            {activeBoost.isActive
                              ? `${activeBoost.plan.name} Active • Extend Boost`
                              : 'Boost Listing (From ₹9)'}
                          </span>
                        </button>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="flex gap-3">
                    <button
                      onClick={() => toggleSaveProduct(product.id, product)}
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

              {/* Price-Drop Budget Alert Box (Buyers on Available Items) */}
              {!isOwner && !isSold && isSupabaseConfigured && (
                <form
                  onSubmit={handleSavePriceAlert}
                  className="mt-3 p-3 rounded-xl bg-[#171914] border border-white/10 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-white/85 flex items-center gap-1.5">
                      <span className="text-[#70D100]">📉</span>
                      <span>Price-Drop Alert</span>
                    </span>
                    {existingPriceAlert && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30">
                        Active ≤ ₹{Number(existingPriceAlert.target_price).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-white/45">₹</span>
                      <input
                        type="number"
                        min="1"
                        max={Math.max(1, Number(product?.price) || 999999)}
                        value={priceAlertTarget}
                        onChange={(e) => setPriceAlertTarget(e.target.value)}
                        placeholder="Budget (e.g. 550)"
                        aria-label="Target budget price in rupees"
                        className="w-full bg-black border border-white/15 rounded-lg pl-6 pr-2.5 py-1.5 text-xs text-white placeholder:text-white/30 outline-none focus:border-[#70D100]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isSavingAlert}
                      className="px-3 py-1.5 rounded-lg bg-[#70D100] text-black text-[11px] font-bold uppercase tracking-wider hover:bg-[#5fb300] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {isSavingAlert ? 'Saving…' : existingPriceAlert ? 'Update' : 'Set Alert'}
                    </button>
                    {existingPriceAlert && (
                      <button
                        type="button"
                        disabled={isSavingAlert}
                        onClick={handleRemovePriceAlert}
                        className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-red-500/20 text-white/60 hover:text-red-300 border border-white/10 text-[11px] font-medium transition-colors cursor-pointer"
                        title="Remove price-drop alert"
                      >
                        Off
                      </button>
                    )}
                  </div>
                </form>
              )}

              {/* Semester / Move-out Bundle Contents */}
              {isBundle && (
                <div className="mt-3 p-3.5 rounded-xl bg-[#171914] border border-[#70D100]/30 space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <span>📦</span>
                      <span>Included in Bundle</span>
                    </span>
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                      canSplitBundle
                        ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/30'
                        : 'bg-white/10 text-white/75 border-white/15'
                    }`}>
                      {canSplitBundle ? 'Will split items' : 'Complete bundle only'}
                    </span>
                  </div>
                  {bundleItems.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {bundleItems.map((bItem, bIdx) => (
                        <span
                          key={`${bItem}-${bIdx}`}
                          className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-black/70 border border-white/10 text-white/90"
                        >
                          <span className="text-[#70D100] font-bold">✓</span>
                          <span>{bItem}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-white/55">Multiple items sold together in one chat.</p>
                  )}
                </div>
              )}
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
              <span className="font-semibold text-black">{product.category === 'Textbooks & Notes' ? 'Books' : product.category}</span>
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

            {product.author && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Author</span>
                <span className="font-semibold text-black">{product.author}</span>
              </div>
            )}

            {product.edition && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Edition</span>
                <span className="font-semibold text-black">{product.edition}</span>
              </div>
            )}

            {product.subject && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Subject</span>
                <span className="font-semibold text-black">{product.subject}</span>
              </div>
            )}

            {product.notesIncluded && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Notes Included</span>
                <span className="font-semibold text-black">{product.notesIncluded}</span>
              </div>
            )}

            {(product.department || product.departmentSpec) && (
              <div>
                <span className="text-dark-grey/60 text-xs block uppercase font-medium">Department</span>
                <span className="font-semibold text-black">{product.department || product.departmentSpec}</span>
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
                      {Number(product.securityDeposit ?? 0) === 0 || String(product.securityDeposit).toLowerCase().includes('nil') || String(product.securityDeposit).toLowerCase().includes('zero') || String(product.securityDeposit).toLowerCase().includes('no') ? 'Nil' : !isNaN(Number(product.securityDeposit)) ? `₹${Number(product.securityDeposit).toLocaleString('en-IN')}` : product.securityDeposit}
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
              <span className="font-semibold text-black">{product.pickupLocation || product.pickup_location || (product.category === 'Flat Deals' ? 'Flat Location' : 'Main Campus')}</span>
            </div>

            <div>
              <span className="text-dark-grey/60 text-xs block uppercase font-medium">
                {shouldShowUpdated(product) ? 'Last Updated' : 'Listed Date'}
              </span>
              <span className={`font-semibold ${shouldShowUpdated(product) ? 'text-[#3F7700]' : 'text-black'}`}>
                {shouldShowUpdated(product) ? product.lastUpdated : (product.listedDate || 'Recently')}
              </span>
              {shouldShowUpdated(product) && product.listedDate && (
                <span className="text-[11px] text-dark-grey/60 block mt-0.5">
                  Listed {product.listedDate}
                </span>
              )}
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
              {relatedProducts.map((relProd, idx) => (
                <ProductCard
                  key={relProd.id || relProd.slug || idx}
                  product={relProd}
                  isSaved={(savedProductIds || []).some((id) => {
                    const s = String(id).toLowerCase();
                    return (relProd.id && s === String(relProd.id).toLowerCase()) || (relProd.slug && s === String(relProd.slug).toLowerCase());
                  })}
                  isOwner={Boolean(currentUser?.id && String(relProd.seller_id || relProd.seller?.id) === String(currentUser.id))}
                  onToggleSave={toggleSaveProduct}
                  onOpenProfile={openUserProfileModal}
                  priority={idx < 4}
                  onNavigate={handleNav}
                />
              ))}
            </div>
          </div>
        )}

      </div>

      {/* STICKY MOBILE CONVERSION BAR (Visible on Mobile Screens Only) */}
      <div className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0f110d]/95 backdrop-blur-xl border-t border-white/10 px-4 pt-2.5 mobile-safe-bottom-lg flex items-center justify-between gap-3 shadow-[0_-4px_20px_rgba(0,0,0,0.15)]">
        {/* Safe area bleed to eliminate any white gap below the bar on mobile web browsers */}
        <div className="absolute top-full inset-x-0 h-40 bg-[#0f110d] pointer-events-none" />
        <div className="min-w-0 flex-1">
          <div className="text-[10px] text-white/50 uppercase tracking-wider font-unica flex items-center gap-1.5">
            <span>Price</span>
            {product.negotiable && <span className="text-[#70D100] font-sans font-normal">(Neg)</span>}
          </div>
          <div className="font-unica text-2xl text-[#70D100] font-normal truncate">
            ₹{(Number.isFinite(Number(product?.price)) ? Number(product.price) : 0).toLocaleString('en-IN')}
            {product.category === 'Flat Deals' && (
              <span className="text-xs text-white/60 font-sans ml-1">/mo</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          {!isOwner && (
            <button
              onClick={() => toggleSaveProduct(product?.id || product?.slug, product)}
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
          )}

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
              type="button"
              onClick={handleFindSimilar}
              className="px-5 py-3 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg active:scale-95"
            >
              Find Similar
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
