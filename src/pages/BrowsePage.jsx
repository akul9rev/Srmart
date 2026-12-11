import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useMarketplace, getDeletedListingIds } from '../context/MarketplaceContext';
import SearchBar from '../components/SearchBar';
import ProductCard from '../components/ProductCard';
import { SORT_OPTIONS, sortProducts, isItemOwnedBy } from '../utils/productRanking';
import { useSEO } from '../hooks/useSEO';
import { featureService } from '../services/featureService';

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
    a.short_description === b.short_description &&
    a.condition === b.condition &&
    (a.pickupLocation || a.pickup_location) === (b.pickupLocation || b.pickup_location) &&
    (a.brokerage ?? a.specifications?.brokerage) === (b.brokerage ?? b.specifications?.brokerage) &&
    a.negotiable === b.negotiable &&
    a.updated_at === b.updated_at &&
    a.photos_purged === b.photos_purged &&
    a.specifications?.photos_purged === b.specifications?.photos_purged &&
    a.seller?.name === b.seller?.name &&
    a.seller?.avatar === b.seller?.avatar &&
    a.seller?.year === b.seller?.year &&
    a.seller?.department === b.seller?.department
  );
}

const PAGE_SIZE = 18;
const INITIAL_VISIBLE_COUNT = PAGE_SIZE;

