import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useMarketplace, getDeletedListingIds, unmarkListingAsDeletedLocal, saveProductsToLocalStorage } from '../context/MarketplaceContext';
import { supabase } from '../lib/supabaseClient';
import { listingService } from '../services/listingService';
import { savedService } from '../services/savedService';
import { featureService } from '../services/featureService';
import { compressImage } from '../utils/imageCompressor';
import ProductCard from '../components/ProductCard';
import BoostListingModal from '../components/BoostListingModal';
import { getActiveBoostInfo } from '../services/paymentService';
import {
  getActiveDevicePushStatus,
  getPushPermissionState,
  isIOSBrowserWithoutInstall,
  isPushSupported,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
} from '../services/pushService';
import { useSEO } from '../hooks/useSEO';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { normalizeError } from '../utils/errorHandler';
import { isGoogleAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { deleteStorageFile, cleanupUnusedUserAvatars } from '../utils/storageUtils';

const DEPARTMENTS = [
  'CTech Department',
  'DSBS Department',
  'CINTEL Department',
  'NWC Department',
  'Electronics & Comm (ECE)',
  'Electrical & Electronics (EEE)',
  'Mechanical Eng (MECH)',
  'Civil Eng',
  'Biotechnology',
  'Aerospace',
  'MBA',
  'Medical',
  'Humanities',
  'Other',
];

const YEARS_OF_STUDY = [
  '1st Year',
  '2nd Year',
  '3rd Year',
  '4th Year',
  'Postgraduate',
  'PhD',
];

export default function MySpacePage({ onNavigate, currentPath }) {
  useSEO({
    title: 'My Space — Srmart',
    canonicalPath: '/myspace',
    noindex: true,
  });

  const {
    currentUser,
    logoutUser,
    updateUserProfile,
    products,
    setProducts,
    savedProductIds,
    setSavedProductIds,
    toggleSaveProduct,
    openUserProfileModal,
    toggleSoldStatus,
    toggleReservedStatus,
    applyListingBoost,
    deleteListing,
    isSupabaseConfigured,
    refreshUserData,
    fetchMyListings,
  } = useMarketplace();

  const getInitialTab = () => {
    try {
      const search = window.location.search || (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : '');
      const tabParam = new URLSearchParams(search).get('tab');
      if (tabParam === 'my-items' || tabParam === 'saved') {
        return tabParam;
      }
      if (currentPath && (currentPath.includes('/my-items') || currentPath.includes('/myitems'))) {
        return 'my-items';
      }
      if (currentPath?.split('?')[0] === '/saved') return 'saved';
      const savedTab = sessionStorage.getItem('srmart_myspace_active_tab');
      if (savedTab === 'my-items' || savedTab === 'saved') {
        return savedTab;
      }
    } catch (e) { }
    return 'saved';
  };

  const [activeTab, setActiveTab] = useState(getInitialTab);
  const [priceAlerts, setPriceAlerts] = useState([]);
  const [savedSearches, setSavedSearches] = useState([]);
  const [reservingItemId, setReservingItemId] = useState(null);

  useEffect(() => {
    let active = true;
    if (!isSupabaseConfigured || !currentUser?.id) {
      setPriceAlerts([]);
      setSavedSearches([]);
      return;
    }
    Promise.all([
      featureService.getMyPriceAlerts(currentUser.id),
      featureService.getMySavedSearches(currentUser.id),
    ]).then(([alerts, searches]) => {
      if (!active) return;
      setPriceAlerts(alerts || []);
      setSavedSearches(searches || []);
    }).catch(() => {});
    return () => { active = false; };
  }, [currentUser?.id, isSupabaseConfigured]);
  const [toastMessage, setToastMessage] = useState(null);
  const toastTimeoutRef = useRef(null);

  const showToastNotice = (msg, duration = 5000) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToastMessage(msg);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
    }, duration);
  };

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);
  const fileInputRef = useRef(null);
  const isDeletingRef = useRef(false);

  const handleNav = (path, e, options = {}) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    try {
      const currentFull = `/myspace?tab=${activeTab}`;
      const currentY = String(window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0);
      sessionStorage.setItem('srmart_prev_path', currentFull);
      sessionStorage.setItem('srmart_myspace_active_tab', activeTab);
      if (Number(currentY) > 0) {
        sessionStorage.setItem('srmart_myspace_scroll_pos', currentY);
        sessionStorage.setItem('srmart_scroll_/myspace', currentY);
      }
      if (path && (path.startsWith('/product/') || path.startsWith('/publish'))) {
        sessionStorage.setItem('srmart_returning_from_product', 'true');
      }
    } catch { }
    if (typeof onNavigate === 'function') {
      onNavigate(path, options);
    } else if (typeof window !== 'undefined') {
      if (options?.replace) {
        window.history.replaceState({}, '', path);
      } else {
        window.history.pushState({}, '', path);
      }
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const hasRestoredScrollRef = useRef(false);

  // Continuously track scroll position on MySpace and save on navigation/unmount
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
            sessionStorage.setItem('srmart_myspace_scroll_pos', y);
            sessionStorage.setItem('srmart_scroll_/myspace', y);
          }
        } catch (e) { }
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

  // Persist activeTab across browser page reloads & keep URL query param in sync
  useEffect(() => {
    try {
      sessionStorage.setItem('srmart_myspace_active_tab', activeTab);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        if (url.searchParams.get('tab') !== activeTab) {
          url.searchParams.set('tab', activeTab);
          window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        }
      }
    } catch (e) { }
  }, [activeTab]);

  useEffect(() => {
    try {
      setActiveTab(getInitialTab());
      const stored = sessionStorage.getItem('myspace_toast');
      if (stored) {
        sessionStorage.removeItem('myspace_toast');
        const parsed = JSON.parse(stored);
        if (parsed?.tab) {
          setActiveTab(parsed.tab);
        }
        if (parsed) {
          showToastNotice(parsed, 5000);
        }
      }
    } catch (e) { }
  }, [currentPath]);

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [pushAlertsEnabled, setPushAlertsEnabled] = useState(false);
  const [isTogglingPushAlerts, setIsTogglingPushAlerts] = useState(false);
  const pushSupported = isPushSupported();

  useEffect(() => {
    if (!currentUser?.id || !pushSupported) {
      setPushAlertsEnabled(false);
      return;
    }
    getActiveDevicePushStatus().then((active) => setPushAlertsEnabled(Boolean(active))).catch(() => {});
  }, [currentUser?.id, pushSupported]);

  const handleTogglePushAlerts = async () => {
    if (!currentUser?.id || isTogglingPushAlerts) return;
    if (isIOSBrowserWithoutInstall()) {
      showToastNotice({
        type: 'info',
        title: 'Add to Home Screen First',
        text: 'On iPhone, tap Share → Add to Home Screen, then open the app to turn on lock-screen alerts.',
      }, 6000);
      return;
    }
    if (!pushSupported) {
      showToastNotice({
        type: 'info',
        title: 'Not Supported Here',
        text: 'This browser does not support push notifications.',
      }, 4500);
      return;
    }

    setIsTogglingPushAlerts(true);
    try {
      if (pushAlertsEnabled) {
        await unsubscribeFromPushNotifications(currentUser.id);
        setPushAlertsEnabled(false);
        showToastNotice({
          type: 'info',
          title: 'Alerts Turned Off',
          text: 'Instant lock-screen chat alerts disabled on this device.',
        }, 4000);
      } else {
        if (getPushPermissionState() === 'denied') {
          showToastNotice({
            type: 'error',
            title: 'Notifications Blocked',
            text: 'Allow notifications for SRMART in your browser site settings, then tap again.',
          }, 5500);
          return;
        }
        const res = await subscribeToPushNotifications(currentUser.id);
        if (res.ok) {
          setPushAlertsEnabled(true);
          showToastNotice({
            type: 'success',
            title: 'Instant Buyer Alerts Active',
            text: 'You will get lock-screen notifications whenever someone messages you.',
          }, 5000);
        } else if (res.reason === 'denied') {
          showToastNotice({
            type: 'error',
            title: 'Notifications Blocked',
            text: 'Please allow notifications in browser site settings to receive buyer alerts.',
          }, 5500);
        } else if (res.reason === 'not_configured') {
          showToastNotice({
            type: 'error',
            title: 'Alerts Setup Pending',
            text: 'Push keys are still being configured on the server.',
          }, 4500);
        } else {
          showToastNotice({
            type: 'error',
            title: 'Could Not Enable Alerts',
            text: 'Please check your connection and try again.',
          }, 4500);
        }
      }
    } finally {
      setIsTogglingPushAlerts(false);
    }
  };
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const [isRemovingPhoto, setIsRemovingPhoto] = useState(false);
  const [soldModalItem, setSoldModalItem] = useState(null);
  const [deleteModalItem, setDeleteModalItem] = useState(null);
  const [boostModalItem, setBoostModalItem] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDepartment, setEditDepartment] = useState('');
  const [editYear, setEditYear] = useState('');
  const [editError, setEditError] = useState('');
  const [editSuccess, setEditSuccess] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const isSavingProfileRef = useRef(false);
  const [imgError, setImgError] = useState(false);
  const [deptDropdownOpen, setDeptDropdownOpen] = useState(false);
  const [yearDropdownOpen, setYearDropdownOpen] = useState(false);
  const deptRef = useRef(null);
  const yearRef = useRef(null);

  useEffect(() => {
    setImgError(false);
  }, [currentUser?.avatar]);

  // Automatically clean unused storage files and refresh user data when visiting My Space
  useEffect(() => {
    if (currentUser?.id) {
      if (typeof fetchMyListings === 'function') {
        setMyItemsSyncError('');
        fetchMyListings(currentUser.id).catch((err) => {
          setMyItemsSyncError(normalizeError(err, 'listing').message);
        });
      }
      const sessionKey = `srmart_myspace_cleaned_${currentUser.id}`;
      const alreadyCleaned = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionKey);
      if (!alreadyCleaned) {
        try { sessionStorage.setItem(sessionKey, 'true'); } catch (e) { }
        listingService.cleanupExpiredSoldImages(currentUser.id).catch(() => { });
        cleanupUnusedUserAvatars(currentUser.id, currentUser.avatar).catch(() => { });
        refreshUserData?.(true);
      }
    }
  }, [currentUser?.id, fetchMyListings]);

  const [isSyncingSaved, setIsSyncingSaved] = useState(false);
  const [savedSyncError, setSavedSyncError] = useState('');
  const [myItemsSyncError, setMyItemsSyncError] = useState('');
  const [isTogglingSold, setIsTogglingSold] = useState(false);
  const isTogglingSoldRef = useRef(false);
  const isRemovingPhotoRef = useRef(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const isLoggingOutRef = useRef(false);
  const inFlightSyncRef = useRef(false);
  const lastSavedSyncTimeRef = useRef(0);
  const savedProductIdsRef = useRef(savedProductIds);
  useEffect(() => {
    savedProductIdsRef.current = savedProductIds;
  }, [products, savedProductIds]);

  // When visiting My Space or switching tabs, strictly verify and sync saved items
  // Guarded with in-flight lock, cooldown for auto-sync, and force override for tab switches
  const syncSavedItems = useCallback((force = false, bypassCache = true) => {
    if (!currentUser?.id) return;
    if (inFlightSyncRef.current && !force) return;
    const now = Date.now();
    if (!force && now - lastSavedSyncTimeRef.current < 5000) {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (!savedProductIdsRef.current || savedProductIdsRef.current.length === 0) {
        setSavedSyncError("You're offline. Connect to Wi-Fi or mobile data to refresh saved items.");
      }
      return;
    }
    inFlightSyncRef.current = true;
    lastSavedSyncTimeRef.current = now;
    setSavedSyncError('');
    if (!savedProductIdsRef.current || savedProductIdsRef.current.length === 0) {
      setIsSyncingSaved(true);
    }

    savedService.getSavedListings(currentUser.id, bypassCache).then((validSaved) => {
      if (!Array.isArray(validSaved)) return;
      const validIds = validSaved.map((item) => String(item?.id)).filter(Boolean);
      const validSet = new Set(validIds.map((id) => id.toLowerCase()));

      validSaved.forEach((p) => {
        if (p?.id) {
          unmarkListingAsDeletedLocal(p.id);
          if (p.slug) unmarkListingAsDeletedLocal(p.slug);
        }
      });

      const prevIds = savedProductIdsRef.current || [];
      const idsChanged = prevIds.length !== validIds.length || prevIds.some((id, idx) => id !== validIds[idx]);
      if (idsChanged) {
        setSavedProductIds(validIds);
        try {
          localStorage.setItem('srmart_saved_product_ids', JSON.stringify(validIds));
        } catch (e) { }
      }

      if (typeof setProducts === 'function') {
        setProducts((currentProds) => {
          const map = new Map();
          (currentProds || []).forEach((p) => { if (p?.id) map.set(String(p.id), p); });
          validSaved.forEach((p) => {
            if (p?.id) {
              const key = String(p.id);
              const prevItem = map.get(key) || {};
              map.set(key, { ...prevItem, ...p });
            }
          });
          const nextProds = Array.from(map.values()).filter((p) => {
            const pId = String(p?.id || '').toLowerCase();
            const sId = String(p?.seller?.id || p?.seller_id || '').toLowerCase();
            const isOwner = Boolean(currentUser?.id && sId === String(currentUser.id).toLowerCase());
            if (isOwner) return true;
            const wasSaved = (savedProductIdsRef.current || []).some((id) => String(id).toLowerCase() === pId);
            if (wasSaved && !validSet.has(pId)) {
              return false;
            }
            return true;
          });
          saveProductsToLocalStorage(nextProds);
          return nextProds;
        });
      }
    }).catch((err) => {
      setSavedSyncError(normalizeError(err, 'listing').message);
    }).finally(() => {
      inFlightSyncRef.current = false;
      setIsSyncingSaved(false);
    });
  }, [currentUser?.id, setSavedProductIds, setProducts]);

  useEffect(() => {
    if (currentUser?.id) {
      syncSavedItems(true, true);
      if (typeof fetchMyListings === 'function') {
        setMyItemsSyncError('');
        fetchMyListings(currentUser.id, true).catch((err) => {
          setMyItemsSyncError(normalizeError(err, 'listing').message);
        });
      }
    }
  }, [currentUser?.id, activeTab, currentPath, syncSavedItems, fetchMyListings]);

  // ⚡ Instant live sync on window focus, visibility change, and listing sync events (0 polling)
  useEffect(() => {
    if (!currentUser?.id) return;

    const handleFocusSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        syncSavedItems(true, true);
        if (typeof fetchMyListings === 'function') {
          fetchMyListings(currentUser.id, true).catch(() => { });
        }
      }
    };

    const handleSavedSync = (e) => {
      const action = e?.detail?.action;
      const listingId = e?.detail?.listingId;
      if (action === 'UNSAVE' && listingId) {
        // Instant local eviction - NEVER re-query server while Supabase DELETE is in flight
        const idLower = String(listingId).toLowerCase();
        setSavedProductIds((prev) => {
          const next = (prev || []).filter((id) => String(id).toLowerCase() !== idLower);
          savedProductIdsRef.current = next;
          try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (err) { }
          return next;
        });
        return;
      }
      if (action === 'SAVE') {
        if (listingId) {
          setSavedProductIds((prev) => {
            const next = Array.from(new Set([String(listingId), ...(prev || [])]));
            savedProductIdsRef.current = next;
            try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (err) { }
            return next;
          });
        }
        return;
      }
      syncSavedItems(false, false);
    };

    window.addEventListener('focus', handleFocusSync);
    document.addEventListener('visibilitychange', handleFocusSync);
    window.addEventListener('srmart_saved_sync', handleSavedSync);

    return () => {
      window.removeEventListener('focus', handleFocusSync);
      document.removeEventListener('visibilitychange', handleFocusSync);
      window.removeEventListener('srmart_saved_sync', handleSavedSync);
    };
  }, [currentUser?.id, syncSavedItems, fetchMyListings]);

  const checkIsSold = (item) => {
    if (!item) return false;
    const s = String(item.status || '').toLowerCase().trim();
    return s === 'sold' || s === 'archived';
  };

  const shouldShowUpdated = (item) => {
    if (!item) return false;
    if (checkIsSold(item)) return false; // Sold items always display listed date, never updated
    if (!item.lastUpdated) return false;
    return Boolean(
      item.isEdited ||
      item.user_edited === true ||
      item.specifications?.user_edited === true ||
      item.specifications?.user_edited_at ||
      item.specifications?.is_edited === true
    );
  };

  const hasTimingSensitiveListings = useMemo(() => {
    return (products || []).some((item) => item && (item.boosted_until || checkIsSold(item)));
  }, [products]);

  const [liveClock, setLiveClock] = useState(() => Date.now());
  useEffect(() => {
    if (!hasTimingSensitiveListings) return;
    const t = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        setLiveClock(Date.now());
      }
    }, 15000);
    return () => clearInterval(t);
  }, [hasTimingSensitiveListings]);

  const isPastGracePeriod = (item) => {
    if (!item || !checkIsSold(item)) return false;
    const isPurged = item.photos_purged === true ||
      item.photos_purged === 'true' ||
      item.specifications?.photos_purged === true ||
      item.specifications?.photos_purged === 'true';
    if (isPurged) return true;

    const now = Date.now();
    if (item.auto_delete_at && new Date(item.auto_delete_at).getTime() <= now) return true;
    if (item.sold_at && (now - new Date(item.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000) return true;

    const firstImg = Array.isArray(item.images) && item.images.length > 0
      ? (typeof item.images[0] === 'string' ? item.images[0] : (item.images[0]?.image_url || ''))
      : '';
    const cover = typeof item.coverImage === 'string' ? item.coverImage : (typeof item.cover_image_url === 'string' ? item.cover_image_url : '');
    const specCover = typeof item.specifications?.coverImage === 'string' ? item.specifications.coverImage : (typeof item.specifications?.cover_image === 'string' ? item.specifications.cover_image : '');
    const singleImg = typeof item.image === 'string' ? item.image : '';

    const hasPhotos = (firstImg && !firstImg.includes('placeholder')) ||
      (cover && !cover.includes('placeholder')) ||
      (specCover && !specCover.includes('placeholder')) ||
      (singleImg && !singleImg.includes('placeholder'));

    if (!hasPhotos && Boolean(item.sold_at) && (now - new Date(item.sold_at).getTime()) > 60000) return true;
    return false;
  };

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (deptRef.current && !deptRef.current.contains(e.target)) {
        setDeptDropdownOpen(false);
      }
      if (yearRef.current && !yearRef.current.contains(e.target)) {
        setYearDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  const anyModalOpen = Boolean(isEditModalOpen || isPhotoModalOpen || soldModalItem || deleteModalItem);
  const activeModalRef = useRef(null);

  useModalFocusTrap(anyModalOpen, activeModalRef, () => {
    if (deptDropdownOpen || yearDropdownOpen) {
      setDeptDropdownOpen(false);
      setYearDropdownOpen(false);
      return;
    }
    if (!isSavingProfile && !isUploadingAvatarRef.current && !isUploadingAvatar && !isDeleting) {
      setIsEditModalOpen(false);
      setIsPhotoModalOpen(false);
      setSoldModalItem(null);
      setDeleteModalItem(null);
    }
  });

  const handleOpenEditModal = () => {
    setEditName(currentUser?.name || '');
    const userDept = currentUser?.department;
    let initialDept = '';
    if (userDept && userDept !== 'Engineering') {
      if (DEPARTMENTS.includes(userDept)) {
        initialDept = userDept;
      } else if (userDept === 'Computer Science & Eng (CSE)' || userDept === 'Computer Science' || userDept === 'CSE') {
        initialDept = 'CTech Department';
      } else if (userDept === 'Management / MBA' || userDept === 'Management') {
        initialDept = 'MBA';
      } else if (userDept === 'Aerospace / Automotive') {
        initialDept = 'Aerospace';
      }
    }
    setEditDepartment(initialDept);

    let initialYear = '';
    const userYear = currentUser?.year;
    if (userYear && userYear !== 'Student') {
      if (YEARS_OF_STUDY.includes(userYear)) {
        initialYear = userYear;
      } else if (userYear.toLowerCase().includes('postgraduate') || userYear.toLowerCase().includes('post graduate') || userYear.includes('M.Tech')) {
        initialYear = 'Postgraduate';
      } else if (userYear.toLowerCase().includes('phd') || userYear.toLowerCase().includes('scholar')) {
        initialYear = 'PhD';
      }
    }
    setEditYear(initialYear);
    setEditError('');
    setEditSuccess('');
    setIsEditModalOpen(true);
  };

  // Auto-open Edit Profile modal if ?edit=true is present in query parameters
  useEffect(() => {
    if (!currentUser) return;
    try {
      const search = window.location.search || (currentPath && currentPath.includes('?') ? '?' + currentPath.split('?')[1] : '');
      const editParam = new URLSearchParams(search).get('edit');
      if (editParam === 'true') {
        handleOpenEditModal();
        try {
          const tabParam = new URLSearchParams(search).get('tab');
          const cleanUrl = window.location.pathname + (tabParam ? `?tab=${tabParam}` : '');
          window.history.replaceState({}, '', cleanUrl);
        } catch (e) { }
      }
    } catch (e) { }
  }, [currentPath, currentUser]);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    if (isSavingProfileRef.current || isSavingProfile) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setEditError("You're offline. Connect to Wi-Fi or mobile data to save profile changes.");
      return;
    }
    setEditError('');
    setEditSuccess('');

    if (!editName.trim()) {
      setEditError('Please enter your full name.');
      return;
    }
    if (editName.trim().length < 2) {
      setEditError('Full name must be at least 2 characters long.');
      return;
    }
    if (!editDepartment || editDepartment === 'Engineering' || !DEPARTMENTS.includes(editDepartment)) {
      setEditError('Please select your academic department.');
      return;
    }
    if (!editYear || editYear === 'Student' || !YEARS_OF_STUDY.includes(editYear)) {
      setEditError('Please select your year of study.');
      return;
    }

    isSavingProfileRef.current = true;
    try {
      setIsSavingProfile(true);
      await updateUserProfile({
        name: editName.trim(),
        department: editDepartment,
        year: editYear,
      });
      setEditSuccess('Profile updated successfully!');
      setTimeout(() => {
        setIsEditModalOpen(false);
        setEditSuccess('');
      }, 800);
    } catch (err) {
      setEditError(normalizeError(err, 'profile').userMessage || 'Failed to update profile.');
    } finally {
      isSavingProfileRef.current = false;
      setIsSavingProfile(false);
    }
  };

  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const isUploadingAvatarRef = useRef(false);

  const handleAvatarChange = async (e) => {
    if (isUploadingAvatarRef.current) return;
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type || !file.type.startsWith('image/')) {
      showToastNotice({
        type: 'error',
        title: 'Invalid File',
        text: 'Please select a valid image file (JPEG, PNG, or WebP).',
      }, 5000);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size === 0) {
      showToastNotice({
        type: 'error',
        title: 'Empty File',
        text: 'Selected image file is empty (0 bytes). Please choose a valid photo.',
      }, 5000);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const MAX_FILE_SIZE = 15 * 1024 * 1024;
    if (file.size > MAX_FILE_SIZE) {
      showToastNotice({
        type: 'error',
        title: 'File Too Large',
        text: 'Image size exceeds the 15 MB limit. Please select a smaller photo.',
      }, 5000);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToastNotice({
        type: 'error',
        title: 'Offline',
        text: "You're offline. Please check your connection and try again.",
      }, 5000);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      isUploadingAvatarRef.current = true;
      setIsUploadingAvatar(true);
      setImgError(false);

      // Client-side compress avatar (max 256px, quality 0.70, ~8-12 KB WebP)
      const compressedFile = await compressImage(file, 256, 0.70);

      let avatarUrl = null;

      // If Supabase Storage is configured, upload to bucket
      if (isSupabaseConfigured && currentUser?.id) {
        try {
          const fileName = `${currentUser.id}/avatar_${Date.now()}.webp`;
          const { error: uploadErr } = await supabase.storage
            .from('listing-images')
            .upload(fileName, compressedFile, {
              cacheControl: '31536000, immutable',
              upsert: true,
            });

          if (!uploadErr) {
            const { data } = supabase.storage
              .from('listing-images')
              .getPublicUrl(fileName);
            if (data?.publicUrl) {
              avatarUrl = data.publicUrl;
            }
          } else {
            console.warn('Avatar storage upload error:', uploadErr);
          }
        } catch (storageErr) {
          console.warn('Avatar storage upload fallback notice:', storageErr);
        }
      }

      if (!avatarUrl) {
        throw new Error('Could not upload avatar image to storage.');
      }

      const oldAvatar = currentUser?.avatar || currentUser?.avatar_url;
      await updateUserProfile({ avatar: avatarUrl });

      // Clean up previous custom avatar and any orphaned avatar files from Supabase Storage
      if (currentUser?.id) {
        cleanupUnusedUserAvatars(currentUser.id, avatarUrl).catch(() => { });
      }
      if (oldAvatar && oldAvatar !== avatarUrl && !isGoogleAvatar(oldAvatar)) {
        deleteStorageFile(oldAvatar, 'listing-images').catch(() => { });
      }
    } catch (err) {
      console.error('Failed to update avatar photo:', err);
      const norm = normalizeError(err, 'upload');
      showToastNotice({
        type: 'error',
        title: norm.title || 'Upload Failed',
        text: norm.message || 'Could not update profile photo. Please try again.',
      }, 5000);
    } finally {
      isUploadingAvatarRef.current = false;
      setIsUploadingAvatar(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleAvatarClick = () => {
    if (currentUser?.avatar && !isGoogleAvatar(currentUser.avatar)) {
      setIsPhotoModalOpen(true);
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleRemovePhoto = async () => {
    if (isRemovingPhotoRef.current || isRemovingPhoto) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToastNotice({
        type: 'error',
        title: 'Offline',
        text: "You're offline. Please check your connection and try again.",
      }, 5000);
      return;
    }

    isRemovingPhotoRef.current = true;
    try {
      setIsRemovingPhoto(true);
      setImgError(false);

      const oldAvatar = currentUser?.avatar || currentUser?.avatar_url;

      // Global state, PostgreSQL public.profiles, & auth metadata synchronization
      await updateUserProfile({ avatar: null });
      setIsPhotoModalOpen(false);

      // 3. Permanently remove all avatar files from Supabase Storage
      if (currentUser?.id) {
        await cleanupUnusedUserAvatars(currentUser.id, null);
      }
      if (oldAvatar && !isGoogleAvatar(oldAvatar)) {
        await deleteStorageFile(oldAvatar, 'listing-images');
      }
    } catch (err) {
      console.error('Failed to remove avatar photo:', err);
      const norm = normalizeError(err, 'general');
      showToastNotice({
        type: 'error',
        title: norm.title || 'Removal Failed',
        text: norm.message || 'Could not remove profile photo. Please try again.',
      }, 5000);
    } finally {
      isRemovingPhotoRef.current = false;
      setIsRemovingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const savedProducts = useMemo(() => {
    const productMap = new Map();
    (products || []).forEach((p) => {
      if (p && p.id) {
        productMap.set(String(p.id).toLowerCase(), p);
        if (p.slug) productMap.set(String(p.slug).toLowerCase(), p);
      }
    });

    const result = [];
    // 1. Maintain stable order of saved items based on user's saved sequence
    (savedProductIds || []).forEach((savedId) => {
      const key = String(savedId || '').toLowerCase();
      const p = productMap.get(key);
      if (!p || !p.id) return;
      if (p.isDeleted || p.status === 'deleted' || p.status === 'hidden') return;
      if (isPastGracePeriod(p)) return;
      if (!result.some((existing) => String(existing.id) === String(p.id))) {
        result.push(p);
      }
    });

    // 2. Safety fallback: include any saved items in memory not in savedProductIds list
    (products || []).forEach((p) => {
      if (!p || !p.id) return;
      const idStr = String(p.id).toLowerCase();
      const slugStr = String(p.slug || '').toLowerCase();
      if (p.isDeleted || p.status === 'deleted' || p.status === 'hidden') return;
      if (isPastGracePeriod(p)) return;
      const isSaved = (savedProductIds || []).some((id) => String(id).toLowerCase() === idStr || String(id).toLowerCase() === slugStr);
      if (isSaved && !result.some((existing) => String(existing.id) === String(p.id))) {
        result.push(p);
      }
    });

    // 3. Maintain chronological save order: preserve exact sequence of when items were saved
    return result;
  }, [products, savedProductIds, liveClock]);

  const savedCount = useMemo(() => {
    const rawIdsCount = Array.isArray(savedProductIds) ? savedProductIds.length : 0;
    return isSyncingSaved ? Math.max(savedProducts.length, rawIdsCount) : savedProducts.length;
  }, [isSyncingSaved, savedProducts.length, savedProductIds]);

  // Proactively auto-clean expired sold items (> 7 days) from user's saved IDs safely without recursive re-render freeze
  useEffect(() => {
    if (!Array.isArray(products) || !Array.isArray(savedProductIds) || savedProductIds.length === 0) return;
    const expiredIds = [];
    products.forEach((p) => {
      if (p && p.id && isPastGracePeriod(p)) {
        const idStr = String(p.id).toLowerCase();
        if (savedProductIds.some((id) => String(id).toLowerCase() === idStr)) {
          expiredIds.push(idStr);
        }
      }
    });

    if (expiredIds.length > 0) {
      const expiredSet = new Set(expiredIds);
      if (typeof setSavedProductIds === 'function') {
        setSavedProductIds((prev) => prev.filter((id) => !expiredSet.has(String(id).toLowerCase())));
      }
      try {
        const stored = localStorage.getItem('srmart_saved_product_ids');
        if (stored) {
          const parsed = JSON.parse(stored);
          const updated = parsed.filter((id) => !expiredSet.has(String(id).toLowerCase()));
          localStorage.setItem('srmart_saved_product_ids', JSON.stringify(updated));
        }
      } catch (e) { }
    }
  }, [products, savedProductIds, liveClock]);

  // My listed items (excluding deleted items)
  const myListedItems = products.filter((p) => {
    if (!p || !currentUser?.id) return false;
    if (p.status === 'deleted' || p.status === 'hidden' || p.isDeleted) return false;
    const sellerId = p.seller_id || (typeof p.seller === 'string' ? p.seller : p.seller?.id);
    return Boolean(sellerId && String(sellerId) === String(currentUser.id));
  });

  // Active items first sorted by recently listed, then Sold items sorted by recently sold
  const sortedMyListings = useMemo(() => {
    return myListedItems.slice().sort((a, b) => {
      const aSold = checkIsSold(a);
      const bSold = checkIsSold(b);

      // 1. Status Priority: Active listings come before Sold/Archived listings
      if (!aSold && bSold) return -1;
      if (aSold && !bSold) return 1;

      // 2. Both Active: sort by Recently Listed (created_at DESC)
      if (!aSold && !bSold) {
        const rawA = a.created_at || a.createdAt || a.timestamp || 0;
        const rawB = b.created_at || b.createdAt || b.timestamp || 0;
        const parsedA = new Date(rawA).getTime();
        const parsedB = new Date(rawB).getTime();
        const timeA = Number.isFinite(parsedA) ? parsedA : 0;
        const timeB = Number.isFinite(parsedB) ? parsedB : 0;
        if (timeA !== timeB) return timeB - timeA;
        return String(b.id || '').localeCompare(String(a.id || ''));
      }

      // 3. Both Sold: sort by Recently Sold (sold_at DESC, fallback to updated_at / created_at)
      const rawSoldA = a.sold_at || a.soldAt || a.specifications?.sold_at || a.updated_at || a.created_at || 0;
      const rawSoldB = b.sold_at || b.soldAt || b.specifications?.sold_at || b.updated_at || b.created_at || 0;
      const parsedSoldA = new Date(rawSoldA).getTime();
      const parsedSoldB = new Date(rawSoldB).getTime();
      const timeSoldA = Number.isFinite(parsedSoldA) ? parsedSoldA : 0;
      const timeSoldB = Number.isFinite(parsedSoldB) ? parsedSoldB : 0;
      if (timeSoldA !== timeSoldB) return timeSoldB - timeSoldA;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
  }, [myListedItems]);

  // Active items (only available, strictly excluding sold, archived and deleted items)
  const activeItemsCount = myListedItems.filter(
    (item) => item && !checkIsSold(item) && item.status !== 'deleted' && !item.isDeleted
  ).length;

  // Count sold items (strictly sold, archived or expired, not deleted)
  const soldItemsCount = myListedItems.filter(
    (item) => item && checkIsSold(item) && item.status !== 'deleted' && !item.isDeleted
  ).length;

  // Restore scroll position when returning from viewing a product or editing an item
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
        sessionStorage.removeItem('srmart_returning_from_product');
        return;
      }

      const savedScroll = sessionStorage.getItem('srmart_myspace_scroll_pos') || sessionStorage.getItem('srmart_scroll_/myspace');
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
              sessionStorage.removeItem('srmart_myspace_scroll_pos');
              sessionStorage.removeItem('srmart_returning_from_product');
            } else if (attempts >= 180) {
              if (maxScroll > 0) {
                applyScroll(Math.min(targetY, maxScroll));
              }
              hasRestoredScrollRef.current = true;
              sessionStorage.removeItem('srmart_myspace_scroll_pos');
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
    } catch (e) { }
  }, [myListedItems.length, savedCount, activeTab]);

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

  const handleMouseMove = (e) => {
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    card.style.setProperty('--mouse-x', `${x}px`);
    card.style.setProperty('--mouse-y', `${y}px`);
  };

  const renderToastNotification = () => {
    if (!toastMessage) return null;
    const isError = typeof toastMessage === 'object' && toastMessage?.type === 'error';
    const title = typeof toastMessage === 'object' && toastMessage?.title
      ? toastMessage.title
      : (isError ? 'Action Failed' : 'Listing Deleted');
    const messageText = typeof toastMessage === 'string'
      ? toastMessage
      : (toastMessage?.text || 'Operation completed successfully.');

    return (
      <div className="fixed top-20 sm:top-24 left-1/2 -translate-x-1/2 z-[100] w-[92%] max-w-md animate-fadeIn">
        <div className={`p-4 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.6)] backdrop-blur-xl border flex items-start gap-3.5 ${isError
          ? 'bg-[#150a0a]/95 border-red-500/50 text-white shadow-red-950/30'
          : 'bg-[#0f120a]/95 border-[#70D100]/60 text-white shadow-[0_10px_35px_rgba(112,209,0,0.15)]'
          }`}>
          {/* Icon */}
          <div className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 mt-0.5 ${isError
            ? 'bg-red-500/20 text-red-400 border border-red-500/40'
            : 'bg-[#70D100]/20 text-[#70D100] border border-[#70D100]/40 shadow-[0_0_15px_rgba(112,209,0,0.3)]'
            }`}>
            {isError ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="15" y1="9" x2="9" y2="15" />
                <line x1="9" y1="9" x2="15" y2="15" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0 pr-1">
            <h4 className="text-xs sm:text-sm font-bold uppercase tracking-wider font-unica flex items-center gap-2">
              <span className={isError ? 'text-red-400' : 'text-[#70D100]'}>{title}</span>
              <span className="text-[10px] lowercase tracking-normal font-sans text-white/50">• just now</span>
            </h4>
            <p className="text-xs text-white/85 leading-relaxed mt-0.5 break-words">
              {messageText}
            </p>
          </div>

          {/* Close button */}
          <button
            onClick={() => setToastMessage(null)}
            className="text-white/40 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer flex-shrink-0"
            aria-label="Dismiss notification"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>
    );
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-off-white font-supreme pt-28 sm:pt-36 lg:pt-40 pb-28 relative flex flex-col items-center justify-center px-4 text-center">
        {renderToastNotification()}
        <div className="bg-black text-white max-w-md w-full rounded-[32px] border border-white/15 p-8 sm:p-10 shadow-2xl space-y-6 animate-fadeIn relative overflow-hidden">
          <div className="w-20 h-20 rounded-full bg-[#70D100]/20 border border-[#70D100]/50 text-[#70D100] flex items-center justify-center mx-auto text-3xl shadow-[0_0_30px_rgba(112,209,0,0.25)]">
            🔒
          </div>

          <div className="space-y-2">
            <h2 className="font-unica text-3xl uppercase tracking-wider text-white">
              MySpace Locked
            </h2>
            <p className="text-white/70 text-sm leading-relaxed">
              Please sign in to view your personal dashboard, saved wishlist items, and manage your campus listings.
            </p>
          </div>

          <div className="flex flex-col gap-3 pt-2">
            <button
              onClick={() => {
                try {
                  sessionStorage.setItem('authRedirectUrl', '/myspace');
                  sessionStorage.removeItem('srmart_scroll_/login');
                  sessionStorage.removeItem('srmart_scroll_/register');
                } catch (e) { }
                window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
                if (document.documentElement) document.documentElement.scrollTop = 0;
                if (document.body) document.body.scrollTop = 0;
                const root = document.getElementById('root');
                if (root) root.scrollTop = 0;
                handleNav('/login');
              }}
              className="w-full py-3.5 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-full hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-[1.02]"
            >
              Sign In / Create Account
            </button>
            <button
              onClick={() => handleNav('/')}
              className="w-full py-3 bg-white/10 text-white hover:bg-white/20 border border-white/15 font-semibold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer"
            >
              ← Back to Marketplace
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-off-white font-supreme pt-safe-top-spacious sm:pt-36 lg:pt-40 pb-16 sm:pb-28 relative overflow-hidden flex flex-col justify-between">
      {renderToastNotification()}
      {/* Hidden File Input for Profile Photo Upload */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleAvatarChange}
        accept="image/jpeg,image/png,image/webp,image/jpg"
        className="hidden"
      />

      {/* Background Matrix Pattern Header */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[520px] pointer-events-none opacity-50 z-0">
        <img
          alt="LED Matrix pattern"
          src="/images/led-matrix.png"
          className="w-full h-full object-cover scale-y-[-1]"
        />
      </div>

      <div className="relative z-10 max-w-6xl w-full mx-auto px-4 sm:px-6 flex-1 flex flex-col justify-between">
        <div className="space-y-8 flex-1">

          {/* ========================================================================= */}
          {/* HERO PROFILE HEADER CARD                                                  */}
          {/* ========================================================================= */}
          <div className="bg-black rounded-[28px] border border-white/15 overflow-hidden shadow-2xl relative text-white">

            {/* Top Banner Accent with Ambient Glow */}
            <div className="h-32 sm:h-44 bg-gradient-to-r from-[#171914] via-[#242b1d] to-[#12160e] relative overflow-hidden border-b border-white/10">
              <div className="absolute -top-10 right-10 w-96 h-96 bg-[#70D100]/20 rounded-full blur-3xl pointer-events-none" />
              <div className="absolute bottom-0 left-0 w-80 h-80 bg-[#70D100]/10 rounded-full blur-2xl pointer-events-none" />
            </div>

            {/* Main Profile Info Section */}
            <div className="px-6 sm:px-10 pb-8 pt-0 relative">
              <div className="flex flex-col md:flex-row items-center md:items-end justify-between gap-6 -mt-16 sm:-mt-20 mb-6">

                {/* Left Side: Avatar + Details */}
                <div className="flex flex-col sm:flex-row items-center sm:items-end gap-5 text-center sm:text-left">

                  {/* Avatar Circle with Change Photo Hover Button */}
                  {/* Avatar with Change / Remove Options */}
                  <div className="flex flex-col items-center gap-1.5 flex-shrink-0">
                    <div
                      onClick={handleAvatarClick}
                      className="relative group cursor-pointer"
                      title={currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? "Click to change profile photo" : "Click to upload profile photo"}
                    >
                      <div className="w-28 h-28 sm:w-36 sm:h-36 rounded-full bg-[#171914] border-4 border-[#70D100] shadow-[0_0_25px_rgba(112,209,0,0.35)] flex items-center justify-center text-[#70D100] font-unica text-5xl sm:text-6xl font-bold transition-transform duration-300 group-hover:scale-105 overflow-hidden select-none">
                        {currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) && !imgError ? (
                          <img
                            src={getOptimizedImageUrl(currentUser.avatar)}
                            alt=""
                            onError={() => setImgError(true)}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <span className="leading-none flex items-center justify-center">
                            {currentUser?.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'R'}
                          </span>
                        )}
                      </div>

                      {/* Camera / Edit Photo Trigger Badge */}
                      <div className="absolute bottom-1 right-1 w-9 h-9 rounded-full bg-[#70D100] text-black border-2 border-black flex items-center justify-center font-bold text-sm shadow-lg hover:scale-110 transition-transform">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                          <circle cx="12" cy="13" r="4" />
                        </svg>
                      </div>

                      {/* Hover Overlay Text */}
                      <div className="absolute inset-0 bg-black/60 rounded-full flex items-center justify-center text-white text-[11px] font-bold uppercase tracking-wider opacity-0 group-hover:opacity-100 transition-opacity">
                        {currentUser?.avatar && !isGoogleAvatar(currentUser.avatar) ? 'Change Photo' : 'Upload Photo'}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5 pb-1">
                    <div className="flex items-center justify-center sm:justify-start gap-2">
                      <h1 className="font-unica text-3xl sm:text-5xl text-white uppercase tracking-wider">
                        {currentUser?.name || 'Student Name'}
                      </h1>
                    </div>
                    <p className="text-white/60 text-xs sm:text-sm font-medium">
                      {currentUser?.email}
                    </p>

                    {/* Badges Row - Department & Year of Study */}
                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                      {currentUser?.department && currentUser.department !== 'Engineering' ? (
                        <span className="px-3.5 py-1 rounded-full bg-[#70D100]/15 text-[#70D100] border border-[#70D100]/30 text-xs font-semibold uppercase tracking-wider">
                          {currentUser.department === 'Computer Science & Eng (CSE)' || currentUser.department === 'Computer Science' || currentUser.department === 'CSE'
                            ? 'CTech Department'
                            : currentUser.department === 'Management / MBA' || currentUser.department === 'Management'
                              ? 'MBA'
                              : currentUser.department === 'Aerospace / Automotive'
                                ? 'Aerospace'
                                : currentUser.department}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={handleOpenEditModal}
                          className="px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs font-semibold uppercase tracking-wider hover:bg-amber-500/25 transition-colors cursor-pointer flex items-center gap-1.5"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                          Department: —
                        </button>
                      )}

                      {currentUser?.year && currentUser.year !== 'Student' ? (
                        <span className="px-3.5 py-1 rounded-full bg-white/10 text-white/90 border border-white/15 text-xs font-semibold uppercase tracking-wider">
                          {currentUser.year === 'Postgraduate / M.Tech / MBA' || currentUser.year === 'Post Graduate'
                            ? 'Postgraduate'
                            : currentUser.year === 'PhD / Scholar'
                              ? 'PhD'
                              : currentUser.year}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={handleOpenEditModal}
                          className="px-3 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 text-xs font-semibold uppercase tracking-wider hover:bg-amber-500/25 transition-colors cursor-pointer flex items-center gap-1.5"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                          Year: —
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right Side: Quick Action CTA Buttons */}
                <div className="flex flex-wrap items-center justify-center sm:justify-end gap-2.5 w-full sm:w-auto">
                  <button
                    type="button"
                    disabled={isTogglingPushAlerts}
                    onClick={handleTogglePushAlerts}
                    className={`w-full sm:w-auto px-4 py-3 font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 border disabled:opacity-50 ${
                      pushAlertsEnabled
                        ? 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/45 hover:bg-[#70D100]/25'
                        : 'bg-white/10 text-white border-white/20 hover:bg-white/20'
                    }`}
                    title={pushAlertsEnabled ? 'Instant lock-screen chat alerts are active' : 'Turn on lock-screen alerts when buyers message you'}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                    </svg>
                    <span>{pushAlertsEnabled ? 'Alerts On ✓' : 'Buyer Alerts'}</span>
                  </button>

                  <button
                    onClick={handleOpenEditModal}
                    className="w-full sm:w-auto px-5 py-3 bg-white/10 text-white border border-white/20 hover:bg-white/20 font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                      <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                    </svg>
                    <span>Edit Profile</span>
                  </button>

                  <button
                    onClick={() => handleNav('/publish')}
                    className="w-full sm:w-auto px-6 py-3 bg-[#70D100] text-black font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] flex items-center justify-center gap-2 hover:scale-105"
                  >
                    <span>+ Sell an Item</span>
                  </button>

                  <button
                    type="button"
                    disabled={isLoggingOut}
                    onClick={async () => {
                      if (isLoggingOutRef.current || isLoggingOut) return;
                      isLoggingOutRef.current = true;
                      setIsLoggingOut(true);
                      try {
                        try {
                          sessionStorage.removeItem('srmart_myspace_active_tab');
                          sessionStorage.removeItem('srmart_myspace_scroll_pos');
                          sessionStorage.removeItem('srmart_returning_from_product');
                        } catch (e) { }
                        await logoutUser();
                        handleNav('/login', null, { replace: true });
                      } finally {
                        isLoggingOutRef.current = false;
                        setIsLoggingOut(false);
                      }
                    }}
                    className="w-full sm:w-auto px-5 py-3 bg-white/10 text-white border border-white/20 hover:bg-red-500/20 hover:border-red-500/40 hover:text-red-400 font-bold text-xs sm:text-sm rounded-full uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
                    title="Sign Out"
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    <span>Logout</span>
                  </button>
                </div>

              </div>

              {/* Quick Stat Counter Bar */}
              <div className="grid grid-cols-3 gap-2 sm:gap-4 pt-5 sm:pt-6 border-t border-white/10">
                <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                  <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                    <span className="sm:hidden">Saved</span>
                    <span className="hidden sm:inline">Saved Items</span>
                  </div>
                  <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{savedCount}</div>
                </div>

                <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                  <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                    Active Items
                  </div>
                  <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{activeItemsCount}</div>
                </div>

                <div className="bg-[#171914] border border-white/10 rounded-2xl p-2.5 sm:p-4 text-center sm:text-left hover:border-[#70D100]/50 transition-colors">
                  <div className="text-white/50 text-[10px] sm:text-[11px] uppercase tracking-wider font-semibold mb-1 leading-tight">
                    Items Sold
                  </div>
                  <div className="font-unica text-2xl sm:text-3xl text-[#70D100]">{soldItemsCount}</div>
                </div>
              </div>

            </div>
          </div>

          {/* ========================================================================= */}
          {/* TAB SWITCHER (SAVED ITEMS & MY LISTED ITEMS ONLY)                         */}
          {/* ========================================================================= */}
          <div className="bg-black rounded-2xl p-2 border border-white/15 shadow-xl flex items-center justify-between gap-2">
            <button
              onClick={() => {
                setActiveTab('saved');
                syncSavedItems(true, true);
              }}
              className={`flex-1 py-3.5 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 ${activeTab === 'saved'
                ? 'bg-[#70D100] text-black shadow-[0_0_15px_rgba(112,209,0,0.4)]'
                : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
            >
              <span>Saved Items</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono ${activeTab === 'saved' ? 'bg-black text-[#70D100]' : 'bg-white/15 text-white'
                }`}>
                {savedCount}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('my-items')}
              className={`flex-1 py-3.5 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider transition-all cursor-pointer flex items-center justify-center gap-2 ${activeTab === 'my-items'
                ? 'bg-[#70D100] text-black shadow-[0_0_15px_rgba(112,209,0,0.4)]'
                : 'text-white/70 hover:text-white hover:bg-white/10'
                }`}
            >
              <span>My Listed Items</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono ${activeTab === 'my-items' ? 'bg-black text-[#70D100]' : 'bg-white/15 text-white'
                }`}>
                {myListedItems.length}
              </span>
            </button>
          </div>

          {/* ========================================================================= */}
          {/* TAB 1: SAVED ITEMS GRID                                                  */}
          {/* ========================================================================= */}
          {activeTab === 'saved' && (
            <div className="space-y-4 animate-fadeIn">
              {savedSyncError && (
                <div className="px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-300/70 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                  <span>{savedSyncError}</span>
                  <button
                    type="button"
                    onClick={() => syncSavedItems(true, true)}
                    className="px-3 py-1 rounded-full bg-black text-white text-[11px] font-semibold uppercase tracking-wider cursor-pointer hover:bg-[#3F7700]"
                  >
                    Retry
                  </button>
                </div>
              )}
              {savedProducts.length > 0 ? (
                <div>
                  <div className="mb-4 px-1">
                    <h2 className="font-unica text-2xl text-black uppercase tracking-wider whitespace-nowrap">
                      Saved Items ({savedCount})
                    </h2>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6">
                    {savedProducts.map((product, index) => (
                      <ProductCard
                        key={product.id || product.slug || index}
                        product={product}
                        isSaved={(savedProductIds || []).some((id) => {
                          const s = String(id).toLowerCase();
                          return s === String(product.id).toLowerCase() || (product.slug && s === String(product.slug).toLowerCase());
                        })}
                        isOwner={Boolean(currentUser?.id && String(product.seller_id || product.seller?.id) === String(currentUser.id))}
                        ownerProfile={Boolean(currentUser?.id && String(product.seller_id || product.seller?.id) === String(currentUser.id)) ? currentUser : null}
                        onToggleSave={toggleSaveProduct}
                        onOpenProfile={openUserProfileModal}
                        priority={index < 6}
                        onNavigate={handleNav}
                      />
                    ))}
                  </div>
                </div>
              ) : isSyncingSaved ? (
                <div className="text-center py-20 bg-black rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4 animate-fadeIn">
                  <div className="w-10 h-10 border-3 border-[#70D100] border-t-transparent rounded-full animate-spin mx-auto" />
                  <h3 className="font-unica text-2xl text-white uppercase tracking-wider">Loading Saved Items...</h3>
                </div>
              ) : (
                <div className="text-center py-20 bg-black rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center mx-auto mb-2 text-3xl font-bold border border-[#70D100]/30 shadow-[0_0_15px_rgba(112,209,0,0.2)]">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                    </svg>
                  </div>
                  <h3 className="font-unica text-3xl text-white uppercase tracking-wider">NOTHING SAVED YET</h3>
                  <p className="text-white/60 text-sm max-w-md mx-auto font-medium">
                    Find something worth coming back for.
                  </p>
                  <div className="pt-4">
                    <button
                      onClick={() => handleNav('/browse')}
                      className="px-8 py-3.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-105"
                    >
                      Explore Campus Marketplace
                    </button>
                  </div>
                </div>
              )}

              {/* Saved Searches & Price-Drop Alerts */}
              {(priceAlerts.length > 0 || savedSearches.length > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-4">
                  {priceAlerts.length > 0 && (
                    <div className="bg-[#0f110d] rounded-2xl border border-white/15 p-5 text-white space-y-3 shadow-lg">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-unica text-lg uppercase tracking-wider text-white flex items-center gap-2">
                          <span className="text-[#70D100]">📉</span>
                          <span>Price-Drop Alerts ({priceAlerts.length})</span>
                        </h3>
                      </div>
                      <div className="space-y-2.5">
                        {priceAlerts.map((alert) => {
                          const targetListing = products.find((p) => p && String(p.id) === String(alert.listing_id));
                          return (
                            <div key={alert.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/5 border border-white/10">
                              <button
                                type="button"
                                onClick={() => handleNav(`/product/${targetListing?.slug || alert.listing_id}`)}
                                className="min-w-0 flex-1 text-left cursor-pointer group"
                              >
                                <div className="text-xs sm:text-sm font-medium text-white truncate group-hover:text-[#70D100] transition-colors">
                                  {targetListing?.title || 'Tracked Listing'}
                                </div>
                                <div className="text-[11px] text-white/60 mt-0.5 flex items-center gap-2 flex-wrap">
                                  <span className="text-[#70D100] font-semibold">Alert at ≤ ₹{Number(alert.target_price).toLocaleString('en-IN')}</span>
                                  {targetListing?.price !== undefined && (
                                    <span>• Now ₹{Number(targetListing.price).toLocaleString('en-IN')}</span>
                                  )}
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await featureService.removePriceAlert(currentUser.id, alert.listing_id);
                                  if (res.success) {
                                    setPriceAlerts((prev) => prev.filter((a) => a.id !== alert.id));
                                  }
                                }}
                                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-red-500/20 text-white/70 hover:text-red-300 text-[11px] font-medium cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {savedSearches.length > 0 && (
                    <div className="bg-[#0f110d] rounded-2xl border border-white/15 p-5 text-white space-y-3 shadow-lg">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-unica text-lg uppercase tracking-wider text-white flex items-center gap-2">
                          <span className="text-[#70D100]">🔔</span>
                          <span>Saved Searches ({savedSearches.length})</span>
                        </h3>
                      </div>
                      <div className="space-y-2.5">
                        {savedSearches.map((s) => {
                          const params = new URLSearchParams();
                          if (s.category && s.category !== 'All') params.set('category', s.category);
                          if (s.query) params.set('q', s.query);
                          const browseUrl = `/browse${params.toString() ? `?${params.toString()}` : ''}`;
                          return (
                            <div key={s.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/5 border border-white/10">
                              <div className="min-w-0 flex-1">
                                <div className="text-xs sm:text-sm font-medium text-white truncate">
                                  {s.query ? `"${s.query}"` : 'All listings'}
                                  {s.category && s.category !== 'All' ? ` in ${s.category}` : ''}
                                </div>
                                {s.max_price ? (
                                  <div className="text-[11px] text-[#70D100] mt-0.5">
                                    Max budget ₹{Number(s.max_price).toLocaleString('en-IN')}
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-white/50 mt-0.5">Instant push when matched</div>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleNav(browseUrl)}
                                  className="px-3 py-1 rounded-lg bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/35 text-[11px] font-bold uppercase tracking-wider cursor-pointer"
                                >
                                  View
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const res = await featureService.deleteSavedSearch(currentUser.id, s.id);
                                    if (res.success) {
                                      setSavedSearches((prev) => prev.filter((x) => x.id !== s.id));
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-red-500/20 text-white/70 hover:text-red-300 text-[11px] font-medium cursor-pointer"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB 2: MY ITEMS                                                          */}
          {/* ========================================================================= */}
          {activeTab === 'my-items' && (
            <div className="space-y-4 animate-fadeIn">
              {myItemsSyncError && (
                <div className="px-4 py-2.5 rounded-2xl bg-amber-50 border border-amber-300/70 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
                  <span>{myItemsSyncError}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMyItemsSyncError('');
                      fetchMyListings?.(currentUser?.id, true).catch((err) => {
                        setMyItemsSyncError(normalizeError(err, 'listing').message);
                      });
                    }}
                    className="px-3 py-1 rounded-full bg-black text-white text-[11px] font-semibold uppercase tracking-wider cursor-pointer hover:bg-[#3F7700]"
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className="flex items-center justify-between mb-4 px-1">
                <div>
                  <h2 className="font-unica text-2xl text-black uppercase tracking-wider">
                    My Items ({myListedItems.length})
                  </h2>
                </div>
                <button
                  onClick={() => handleNav('/publish')}
                  className="text-xs font-bold text-[#3F7700] hover:underline uppercase tracking-wider"
                >
                  + Add New Listing
                </button>
              </div>

              {sortedMyListings.length > 0 ? (
                sortedMyListings.map((item, itemIndex) => {
                  const isItemSold = checkIsSold(item);
                  const isItemPastGrace = isPastGracePeriod(item);
                  const isFirstSoldItem = isItemSold && (
                    (itemIndex === 0 && activeItemsCount === 0) ||
                    (itemIndex > 0 && !checkIsSold(sortedMyListings[itemIndex - 1]))
                  );

                  return (
                    <React.Fragment key={item.id}>
                      {isFirstSoldItem && (
                        <div className="pt-4 pb-1 flex items-center gap-3">
                          <div className="h-px bg-black/10 flex-1" />
                          <span className="text-xs uppercase tracking-wider font-bold text-black/50 flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
                            Sold Items ({soldItemsCount})
                          </span>
                          <div className="h-px bg-black/10 flex-1" />
                        </div>
                      )}
                      <div
                        onClick={() => handleNav(`/product/${item.slug || item.id}`)}
                        onMouseMove={handleMouseMove}
                        className={`group relative overflow-hidden bg-black border ${isItemSold
                          ? 'border-white/10 opacity-90 hover:opacity-100 hover:border-amber-500/50'
                          : 'border-white/15 hover:border-[#70D100]/60'
                          } rounded-2xl p-5 text-white flex flex-col sm:flex-row items-center justify-between gap-5 transition-all shadow-xl cursor-pointer`}
                      >
                        <div
                          className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none"
                          style={{
                            background: isItemSold
                              ? 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(245, 158, 11, 0.14) 0%, transparent 65%)'
                              : 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.16) 0%, transparent 65%)'
                          }}
                        />

                        <div className="flex items-center gap-5 relative z-10 w-full sm:w-auto">
                          <div
                            className="relative flex-shrink-0 cursor-pointer group/img"
                            title={`View ${item.title}`}
                          >
                            <img
                              src={
                                isItemPastGrace
                                  ? '/images/placeholder.svg'
                                  : (() => {
                                    const raw =
                                      item.specifications?.coverViewImages?.[0] ||
                                      item.specifications?.coverViewImages?.['0'] ||
                                      item.cover_image_url ||
                                      item.coverImage ||
                                      item.specifications?.coverImage ||
                                      item.image ||
                                      item.images?.[0];
                                    const resolved = typeof raw === 'string' ? raw : (raw?.image_url || '/images/placeholder.svg');
                                    return getOptimizedImageUrl(resolved);
                                  })()
                              }
                              alt={item.title}
                              onError={(e) => {
                                const fallbackRaw = item.cover_image_url || item.coverImage || item.specifications?.coverImage || (item.images && item.images[0]);
                                const fallbackUrl = fallbackRaw ? getOptimizedImageUrl(typeof fallbackRaw === 'string' ? fallbackRaw : fallbackRaw.image_url) : null;
                                if (fallbackUrl && e.currentTarget.src !== fallbackUrl && !e.currentTarget.dataset.fellBack) {
                                  e.currentTarget.dataset.fellBack = 'true';
                                  e.currentTarget.src = fallbackUrl;
                                } else {
                                  e.currentTarget.onerror = null;
                                  e.currentTarget.src = '/images/placeholder.svg';
                                }
                              }}
                              className="w-24 h-24 rounded-2xl object-cover border border-white/10 shadow-md group-hover/img:scale-105 transition-transform duration-300"
                            />
                            <span className={`absolute top-2 left-2 px-2 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wider shadow-md ${isItemSold
                              ? 'bg-amber-500 text-black'
                              : 'bg-[#70D100] text-black'
                              }`}>
                              {isItemSold ? 'Sold' : 'Active'}
                            </span>
                          </div>

                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              {isItemSold ? (
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[11px] text-amber-400 font-mono">
                                    {(() => {
                                      const soldMs = item.sold_at ? new Date(item.sold_at).getTime() : NaN;
                                      return Number.isFinite(soldMs)
                                        ? `Sold ${new Date(soldMs).toLocaleDateString('en-IN', {
                                          day: 'numeric',
                                          month: 'short'
                                        })}`
                                        : 'Sold';
                                    })()}
                                  </span>
                                  {!isItemPastGrace && (
                                    <span className="text-[10px] text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded-full border border-amber-500/30 font-mono">
                                      {(() => {
                                        const autoMs = item.auto_delete_at ? new Date(item.auto_delete_at).getTime() : NaN;
                                        const soldMs = item.sold_at ? new Date(item.sold_at).getTime() : NaN;
                                        const targetTime = Number.isFinite(autoMs)
                                          ? autoMs
                                          : (Number.isFinite(soldMs) ? soldMs + 7 * 24 * 60 * 60 * 1000 : null);
                                        if (!targetTime) return 'Auto-deletes in 7d';
                                        const diffHours = Math.max(0, Math.floor((targetTime - Date.now()) / (1000 * 60 * 60)));
                                        if (diffHours > 24) {
                                          const days = Math.ceil(diffHours / 24);
                                          return `Auto-deletes in ${days}d`;
                                        }
                                        return diffHours > 0 ? `Auto-deletes in ${diffHours}h` : 'Auto-deletes soon';
                                      })()}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[11px] text-[#70D100] font-mono">
                                    {shouldShowUpdated(item)
                                      ? `Updated ${item.lastUpdated}`
                                      : `Listed ${item.listedDate || 'Recently'}`}
                                  </span>
                                  {Boolean(item.specifications?.reserved) && (
                                    <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border bg-amber-400/20 text-amber-300 border-amber-400/50">
                                      Reserved
                                    </span>
                                  )}
                                  {(() => {
                                    const activeBoost = getActiveBoostInfo(item, liveClock);
                                    if (!activeBoost.isActive) return null;
                                    return (
                                      <span
                                        className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                                          activeBoost.tier === 'urgent'
                                            ? 'bg-amber-400/15 text-amber-300 border-amber-400/40'
                                            : 'bg-[#70D100]/15 text-[#70D100] border-[#70D100]/40'
                                        }`}
                                      >
                                        ⚡ {activeBoost.plan.name}
                                      </span>
                                    );
                                  })()}
                                </div>
                              )}
                            </div>

                            <h3
                              className={`font-medium text-base sm:text-lg text-white truncate max-w-full cursor-pointer ${isItemSold ? 'group-hover:text-amber-400' : 'group-hover:text-[#70D100]'
                                } transition-colors`}
                              title={item.title}
                            >
                              {item.title}
                            </h3>

                            <div className="flex items-center gap-3">
                              <span className="font-unica text-2xl text-[#70D100]">₹{(Number.isFinite(Number(item.price)) ? Number(item.price) : 0).toLocaleString('en-IN')}{item.category === 'Flat Deals' && <span className="text-xs text-white/60 font-sans tracking-normal font-normal"> / mo</span>}</span>
                              <span className="text-xs text-white/50 bg-white/5 px-2.5 py-1 rounded-full border border-white/10">
                                {item.pickupLocation || item.pickup_location || (item.category === 'Flat Deals' ? 'Flat Location' : 'Campus')}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-2 sm:gap-2.5 relative z-10 w-full sm:w-auto justify-end pt-3 sm:pt-0 border-t sm:border-t-0 border-white/10 flex-wrap"
                        >
                          {!(isItemSold && isItemPastGrace) && (
                            <>
                              {!isItemSold && (() => {
                                const activeBoost = getActiveBoostInfo(item, liveClock);
                                return (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setBoostModalItem(item);
                                    }}
                                    className={`px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1 border ${
                                      activeBoost.isActive
                                        ? 'bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border-[#70D100]/40'
                                        : 'bg-amber-400/15 hover:bg-amber-400/25 text-amber-300 border-amber-400/40'
                                    }`}
                                    title="Boost listing visibility"
                                  >
                                    <span>⚡</span>
                                    <span>{activeBoost.isActive ? 'Boosted' : 'Boost'}</span>
                                  </button>
                                );
                              })()}

                              {!isItemSold && (
                                <button
                                  type="button"
                                  disabled={reservingItemId === item.id}
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    setReservingItemId(item.id);
                                    try {
                                      await toggleReservedStatus(item, !Boolean(item.specifications?.reserved));
                                    } finally {
                                      setReservingItemId(null);
                                    }
                                  }}
                                  className={`px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer border ${
                                    item.specifications?.reserved
                                      ? 'bg-amber-400 text-black border-amber-300'
                                      : 'bg-amber-400/10 hover:bg-amber-400/20 text-amber-300 border-amber-400/35'
                                  } disabled:opacity-50`}
                                >
                                  {item.specifications?.reserved ? 'Reserved ✓' : 'Reserve'}
                                </button>
                              )}

                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSoldModalItem(item);
                                }}
                                className={`px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer ${isItemSold
                                  ? 'bg-white/10 text-white hover:bg-white/20 border border-white/20'
                                  : 'bg-red-500/20 text-red-300 hover:bg-red-500/30 border border-red-500/40'
                                  }`}
                              >
                                {isItemSold ? 'Re-List' : 'Mark as Sold'}
                              </button>

                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleNav(`/publish?edit=${item.id || item.slug}`);
                                }}
                                className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-[#70D100]/15 hover:bg-[#70D100]/25 text-[#70D100] border border-[#70D100]/40 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer"
                              >
                                Edit
                              </button>
                            </>
                          )}

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteModalItem(item);
                            }}
                            className="px-3.5 sm:px-4 py-2 sm:py-2.5 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 rounded-full text-xs font-bold uppercase tracking-wider transition-all cursor-pointer flex items-center gap-1.5"
                            title="Delete listing permanently"
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                            <span>Delete</span>
                          </button>

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleNav(`/product/${item.slug || item.id}`);
                            }}
                            className="hidden sm:inline-flex items-center px-4 sm:px-5 py-2 sm:py-2.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                          >
                            View →
                          </button>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })
              ) : (
                <div className="text-center py-20 bg-black rounded-3xl border border-white/15 p-8 text-white shadow-2xl space-y-4">
                  <div className="w-16 h-16 rounded-2xl bg-[#70D100]/10 text-[#70D100] flex items-center justify-center mx-auto mb-2 text-3xl font-bold border border-[#70D100]/30 shadow-[0_0_15px_rgba(112,209,0,0.2)]">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="12" y1="8" x2="12" y2="16" />
                      <line x1="8" y1="12" x2="16" y2="12" />
                    </svg>
                  </div>
                  <h3 className="font-unica text-3xl text-white uppercase tracking-wider">NO ITEMS YET</h3>
                  <p className="text-white/60 text-sm max-w-md mx-auto font-medium">
                    Got something students might need?
                  </p>
                  <div className="pt-4">
                    <button
                      onClick={() => handleNav('/publish')}
                      className="px-8 py-3.5 bg-[#70D100] text-black font-bold text-xs rounded-full uppercase tracking-wider hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-[0_0_20px_rgba(112,209,0,0.3)] hover:scale-105"
                    >
                      + Sell An Item
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

      </div>

      {/* EDIT PROFILE MODAL */}
      {isEditModalOpen && (
        <div
          ref={activeModalRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-profile-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-md animate-fadeIn overflow-y-auto"
          onClick={() => setIsEditModalOpen(false)}
        >
          <div
            className="relative w-full max-w-md bg-[#0F1115] rounded-[24px] border border-white/15 p-5 sm:p-6 text-white shadow-[0_25px_80px_rgba(0,0,0,0.85)] my-auto max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-white/10 flex-shrink-0">
              <div className="flex items-center gap-2">
                <span className="text-lg">✏️</span>
                <h3 id="edit-profile-modal-title" className="font-unica text-xl sm:text-2xl uppercase tracking-wider text-white">
                  Edit Profile
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white flex items-center justify-center transition-colors cursor-pointer text-sm font-bold"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Profile Completion Guidance Banner */}
            {(!currentUser?.department || currentUser?.department === 'Engineering' || !currentUser?.year || currentUser?.year === 'Student') && (
              <div className="mb-3 p-3 bg-[#70D100]/10 border border-[#70D100]/30 rounded-xl text-left flex items-start gap-2.5 animate-fadeIn flex-shrink-0">
                <span className="text-[#70D100] text-sm leading-none mt-0.5">ℹ️</span>
                <div>
                  <p className="text-xs font-semibold text-white">Complete Your Campus Profile</p>
                  <p className="text-[11px] text-white/70 mt-0.5 leading-relaxed">
                    Please select your SRM Department and Year of Study below so other students know who they are trading with.
                  </p>
                </div>
              </div>
            )}

            {/* Error & Success Messages */}
            {editError && (
              <div className="mb-3 p-2.5 bg-red-500/15 border border-red-500/40 text-red-200 rounded-xl text-xs font-medium animate-fadeIn flex items-center gap-2 flex-shrink-0">
                <svg className="w-4 h-4 shrink-0 text-red-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <span>{editError}</span>
              </div>
            )}
            {editSuccess && (
              <div className="mb-3 p-2.5 bg-[#70D100]/20 border border-[#70D100]/60 text-[#70D100] rounded-xl text-xs font-semibold text-center animate-fadeIn flex-shrink-0">
                ✓ {editSuccess}
              </div>
            )}

            <form onSubmit={handleSaveProfile} className="space-y-3.5 flex-1 min-h-0 flex flex-col justify-between">
              <div className="space-y-3">
                {/* Full Name Input */}
                <div className="space-y-1">
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Enter your full name"
                    maxLength={100}
                    className="w-full bg-[#171914] border border-white/15 rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white placeholder-white/40 focus:outline-none focus:border-[#70D100] transition-colors"
                  />
                </div>

                {/* Department Select (Custom perfectly sized dropdown) */}
                <div className="space-y-1 relative" ref={deptRef}>
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Academic Department
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setDeptDropdownOpen(prev => !prev);
                      setYearDropdownOpen(false);
                    }}
                    className={`w-full bg-[#171914] border ${deptDropdownOpen ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
                      } rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white flex items-center justify-between transition-all cursor-pointer text-left shadow-inner`}
                  >
                    <span className="truncate">{editDepartment || 'Select Department'}</span>
                    <svg
                      width="12"
                      height="8"
                      viewBox="0 0 12 8"
                      fill="none"
                      className={`text-[#70D100] transition-transform duration-200 flex-shrink-0 ml-2 ${deptDropdownOpen ? 'rotate-180' : ''
                        }`}
                    >
                      <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {/* Perfectly sized popup list */}
                  {deptDropdownOpen && (
                    <div
                      style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(112, 209, 0, 0.4) transparent' }}
                      className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-[#161813] border border-white/20 rounded-xl shadow-[0_15px_40px_rgba(0,0,0,0.85)] max-h-48 overflow-y-auto p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn"
                    >
                      {DEPARTMENTS.map((dept) => {
                        const isSelected = editDepartment === dept;
                        return (
                          <button
                            key={dept}
                            type="button"
                            onClick={async () => {
                              setEditDepartment(dept);
                              setDeptDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 rounded-lg text-xs sm:text-sm transition-all flex items-center justify-between cursor-pointer ${isSelected
                              ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                              : 'text-white/80 hover:bg-white/10 hover:text-white'
                              }`}
                          >
                            <span className="truncate">{dept}</span>
                            {isSelected && <span className="text-[#70D100] font-bold ml-2">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Year of Study Select (Dropup opening upwards to prevent clipping at bottom) */}
                <div className="space-y-1 relative" ref={yearRef}>
                  <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-white/70">
                    Year of Study
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setYearDropdownOpen(prev => !prev);
                      setDeptDropdownOpen(false);
                    }}
                    className={`w-full bg-[#171914] border ${yearDropdownOpen ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
                      } rounded-xl px-3.5 py-2.5 sm:py-3 text-sm text-white flex items-center justify-between transition-all cursor-pointer text-left shadow-inner`}
                  >
                    <span className="truncate">{editYear || 'Select Year'}</span>
                    <svg
                      width="12"
                      height="8"
                      viewBox="0 0 12 8"
                      fill="none"
                      className={`text-[#70D100] transition-transform duration-200 flex-shrink-0 ml-2 ${yearDropdownOpen ? 'rotate-180' : ''
                        }`}
                    >
                      <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>

                  {/* Dropup popup list opening upwards above button */}
                  {yearDropdownOpen && (
                    <div
                      style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(112, 209, 0, 0.4) transparent' }}
                      className="absolute left-0 right-0 bottom-full mb-1.5 z-50 bg-[#161813] border border-white/20 rounded-xl shadow-[0_-15px_40px_rgba(0,0,0,0.85)] max-h-52 overflow-y-auto p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn"
                    >
                      {YEARS_OF_STUDY.map((year) => {
                        const isSelected = editYear === year;
                        return (
                          <button
                            key={year}
                            type="button"
                            onClick={async () => {
                              setEditYear(year);
                              setYearDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 rounded-lg text-xs sm:text-sm transition-all flex items-center justify-between cursor-pointer ${isSelected
                              ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                              : 'text-white/80 hover:bg-white/10 hover:text-white'
                              }`}
                          >
                            <span className="truncate">{year}</span>
                            {isSelected && <span className="text-[#70D100] font-bold ml-2">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex gap-2.5 pt-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="flex-1 py-2.5 sm:py-3 bg-white/10 hover:bg-white/20 rounded-xl text-xs font-bold uppercase tracking-wider text-white transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className="flex-1 py-2.5 sm:py-3 bg-[#70D100] hover:bg-[#70D100]/90 text-black font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer shadow-lg hover:scale-[1.01] active:scale-95 disabled:opacity-50"
                >
                  {isSavingProfile ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Profile Photo Options Modal (Change / Remove Photo) */}
      {isPhotoModalOpen && (
        <div
          ref={activeModalRef}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-fadeIn"
          onClick={() => setIsPhotoModalOpen(false)}
        >
          <div
            className="relative w-full max-w-sm bg-[#171914] rounded-3xl border border-white/15 p-6 text-white shadow-2xl text-center space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-24 h-24 rounded-full border-2 border-[#70D100] mx-auto overflow-hidden shadow-[0_0_20px_rgba(112,209,0,0.3)] select-none">
              <img
                src={getOptimizedImageUrl(currentUser?.avatar)}
                alt="Profile"
                onError={(e) => { e.currentTarget.onerror = null; e.currentTarget.src = '/images/placeholder.svg'; }}
                className="w-full h-full object-cover"
              />
            </div>
            <div>
              <h3 className="font-unica text-2xl font-bold uppercase tracking-wider text-white">Profile Photo</h3>
              <p className="text-xs text-white/60 mt-1">Choose an action for your profile picture.</p>
            </div>
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setIsPhotoModalOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full py-3 bg-[#70D100] text-black font-bold text-xs uppercase tracking-wider rounded-xl hover:bg-[#7ce600] transition-all cursor-pointer flex items-center justify-center gap-2 shadow-md"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                Upload New Photo
              </button>
              <button
                type="button"
                onClick={handleRemovePhoto}
                disabled={isRemovingPhoto}
                className="w-full py-3 bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                </svg>
                {isRemovingPhoto ? 'Removing Photo...' : 'Remove Photo'}
              </button>
              <button
                type="button"
                onClick={() => setIsPhotoModalOpen(false)}
                className="w-full py-2.5 text-xs text-white/50 hover:text-white transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Standardized Mark Sold / Re-List Confirmation Modal */}
      {soldModalItem && (() => {
        const pastGrace = isPastGracePeriod(soldModalItem);
        const isCurrentlySold = checkIsSold(soldModalItem);

        return (
          <div
            ref={activeModalRef}
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn cursor-pointer"
            onClick={() => setSoldModalItem(null)}
          >
            <div
              className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4 cursor-default"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h3 className="font-unica text-xl text-white uppercase tracking-wider">
                  {isCurrentlySold
                    ? pastGrace
                      ? 'Item Sold'
                      : 'Re-List Listing'
                    : 'Mark As Sold'}
                </h3>
                <button
                  onClick={() => setSoldModalItem(null)}
                  className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                  aria-label="Close"
                >
                  ✕
                </button>
              </div>

              {/* Content Body */}
              <div className="space-y-4 text-xs">
                <p className="text-white/80 leading-relaxed">
                  {isCurrentlySold
                    ? pastGrace
                      ? `"${soldModalItem.title}" is sold. If you want to sell this item again, please upload it as a new listing.`
                      : `Are you sure you want to re-list "${soldModalItem.title}"? It will become AVAILABLE on the campus marketplace.`
                    : `Are you sure you want to mark "${soldModalItem.title}" as SOLD?`}
                </p>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10 flex-wrap">
                  <button
                    type="button"
                    disabled={isTogglingSold}
                    onClick={() => setSoldModalItem(null)}
                    className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>

                  {isCurrentlySold && pastGrace ? (
                    <button
                      type="button"
                      onClick={async () => {
                        setSoldModalItem(null);
                        handleNav('/publish');
                      }}
                      className="px-4 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full bg-[#70D100] text-black hover:bg-[#70D100]/90 transition-all cursor-pointer shadow-md"
                    >
                      Sell as New Item
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isTogglingSold}
                      onClick={async () => {
                        if (isTogglingSoldRef.current || isTogglingSold) return;
                        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                          showToastNotice({
                            type: 'error',
                            title: 'Offline',
                            text: "You're offline. Connect to Wi-Fi or mobile data and try again.",
                          }, 5000);
                          return;
                        }
                        if (isCurrentlySold && isPastGracePeriod(soldModalItem)) {
                          setSoldModalItem(null);
                          showToastNotice({
                            type: 'error',
                            title: 'Cannot Relist Item',
                            text: 'This item is sold. Please upload a new listing to sell it again.',
                          }, 5000);
                          return;
                        }
                        const wasSold = isCurrentlySold;
                        const targetNewStatus = wasSold ? 'available' : 'sold';
                        const targetItem = soldModalItem;
                        isTogglingSoldRef.current = true;
                        setIsTogglingSold(true);
                        try {
                          await toggleSoldStatus(targetItem, targetNewStatus);
                          setSoldModalItem(null);
                          if (!wasSold) {
                            showToastNotice({
                              type: 'success',
                              title: 'Item Marked as Sold',
                              text: 'Listing marked as sold.',
                            }, 6000);
                          } else {
                            showToastNotice({
                              type: 'success',
                              title: 'Item Relisted',
                              text: 'Listing re-marked as Available!',
                            }, 4000);
                          }
                        } catch (err) {
                          setSoldModalItem(null);
                          const norm = normalizeError(err, 'listing');
                          showToastNotice({
                            type: 'error',
                            title: norm.title || 'Status Update Failed',
                            text: norm.message || 'Could not update listing status.',
                          }, 5000);
                        } finally {
                          isTogglingSoldRef.current = false;
                          setIsTogglingSold(false);
                        }
                      }}
                      className={`px-5 py-2 font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 ${isCurrentlySold
                        ? 'bg-[#70D100] text-black hover:bg-[#70D100]/90'
                        : 'bg-red-500 text-white hover:bg-red-600'
                        }`}
                    >
                      {isTogglingSold ? 'Updating...' : (isCurrentlySold ? 'Re-List Item' : 'Mark Sold')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Standardized Delete Confirmation Modal */}
      {deleteModalItem && (
        <div
          ref={activeModalRef}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn cursor-pointer"
          onClick={() => setDeleteModalItem(null)}
        >
          <div
            className="bg-[#0f110d] text-white border border-white/15 rounded-[22px] p-5 sm:p-6 max-w-sm w-full shadow-2xl space-y-4 cursor-default"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="font-unica text-xl text-red-400 uppercase tracking-wider">
                Delete Listing
              </h3>
              <button
                onClick={() => setDeleteModalItem(null)}
                className="text-white/50 hover:text-white p-1 rounded-full hover:bg-white/10 transition-colors cursor-pointer text-sm"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Content Body */}
            <div className="space-y-4 text-xs">
              <p className="text-white/80 leading-relaxed">
                Are you sure you want to permanently delete <strong className="text-white">"{deleteModalItem.title}"</strong>? This item will be removed permanently from SRMART.
              </p>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setDeleteModalItem(null)}
                  className="px-4 py-2 rounded-full text-white/60 hover:text-white bg-white/5 hover:bg-white/10 font-bold uppercase text-[11px] tracking-wider transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={async () => {
                    if (!deleteModalItem || isDeleting || isDeletingRef.current) return;
                    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                      showToastNotice({
                        type: 'error',
                        title: 'Offline',
                        text: "You're offline. Connect to Wi-Fi or mobile data and try again.",
                      }, 5000);
                      return;
                    }
                    const itemSellerId = deleteModalItem.seller_id || deleteModalItem.seller?.id;
                    if (currentUser?.id && itemSellerId && String(itemSellerId) !== String(currentUser.id)) {
                      showToastNotice({
                        type: 'error',
                        title: 'Unauthorized',
                        text: 'You can only delete your own listings.',
                      }, 5000);
                      setDeleteModalItem(null);
                      return;
                    }
                    const itemTitle = deleteModalItem.title || 'Item';
                    const itemId = deleteModalItem.id || deleteModalItem.slug;
                    isDeletingRef.current = true;
                    setIsDeleting(true);
                    try {
                      await deleteListing(itemId);
                      setDeleteModalItem(null);
                      isDeletingRef.current = false;
                      setIsDeleting(false);
                      showToastNotice({
                        type: 'success',
                        title: 'Listing Deleted',
                        text: `"${itemTitle}" was successfully removed from your listings.`,
                        tab: 'my-items',
                      }, 5000);
                    } catch (err) {
                      console.error('Error deleting listing:', err);
                      isDeletingRef.current = false;
                      setIsDeleting(false);
                      setDeleteModalItem(null);
                      const norm = normalizeError(err, 'listing');
                      showToastNotice({
                        type: 'error',
                        title: norm.title || 'Delete Failed',
                        text: norm.message || `Could not delete "${itemTitle}". Please try again.`,
                      }, 5000);
                    }
                  }}
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold uppercase text-[11px] tracking-wider rounded-full transition-all cursor-pointer shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isDeleting ? 'Deleting...' : 'Delete Permanently'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Boost Listing Modal */}
      <BoostListingModal
        isOpen={Boolean(boostModalItem)}
        listing={boostModalItem}
        user={currentUser}
        onClose={() => setBoostModalItem(null)}
        onViewListing={(url) => handleNav(url)}
        onBoostSuccess={(payload, plan) => {
          const targetId = boostModalItem?.id || payload?.listingId;
          const boostTier = payload?.boostTier || plan?.id;
          const boostedUntil = payload?.boostedUntil || null;
          setBoostModalItem((prev) =>
            prev ? { ...prev, boost_tier: boostTier, boosted_until: boostedUntil } : prev
          );
          if (targetId && typeof applyListingBoost === 'function') {
            applyListingBoost(targetId, { boostTier, boostedUntil });
          }
          showToastNotice({
            type: 'success',
            title: `${plan?.name || 'Boost'} Activated`,
            text: `Your listing is now boosted with ${plan?.name || 'increased visibility'}.`,
          }, 5000);
        }}
      />

    </div>
  );
}
