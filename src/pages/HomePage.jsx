import React, { useRef, useEffect, useMemo, useState } from 'react';
import { useMarketplace, getDeletedListingIds } from '../context/MarketplaceContext';
import { CATEGORIES } from '../data/products';
import SearchBar from '../components/SearchBar';
import ProductCard from '../components/ProductCard';
import { selectHomepageShowcase, isItemOwnedBy } from '../utils/productRanking';
import { getActiveBoostInfo } from '../services/paymentService';
import { useSEO } from '../hooks/useSEO';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';

function areItemsIdentical(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const imgA = typeof a.images?.[0] === 'string' ? a.images[0] : a.images?.[0]?.image_url;
  const imgB = typeof b.images?.[0] === 'string' ? b.images[0] : b.images?.[0]?.image_url;
  return (
    String(a.id || a.slug) === String(b.id || b.slug) &&
    a.price === b.price &&
    a.title === b.title &&
    a.status === b.status &&
    a.image === b.image &&
    a.coverImage === b.coverImage &&
    a.cover_image_url === b.cover_image_url &&
    imgA === imgB &&
    a.specifications?.coverImage === b.specifications?.coverImage &&
    a.description === b.description &&
    a.condition === b.condition &&
    (a.pickupLocation || a.pickup_location) === (b.pickupLocation || b.pickup_location) &&
    (a.brokerage ?? a.specifications?.brokerage) === (b.brokerage ?? b.specifications?.brokerage) &&
    a.category === b.category &&
    a.negotiable === b.negotiable &&
    a.updated_at === b.updated_at &&
    a.boost_tier === b.boost_tier &&
    a.boosted_until === b.boosted_until &&
    a.hasUrgent === b.hasUrgent &&
    Boolean(a.specifications?.isBundle) === Boolean(b.specifications?.isBundle) &&
    Boolean(a.specifications?.canSplitBundle) === Boolean(b.specifications?.canSplitBundle) &&
    a.photos_purged === b.photos_purged &&
    a.specifications?.photos_purged === b.specifications?.photos_purged &&
    a.seller?.name === b.seller?.name &&
    a.seller?.avatar === b.seller?.avatar &&
    a.seller?.year === b.seller?.year &&
    a.seller?.department === b.seller?.department
  );
}