export default function BrowsePage({ onNavigate }) {
  const {
    products,
    filteredProducts,
    totalListingsCount,
    currentUser,
    openAuthModal,
    isSupabaseConfigured,
    searchQuery,
    setSearchQuery,
    setSelectedCategory,
    selectedCategory,
    conversations,
    savedProductIds,
    toggleSaveProduct,
    openUserProfileModal,
    loading,
    listingsError,
    browseActionError,
    setBrowseActionError,
    showToast,
    isOnline,
    refreshListings,
    checkFeedPulseAndSync,
    fetchSortedListings,
    isDeepSearching,
    isLoadingMore,
    hasMoreListings,
    loadMoreListings,
  } = useMarketplace();

  const [visibleCount, setVisibleCount] = useState(() => {
    try {
      const isReturning = sessionStorage.getItem('srmart_returning_from_product') === 'true';
      if (isReturning) {
        const savedCount = sessionStorage.getItem('srmart_browse_visible_count');
        if (savedCount) {
          const parsed = parseInt(savedCount, 10);
          if (Number.isFinite(parsed) && parsed >= PAGE_SIZE) {
            return parsed;
          }
        }
      } else {
        sessionStorage.removeItem('srmart_browse_visible_count');
      }
    } catch (e) {}
    return INITIAL_VISIBLE_COUNT;
  });

  const categoryLabel = selectedCategory && selectedCategory !== 'All' ? selectedCategory : null;

  const [mySavedSearches, setMySavedSearches] = useState([]);
  const [isTogglingSavedSearch, setIsTogglingSavedSearch] = useState(false);

  useEffect(() => {
    let active = true;
    if (!isSupabaseConfigured || !currentUser?.id) {
      setMySavedSearches([]);
      return;
    }
    featureService.getMySavedSearches(currentUser.id).then((list) => {
      if (active) setMySavedSearches(list || []);
    }).catch(() => {});
    return () => { active = false; };
  }, [currentUser?.id, isSupabaseConfigured]);

  const normalizedQuery = String(searchQuery || '').trim();
  const normalizedCategory = String(selectedCategory || 'All').trim() || 'All';
  const hasSaveableFilter = Boolean(normalizedQuery || normalizedCategory !== 'All');

  const matchingSavedSearch = useMemo(() => {
    if (!hasSaveableFilter) return null;
    const qLower = normalizedQuery.toLowerCase();
    const catLower = normalizedCategory.toLowerCase();
    return (mySavedSearches || []).find(
      (s) =>
        String(s.query || '').trim().toLowerCase() === qLower &&
        String(s.category || 'All').trim().toLowerCase() === catLower
    ) || null;
  }, [mySavedSearches, normalizedQuery, normalizedCategory, hasSaveableFilter]);

  const handleToggleSaveSearch = async () => {
    if (!hasSaveableFilter || isTogglingSavedSearch) return;
    if (!currentUser) {
      openAuthModal(window.location.pathname + window.location.search);
      return;
    }
    setIsTogglingSavedSearch(true);
    try {
      if (matchingSavedSearch) {
        const res = await featureService.deleteSavedSearch(currentUser.id, matchingSavedSearch.id);
        if (res.success) {
          setMySavedSearches((prev) => prev.filter((s) => s.id !== matchingSavedSearch.id));
          showToast({ type: 'success', title: 'Removed', message: 'Saved search removed.' });
        }
      } else {
        const res = await featureService.saveSearchAlert(currentUser.id, {
          query: normalizedQuery,
          category: normalizedCategory,
        });
        if (res.success && res.data) {
          setMySavedSearches((prev) => [res.data, ...prev.filter((s) => s.id !== res.data.id)]);
          showToast({ type: 'success', title: 'Search Saved', message: "You'll get an alert when a matching item is listed." });
        } else if (!res.success) {
          showToast({ type: 'error', title: 'Could not save search', message: res.error || 'Please try again.' });
        }
      }
    } finally {
      setIsTogglingSavedSearch(false);
    }
  };
  const seoTitle = categoryLabel
    ? `${categoryLabel} — Srmart`
    : searchQuery
    ? `Search "${searchQuery}" — Srmart`
    : 'Browse Listings — Srmart';

  const seoDesc = categoryLabel
    ? `Find verified second-hand ${categoryLabel.toLowerCase()} on SRM Mart (SRMART). Buy and sell directly with SRM students across Kattankulathur, Ramapuram, and Vadapalani Chennai.`
    : 'Browse all student listings on SRM Mart (SRMART). Find used cycles, calculators, textbooks, lab coats, mattresses, and electronics from SRMIST students in Chennai & Kattankulathur.';

  const seoKeywords = categoryLabel
    ? `srm mart ${categoryLabel.toLowerCase()}, srm ${categoryLabel.toLowerCase()}, srmart, srm marketplace, srm market, srm campus marketplace, srm chennai, buy ${categoryLabel.toLowerCase()} srm, srmist kattankulathur, srm ktr marketplace`
    : 'srm mart browse, srmart items, srm marketplace listings, srm market cycles, srm campus marketplace, srm, srm chennai, srmist kattankulathur, srm ktr marketplace, buy used srm, srm student market, srm second hand';

  const handleNav = (path) => {
    if (path && path.startsWith('/product/')) {
      try {
        const currentY = String(window.scrollY || window.pageYOffset || 0);
        sessionStorage.setItem('srmart_browse_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/browse', currentY);
        sessionStorage.setItem('srmart_browse_visible_count', String(visibleCount));
        sessionStorage.setItem('srmart_returning_from_product', 'true');
        sessionStorage.setItem('srmart_prev_path', window.location.pathname + window.location.search);
      } catch (e) {}
    }
    if (typeof onNavigate === 'function') {
      onNavigate(path);
    } else if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      window.dispatchEvent(new Event('popstate'));
    }
  };

  useSEO({
    title: seoTitle,
    description: seoDesc,
    canonicalPath: categoryLabel ? `/browse?category=${encodeURIComponent(categoryLabel)}` : '/browse',
    noindex: false,
    keywords: seoKeywords,
  });
  const [sortBy, setSortBy] = useState(() => {
    try {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const sParam = params.get('sort');
        if (sParam && ['recommended', 'recent', 'price-asc', 'price-desc'].includes(sParam)) {
          return sParam;
        }
        const stored = sessionStorage.getItem('srmart_sort_by');
        if (stored && ['recommended', 'recent', 'price-asc', 'price-desc'].includes(stored)) {
          return stored;
        }
      }
    } catch {}
    return 'recommended';
  });
  const [isSortOpen, setIsSortOpen] = useState(false);
  const sortRef = useRef(null);
  const searchBarRef = useRef(null);
  const isInitialSortMountRef = useRef(true);

  useEffect(() => {
    try {
      if (sortBy) {
        sessionStorage.setItem('srmart_sort_by', sortBy);
      }
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        const currentSort = url.searchParams.get('sort') || 'recommended';
        if (sortBy !== currentSort) {
          if (sortBy && sortBy !== 'recommended') {
            url.searchParams.set('sort', sortBy);
          } else {
            url.searchParams.delete('sort');
          }
          window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        }
      }
      if (isInitialSortMountRef.current) {
        isInitialSortMountRef.current = false;
        if (sortBy !== 'recommended' && typeof fetchSortedListings === 'function') {
          fetchSortedListings(sortBy, selectedCategory);
        }
        return;
      }
      if (typeof fetchSortedListings === 'function') {
        fetchSortedListings(sortBy, selectedCategory);
      }
    } catch (e) {}
  }, [sortBy, selectedCategory, fetchSortedListings]);

  useEffect(() => {
    const syncFromUrl = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const hasCatParam = params.has('category');
        const catParam = params.get('category');
        const qParam = params.get('q') || params.get('search');

        if (hasCatParam) {
          if (catParam && catParam !== 'All') {
            setSelectedCategory(catParam);
          } else {
            setSelectedCategory('All');
            sessionStorage.removeItem('srmart_selected_category');
          }
        } else {
          // Pure /browse navigation without category param resets to 'All'
          setSelectedCategory('All');
          sessionStorage.removeItem('srmart_selected_category');
        }

        const hasQParam = params.has('q') || params.has('search');
        if (hasQParam) {
          if (qParam && qParam.trim()) {
            setSearchQuery(qParam.trim());
          } else {
            setSearchQuery('');
            sessionStorage.removeItem('srmart_search_query');
          }
        } else {
          // Pure /browse navigation without query param resets search
          setSearchQuery('');
          sessionStorage.removeItem('srmart_search_query');
        }

        const sParam = params.get('sort');
        if (sParam && ['recommended', 'recent', 'price-asc', 'price-desc'].includes(sParam)) {
          setSortBy(sParam);
        } else {
          setSortBy('recommended');
          sessionStorage.removeItem('srmart_sort_by');
        }
      } catch (e) {}
    };

    syncFromUrl();
    window.addEventListener('popstate', syncFromUrl);
    return () => window.removeEventListener('popstate', syncFromUrl);
  }, [setSelectedCategory, setSearchQuery]);

  // Smoothly scroll to the category and items section on mobile when opening a category from HomePage
  useEffect(() => {
    let shouldScroll = false;
    try {
      if (sessionStorage.getItem('srmart_scroll_to_cat') === 'true') {
        shouldScroll = true;
        sessionStorage.removeItem('srmart_scroll_to_cat');
      }
    } catch {}

    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('from') === 'home') {
        shouldScroll = true;
      }
    } catch {}

    if (shouldScroll && selectedCategory && selectedCategory !== 'All') {
      const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
      if (isMobile) {
        const timer = setTimeout(() => {
          if (searchBarRef.current) {
            const yOffset = -70; // Offset for mobile sticky header
            const y = searchBarRef.current.getBoundingClientRect().top + window.pageYOffset + yOffset;
            window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
          }
        }, 120);
        return () => clearTimeout(timer);
      }
    }
  }, [selectedCategory]);

  const lockedReturnOrderRef = useRef((() => {
    try {
      const isReturning = sessionStorage.getItem('srmart_returning_from_product') === 'true';
      if (!isReturning) return null;
      const raw = sessionStorage.getItem('srmart_browse_locked_order');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.ids) && parsed.ids.length > 0) {
        return parsed;
      }
    } catch (e) {}
    return null;
  })());

  const filterKey = `${selectedCategory}__${(searchQuery || '').trim()}__${sortBy}`;

  const freshSorted = useMemo(() => {
    const sorted = sortProducts(filteredProducts, sortBy, {
      conversations,
      savedProductIds,
      allProducts: products,
      currentUserId: currentUser?.id,
      isSearchActive: Boolean(searchQuery && searchQuery.trim().length > 0),
    });
    const locked = lockedReturnOrderRef.current;
    if (locked && locked.filterKey === filterKey && Array.isArray(locked.ids) && locked.ids.length > 0) {
      const byId = new Map(sorted.filter((p) => p && p.id).map((p) => [String(p.id), p]));
      const ordered = [];
      const seen = new Set();
      for (const id of locked.ids) {
        const key = String(id);
        const item = byId.get(key);
        if (item) {
          ordered.push(item);
          seen.add(key);
        }
      }
      for (const item of sorted) {
        if (item && item.id && !seen.has(String(item.id))) {
          ordered.push(item);
        }
      }
      return ordered;
    }
    return sorted;
  }, [filteredProducts, sortBy, savedProductIds, products, currentUser?.id, searchQuery, conversations, filterKey]);

  // Feed snapshot state: locks card positions during browsing to eliminate flickering & layout thrashing
  const [displayedProducts, setDisplayedProducts] = useState(freshSorted);
  const prevFilterKeyRef = useRef(filterKey);
  const hasLoadedInitialSnapshotRef = useRef(
    Array.isArray(freshSorted) && freshSorted.length > 0
  );
  const browseProducts = hasLoadedInitialSnapshotRef.current
    ? displayedProducts
    : (displayedProducts.length > 0 ? displayedProducts : freshSorted);

  const visibleProducts = useMemo(() => {
    return browseProducts.slice(0, visibleCount);
  }, [browseProducts, visibleCount]);

  const hasRestoredScrollRef = useRef(false);

  // Continuously track scroll position on Browse and save on navigation/unmount
  useEffect(() => {
    let ticking = false;
    const updateScrollPos = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        try {
          const y = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
          if (Number(y) > 0) {
            sessionStorage.setItem('srmart_browse_scroll_pos', y);
            sessionStorage.setItem('srmart_scroll_/browse', y);
          }
        } catch (e) {}
      });
    };

    window.addEventListener('scroll', updateScrollPos, { passive: true });
    window.addEventListener('beforeunload', updateScrollPos);
    window.addEventListener('pagehide', updateScrollPos);

    return () => {
      updateScrollPos();
      window.removeEventListener('scroll', updateScrollPos);
      window.removeEventListener('beforeunload', updateScrollPos);
      window.removeEventListener('pagehide', updateScrollPos);
    };
  }, []);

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
        sessionStorage.removeItem('srmart_browse_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/browse');
        sessionStorage.removeItem('srmart_returning_from_product');
        return;
      }

      const savedScroll = sessionStorage.getItem('srmart_browse_scroll_pos') || sessionStorage.getItem('srmart_scroll_/browse');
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
              sessionStorage.removeItem('srmart_browse_scroll_pos');
              sessionStorage.removeItem('srmart_returning_from_product');
            } else if (attempts >= 180) {
              if (maxScroll > 0) {
                applyScroll(Math.min(targetY, maxScroll));
              }
              hasRestoredScrollRef.current = true;
              sessionStorage.removeItem('srmart_browse_scroll_pos');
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
  }, [visibleProducts.length]);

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
    window.addEventListener('keydown', cancelRestoration);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('wheel', cancelRestoration);
      window.removeEventListener('touchmove', cancelRestoration);
      window.removeEventListener('keydown', cancelRestoration);
    };
  }, []);

  // Preserve scroll & visible count on unmount ONLY if navigating to a product detail page
  useEffect(() => {
    return () => {
      try {
        const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
        const nextPath = window.location.pathname || '';
        if (nextPath.startsWith('/product/') && Number(currentY) > 0) {
          sessionStorage.setItem('srmart_browse_scroll_pos', currentY);
          sessionStorage.setItem('srmart_scroll_/browse', currentY);
        }
        sessionStorage.setItem('srmart_browse_visible_count', String(visibleCount));
      } catch (e) {}
    };
  }, [visibleCount]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (sortRef.current && !sortRef.current.contains(e.target)) {
        setIsSortOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setIsSortOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const totalCount = (selectedCategory === 'All' && !searchQuery && hasMoreListings)
    ? Math.max(totalListingsCount || 0, browseProducts.length)
    : browseProducts.length;

  const canLoadMore = Boolean(visibleProducts.length < browseProducts.length || hasMoreListings);

  const pendingPaginationAppendRef = useRef(false);

  const handleLoadMore = async () => {
    if (isLoadingMore) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast?.({
        type: 'error',
        title: "You're offline",
        message: 'Connect to Wi-Fi or mobile data to load more listings.',
      });
      return;
    }
    const nextVisible = visibleCount + PAGE_SIZE;
    if (hasMoreListings && (browseProducts.length < nextVisible || browseProducts.length - nextVisible < PAGE_SIZE)) {
      pendingPaginationAppendRef.current = true;
      try {
        const ok = await loadMoreListings();
        if (ok === false) {
          pendingPaginationAppendRef.current = false;
          return;
        }
      } catch (e) {
        pendingPaginationAppendRef.current = false;
        return;
      }
    }
    setVisibleCount(nextVisible);
    try {
      sessionStorage.setItem('srmart_browse_visible_count', String(nextVisible));
    } catch (e) {}
  };

  // Responsive Refresh on Navigation & Click: Instantly scrolls to top smoothly
  useEffect(() => {
    const handleRefreshBrowse = () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    window.addEventListener('srmart_refresh_browse', handleRefreshBrowse);
    return () => window.removeEventListener('srmart_refresh_browse', handleRefreshBrowse);
  }, []);

  const pendingServerSortRef = useRef(false);

  useEffect(() => {
    const isFilterChange = prevFilterKeyRef.current !== filterKey;
    prevFilterKeyRef.current = filterKey;

    if (isFilterChange) {
      lockedReturnOrderRef.current = null;
      try {
        sessionStorage.removeItem('srmart_browse_locked_order');
        sessionStorage.removeItem('srmart_browse_visible_count');
        sessionStorage.removeItem('srmart_browse_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/browse');
      } catch (e) {}
      setVisibleCount(PAGE_SIZE);
      setDisplayedProducts(freshSorted);
      pendingServerSortRef.current = true;
      window.scrollTo({ top: 0, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      return;
    }

    if (!hasLoadedInitialSnapshotRef.current) {
      setDisplayedProducts(freshSorted);
      if (freshSorted.length > 0) {
        hasLoadedInitialSnapshotRef.current = true;
      }
      return;
    }

    if (pendingServerSortRef.current) {
      pendingServerSortRef.current = false;
      setDisplayedProducts(freshSorted);
      return;
    }

    const deletedIds = getDeletedListingIds();

    setDisplayedProducts((prev) => {
      if (!prev || prev.length === 0) return freshSorted;

      const freshMap = new Map((freshSorted || []).filter((p) => p && p.id).map((p) => [String(p.id), p]));
      const prevIds = new Set(prev.filter((p) => p && p.id).map((p) => String(p.id)));

      let hasChanges = false;

      // 1. Maintain locked card order & in-place updates.
      // Only mark an item deleted/unavailable if explicitly deleted (never merely because a sorted slice omitted it).
      const updatedPrev = prev.map((oldItem) => {
        if (!oldItem || !oldItem.id) return oldItem;
        const freshItem = freshMap.get(String(oldItem.id));
        if (freshItem) {
          if (areItemsIdentical(oldItem, freshItem)) {
            return oldItem;
          }
          hasChanges = true;
          return { ...oldItem, ...freshItem };
        } else {
          const isExplicitlyDeleted = deletedIds.has(String(oldItem.id).toLowerCase()) ||
            (oldItem.slug && deletedIds.has(String(oldItem.slug).toLowerCase()));
          if (isExplicitlyDeleted && !oldItem.isDeleted) {
            hasChanges = true;
            return {
              ...oldItem,
              status: 'unavailable',
              isDeleted: true,
            };
          }
          return oldItem;
        }
      });

      // 2. Identify newly fetched pagination items
      const trulyNew = (freshSorted || []).filter((f) => f && f.id && !prevIds.has(String(f.id)));
      if (trulyNew.length > 0) {
        // If user is paginating (visibleCount > prev.length, isLoadingMore, or pending pagination append), append to the bottom
        if (visibleCount > prev.length || isLoadingMore || pendingPaginationAppendRef.current) {
          pendingPaginationAppendRef.current = false;
          hasChanges = true;
          return [...updatedPrev, ...trulyNew];
        }
        // Newly created items at the top are quietly deferred until next reload, filter change, or navigation
      }

      return hasChanges ? updatedPrev : prev;
    });
  }, [freshSorted, filterKey, currentUser?.id, visibleCount, isLoadingMore]);

  // Persist current card order so returning from a product detail page never shuffles the grid
  useEffect(() => {
    try {
      if (Array.isArray(displayedProducts) && displayedProducts.length > 0) {
        const ids = displayedProducts.filter((p) => p && p.id).map((p) => String(p.id));
        if (ids.length > 0) {
          sessionStorage.setItem('srmart_browse_locked_order', JSON.stringify({ filterKey, ids }));
        }
      }
    } catch (e) {}
  }, [displayedProducts, filterKey]);

  // Live Instant Marketplace Synchronization: Reflect real-time additions, updates, status changes, and deletions across all open tabs/apps
  useEffect(() => {
    const handleLiveSync = (e) => {
      const data = e.detail;
      if (!data || !data.action) return;

      if (data.action === 'INSERT' && data.listing) {
        const item = data.listing;
        const cat = String(selectedCategory || 'All').trim().toLowerCase();
        const matchesCat = cat === 'all' || 
          (item.category && String(item.category).trim().toLowerCase() === cat) ||
          (cat === 'books' && String(item.category).trim().toLowerCase() === 'textbooks & notes');
        const search = (searchQuery || '').trim().toLowerCase();
        const matchesSearch = !search || (item.title && String(item.title).toLowerCase().includes(search));

        if (matchesCat && matchesSearch) {
          // In-Place Update if item is already in displayedProducts (e.g. re-listed or re-activated)
          setDisplayedProducts((prev) => {
            const cleanPrev = (prev || []).filter((p) => p && p.id);
            if (cleanPrev.some((p) => String(p.id) === String(item.id) || (p.slug && p.slug === item.slug))) {
              return cleanPrev.map((p) =>
                (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug)) ? { ...p, ...item } : p
              );
            }
            // Quiet Discovery: Do not inject directly into active feed to prevent layout shifts.
            // New listings will quietly appear on reload, filter change, or navigation.
            return prev;
          });
        }
      } else if (data.action === 'UPDATE' && data.listing) {
        const item = data.listing;
        const isSoldOrDeleted =
          item.status === 'sold' ||
          item.status === 'deleted' ||
          item.status === 'hidden' ||
          item.status === 'unavailable' ||
          item.isDeleted ||
          item.photos_purged === true ||
          item.specifications?.photos_purged === true;

        // In-Place Live Update: Preserve card slot with "Sold Out" or "Unavailable" badge without layout shifts
        setDisplayedProducts((prev) => {
          return (prev || []).map((p) => {
            if (p && (String(p.id) === String(item.id) || (p.slug && p.slug === item.slug))) {
              if (isSoldOrDeleted) {
                const targetStatus = item.status === 'sold' ? 'sold' : 'deleted';
                return {
                  ...p,
                  ...item,
                  status: targetStatus,
                  isDeleted: targetStatus === 'deleted' || targetStatus === 'hidden' || targetStatus === 'unavailable',
                };
              }
              return { ...p, ...item };
            }
            return p;
          });
        });
      } else if (data.action === 'STATUS' && data.listingId) {
        const idStr = String(data.listingId).toLowerCase();
        // In-Place Status Change: Display "Sold Out" or "Unavailable" overlay badge without shifting surrounding cards
        setDisplayedProducts((prev) => {
          return (prev || []).map((p) => {
            if (p && (String(p.id).toLowerCase() === idStr || String(p.slug || '').toLowerCase() === idStr)) {
              const targetStatus = data.status || 'sold';
              const isUnavailable = targetStatus === 'deleted' || targetStatus === 'hidden' || targetStatus === 'unavailable';
              return {
                ...p,
                status: targetStatus,
                isDeleted: isUnavailable,
              };
            }
            return p;
          });
        });
      } else if (data.action === 'DELETE' && data.listingId) {
        const idStr = String(data.listingId).toLowerCase();
        // In-Place Deletion Badge: Keep the card slot intact and mark as unavailable so layout does not collapse
        setDisplayedProducts((prev) => {
          return (prev || []).map((p) => {
            if (p && (String(p.id).toLowerCase() === idStr || String(p.slug || '').toLowerCase() === idStr)) {
              return {
                ...p,
                status: 'deleted',
                isDeleted: true,
              };
            }
            return p;
          });
        });
      } else if (data.action === 'EXPIRE_SOLD' && Array.isArray(data.expiredIds)) {
        const expiredSet = new Set(data.expiredIds.map((id) => String(id).toLowerCase()));
        setDisplayedProducts((prev) =>
          (prev || []).map((p) => {
            if (p && (expiredSet.has(String(p.id).toLowerCase()) || expiredSet.has(String(p.slug || '').toLowerCase()))) {
              return {
                ...p,
                status: 'unavailable',
                isDeleted: true,
                photos_purged: true,
              };
            }
            return p;
          })
        );
      }
    };

    window.addEventListener('srmart_listing_sync', handleLiveSync);
    return () => window.removeEventListener('srmart_listing_sync', handleLiveSync);
  }, [selectedCategory, searchQuery, currentUser?.id]);

  const savedSet = useMemo(() => {
    const set = new Set();
    (savedProductIds || []).forEach((id) => {
      if (id) set.add(String(id).toLowerCase());
    });
    return set;
  }, [savedProductIds]);
  const currentUserId = currentUser?.id;

  const handleClearSearch = () => {
    setSearchQuery('');
    setSelectedCategory('All');
    try {
      sessionStorage.removeItem('srmart_search_query');
      sessionStorage.removeItem('srmart_selected_category');
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('q');
        url.searchParams.delete('search');
        url.searchParams.delete('category');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      }
    } catch (e) {}
  };

  return (
    <div className="pt-safe-top-spacious sm:pt-36 lg:pt-40 pb-24 bg-off-white min-h-screen font-supreme relative overflow-hidden">
      {/* Background Matrix Pattern Header */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[520px] pointer-events-none opacity-50 z-0">
        <img 
          alt="LED Matrix pattern" 
          src="/images/led-matrix.png" 
          className="w-full h-full object-cover scale-y-[-1]" 
        />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6">
        {/* Header */}
        <div className="text-center mb-10 max-w-2xl mx-auto">
          <span className="text-[#3F7700] text-xs font-semibold uppercase tracking-widest bg-[#70D100]/15 border border-[#70D100]/30 px-3.5 py-1 rounded-full inline-block mb-3 shadow-sm">
            {selectedCategory && selectedCategory !== 'All' ? `Category: ${selectedCategory}` : 'Campus Marketplace Feed'}
          </span>
          <h1 className="text-3xl sm:text-4xl md:text-5xl font-medium text-black mb-3">
            Browse {selectedCategory && selectedCategory !== 'All' ? (
              <span className="text-[#3F7700]">{selectedCategory}</span>
            ) : (
              <>All <span className="text-[#3F7700]">Campus Items</span></>
            )}
          </h1>
          <p className="text-dark-grey text-base sm:text-lg">
            {selectedCategory && selectedCategory !== 'All'
              ? `Showing verified student deals and listings for ${selectedCategory}.`
              : 'Campus deals on projects, uniforms, calculators, and everyday essentials.'}
          </p>
        </div>

        {/* SearchBar */}
        <div ref={searchBarRef} className="scroll-mt-20">
          <SearchBar showCount={false} />
        </div>

        {/* Sorting and Controls Bar - Single Line on Mobile & Desktop */}
        <div className="mt-5 flex items-center justify-between gap-2 border-b border-black/10 pb-3 font-medium">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-black/75 truncate text-[11px] min-[360px]:text-xs sm:text-sm">
              Showing <strong className="text-black font-semibold">{visibleProducts.length}</strong> {totalCount > visibleProducts.length ? <>of <strong className="text-black font-semibold">{totalCount}</strong> </> : ''}{visibleProducts.length === 1 && totalCount <= 1 ? 'item' : 'items'} {selectedCategory !== 'All' ? <>in <strong className="text-[#3F7700]">{selectedCategory}</strong></> : 'listed on campus'}
            </span>
            {(searchQuery || selectedCategory !== 'All') && (
              <button
                onClick={handleClearSearch}
                className="text-[#3F7700] hover:underline font-semibold cursor-pointer shrink-0 text-[11px] min-[360px]:text-xs sm:text-sm ml-1"
              >
                Reset
              </button>
            )}
            {hasSaveableFilter && isSupabaseConfigured && (
              <button
                type="button"
                disabled={isTogglingSavedSearch}
                onClick={handleToggleSaveSearch}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] sm:text-xs font-semibold border transition-all cursor-pointer shrink-0 ml-1 ${
                  matchingSavedSearch
                    ? 'bg-[#70D100]/20 text-[#2E5700] border-[#70D100]/50'
                    : 'bg-white text-black border-black/20 hover:border-[#70D100] hover:bg-[#70D100]/10'
                }`}
                title={matchingSavedSearch ? 'Remove saved search alert' : 'Get alerted when new matching items are listed'}
              >
                <span>{matchingSavedSearch ? '✓ Saved Search' : '🔔 Save Search'}</span>
              </button>
            )}
          </div>

          {/* Custom Web App Dropdown for mobile (md:hidden) */}
          <div className="relative md:hidden" ref={sortRef}>
            <button
              type="button"
              aria-label="Sort listings"
              aria-haspopup="listbox"
              aria-expanded={isSortOpen}
              onClick={() => setIsSortOpen(prev => !prev)}
              className={`inline-flex items-center gap-2 bg-white hover:bg-black/[0.03] border ${
                isSortOpen ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-black/20'
              } rounded-full px-3.5 py-1.5 text-xs text-black font-semibold shadow-xs transition-all cursor-pointer`}
            >
              <span>{SORT_OPTIONS.find(o => o.value === sortBy)?.label || 'Recommended'}</span>
              <svg
                width="10"
                height="6"
                viewBox="0 0 12 8"
                fill="none"
                className={`text-black/60 transition-transform duration-200 ${isSortOpen ? 'rotate-180 text-[#70D100]' : ''}`}
              >
                <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {/* Custom Perfectly Sized Dropdown Popup */}
            {isSortOpen && (
              <div className="absolute right-0 top-full mt-2 w-52 z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn">
                {SORT_OPTIONS.map((opt) => {
                  const isSelected = sortBy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setSortBy(opt.value);
                        setIsSortOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-xl text-xs transition-all flex items-center justify-between cursor-pointer ${
                        isSelected
                          ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                          : 'text-white/80 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {isSelected && <span className="text-[#70D100] font-bold text-xs">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Desktop Website Sort Selector */}
          <div className="hidden md:flex items-center gap-2">
            <label
              htmlFor="browse-desktop-sort"
              className="text-dark-grey/75 text-xs sm:text-sm font-medium select-none shrink-0 cursor-pointer flex items-center leading-normal"
            >
              Sort by:
            </label>
            <div className="relative inline-flex items-center">
              <select
                id="browse-desktop-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="bg-white hover:bg-black/[0.02] border border-black/15 hover:border-black/30 focus:border-[#70D100] focus:ring-2 focus:ring-[#70D100]/20 rounded-full pl-3.5 pr-8 py-1.5 text-xs sm:text-sm text-black font-medium outline-none cursor-pointer shadow-xs transition-all appearance-none leading-normal h-8 flex items-center"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 flex items-center text-black/60">
                <svg width="10" height="6" viewBox="0 0 12 8" fill="none">
                  <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
              showToast?.({
                type: 'error',
                title: "You're offline",
                message: 'Connect to Wi-Fi or mobile data to refresh listings.',
              });
              return;
            }
            window.location.reload();
          }}
          className="mt-2.5 inline-flex items-center gap-1.5 text-xs sm:text-sm text-black/60 hover:text-black font-normal transition-colors cursor-pointer group touch-manipulation"
        >
          <svg
            className="w-3.5 h-3.5 text-[#3F7700] shrink-0 group-hover:rotate-90 transition-transform duration-300"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
            <path d="M21 3v5h-5" />
          </svg>
          <span>Reload the page anytime to see newly posted items.</span>
        </button>

        {/* Product Cards Grid */}
        <div className="mt-8">
          {loading && browseProducts.length === 0 ? (
            <div className="text-center py-20 bg-[#0f110d] rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4 max-w-xl mx-auto my-6 animate-fadeIn">
              <div className="w-10 h-10 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-white/60 text-sm font-medium">Loading campus listings...</p>
            </div>
          ) : (!isOnline || listingsError) && browseProducts.length === 0 ? (
            <div className="text-center py-16 bg-[#0f110d] rounded-3xl border border-red-500/30 p-8 text-white shadow-2xl space-y-4 max-w-xl mx-auto my-6 animate-fadeIn">
              <div className="w-14 h-14 rounded-2xl bg-red-500/10 text-red-400 flex items-center justify-center mx-auto text-xl font-bold border border-red-500/30">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="8" x2="12" y2="12"/>
                  <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
              </div>
              <h3 className="font-unica text-2xl text-white uppercase tracking-wider">
                {!isOnline ? 'No Internet Connection' : "Couldn't Load Listings"}
              </h3>
              <p className="text-white/60 text-sm max-w-md mx-auto">
                {listingsError || 'Please check your Wi-Fi or mobile data connection and try again.'}
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => refreshListings(false, true)}
                  className="px-7 py-3 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg"
                >
                  Try Again
                </button>
              </div>
            </div>
          ) : browseProducts.length > 0 ? (
            <>
              {browseActionError && (
                <div className="mb-4 px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-300/70 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                  <span>{browseActionError}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setBrowseActionError?.(null);
                        refreshListings(false, true);
                      }}
                      className="px-3 py-1 rounded-full bg-black text-white text-[11px] font-semibold uppercase tracking-wider cursor-pointer hover:bg-[#3F7700]"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => setBrowseActionError?.(null)}
                      className="text-amber-900/60 hover:text-amber-950 font-semibold px-1 cursor-pointer"
                      aria-label="Dismiss alert"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6 lg:gap-8 items-start md:items-stretch">
                {visibleProducts.map((product, index) => (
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
                    priority={index < 6}
                    onNavigate={handleNav}
                  />
                ))}
              </div>

              {/* Load More Pagination Button */}
              {canLoadMore && (
                <div className="text-center mt-10 mb-4 min-h-[52px] flex items-center justify-center">
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={isLoadingMore}
                    className="inline-flex items-center justify-center px-8 py-3.5 rounded-full bg-white hover:bg-black/5 text-black border border-black/15 font-semibold text-xs uppercase tracking-wider transition-all shadow-sm active:scale-95 cursor-pointer disabled:opacity-50"
                  >
                    {isLoadingMore ? (
                      <span className="inline-flex items-center gap-2">
                        <span className="w-3.5 h-3.5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                        Loading More...
                      </span>
                    ) : (
                      'Load More Items'
                    )}
                  </button>
                </div>
              )}
            </>
          ) : isDeepSearching ? (
            <div className="text-center py-16 bg-[#0f110d] rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4 max-w-xl mx-auto my-6 animate-fadeIn">
              <div className="w-10 h-10 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto" />
              <h3 className="font-unica text-2xl text-white uppercase tracking-wider">Searching All Campus Listings...</h3>
              <p className="text-white/60 text-xs">Scanning catalog for "{searchQuery}"</p>
            </div>
          ) : (
            <div className="text-center py-16 bg-[#0f110d] rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4 max-w-xl mx-auto my-6">
              <div className="w-14 h-14 rounded-2xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center mx-auto text-xl font-bold border border-[#70D100]/30">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="8"/>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
              </div>
              <h3 className="font-unica text-3xl text-white uppercase tracking-wider">NO RESULTS FOUND</h3>
              <p className="text-white/60 text-sm max-w-md mx-auto">
                No items match your selected filters. Try a different search or category.
              </p>
              <div className="pt-2">
                <button
                  onClick={handleClearSearch}
                  className="px-7 py-3 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-lg"
                >
                  Clear Search
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