export default function HomePage({ onNavigate, scrollToSection }) {
  useSEO({
    title: 'SRMART | Buy & Sell Campus Marketplace for SRM',
    description: 'SRMART is the verified peer-to-peer campus marketplace for SRM students in Chennai & Kattankulathur (SRMIST). Buy & sell cycles, calculators, lab coats, books, and hostel items.',
    canonicalPath: '/',
    noindex: false,
    keywords: 'srm mart, srmart, srm marketplace, srm market, srm campus marketplace, srm, srm chennai, srmist kattankulathur, srm ktr marketplace, srm ktr, srm student marketplace, srm university, srm used cycles, srm bicycles, srm lab coat, srm scientific calculator, srm casio fx-991cw, srm engineering books, srm drafter, srm hostel items, srm mattress, srm cooler, buy and sell srm, srm second hand, srm ramapuram, srm vadapalani',
  });

  const {
    products,
    filteredProducts,
    currentUser,
    openAuthModal,
    setSelectedCategory,
    selectedCategory = 'All',
    searchQuery = '',
    conversations,
    savedProductIds,
    toggleSaveProduct,
    openUserProfileModal,
    listingsError,
    loading,
    isOnline,
    refreshListings,
    checkFeedPulseAndSync,
  } = useMarketplace();
  const marketplaceRef = useRef(null);
  const bentoRafRef = useRef(null);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => {
      mq.removeEventListener('change', onChange);
      if (bentoRafRef.current) cancelAnimationFrame(bentoRafRef.current);
    };
  }, []);

  // 5 top official campus categories + More (total 6 tiles)
  const displayCategoryTiles = [
    { name: 'Projects', category: 'Projects' },
    { name: 'Lab & Uniforms', category: 'Lab & Uniforms' },
    { name: 'Calculators', category: 'Calculators' },
    { name: 'Flat Deals', category: 'Flat Deals' },
    { name: 'Furniture', category: 'Furniture' },
    { name: 'More →', category: 'All', isMore: true },
  ];

  const validCatalog = useMemo(() => {
    const deletedIds = getDeletedListingIds();
    return (Array.isArray(products) ? products : []).filter(
      (p) =>
        p &&
        p.id &&
        p.status === 'available' &&
        !p.isDeleted &&
        p.photos_purged !== true &&
        p.specifications?.photos_purged !== true &&
        p.status !== 'deleted' &&
        p.status !== 'hidden' &&
        !deletedIds.has(String(p.id).toLowerCase()) &&
        (!p.slug || !deletedIds.has(String(p.slug).toLowerCase()))
    );
  }, [products]);

  const [spotlightTick, setSpotlightTick] = useState(() => Math.floor(Date.now() / 300_000));
  const [manualSpotlightBatch, setManualSpotlightBatch] = useState(0);

  useEffect(() => {
    let timer;
    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      setSpotlightTick(Math.floor(Date.now() / 300_000));
      timer = setTimeout(schedule, 300_000 - (Date.now() % 300_000) + 50);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', schedule); };
  }, []);

  const rotationKey = `${spotlightTick}_${manualSpotlightBatch}`;
  const prevDealsRotationKeyRef = useRef(rotationKey);

  const mobileSpotlightCount = useMemo(() => {
    const nowMs = Date.now();
    return validCatalog.filter((p) => {
      const info = getActiveBoostInfo(p, nowMs);
      return info.isActive && info.isSpotlight;
    }).length;
  }, [validCatalog]);

  const freshDeals = useMemo(() => {
    return selectHomepageShowcase(validCatalog, {
      conversations,
      savedProductIds,
      allProducts: products,
      currentUserId: currentUser?.id,
      batchOffset: manualSpotlightBatch,
      now: spotlightTick * 300_000 + 1,
    });
  }, [validCatalog, products, savedProductIds, currentUser?.id, conversations, spotlightTick, manualSpotlightBatch]);

  // Stabilized campus deals: maintain rock-solid card positions during app boot to eliminate flickering
  const [dealsItems, setDealsItems] = useState(freshDeals);
  const dealCandidates = dealsItems.length > 0 ? dealsItems : freshDeals;
  useEffect(() => {
    const isRotationChange = prevDealsRotationKeyRef.current !== rotationKey;
    prevDealsRotationKeyRef.current = rotationKey;

    if (validCatalog.length === 0) {
      setDealsItems([]);
      return;
    }

    if (freshDeals.length === 0) return;

    if (isRotationChange) {
      setDealsItems(freshDeals);
      return;
    }

    const validMap = new Map(validCatalog.map((v) => [String(v.id), v]));

    setDealsItems((prev) => {
      if (!prev || prev.length === 0) return freshDeals;

      const cleanPrev = prev.filter((p) => p && p.id);
      // Check if displayed deals are still active and available in the catalog
      const prevAvailable = cleanPrev.length > 0 && cleanPrev.every((oldP) =>
        validMap.has(String(oldP.id))
      );

      // If existing displayed deals contain any listing owned by the active user,
      // and other campus deals exist from other students, adopt freshDeals immediately
      const myId = currentUser?.id;
      const hasOwnDealInPrev = myId && cleanPrev.some((p) => isItemOwnedBy(p, myId));
      const hasOtherDeals = validCatalog.some((v) => !isItemOwnedBy(v, myId));
      if (hasOwnDealInPrev && hasOtherDeals) {
        return freshDeals;
      }

      const hasNewPromotedDeal = freshDeals.some((fd) => {
        const info = getActiveBoostInfo(fd);
        return (
          info.isActive &&
          (info.tier === 'spotlight' || info.tier === 'spotlight_ext' || info.tier === 'quick') &&
          !cleanPrev.some(
            (oldP) =>
              String(oldP.id) === String(fd.id) &&
              oldP.boost_tier === fd.boost_tier &&
              oldP.boosted_until === fd.boosted_until
          )
        );
      });
      if (hasNewPromotedDeal) {
        return freshDeals;
      }

      // If existing displayed deals are still valid, update them in-place with latest data (e.g. price updates)
      // without swapping card positions so the UI never flickers on app open
      if (prevAvailable && cleanPrev.length >= Math.min(6, validCatalog.length)) {
        let hasAnyChange = false;
        const updated = cleanPrev.map((oldP) => {
          const fresh = validMap.get(String(oldP.id));
          if (!fresh) return oldP;
          if (areItemsIdentical(oldP, fresh)) return oldP;
          hasAnyChange = true;
          return { ...oldP, ...fresh };
        });
        return hasAnyChange ? updated : prev;
      }

      return freshDeals;
    });
  }, [freshDeals, validCatalog, currentUser?.id, rotationKey]);

  const savedSet = useMemo(() => {
    const set = new Set();
    (savedProductIds || []).forEach((id) => {
      if (id) set.add(String(id).toLowerCase());
    });
    return set;
  }, [savedProductIds]);
  const currentUserId = currentUser?.id;

  const availableFilteredProducts = useMemo(() => {
    const deletedIds = getDeletedListingIds();
    return (Array.isArray(filteredProducts) ? filteredProducts : []).filter(
      (p) =>
        p &&
        p.id &&
        p.status === 'available' &&
        !p.isDeleted &&
        p.photos_purged !== true &&
        p.specifications?.photos_purged !== true &&
        !deletedIds.has(String(p.id).toLowerCase()) &&
        (!p.slug || !deletedIds.has(String(p.slug).toLowerCase()))
    );
  }, [filteredProducts]);

  const desktopSpotlightCount = useMemo(() => {
    const nowMs = Date.now();
    return availableFilteredProducts.filter((p) => {
      const info = getActiveBoostInfo(p, nowMs);
      return info.isActive && info.isSpotlight;
    }).length;
  }, [availableFilteredProducts]);

  const freshTop6 = useMemo(() => {
    return selectHomepageShowcase(availableFilteredProducts, {
      conversations,
      savedProductIds,
      allProducts: products,
      currentUserId: currentUser?.id,
      batchOffset: manualSpotlightBatch,
      now: spotlightTick * 300_000 + 1,
    });
  }, [availableFilteredProducts, savedProductIds, products, currentUser?.id, conversations, spotlightTick, manualSpotlightBatch]);

  // Stabilized campus browse items: maintain rock-solid card positions during app boot to eliminate flickering
  const [displayedHomeProducts, setDisplayedHomeProducts] = useState(freshTop6);
  const homeCandidates = displayedHomeProducts.length > 0 ? displayedHomeProducts : freshTop6;
  const [dealVisibility, setDealVisibility] = useState({ key: '', available: new Set(), failed: false });
  const visibilityKey = [...new Set([...dealCandidates, ...homeCandidates].map(deal => String(deal.id || '').toLowerCase())
    .filter(id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)))].sort().join(',');
  useEffect(() => {
    if (!visibilityKey) return;
    const controller = new AbortController();
    let verifying = false;
    let lastCheckedAt = 0;
    let trailingTimer = null;
    const verify = async () => {
      if (verifying || document.hidden || controller.signal.aborted) return;
      clearTimeout(trailingTimer);
      trailingTimer = null;
      verifying = true;
      lastCheckedAt = Date.now();
      try {
        const res = await fetch(`/api/listing-visibility?ids=${visibilityKey}`, { signal: controller.signal });
        if (!res.ok) throw new Error('Could not check listing availability.');
        const body = await res.json();
        if (controller.signal.aborted) return;
        if (!Array.isArray(body?.available)) throw new Error('Invalid listing response.');
        const available = new Set(body.available.map(String));
        setDealVisibility({ key: visibilityKey, available, failed: false });
      } catch {
        if (!controller.signal.aborted) setDealVisibility(previous => ({ ...previous, key: visibilityKey, failed: true }));
      } finally {
        verifying = false;
      }
    };
    verify();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') {
        clearTimeout(trailingTimer);
        trailingTimer = null;
        return;
      }
      const elapsed = Date.now() - lastCheckedAt;
      if (elapsed >= 60000) {
        verify();
      } else if (!trailingTimer) {
        trailingTimer = setTimeout(() => {
          trailingTimer = null;
          verify();
        }, 60000 - elapsed);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      controller.abort();
      clearTimeout(trailingTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [visibilityKey]);

  const availabilityError = dealVisibility.key === visibilityKey && dealVisibility.failed;
  const verifyingCards = Boolean(visibilityKey && dealVisibility.key !== visibilityKey);
  const isVisibleListing = item => !visibilityKey || availabilityError || verifyingCards || dealVisibility.available.has(String(item.id).toLowerCase());
  const activeDeals = dealCandidates.filter(isVisibleListing);
  const homeProducts = homeCandidates.filter(isVisibleListing);

  const filterKey = `${selectedCategory}__${(searchQuery || '').trim()}__${rotationKey}`;
  const prevFilterKeyRef = useRef(filterKey);
  const hasLoadedInitialSnapshotRef = useRef(
    Array.isArray(freshTop6) && freshTop6.length > 0
  );

  useEffect(() => {
    const isFilterChange = prevFilterKeyRef.current !== filterKey;
    prevFilterKeyRef.current = filterKey;

    if (isFilterChange || !hasLoadedInitialSnapshotRef.current) {
      setDisplayedHomeProducts(freshTop6);
      if (freshTop6.length > 0) {
        hasLoadedInitialSnapshotRef.current = true;
      }
      return;
    }

    setDisplayedHomeProducts((prev) => {
      if (!prev || prev.length === 0) return freshTop6;

      const cleanPrev = prev.filter((p) => p && p.id);
      const deletedIds = getDeletedListingIds();
      let hasAnyChange = false;

      // Update existing 6 cards IN-PLACE so card positions never jump or flicker
      const productsById = new Map();
      if (Array.isArray(products)) {
        for (const p of products) {
          if (p && p.id) productsById.set(String(p.id), p);
        }
      }
      const updatedInPlace = cleanPrev
        .map((oldItem) => {
          const fresh = productsById.get(String(oldItem.id));
          if (!fresh) return oldItem;
          if (areItemsIdentical(oldItem, fresh)) {
            return oldItem; // Exact same reference - zero re-render!
          }
          hasAnyChange = true;
          return { ...oldItem, ...fresh };
        })
        .filter((item) => {
          if (!item || !item.id) return false;
          const idStr = String(item.id).toLowerCase();
          const slugStr = String(item.slug || '').toLowerCase();
          const isDeleted =
            item.isDeleted ||
            item.photos_purged === true ||
            item.specifications?.photos_purged === true ||
            deletedIds.has(idStr) ||
            (slugStr && deletedIds.has(slugStr)) ||
            item.status === 'deleted' ||
            item.status === 'hidden' ||
            item.status === 'unavailable';
          if (isDeleted) hasAnyChange = true;
          return !isDeleted;
        });

      // If displayed cards previously locked in the user's own listing at the top,
      // and other campus items exist from other students, adopt freshTop6 immediately
      const myId = currentUser?.id;
      const hasOwnAtTopInPrev = myId && updatedInPlace.slice(0, 3).some((p) => isItemOwnedBy(p, myId));
      const hasOtherItems = (Array.isArray(products) ? products : []).some(
        (p) => p && p.status === 'available' && !isItemOwnedBy(p, myId)
      );
      if (hasOwnAtTopInPrev && hasOtherItems) {
        return freshTop6;
      }

      const hasNewPromotedTop = freshTop6.some((ft) => {
        const info = getActiveBoostInfo(ft);
        return (
          info.isActive &&
          (info.tier === 'spotlight' || info.tier === 'spotlight_ext' || info.tier === 'quick') &&
          !updatedInPlace.some(
            (oldP) =>
              String(oldP.id) === String(ft.id) &&
              oldP.boost_tier === ft.boost_tier &&
              oldP.boosted_until === ft.boosted_until
          )
        );
      });
      if (hasNewPromotedTop) {
        return freshTop6;
      }

      if (updatedInPlace.length >= Math.min(cleanPrev.length, freshTop6.length)) {
        return hasAnyChange ? updatedInPlace : prev;
      }

      const existingIds = new Set(updatedInPlace.map((p) => String(p.id)));
      const fillers = freshTop6.filter((p) => p && p.id && !existingIds.has(String(p.id)));
      return [...updatedInPlace, ...fillers].slice(0, 6);
    });
  }, [freshTop6, filterKey, products]);

  // Responsive Refresh on Navigation & Click: Instantly scrolls to top smoothly
  useEffect(() => {
    const handleRefreshHome = () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    window.addEventListener('srmart_refresh_home', handleRefreshHome);
    return () => window.removeEventListener('srmart_refresh_home', handleRefreshHome);
  }, []);

  // Live Instant Marketplace Synchronization: Reflect real-time additions, updates, status changes, and deletions across all open tabs/apps
  useEffect(() => {
    const handleLiveSync = (e) => {
      const data = e.detail;
      if (!data || !data.action) return;

      if (data.action === 'INSERT' && data.listing) {
        const item = data.listing;
        const isOwn = isItemOwnedBy(item, currentUser?.id);
        const cat = String(selectedCategory || 'All').trim().toLowerCase();
        const matchesCat = cat === 'all' || (item.category && String(item.category).trim().toLowerCase() === cat);
        const search = (searchQuery || '').trim().toLowerCase();
        const matchesSearch = !search || (item.title && String(item.title).toLowerCase().includes(search));

        if (matchesCat && matchesSearch) {
          setDisplayedHomeProducts((prev) => {
            const cleanPrev = (prev || []).filter((p) => p && p.id);
            if (cleanPrev.some((p) => String(p.id) === String(item.id) || (p.slug && p.slug === item.slug))) {
              return cleanPrev.map((p) => (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug)) ? { ...p, ...item } : p);
            }
            if (isOwn) {
              return [...cleanPrev, item].slice(0, 6);
            }
            return [item, ...cleanPrev].slice(0, 6);
          });
        }
      } else if (data.action === 'UPDATE' && data.listing) {
        const item = data.listing;
        const isSoldOrDeleted = item.status === 'sold' || item.status === 'deleted' || item.status === 'hidden' || item.isDeleted;
        setDisplayedHomeProducts((prev) => {
          if (isSoldOrDeleted) {
            return (prev || []).filter((p) => p && String(p.id) !== String(item.id) && p.slug !== item.slug);
          }
          return (prev || []).map((p) =>
            (p && (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug)))
              ? { ...p, ...item }
              : p
          );
        });
        setDealsItems((prev) => {
          if (isSoldOrDeleted) {
            return (prev || []).filter((p) => p && String(p.id) !== String(item.id) && p.slug !== item.slug);
          }
          return (prev || []).map((p) =>
            (p && (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug)))
              ? { ...p, ...item }
              : p
          );
        });
      } else if (data.action === 'STATUS' && data.listingId) {
        const idStr = String(data.listingId).toLowerCase();
        if (data.status === 'sold' || data.status === 'deleted' || data.status === 'hidden') {
          setDisplayedHomeProducts((prev) =>
            (prev || []).filter((p) => p && String(p.id).toLowerCase() !== idStr && String(p.slug || '').toLowerCase() !== idStr)
          );
          setDealsItems((prev) =>
            (prev || []).filter((p) => p && String(p.id).toLowerCase() !== idStr && String(p.slug || '').toLowerCase() !== idStr)
          );
        }
      } else if (data.action === 'DELETE' && data.listingId) {
        const idStr = String(data.listingId).toLowerCase();
        setDisplayedHomeProducts((prev) =>
          (prev || []).filter((p) => p && String(p.id).toLowerCase() !== idStr && String(p.slug || '').toLowerCase() !== idStr)
        );
        setDealsItems((prev) =>
          (prev || []).filter((p) => p && String(p.id).toLowerCase() !== idStr && String(p.slug || '').toLowerCase() !== idStr)
        );
      }
    };

    window.addEventListener('srmart_listing_sync', handleLiveSync);
    return () => window.removeEventListener('srmart_listing_sync', handleLiveSync);
  }, [selectedCategory, searchQuery, currentUser?.id]);

  useEffect(() => {
    if (scrollToSection === 'how-it-works' || window.location.hash === '#how-it-works' || window.location.pathname === '/process') {
      const timer = setTimeout(() => {
        const el = document.getElementById('how-it-works');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
        }
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [scrollToSection]);

  const hasRestoredScrollRef = useRef(false);

  // Restore scroll position ONLY when returning from product detail page or publish page
  useEffect(() => {
    if (hasRestoredScrollRef.current) return;
    try {
      const prevPath = sessionStorage.getItem('srmart_prev_path') || '';
      const lastExited = sessionStorage.getItem('srmart_last_exited_path') || '';
      const isReturningFlag = sessionStorage.getItem('srmart_returning_from_product') === 'true';
      const isReturningFromItem = (
        isReturningFlag ||
        prevPath.startsWith('/product/') ||
        prevPath.startsWith('/publish') ||
        lastExited.startsWith('/product/') ||
        lastExited.startsWith('/publish')
      );

      if (!isReturningFromItem) {
        hasRestoredScrollRef.current = true;
        sessionStorage.removeItem('srmart_home_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/');
        sessionStorage.removeItem('srmart_returning_from_product');
        return;
      }

      const savedScroll = sessionStorage.getItem('srmart_home_scroll_pos') || sessionStorage.getItem('srmart_scroll_/');
      if (savedScroll !== null && savedScroll !== undefined) {
        const targetY = parseInt(savedScroll, 10);
        if (!isNaN(targetY) && targetY > 0) {
          let attempts = 0;
          let rafId;

          const applyScroll = (y) => {
            window.scrollTo({ top: y, left: 0, behavior: 'instant' });
            if (document.documentElement) document.documentElement.scrollTop = y;
            if (document.body) document.body.scrollTop = y;
          };

          const restoreScroll = () => {
            attempts++;
            const docHeight = Math.max(
              document.documentElement ? document.documentElement.scrollHeight : 0,
              document.body ? document.body.scrollHeight : 0
            );
            const maxScroll = Math.max(0, docHeight - window.innerHeight);

            if (maxScroll >= targetY) {
              applyScroll(targetY);
              hasRestoredScrollRef.current = true;
              sessionStorage.removeItem('srmart_home_scroll_pos');
              sessionStorage.removeItem('srmart_returning_from_product');
            } else if (attempts >= 24) {
              if (maxScroll > 0) {
                applyScroll(Math.min(targetY, maxScroll));
              }
              hasRestoredScrollRef.current = true;
              sessionStorage.removeItem('srmart_home_scroll_pos');
              sessionStorage.removeItem('srmart_returning_from_product');
            } else {
              rafId = requestAnimationFrame(restoreScroll);
            }
          };

          rafId = requestAnimationFrame(restoreScroll);
          return () => {
            if (rafId) cancelAnimationFrame(rafId);
          };
        }
      }
    } catch (e) {}
  }, [homeProducts.length, activeDeals.length]);

  // Cancel restoration only after grace period if user manually wheels/touches
  useEffect(() => {
    let timer = null;
    let isListening = false;

    timer = setTimeout(() => {
      isListening = true;
    }, 400);

    const cancelRestoration = () => {
      if (isListening) {
        hasRestoredScrollRef.current = true;
      }
    };

    window.addEventListener('wheel', cancelRestoration, { passive: true });
    window.addEventListener('touchmove', cancelRestoration, { passive: true });
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('wheel', cancelRestoration);
      window.removeEventListener('touchmove', cancelRestoration);
    };
  }, []);

  const handleNav = (path, e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (path && (path.startsWith('/product/') || path.startsWith('/publish'))) {
      try {
        const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
        sessionStorage.setItem('srmart_home_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/', currentY);
        sessionStorage.setItem('srmart_prev_path', window.location.pathname + window.location.search);
        sessionStorage.setItem('srmart_returning_from_product', 'true');
      } catch (err) {}
    }
    if (path === '/browse' || (typeof path === 'string' && path.startsWith('/browse?'))) {
      try {
        sessionStorage.removeItem('srmart_browse_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/browse');
      } catch (err) {}
    }
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const scrollToMarketplace = () => {
    if (marketplaceRef.current) {
      marketplaceRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleMouseMove = (e) => {
    const clientX = e.clientX;
    const clientY = e.clientY;
    const card = e.currentTarget;
    if (bentoRafRef.current) cancelAnimationFrame(bentoRafRef.current);
    bentoRafRef.current = requestAnimationFrame(() => {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mouse-x', `${clientX - rect.left}px`);
      card.style.setProperty('--mouse-y', `${clientY - rect.top}px`);
    });
  };

  const bentoSteps = [
    {
      num: '01',
      title: 'Find Something On Campus',
      desc: 'Browse textbooks, calculators, cycles, headphones, and hostel essentials listed by fellow students.',
      actionText: 'Next Step →',
      gridClass: 'sm:col-span-2 sm:row-span-1 md:col-span-2 md:row-span-1',
      titleClass: 'text-2xl sm:text-3xl lg:text-4xl',
      descClass: 'text-base sm:text-lg',
    },
    {
      num: '02',
      title: 'Connect & Negotiate',
      desc: 'Send an instant message to sellers to negotiate price or ask questions.',
      actionText: 'Next Step →',
      gridClass: 'sm:col-span-1 sm:row-span-1 md:col-span-1 md:row-span-1',
      titleClass: 'text-xl sm:text-2xl',
      descClass: 'text-sm sm:text-base',
    },
    {
      num: '03',
      title: 'Meet & Exchange',
      desc: 'Meet up on your way to class at Java Canteen, Tech Park, UB, or Hostels for an instant handover.',
      actionText: 'Browse →',
      gridClass: 'sm:col-span-1 sm:row-span-1 md:col-span-1 md:row-span-1',
      titleClass: 'text-xl sm:text-2xl',
      descClass: 'text-sm sm:text-base',
    },
  ];


  return (
    <div className="min-h-screen bg-off-white font-supreme">
      {/* MOBILE APP HOME PAGE (Mobile Only) */}
      {!isDesktop && (
      <section className="block md:hidden pt-safe-top pb-10 px-5 bg-off-white relative overflow-x-clip">
        {/* Background Matrix Pattern Header with precise 20% top fade */}
        <div 
          className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[520px] pointer-events-none opacity-50 z-0"
          style={{
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.5) 4%, black 10%, black 75%, transparent 100%)',
            maskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.5) 4%, black 10%, black 75%, transparent 100%)'
          }}
        >
          <img 
            alt=""
            src="/images/led-matrix.png"
            loading="eager"
            decoding="async"
            fetchPriority="high"
            className="w-full h-full object-cover scale-y-[-1]" 
          />
        </div>

        <div className="relative z-10">
          {/* Top App Bar: SRMART on left with white navbar pill, Profile avatar on right */}
          <div className="flex items-center justify-between py-1 mb-8">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 bg-white/95 backdrop-blur-[16px] rounded-full border border-white/80 shadow-[0_10px_35px_rgba(0,0,0,0.08)]">
              <img
                src="/images/logo-icon.png?v=restore-2"
                alt="SRMART Logo"
                loading="eager"
                decoding="async"
                className="w-7 h-7 object-contain"
              />
              <span className="font-unica text-2xl leading-none text-black tracking-wider uppercase font-normal">
                SR<span className="text-[#70D100]">MART</span>
              </span>
            </div>

            {/* Profile Picture */}
            <button
              type="button"
              onClick={(e) => {
                if (currentUser) {
                  handleNav('/myspace', e);
                } else {
                  openAuthModal();
                }
              }}
              className="w-9 h-9 rounded-full bg-black border-2 border-black hover:border-[#70D100] transition-all cursor-pointer overflow-hidden flex items-center justify-center shadow-sm active:scale-95 flex-shrink-0"
              aria-label="Profile"
            >
              {currentUser ? (
                currentUser.avatar && !isGoogleAvatar(currentUser.avatar) ? (
                  <>
                    <img
                      src={getOptimizedImageUrl(currentUser.avatar)}
                      alt={currentUser.name || 'User'}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.target.style.display = 'none';
                        if (e.target.nextElementSibling) {
                          e.target.nextElementSibling.style.display = 'flex';
                        }
                      }}
                    />
                    <span
                      style={{ display: 'none' }}
                      className="w-full h-full items-center justify-center leading-none text-sm font-unica font-bold bg-[#70D100] text-black"
                    >
                      {(String(currentUser?.name || '').trim().charAt(0) || 'U').toUpperCase()}
                    </span>
                  </>
                ) : (
                  <span className="w-full h-full flex items-center justify-center leading-none text-sm font-unica font-bold bg-[#70D100] text-black">
                    {(String(currentUser?.name || '').trim().charAt(0) || 'U').toUpperCase()}
                  </span>
                )
              ) : (
                <div className="w-full h-full flex items-center justify-center text-white/90 hover:text-[#70D100] transition-colors">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </div>
              )}
            </button>
          </div>

          {/* Hero Section */}
          <div className="text-center mb-8">
            <h2 className="text-[34px] font-medium tracking-tight leading-[1.12] text-black mb-3">
              Your Campus.<br />
              <span className="text-[#3F7700]">Your Marketplace.</span>
            </h2>
            <p className="text-sm text-black/75 leading-relaxed font-normal">
              Buy what you need.<br />
              Sell what you don't.
            </p>

            {/* Action Buttons */}
            <div className="mt-6 flex flex-col gap-2.5 w-full max-w-[280px] mx-auto">
              <button
                onClick={() => handleNav('/browse')}
                className="w-full inline-flex items-center justify-center gap-2 font-medium text-[13px] uppercase tracking-wider bg-black text-white py-3.5 px-6 rounded-full hover:bg-black/90 active:scale-[0.98] transition-all shadow-md cursor-pointer"
              >
                <span>Browse Marketplace</span>
              </button>
              <button
                onClick={() => handleNav('/publish')}
                className="w-full inline-flex items-center justify-center font-medium text-[13px] uppercase tracking-wider bg-white text-black border border-black/20 hover:border-black/50 py-3.5 px-6 rounded-full active:scale-[0.98] transition-all cursor-pointer"
              >
                <span>Sell Item</span>
              </button>
            </div>
          </div>

          {/* WHAT DO YOU NEED? */}
          <div className="mt-10 mb-8">
            <h2 className="text-[12px] uppercase tracking-[0.18em] font-semibold text-black/60 text-center mb-4">
              What Do You Need?
            </h2>

            <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
              {displayCategoryTiles.map((tile, idx) => (
                <button
                  key={tile.name}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(tile.category);
                    try {
                      sessionStorage.setItem('srmart_scroll_to_cat', 'true');
                    } catch {}
                    handleNav(tile.category === 'All' ? '/browse' : `/browse?category=${encodeURIComponent(tile.category)}&from=home`);
                  }}
                  className="group relative flex items-center justify-center py-3.5 px-1.5 bg-[#141611] hover:bg-[#182112] rounded-xl text-center text-[11px] min-[380px]:text-[12px] sm:text-[13px] font-semibold text-white hover:text-[#70D100] hover:scale-105 active:scale-95 active:text-[#70D100] transition-all duration-200 shadow-md hover:shadow-[0_0_18px_rgba(112,209,0,0.35)] cursor-pointer select-none overflow-hidden"
                >
                  {/* Subtle resting border on outer edge (100% visible on idle buttons) */}
                  <span className="absolute inset-0 rounded-xl border border-white/15 pointer-events-none group-hover:border-[#70D100] transition-colors z-[1]" />

                  {/* Circling Neon Green Runner Beam (100% invisible when idle; active button traces the exact outer edge) */}
                  <span 
                    className="absolute inset-[-150%] pointer-events-none opacity-0 z-[2]"
                    style={{
                      background: 'conic-gradient(from 0deg, transparent 0deg, transparent 265deg, rgba(112, 209, 0, 0.5) 305deg, #70D100 360deg)',
                      animation: 'circleBeam 15s linear infinite both',
                      animationDelay: `${idx * 2.5}s`
                    }}
                  />

                  {/* Inner overlay keeping the original button face intact, revealing the cursor running along the outer 2px edge */}
                  <span className="absolute inset-[2px] bg-[#141611] group-hover:bg-[#182112] group-active:bg-[#141b10] rounded-[10px] pointer-events-none transition-colors duration-200 z-[3]" />

                  {/* Original hover state overlay */}
                  <div className="absolute inset-0 bg-[#70D100]/10 opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity pointer-events-none z-[4]" />

                  {/* Label: turns green whenever the cursor is circling this button, white otherwise */}
                  <span 
                    className="relative z-10 flex items-center justify-center gap-1 leading-tight tracking-wide transition-colors"
                    style={{
                      animation: 'categoryTextGreen 15s ease-in-out infinite both',
                      animationDelay: `${idx * 2.5}s`
                    }}
                  >
                    {tile.isMore ? (
                      <>
                        <span>More</span>
                        <span className="text-[#70D100] font-bold group-hover:translate-x-1 group-active:translate-x-1 transition-transform">→</span>
                      </>
                    ) : (
                      <span>{tile.name}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* CAMPUS DEALS */}
          <div className="mt-10">
            <h2 className={`text-base sm:text-lg uppercase tracking-[0.14em] font-bold text-[#3F7700] text-center ${mobileSpotlightCount > 6 ? 'mb-2.5' : 'mb-4'}`}>
              Top Campus Deals
            </h2>
            {mobileSpotlightCount > 6 && (
              <div className="flex justify-end mb-3">
                <button
                  type="button"
                  onClick={() => setManualSpotlightBatch((b) => b + 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100/90 border border-amber-400/60 text-[10px] font-semibold uppercase tracking-wider text-amber-900 hover:bg-amber-200 active:scale-95 transition-all cursor-pointer"
                  title="Show next Spotlight batch"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                    <path d="M21 3v5h-5" />
                  </svg>
                  <span>Next Spotlight</span>
                </button>
              </div>
            )}

            {(listingsError || !isOnline) && activeDeals.length === 0 ? (
              <div className="text-center py-6 px-4 bg-white/70 rounded-2xl border border-black/5 shadow-xs">
                <p className="text-xs font-medium text-black/80 mb-1">
                  {!isOnline ? 'No Internet Connection' : "Couldn't load campus deals right now."}
                </p>
                {!isOnline && (
                  <p className="text-[11px] text-black/55 mb-2.5">
                    Check your Wi-Fi or mobile data and try again.
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => refreshListings(false, true)}
                  className="px-4 py-1.5 bg-black text-white rounded-full text-[11px] font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer"
                >
                  Try Again
                </button>
              </div>
            ) : (loading || verifyingCards) && activeDeals.length === 0 ? (
              <p className="py-6 text-center text-xs text-black/60" role="status">Checking campus deals…</p>
            ) : availabilityError && activeDeals.length === 0 ? (
              <p className="py-6 text-center text-xs text-black/60" role="status">Campus deals are temporarily unavailable.</p>
            ) : activeDeals.length > 0 ? (
              <div className="grid grid-cols-2 gap-3.5">
                {activeDeals.map((product, index) => (
                  <ProductCard
                    key={product.id || product.slug || 'deal'}
                    product={product}
                    isSaved={Boolean(
                      (product.id && savedSet.has(String(product.id).toLowerCase())) ||
                      (product.slug && savedSet.has(String(product.slug).toLowerCase()))
                    )}
                    isOwner={Boolean(currentUserId && String(product.seller_id || product.seller?.id) === String(currentUserId))}
                    ownerProfile={Boolean(currentUserId && String(product.seller_id || product.seller?.id) === String(currentUserId)) ? currentUser : null}
                    onToggleSave={toggleSaveProduct}
                    onOpenProfile={openUserProfileModal}
                    priority={index < 2}
                    onNavigate={handleNav}
                    surface="home"
                  />
                ))}
              </div>
            ) : (
              <p className="text-center text-xs text-black/50 py-6">No campus deals right now.</p>
            )}

            <div className="mt-7 text-center">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('All');
                  handleNav('/browse');
                }}
                className="inline-flex items-center gap-3 px-7 py-3 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer shadow-lg active:scale-95"
              >
                <span>View All Campus Items</span>
                <span className="flex items-center justify-center rounded-full size-5 bg-[#70D100] text-black font-bold text-xs">
                  →
                </span>
              </button>
            </div>

            {/* Got Something You Don't Need Anymore Section */}
            <div className="mt-14 text-center">
              <h2 className="text-2xl min-[380px]:text-[26px] font-medium text-black leading-tight mb-2.5">
                Got something you don't need anymore?
              </h2>
              <p className="text-xs sm:text-sm text-black/70 mb-6 max-w-xs mx-auto leading-relaxed">
                Give it a second life with someone on campus.
              </p>

              <button 
                onClick={() => handleNav('/publish')}
                className="inline-flex items-center justify-center font-medium text-xs sm:text-sm uppercase tracking-wider bg-black text-white px-8 py-3.5 rounded-full hover:bg-black/90 active:scale-95 shadow-lg transition-all cursor-pointer"
              >
                <span>
                  List <span className="text-[#70D100]">Item</span>
                </span>
              </button>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* Hero Section (Desktop Only - 100% Original & Locked) */}
      {isDesktop && (
      <>
      <section className="hidden md:block relative min-h-0 sm:min-h-[85vh] pt-24 sm:pt-36 lg:pt-44 pb-12 sm:pb-16 overflow-hidden">
        {/* Background LED Matrix Pattern */}
        <div className="absolute inset-x-0 top-0 h-[350px] sm:h-[500px] lg:h-[700px] -translate-y-20 sm:-translate-y-40 opacity-60 pointer-events-none scale-y-[-1]">
          <img
            alt=""
            src="/images/led-matrix.png"
            loading="eager"
            decoding="async"
            fetchPriority="high"
            className="w-full h-full object-cover"
          />
        </div>

        <div className="relative z-20 max-w-4xl mx-auto text-center px-4 sm:px-6">
          <h1 className="text-3xl sm:text-5xl md:text-6xl lg:text-7xl font-medium leading-[1.08] tracking-tight text-black mb-3.5 sm:mb-8">
            Your Campus.<br />
            <span className="text-[#3F7700]">Your Marketplace.</span>
            <span className="sr-only"> — SRM Student Marketplace</span>
          </h1>

          <p className="text-sm sm:text-lg md:text-xl lg:text-2xl text-black/90 leading-relaxed max-w-2xl mx-auto">
            Buy and sell the things you actually need, directly from students around campus.
          </p>

          <div className="mt-7 sm:mt-10 lg:mt-12 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4 w-full max-w-xs sm:max-w-none mx-auto">
            <button
              onClick={scrollToMarketplace}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 font-medium text-[15px] sm:text-[16px] leading-normal whitespace-nowrap transition-all cursor-pointer bg-black text-white px-6 py-3 rounded-full hover:bg-black/90 shadow-xl hover:scale-105"
            >
              <span className="uppercase tracking-wider">Browse Marketplace</span>
              <span className="flex items-center justify-center rounded-full size-7 sm:size-8 bg-white text-black flex-shrink-0">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path d="M6 1V11M6 11L1 6M6 11L11 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>

            <button 
              onClick={() => handleNav('/publish')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 font-medium text-[15px] sm:text-[16px] leading-normal whitespace-nowrap transition-all cursor-pointer bg-white text-black border border-black/20 px-7 py-3 rounded-full hover:bg-black/5 hover:border-black/40"
            >
              <span className="uppercase tracking-wider">Sell Item</span>
            </button>
          </div>
        </div>

        {/* Hands Background Graphics (Desktop Only - 100% Original & Locked) */}
        <div className="hidden md:block absolute -bottom-5 sm:-bottom-10 md:-bottom-20 left-0 right-0 h-[250px] sm:h-[350px] md:h-[400px] pointer-events-none hands-container">
          <div className="hand-left absolute left-0 bottom-0 w-[180px] sm:w-[350px] md:w-[500px] h-[280px] sm:h-[380px] md:h-[450px]">
            <div className="absolute inset-0 bg-[#70D100] hand-left-mask" />
          </div>
          <div className="hand-right absolute right-0 bottom-0 w-[180px] sm:w-[350px] md:w-[500px] h-[280px] sm:h-[380px] md:h-[450px]">
            <div className="absolute inset-0 bg-[#70D100] hand-right-mask" />
          </div>
        </div>
      </section>

      {/* MARKETPLACE PREVIEW SECTION (Desktop Only - locked) */}
      <section ref={marketplaceRef} className="hidden md:block pt-2 md:pt-10 pb-14 sm:pb-20 lg:py-16 bg-off-white relative">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="hidden md:block text-center mb-8 sm:mb-10">
            <h2 className="text-2xl sm:text-4xl md:text-5xl font-medium text-black mb-2 sm:mb-3">
              Explore <span className="text-[#3F7700]">Campus Listings</span>
            </h2>
            <p className="text-dark-grey text-sm sm:text-lg max-w-xl mx-auto px-2">
              Campus deals on projects, uniforms, calculators, and everyday essentials.
            </p>
          </div>

          {/* Search & Category Filters */}
          <SearchBar placeholder="Search items..." showCount={false} />

          {desktopSpotlightCount > 6 && (
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setManualSpotlightBatch((b) => b + 1)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-amber-100/90 border border-amber-400/70 text-xs font-semibold text-amber-950 hover:bg-amber-200 active:scale-95 transition-all cursor-pointer shadow-xs"
                title="Show next batch of Spotlight items"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                  <path d="M21 3v5h-5" />
                </svg>
                <span>Next Spotlight Batch</span>
              </button>
            </div>
          )}

          {/* Product Cards Grid (Top 6 Items Preview) */}
          <div className="mt-5 sm:mt-12">
            {(listingsError || !isOnline) && homeProducts.length === 0 ? (
              <div className="text-center py-16 bg-white rounded-card border border-black/10 p-8 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-full bg-red-50 text-red-500 flex items-center justify-center mx-auto mb-3">
                  <svg className="w-6 h-6 text-red-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                    <line x1="12" y1="9" x2="12" y2="13" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                </div>
                <h3 className="text-xl font-medium text-black mb-1">
                  {!isOnline ? 'No Internet Connection' : "Couldn't load listings"}
                </h3>
                <p className="text-dark-grey text-sm mb-4">
                  Please check your Wi-Fi or mobile data connection and try again.
                </p>
                <button
                  type="button"
                  onClick={() => refreshListings(false, true)}
                  className="px-6 py-2.5 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider cursor-pointer hover:bg-black/90 shadow-sm"
                >
                  Try Again
                </button>
              </div>
            ) : loading && homeProducts.length === 0 ? (
              <div aria-busy="true" aria-label="Loading campus listings" className="grid grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6 lg:gap-8">
                {[0, 1, 2, 3, 4, 5].map((slot) => (
                  <div key={slot} aria-hidden="true" className="aspect-[4/5] rounded-card border border-black/5 bg-black/5" />
                ))}
              </div>
            ) : verifyingCards && homeProducts.length === 0 ? (
              <p className="py-10 text-center text-sm text-black/60" role="status">Checking listing availability…</p>
            ) : availabilityError && homeProducts.length === 0 ? (
              <p className="py-10 text-center text-sm text-black/60" role="status">Listings are temporarily unavailable.</p>
            ) : homeProducts.length > 0 ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6 lg:gap-8 items-start">
                  {homeProducts.map((product, index) => (
                    <ProductCard
                      key={product.id || product.slug || index}
                      product={product}
                      isSaved={Boolean(
                      (product.id && savedSet.has(String(product.id).toLowerCase())) ||
                      (product.slug && savedSet.has(String(product.slug).toLowerCase()))
                    )}
                      isOwner={Boolean(currentUserId && String(product.seller_id || product.seller?.id) === String(currentUserId))}
                      ownerProfile={Boolean(currentUserId && String(product.seller_id || product.seller?.id) === String(currentUserId)) ? currentUser : null}
                      onToggleSave={toggleSaveProduct}
                      onOpenProfile={openUserProfileModal}
                      priority={index < 3}
                      onNavigate={handleNav}
                      surface="home"
                    />
                  ))}
                </div>

                <div className="mt-12 text-center">
                  <button
                    onClick={() => handleNav('/browse')}
                    className="inline-flex items-center gap-3 px-8 py-3.5 bg-black text-white rounded-full text-sm font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer shadow-xl hover:scale-105"
                  >
                    <span>View All Campus Items</span>
                    <span className="flex items-center justify-center rounded-full size-6 bg-[#70D100] text-black font-bold">
                      →
                    </span>
                  </button>
                </div>
              </>
            ) : (
              <div className="text-center py-16 bg-white rounded-card border border-black/10 p-8">
                <div className="w-12 h-12 rounded-full bg-black/5 text-[#3F7700] flex items-center justify-center mx-auto mb-3 text-xl font-bold">
                  🔍
                </div>
                <h3 className="text-xl font-medium text-black mb-1">No items found</h3>
                <p className="text-dark-grey text-sm mb-4">
                  We couldn't find any products matching your search or category filter.
                </p>
                <button 
                  onClick={() => handleNav('/publish')}
                  className="px-6 py-2.5 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider cursor-pointer hover:bg-black/90"
                >
                  Be The First To Sell This Item
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* HOW IT WORKS SECTION (Desktop Only) */}
      <section id="how-it-works" className="hidden md:block py-16 sm:py-20 lg:py-28 bg-off-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="mb-12 sm:mb-16 text-center max-w-2xl mx-auto">
            <h2 className="text-3xl sm:text-4xl md:text-5xl font-medium text-black leading-tight">
              How SR<span className="text-[#70D100]">MART</span> Works
            </h2>
            <p className="mt-3 text-base sm:text-lg text-dark-grey">
              Buying and selling on campus in three effortless steps.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 sm:gap-6">
            {bentoSteps.map((step) => (
              <div
                key={step.num}
                onMouseMove={handleMouseMove}
                className={`group relative overflow-hidden rounded-[16px] bg-black p-6 sm:p-8 transition-all duration-500 cursor-default ${step.gridClass}`}
              >
                <div
                  className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none"
                  style={{
                    background: 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.18) 0%, transparent 60%)'
                  }}
                />

                <div className="relative z-10 h-full flex flex-col justify-between">
                  <div>
                    <span className="text-[#70D100] font-medium text-sm sm:text-base mb-3 inline-block">
                      {step.num}
                    </span>
                    <h3 className={`font-medium leading-tight text-white mb-3 ${step.titleClass}`}>
                      {step.title}
                    </h3>
                    <p className={`text-white/70 leading-relaxed ${step.descClass}`}>
                      {step.desc}
                    </p>
                  </div>

                  <div className="mt-6 pt-4 border-t border-white/10">
                    {step.actionText.includes('Browse') ? (
                      <button
                        onClick={() => handleNav('/browse')}
                        className="text-[11px] uppercase tracking-widest text-[#70D100] font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        {step.actionText}
                      </button>
                    ) : (
                      <span className="text-[11px] uppercase tracking-widest text-[#70D100]/70 font-semibold flex items-center gap-1 select-none cursor-default pointer-events-none">
                        {step.actionText}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WHY THIS MARKETPLACE SECTION (Desktop Only) */}
      <section className="hidden md:block py-14 sm:py-20 lg:py-24 bg-[#0f110d] text-white relative overflow-hidden">
        <div className="absolute inset-x-0 top-0 h-px bg-[#70D100]/30" />

        {/* Decorative Sphere Image (Desktop Only) */}
        <div className="absolute hidden lg:block left-0 top-1/2 -translate-y-1/2 -translate-x-1/3 w-[700px] h-[700px] opacity-40 pointer-events-none">
          <img
            alt="Sphere graphic"
            src="/images/sphere.png"
            className="w-full h-full object-contain mix-blend-lighten animate-pulse [animation-duration:8000ms]"
          />
        </div>

        <div className="relative z-10 max-w-7xl mx-auto px-5 sm:px-6 lg:pl-64">
          <div className="max-w-2xl">
            <h2 className="text-2xl sm:text-4xl md:text-5xl font-medium leading-[1.15] text-white mb-4 sm:mb-6">
              Everything You Need.<br />
              <span className="text-[#70D100]">Already On Campus.</span>
            </h2>

            <div className="space-y-3.5 sm:space-y-4 text-white/80 text-[15px] sm:text-base lg:text-lg leading-relaxed">
              <p>
                Students often have projects, lab coats, calculators, mattresses and furniture they no longer need, while other students around campus are searching for those exact items.
              </p>
              <p>
                SRMART connects you directly within your campus community for quick handovers at well-lit landmarks like Tech Park, Java Canteen, UB Building, Abode Valley, Estancia, Boys Hostel, or Girls Hostel.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* FINAL CTA SECTION (Desktop Only - locked) */}
      <section className="hidden md:block pt-6 sm:pt-20 pb-16 sm:pb-20 lg:py-28 bg-off-white text-center">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          <h2 className="text-3xl sm:text-4xl md:text-5xl lg:text-6xl font-medium text-black leading-tight mb-4">
            Got something you don't need anymore?
          </h2>
          <p className="text-base sm:text-xl text-dark-grey mb-8">
            Give it a second life with someone on campus.
          </p>

          <button 
            onClick={() => handleNav('/publish')}
            className="inline-flex items-center gap-3 font-medium text-base sm:text-lg leading-normal whitespace-nowrap transition-all cursor-pointer bg-black text-white pl-8 pr-4 py-4 rounded-[39px] hover:bg-black/90 shadow-2xl hover:scale-105"
          >
            <span className="uppercase tracking-wider font-semibold">Sell An Item</span>
            <span className="flex items-center justify-center rounded-full size-10 bg-[#70D100] text-black">
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none">
                <path d="M1 6H11M11 6L6 1M11 6L6 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </button>
        </div>
      </section>
      </>
      )}
    </div>
  );
}

