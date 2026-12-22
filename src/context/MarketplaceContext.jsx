import { releaseRealtimeChannel } from '../lib/realtimeTransport';
import { recordRealtimeFailure, realtimeCapacityWait, realtimeDemanded, subscribeRealtimeDemand, chatPollDelay, inboxReconcileDue } from '../utils/realtimePolicy';
import { unreadCountAfterMessage, applyIncomingReadBoundary } from '../utils/chatUnread';
import React, { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { INITIAL_PRODUCTS } from '../data/products';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { authService, decodeJwtPayload, getTokenSignature, isRecoverySession, getRecoveryInProgress, setRecoveryInProgress, clearRecoveryInProgress } from '../services/authService';
import { listingService } from '../services/listingService';
import { savedService } from '../services/savedService';
import { chatService } from '../services/chatService';
import { notificationService } from '../services/notificationService';
import { notifyModeration } from '../services/moderationAlert';
import { sendChatPushAlert, unsubscribeFromPushNotifications, closeAllNotifications } from '../services/pushService';
import { generateUUID } from '../utils/uuid';
import { logger } from '../utils/logger';
import { normalizeError } from '../utils/errorHandler';
import { isGoogleAvatar, sanitizeAvatar } from '../utils/avatarUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '../utils/safeStorage';
import {
  getNotificationPrefs,
  isConversationMuted,
  syncNotificationPrefsToSW,
  updateNotificationPrefs,
  dismissConversationPushNotification,
} from '../utils/notificationPrefs';

export { isGoogleAvatar, sanitizeAvatar };

const MarketplaceContext = createContext();

const PRODUCTS_STORAGE_KEY = 'srmart_local_published_products';
const PROFILES_CACHE_KEY = 'srmart_profiles_cache';

export const saveProductsToLocalStorage = (productsList) => {
  if (!Array.isArray(productsList)) return;
  try {
    // Only cache the first 80 items in localStorage to stay strictly < 200 KB (well within 5MB limit)
    // and prevent any QuotaExceededError in large catalogs
    const safeSubset = productsList.slice(0, 80).map((p) => {
      if (!p) return p;
      const isSold = p.status === 'sold' || p.status === 'archived' || Boolean(p.sold_at);
      if (isSold && p.lastUpdated) {
        const { lastUpdated, isEdited, ...rest } = p;
        return { ...rest, isEdited: false, lastUpdated: null };
      }
      return p;
    });
    const serialized = JSON.stringify(safeSubset);
    if (localStorage.getItem(PRODUCTS_STORAGE_KEY) !== serialized) localStorage.setItem(PRODUCTS_STORAGE_KEY, serialized);
  } catch (err) {
    console.warn('LocalStorage save skipped (quota protected):', err);
  }
};

const loadProfilesCache = () => {
  try {
    const raw = localStorage.getItem(PROFILES_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
};

let globalProfilesCache = loadProfilesCache();

export const getCachedProfile = (id) => {
  if (!id) return null;
  const key = String(id).trim().toLowerCase();
  return globalProfilesCache[key] || null;
};

export const setCachedProfile = (id, profileData) => {
  if (!id || !profileData) return;
  const key = String(id).trim().toLowerCase();
  const existing = globalProfilesCache[key] || {};
  const cleanPatch = Object.fromEntries(
    Object.entries(profileData).filter(([, v]) => v !== undefined)
  );
  const merged = { ...existing, ...cleanPatch, id };
  globalProfilesCache[key] = merged;
  try {
    localStorage.setItem(PROFILES_CACHE_KEY, JSON.stringify(globalProfilesCache));
  } catch (e) { }
  return merged;
};

// Clean legacy deleted listings storage on load so stale client flags never suppress active server items
const CATALOG_SYNC_VERSION = 'v25_catalog_sync_v4';
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('srmart_deleted_listing_ids');
    if (localStorage.getItem('srmart_catalog_version') !== CATALOG_SYNC_VERSION) {
      localStorage.removeItem(PRODUCTS_STORAGE_KEY);
      localStorage.removeItem('srmart_last_sync_iso');
      localStorage.removeItem('srmart_listings_last_fetch');
      localStorage.setItem('srmart_catalog_version', CATALOG_SYNC_VERSION);
    }
  }
} catch (e) { }

export const getDeletedListingIds = () => new Set();

export const markListingAsDeletedLocal = () => { };

export const unmarkListingAsDeletedLocal = () => { };

const loadInitialProducts = () => {
  try {
    const deletedIds = getDeletedListingIds();
    const saved = localStorage.getItem(PRODUCTS_STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        // Purge any legacy dummy mock items and any known deleted items
        const realItemsOnly = parsed.filter(p =>
          p &&
          p.id &&
          !String(p.id).startsWith('prod-00') &&
          !String(p.id).startsWith('mock-') &&
          !String(p.id).startsWith('item-00') &&
          p.status !== 'deleted' &&
          p.status !== 'hidden' &&
          !p.isDeleted &&
          !deletedIds.has(String(p.id).toLowerCase()) &&
          (!p.slug || !deletedIds.has(String(p.slug).toLowerCase()))
        );
        const nowMs = Date.now();
        const sanitized = realItemsOnly.map((p) => {
          if (!p) return p;
          const isSold = p.status === 'sold' || p.status === 'archived' || Boolean(p.sold_at);
          const itemCleaned = (isSold && p.lastUpdated)
            ? { ...p, isEdited: false, lastUpdated: null }
            : p;
          const isPastGrace = isSold && Boolean(
            itemCleaned.photos_purged ||
            itemCleaned.specifications?.photos_purged ||
            (itemCleaned.auto_delete_at && new Date(itemCleaned.auto_delete_at).getTime() <= nowMs) ||
            (itemCleaned.sold_at && (nowMs - new Date(itemCleaned.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
          );
          if (isPastGrace) {
            return {
              ...itemCleaned,
              photos_purged: true,
              coverImage: '/images/placeholder.svg',
              image: '/images/placeholder.svg',
              images: ['/images/placeholder.svg'],
            };
          }
          return itemCleaned;
        });
        if (realItemsOnly.length !== parsed.length) {
          saveProductsToLocalStorage(sanitized);
        }
        return sanitized;
      }
    }
  } catch (err) {
    console.warn('Error loading products from local storage:', err);
  }
  return [];
};

// Helper: check if a listing has valid real images (not placeholder)
export const hasValidListingImages = (item) => {
  if (!item) return false;
  const imgs = item.images || (item.image ? [item.image] : []);
  if (!Array.isArray(imgs) || imgs.length === 0) return false;
  const first = typeof imgs[0] === 'string' ? imgs[0] : (imgs[0]?.image_url || '');
  return typeof first === 'string' && first.length > 0 && !first.includes('placeholder.svg') && !first.includes('placeholder');
};

export const isSameIncomingOrOutgoingMsg = (m, target) => {
  if (!m || !target) return false;
  const mId = String(m.id || '');
  const tId = String(target.id || '');
  if (mId && tId && mId === tId) return true;
  if (m.clientMsgId && String(m.clientMsgId) === tId) return true;
  if (target.clientMsgId && mId === String(target.clientMsgId)) return true;
  if (m.clientMsgId && target.clientMsgId && String(m.clientMsgId) === String(target.clientMsgId)) return true;

  // Strict distinction 1: If both messages have distinct clientMsgIds, they are DEFINITELY
  // different messages sent in sequence. NEVER collapse them!
  if (m.clientMsgId && target.clientMsgId && String(m.clientMsgId) !== String(target.clientMsgId)) {
    return false;
  }

  // Strict distinction 2: If both messages have distinct database UUIDs, they are DEFINITELY
  // distinct rows in PostgreSQL. NEVER collapse them!
  const isUuidM = mId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(mId);
  const isUuidT = tId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tId);
  if (isUuidM && isUuidT && mId !== tId) {
    return false;
  }

  // Strict distinction 3: If both are distinct local temporary IDs
  if (mId && tId && mId !== tId && (mId.startsWith('msg-') || tId.startsWith('msg-'))) {
    return false;
  }

  return false;
};

export function MarketplaceProvider({ children }) {
  const INITIAL_CONVERSATIONS = [];

  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isPasswordRecoveryMode, setIsPasswordRecoveryMode] = useState(false);
  const isPasswordRecoveryModeRef = useRef(isPasswordRecoveryMode);
  isPasswordRecoveryModeRef.current = isPasswordRecoveryMode;
  const conversationsRef = useRef([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [isAppInitializing, setIsAppInitializing] = useState(true);
  const refreshListingsRef = useRef(null);
  const listingsErrorRef = useRef(null);
  useEffect(() => {
    const splashSafetyTimer = setTimeout(() => {
      setIsAppInitializing(false);
    }, 2000);
    const loadingSafetyTimer = setTimeout(() => {
      setIsAppInitializing(false);
      setLoading(false);
      if (!isInitialBootDoneRef.current && (!productsRef.current || productsRef.current.length === 0)) {
        setListingsError((prev) => prev || 'Connection timed out. Check your Wi-Fi or mobile data and try again.');
      }
    }, 12000);
    return () => {
      clearTimeout(splashSafetyTimer);
      clearTimeout(loadingSafetyTimer);
    };
  }, []);
  const [toast, setToast] = useState(null);
  const toastTimeoutRef = useRef(null);
  const listingsChannelRef = useRef(null);
  const isListingsSubscribedRef = useRef(false);
  const feedPulseRef = useRef({ v: '', c: 0, head: '' });

  const updateFeedPulseBaseline = (productList, count = null) => {
    if (!Array.isArray(productList) || productList.length === 0) return;
    try {
      const availableList = productList.filter((p) => p && p.status === 'available' && !p.isDeleted);
      const source = availableList.length > 0 ? availableList : productList;
      const sorted = [...source].sort((a, b) => {
        const ta = new Date(a.updated_at || a.created_at || 0).getTime();
        const tb = new Date(b.updated_at || b.created_at || 0).getTime();
        return tb - ta;
      });
      const latest = sorted[0];
      if (latest) {
        feedPulseRef.current = {
          v: latest.updated_at || latest.created_at || '',
          c: count !== null && count !== undefined ? count : (totalListingsCountRef.current || source.length),
          head: String(latest.id || ''),
        };
      }
    } catch (e) { }
  };

  const showToast = (toastInput, duration = 4500) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    const formatted = typeof toastInput === 'string'
      ? { type: 'success', title: 'Update', message: toastInput }
      : {
        type: toastInput?.type || 'info',
        title: toastInput?.title || (toastInput?.type === 'error' ? 'Notice' : toastInput?.type === 'warning' ? 'Warning' : 'Success'),
        message: toastInput?.message || toastInput?.text || '',
        onClick: typeof toastInput?.onClick === 'function' ? toastInput.onClick : undefined,
      };
    setToast(formatted);
    if (duration > 0) {
      toastTimeoutRef.current = setTimeout(() => {
        setToast(null);
      }, duration);
    }
  };

  const dismissToast = () => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToast(null);
  };

  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [listingsError, setListingsError] = useState(null);
  listingsErrorRef.current = listingsError;

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (refreshListingsRef.current && ((!productsRef.current || productsRef.current.length === 0) || listingsErrorRef.current)) {
        refreshListingsRef.current(false, true);
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
      setIsAppInitializing(false);
      setLoading(false);
      if (!productsRef.current || productsRef.current.length === 0) {
        setListingsError((prev) => prev || 'No internet connection. Please check your Wi-Fi or mobile data and try again.');
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const [browseActionError, setBrowseActionError] = useState(null);
  const [totalListingsCount, setTotalListingsCount] = useState(() => {
    try {
      const stored = sessionStorage.getItem('srmart_total_listings_count') || localStorage.getItem('srmart_total_listings_count');
      if (stored && !isNaN(Number(stored)) && Number(stored) > 0) {
        return Number(stored);
      }
      const initial = loadInitialProducts();
      if (Array.isArray(initial) && initial.length > 0) {
        return initial.length;
      }
    } catch { }
    return 0;
  });

  const updateTotalListingsCount = (updater) => {
    setTotalListingsCount((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (typeof next === 'number' && next >= 0) {
        try {
          sessionStorage.setItem('srmart_total_listings_count', String(next));
          localStorage.setItem('srmart_total_listings_count', String(next));
        } catch { }
        return next;
      }
      return prev;
    });
  };

  // User auth state (persisted across reloads until token expiry or explicit logout)
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      const saved = localStorage.getItem('srmart_auth_session');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed) {
          if (!parsed.name && parsed.full_name) parsed.name = parsed.full_name;
          if (!parsed.full_name && parsed.name) parsed.full_name = parsed.name;
          if (!parsed.year && parsed.year_of_study) parsed.year = parsed.year_of_study;
          if (!parsed.year_of_study && parsed.year) parsed.year_of_study = parsed.year;
          if (parsed.department === 'Management / MBA' || parsed.department === 'Management') parsed.department = 'MBA';
          if (parsed.department === 'Aerospace / Automotive') parsed.department = 'Aerospace';
          if (parsed.department === 'Computer Science & Eng (CSE)' || parsed.department === 'Computer Science' || parsed.department === 'CSE') parsed.department = 'CTech Department';
          if (parsed.year === 'Postgraduate / M.Tech / MBA' || parsed.year === 'Post Graduate') parsed.year = 'Postgraduate';
          if (parsed.year === 'PhD / Scholar') parsed.year = 'PhD';
          if (parsed.year_of_study === 'Postgraduate / M.Tech / MBA' || parsed.year_of_study === 'Post Graduate') parsed.year_of_study = 'Postgraduate';
          if (parsed.year_of_study === 'PhD / Scholar') parsed.year_of_study = 'PhD';
          // Strip any Google-hosted avatar URLs to preserve campus initial badges
          if (parsed.avatar && isGoogleAvatar(parsed.avatar)) {
            parsed.avatar = null;
          }
        }
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (currentUser) {
      try {
        localStorage.setItem('srmart_auth_session', JSON.stringify(currentUser));
      } catch (err) {
        console.warn('Session save error:', err);
      }
    } else {
      try {
        localStorage.removeItem('srmart_auth_session');
      } catch (e) { }
    }
  }, [currentUser]);

  const [products, setProducts] = useState(() => {
    const initial = loadInitialProducts();
    if (Array.isArray(initial) && initial.length > 0) {
      try {
        const sorted = [...initial].sort((a, b) => {
          const ta = new Date(a.updated_at || a.created_at || 0).getTime();
          const tb = new Date(b.updated_at || b.created_at || 0).getTime();
          return tb - ta;
        });
        const latest = sorted[0];
        if (latest) {
          feedPulseRef.current = {
            v: latest.updated_at || latest.created_at || '',
            c: initial.length,
            head: String(latest.id || ''),
          };
        }
      } catch (e) { }
    }
    return initial;
  });

  // Rock-solid session browse feed:
  // - Initialized on page reload with strictly available items.
  // - Items that become sold during this session REMAIN in the session feed (with status: 'sold' badge) until reload!
  // - Brand new listings arriving via network/realtime during this session are NOT added to the feed until reload!
  const [sessionFeedProducts, setSessionFeedProducts] = useState(() => {
    const initial = loadInitialProducts();
    const deletedIds = getDeletedListingIds();
    if (!Array.isArray(initial) || initial.length === 0) return [];
    return initial.filter((p) => {
      if (!p || !p.id || p.isDeleted) return false;
      const idStr = String(p.id).toLowerCase();
      const slugStr = String(p.slug || '').toLowerCase();
      if (deletedIds.has(idStr) || (slugStr && deletedIds.has(slugStr))) return false;
      const s = String(p.status || '').toLowerCase().trim();
      return s === 'available';
    });
  });

  const hasInitializedSessionFeedRef = useRef(
    Array.isArray(sessionFeedProducts) && sessionFeedProducts.length > 0
  );

  // If local storage was empty on initial boot, initialize session feed once initial products load
  useEffect(() => {
    if (!hasInitializedSessionFeedRef.current && Array.isArray(products) && products.length > 0) {
      const deletedIds = getDeletedListingIds();
      const initialAvailable = products.filter((p) => {
        if (!p || !p.id || p.isDeleted) return false;
        const idStr = String(p.id).toLowerCase();
        const slugStr = String(p.slug || '').toLowerCase();
        if (deletedIds.has(idStr) || (slugStr && deletedIds.has(slugStr))) return false;
        const s = String(p.status || '').toLowerCase().trim();
        return s === 'available';
      });
      if (initialAvailable.length > 0) {
        setSessionFeedProducts(initialAvailable);
        hasInitializedSessionFeedRef.current = true;
      }
    }
  }, [products]);

  useEffect(() => {
    const handleListingStatusSync = (evt) => {
      const detail = evt?.detail;
      if (!detail?.listingId || !detail?.status) return;
      const targetIdLower = String(detail.listingId).toLowerCase();
      setProducts((prev) => {
        const next = prev.map((p) => {
          if (!p) return p;
          const pId = String(p.id || '').toLowerCase();
          const pSlug = String(p.slug || '').toLowerCase();
          if (pId === targetIdLower || pSlug === targetIdLower) {
            return {
              ...p,
              status: detail.status,
              sold_at: detail.sold_at || null,
            };
          }
          return p;
        });
        saveProductsToLocalStorage(next);
        return next;
      });
      setConversations((prev) =>
        prev.map((c) => {
          if (!c) return c;
          if (String(c.productId || '').toLowerCase() === targetIdLower) {
            return {
              ...c,
              status: detail.status,
              isItemDeleted: detail.status === 'deleted',
              itemDeleted: detail.status === 'deleted',
            };
          }
          return c;
        })
      );
    };
    window.addEventListener('srmart_listing_status_sync', handleListingStatusSync);
    return () => window.removeEventListener('srmart_listing_status_sync', handleListingStatusSync);
  }, []);

  const removeUnavailableListing = useCallback((slug, id) => {
    const keys = new Set([slug, id].filter(Boolean).map(value => String(value).toLowerCase()));
    const keep = item => item && ![item.id, item.slug].some(value => keys.has(String(value).toLowerCase()));
    setProducts(prev => {
      const next = prev.filter(keep);
      saveProductsToLocalStorage(next);
      return next;
    });
    setSessionFeedProducts(prev => prev.filter(keep));
    for (const key of keys) listingService.invalidateListingCache(key);
    window.dispatchEvent(new CustomEvent('srmart_listing_sync', {
      detail: { action: 'UNAVAILABLE', identifiers: [...keys] },
    }));
  }, []);

  // Synchronize in-place updates (status: 'sold', price, edits, deletions) from products to sessionFeedProducts
  // without altering order or adding newly created items to the session feed.
  useEffect(() => {
    if (!Array.isArray(products) || products.length === 0) return;

    setSessionFeedProducts((prev) => {
      if (!Array.isArray(prev) || prev.length === 0) return prev;
      const productsMap = new Map();
      products.forEach((p) => {
        if (p && p.id) {
          productsMap.set(String(p.id), p);
        }
      });

      let hasAnyChanges = false;
      const next = prev.map((sessionItem) => {
        if (!sessionItem || !sessionItem.id) return sessionItem;
        const latest = productsMap.get(String(sessionItem.id));
        if (!latest) {
          // Do not mark items unavailable merely because a paginated/sorted products slice omitted them.
          // Real deletions are handled explicitly via DELETE/STATUS events and activeIds reconciliation.
          return sessionItem;
        }

        const isDeletedNow = Boolean(latest.isDeleted || latest.status === 'deleted' || latest.status === 'hidden' || latest.status === 'unavailable');
        const targetStatus = isDeletedNow ? 'unavailable' : latest.status;

        if (
          sessionItem.status !== targetStatus ||
          sessionItem.isDeleted !== isDeletedNow ||
          sessionItem.price !== latest.price ||
          sessionItem.title !== latest.title ||
          sessionItem.sold_at !== latest.sold_at ||
          sessionItem.photos_purged !== latest.photos_purged ||
          sessionItem.cover_image_url !== latest.cover_image_url ||
          sessionItem.coverImage !== latest.coverImage ||
          sessionItem.image !== latest.image ||
          sessionItem.specifications?.coverViewImages?.[0] !== latest.specifications?.coverViewImages?.[0] ||
          sessionItem.specifications?.coverImage !== latest.specifications?.coverImage
        ) {
          hasAnyChanges = true;
          return {
            ...sessionItem,
            ...latest,
            status: targetStatus,
            isDeleted: isDeletedNow,
          };
        }
        return sessionItem;
      });

      return hasAnyChanges ? next : prev;
    });
  }, [products]);
  const imageUpdateDebounceRef = useRef(new Map());
  const inFlightListingOpsRef = useRef(new Set());
  const inFlightRefreshPromiseRef = useRef(null);
  const inFlightSaveOpsRef = useRef(new Map());
  const recentlyToggledSoldRef = useRef(new Map());

  useEffect(() => {
    const timer = setTimeout(() => {
      saveProductsToLocalStorage(products);
    }, 150);
    return () => clearTimeout(timer);
  }, [products]);

  // Fast shallow comparison to prevent redundant re-renders during background sync
  const areProductListsEqual = (listA, listB) => {
    if (!Array.isArray(listA) || !Array.isArray(listB)) return false;
    if (listA.length !== listB.length) return false;
    for (let i = 0; i < listA.length; i++) {
      const a = listA[i];
      const b = listB[i];
      if (!a || !b) return false;
      if (a.id !== b.id) return false;
      if (a.status !== b.status) return false;
      if (a.sold_at !== b.sold_at) return false;
      if (a.auto_delete_at !== b.auto_delete_at) return false;
      if (a.price !== b.price) return false;
      if (a.title !== b.title) return false;
      if (a.isEdited !== b.isEdited) return false;
      if (a.lastUpdated !== b.lastUpdated) return false;
      if (a.updated_at !== b.updated_at) return false;
      if (a.boost_tier !== b.boost_tier) return false;
      if (a.boosted_until !== b.boosted_until) return false;
      const aImgs = a.images ? a.images.length : (a.image ? 1 : 0);
      const bImgs = b.images ? b.images.length : (b.image ? 1 : 0);
      if (aImgs !== bImgs) return false;
    }
    return true;
  };

  const currentUserRef = useRef(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  // Merge incoming public listings with existing listings in prev to prevent newly posted or paginated items from disappearing
  const mergeWithUserOwnListings = (incomingListings, prevListings) => {
    if (!Array.isArray(incomingListings)) return prevListings || [];
    const deletedIds = getDeletedListingIds();
    const map = new Map();
    const nowMs = Date.now();

    // 1. First populate map with valid existing listings from prevListings (preserving pagination, user's own listings, and recent posts)
    if (Array.isArray(prevListings)) {
      prevListings.forEach((p) => {
        if (!p || !p.id) return;
        const pIdStr = String(p.id).toLowerCase();
        const pSlugStr = String(p.slug || '').toLowerCase();
        if (
          deletedIds.has(pIdStr) ||
          (pSlugStr && deletedIds.has(pSlugStr)) ||
          p.status === 'deleted' ||
          p.status === 'hidden' ||
          p.isDeleted
        ) {
          return;
        }

        const isSold = p.status === 'sold' || p.status === 'archived';
        const isPastGrace = isSold && Boolean(
          p.photos_purged ||
          p.specifications?.photos_purged ||
          (p.auto_delete_at && new Date(p.auto_delete_at).getTime() <= nowMs) ||
          (p.sold_at && (nowMs - new Date(p.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
        );
        if (isPastGrace) return;

        map.set(String(p.id), p);
      });
    }

    // 2. Overwrite / merge with incoming fresh listings from server
    incomingListings.forEach((p) => {
      if (!p || !p.id) return;
      const pIdStr = String(p.id).toLowerCase();
      const pSlugStr = String(p.slug || '').toLowerCase();
      if (
        deletedIds.has(pIdStr) ||
        (pSlugStr && deletedIds.has(pSlugStr)) ||
        p.status === 'deleted' ||
        p.status === 'hidden' ||
        p.isDeleted
      ) {
        map.delete(String(p.id));
        return;
      }
      const existing = map.get(String(p.id));
      if (existing) {
        map.set(String(p.id), {
          ...existing,
          ...p,
          seller: p.seller || existing.seller,
          seller_id: p.seller_id || existing.seller_id,
          // Preserve valid photos if incoming server record temporarily lacks them
          images: hasValidListingImages(p) ? p.images : (existing.images || p.images),
          image: hasValidListingImages(p) ? p.image : (existing.image || p.image),
          coverImage: hasValidListingImages(p) ? p.coverImage : (existing.coverImage || p.coverImage),
        });
      } else {
        map.set(String(p.id), p);
      }
    });

    return Array.from(map.values());
  };

  // Cross-tab instantaneous listing synchronizer
  const broadcastListingsChange = (payload) => {
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const bc = new BroadcastChannel('srmart_listings_sync_channel');
        bc.postMessage(payload);
        bc.close();
      }
    } catch (e) { }
  };

  // Multi-tier realtime broadcaster: local window event + cross-tab BroadcastChannel + storage ping + Supabase Realtime WebSocket
  const broadcastMarketplaceEvent = (payload) => {
    if (!payload || !payload.action) return;

    // 1. Instant local window event (updates BrowsePage, ProductDetailPage, etc. immediately)
    try {
      window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: payload }));
    } catch (e) { }

    // 2. Instant cross-tab sync via BroadcastChannel (all open tabs on this device)
    broadcastListingsChange(payload);

    // 3. Fallback for tabs via localStorage timestamp (WebViews & older tabs)
    try {
      localStorage.setItem('srmart_listings_ping', JSON.stringify({ ...payload, _t: Date.now() }));
    } catch (e) { }

    // 4. Supabase Realtime WebSocket broadcast across all other devices & phones
    try {
      let ch = listingsChannelRef.current;
      if (!ch) {
        const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
        ch = all.find((c) => c.topic === 'realtime:marketplace_live_feed' || c.topic === 'marketplace_live_feed');
      }
      if (ch) {
        ch.send({
          type: 'broadcast',
          event: 'listing_sync',
          payload,
        }).catch(() => { });
      }
    } catch (e) { }
  };

  const [searchQuery, setSearchQuery] = useState(() => {
    try {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const qParam = params.get('q') || params.get('search');
        if (qParam && qParam.trim()) {
          return qParam.trim();
        }
        const stored = sessionStorage.getItem('srmart_search_query');
        if (stored && stored.trim()) {
          return stored.trim();
        }
      }
    } catch { }
    return '';
  });

  const [selectedCategory, setSelectedCategory] = useState(() => {
    try {
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const catParam = params.get('category');
        if (catParam && catParam.trim()) {
          return catParam.trim();
        }
        const stored = sessionStorage.getItem('srmart_selected_category');
        if (stored && stored.trim()) {
          return stored.trim();
        }
      }
    } catch { }
    return 'All';
  });

  useEffect(() => {
    try {
      if (searchQuery && searchQuery.trim()) {
        sessionStorage.setItem('srmart_search_query', searchQuery.trim());
      } else {
        sessionStorage.removeItem('srmart_search_query');
      }

      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        const currentQ = url.searchParams.get('q') || '';
        const trimmedQ = (searchQuery || '').trim();
        if (trimmedQ !== currentQ) {
          if (trimmedQ) {
            url.searchParams.set('q', trimmedQ);
          } else {
            url.searchParams.delete('q');
            url.searchParams.delete('search');
          }
          window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        }
      }
    } catch (e) { }
  }, [searchQuery]);

  useEffect(() => {
    try {
      if (selectedCategory && selectedCategory !== 'All') {
        sessionStorage.setItem('srmart_selected_category', selectedCategory);
      } else {
        sessionStorage.removeItem('srmart_selected_category');
      }

      if (typeof window !== 'undefined' && window.location.pathname === '/browse') {
        const url = new URL(window.location.href);
        const currentCat = url.searchParams.get('category') || 'All';
        if (selectedCategory !== currentCat) {
          if (selectedCategory && selectedCategory !== 'All') {
            url.searchParams.set('category', selectedCategory);
          } else {
            url.searchParams.delete('category');
          }
          window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        }
      }
    } catch (e) { }
  }, [selectedCategory]);
  const [savedProductIds, setSavedProductIds] = useState(() => {
    try {
      const saved = localStorage.getItem('srmart_saved_product_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const savedProductIdsRef = useRef(savedProductIds);
  useEffect(() => {
    savedProductIdsRef.current = savedProductIds;
  }, [savedProductIds]);

  useEffect(() => {
    try {
      localStorage.setItem('srmart_saved_product_ids', JSON.stringify(savedProductIds));
    } catch (err) {
      console.warn('Error persisting savedProductIds:', err);
    }
  }, [savedProductIds]);
  const [activeChatProduct, setActiveChatProduct] = useState(() => {
    try {
      const saved = sessionStorage.getItem('srmart_active_chat_product');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [isChatDrawerOpen, setIsChatDrawerOpen] = useState(() => {
    try {
      if (typeof window !== 'undefined') {
        const hash = window.location.hash || '';
        const savedOpen = sessionStorage.getItem('srmart_chat_open');
        if (hash.includes('chat') || savedOpen === 'true') {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  });

  const [activeConversationId, setActiveConversationId] = useState(() => {
    try {
      if (typeof window !== 'undefined') {
        const hash = window.location.hash || '';
        const savedId = sessionStorage.getItem('srmart_active_conv_id');
        const savedOpen = sessionStorage.getItem('srmart_chat_open');
        if (hash.includes('chat-conv') || ((hash.includes('chat') || savedOpen === 'true') && savedId)) {
          return savedId || null;
        }
      }
      return null;
    } catch {
      return null;
    }
  });

  // Live refs so long-lived realtime handlers never read stale drawer state
  const isChatDrawerOpenRef = useRef(isChatDrawerOpen);

  // Open specific chat thread cleanly when user taps a Web Push notification
  useEffect(() => {
    if (typeof window === 'undefined' || !currentUser?.id) return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const openChatTarget = params.get('openChat');
      if (openChatTarget) {
        setIsChatDrawerOpen(true);
        if (openChatTarget !== 'inbox') {
          setActiveConversationId(openChatTarget);
        }
        params.delete('openChat');
        const nextSearch = params.toString();
        const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + (window.location.hash || '');
        window.history.replaceState(null, '', nextUrl);
      }
    } catch { }
  }, [currentUser?.id]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event) => {
      if (event.data?.type === 'OPEN_CHAT_FROM_PUSH') {
        const cid = event.data.conversationId ? String(event.data.conversationId) : '';
        setIsChatDrawerOpen(true);
        setActiveChatProduct(null);
        setActiveConversationId(cid && cid !== 'inbox' ? cid : null);
      } else if (event.data?.type === 'INCOMING_PUSH_FOR_IN_APP_ALERT') {
        // Refresh conversations in background so badge stays synced without showing an in-app toast banner
        const cid = event.data.conversationId ? String(event.data.conversationId) : '';
        if (cid && !isViewingConversation(cid) && typeof refreshConvsDebouncedRef.current === 'function') {
          refreshConvsDebouncedRef.current(true);
        }
      } else if (event.data?.type === 'LISTING_STATUS_UPDATED_FROM_PUSH') {
        const lid = event.data.listingId ? String(event.data.listingId).toLowerCase() : '';
        const nextStatus = event.data.status || 'available';
        if (lid) {
          const patchStatus = (p) => {
            if (!p) return p;
            const pid = String(p.id || '').toLowerCase();
            const pslug = String(p.slug || '').toLowerCase();
            if (pid !== lid && pslug !== lid) return p;
            return {
              ...p,
              status: nextStatus,
              sold_at: nextStatus === 'sold' ? new Date().toISOString() : null,
              auto_delete_at: nextStatus === 'sold' ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null,
            };
          };
          setProducts((prev) => prev.map(patchStatus));
          setSessionFeedProducts((prev) => (Array.isArray(prev) ? prev.map(patchStatus) : prev));
          refreshConvsDebouncedRef.current?.(true);
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, []);
  const activeConversationIdRef = useRef(activeConversationId);
  const lastChatToastRef = useRef({ convId: null, at: 0 });
  const notifiedMsgIdsRef = useRef(new Set());
  useEffect(() => { isChatDrawerOpenRef.current = isChatDrawerOpen; window.dispatchEvent(new Event('srmart_chat_demand_change')); }, [isChatDrawerOpen]);
  useEffect(() => { activeConversationIdRef.current = activeConversationId; }, [activeConversationId]);
  useEffect(() => {
    syncNotificationPrefsToSW(getNotificationPrefs());
  }, []);

  useEffect(() => {
    if (isChatDrawerOpen && activeConversationId) {
      dismissConversationPushNotification(String(activeConversationId));
    }
  }, [isChatDrawerOpen, activeConversationId]);

  // Is the user actually looking at this conversation right now?
  const isViewingConversation = (convId) =>
    Boolean(
      isChatDrawerOpenRef.current &&
      convId &&
      String(activeConversationIdRef.current) === String(convId) &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      (typeof document.hasFocus === 'function' ? document.hasFocus() : true)
    );

  const formatTimeAmPm = (dateInput) => {
    if (!dateInput || dateInput === 'Just now' || dateInput === 'Recently') {
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }
    try {
      const str = String(dateInput).trim();
      const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
      if (match) {
        return `${match[1]}:${match[2]} ${match[3].toUpperCase()}`;
      }
      const d = new Date(dateInput);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
      }
      return 'Recently';
    } catch {
      return 'Recently';
    }
  };

  const pendingCreationsRef = useRef(new Map());
  const refreshConvsDebouncedRef = useRef(null);
  const [conversations, setConversations] = useState(() => {
    try {
      let cachedUserId = null;
      try {
        const cachedSession = localStorage.getItem('srmart_auth_session');
        if (cachedSession) cachedUserId = JSON.parse(cachedSession)?.id;
      } catch (e) { }

      const unsentIds = chatService.getUnsentMessageIds();
      const isMsgDeleted = (m) => {
        if (!m || !m.id) return true;
        const strId = String(m.id);
        const strClient = m.clientMsgId ? String(m.clientMsgId) : null;
        if (unsentIds.has(strId) || (strClient && unsentIds.has(strClient))) return true;
        const raw = (m.text || '').trim();
        if (raw === '[UNSENT]' || raw.startsWith('[UNSENT]')) return true;
        return false;
      };

      const filterUnsent = (list) =>
        (list || [])
          .filter((c) => {
            if (!c || !c.id || String(c.id).startsWith('chat-00')) return false;
            const raw = String(c.lastMessage || '').trim();
            const decoded = chatService.decodeConversationLastMessage(c.lastMessage);
            const isUnsent = raw === '[UNSENT]' || raw.startsWith('[UNSENT]') || decoded.text === '[UNSENT]' || decoded.text?.startsWith?.('[UNSENT]');
            if (isUnsent && (!c.messages || c.messages.length === 0)) return false;
            if (Array.isArray(c.messages) && c.messages.length > 0) {
              const hasValid = c.messages.some((m) => !isMsgDeleted(m));
              if (!hasValid && !String(c.id).startsWith('draft-')) return false;
            }
            return true;
          })
          .map((c) => {
            const cid = String(c.id);
            const validMsgs = (c.messages || []).filter((m) => !isMsgDeleted(m));
            const lastMsg = validMsgs.length > 0 ? validMsgs[validMsgs.length - 1] : null;
            const effectiveTs = c.lastMessageAt || c.last_message_at || c.created_at || (lastMsg ? (lastMsg.createdAt || lastMsg.created_at) : null);

            // Check if there are unread messages from other user
            const unreadIncomingCount = validMsgs.filter(
              (m) => !m.read && m.sender !== 'me' && (!cachedUserId || String(m.sender_id) !== String(cachedUserId))
            ).length;
            const hasUnreadIncoming = unreadIncomingCount > 0;
            const isUnread = hasUnreadIncoming || Boolean(c.unread) || Number(c.unreadCount || 0) > 0;
            const unreadCount = isUnread ? Math.max(unreadIncomingCount, Number(c.unreadCount || 1)) : 0;

            const deletedIds = getDeletedListingIds();
            const isDeletedListing = Boolean(
              c.isItemDeleted ||
              c.itemDeleted ||
              c.status === 'deleted' ||
              c.status === 'hidden' ||
              (c.productId && deletedIds.has(String(c.productId).toLowerCase()))
            );

            const dynamicallyFormattedTime = effectiveTs ? chatService.formatInboxTime(effectiveTs) : (c.lastTime || 'Recently');

            return {
              ...c,
              lastTime: dynamicallyFormattedTime,
              lastMessageAt: effectiveTs || c.lastMessageAt || null,
              unread: isUnread,
              unreadCount: unreadCount,
              messages: validMsgs,
              isItemDeleted: isDeletedListing,
              itemDeleted: isDeletedListing,
              status: isDeletedListing ? 'deleted' : (c.status || 'available'),
              productImage: isDeletedListing ? null : c.productImage,
              productPrice: isDeletedListing ? null : c.productPrice,
            };
          });

      let savedLocal = null;
      if (cachedUserId) {
        savedLocal = localStorage.getItem(`srmart_conversations_${cachedUserId}`);
      }
      if (!savedLocal) {
        savedLocal = localStorage.getItem('srmart_conversations');
      }
      if (savedLocal) {
        const parsed = JSON.parse(savedLocal);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const userFiltered = cachedUserId
            ? parsed.filter((c) => !c || !c.id || String(c.buyerId || '') === String(cachedUserId) || String(c.sellerId || '') === String(cachedUserId) || String(c.id).startsWith('draft-'))
            : parsed;
          return filterUnsent(userFiltered);
        }
      }
      let savedSession = null;
      if (cachedUserId) {
        savedSession = sessionStorage.getItem(`srmart_cached_conversations_${cachedUserId}`);
      }
      if (!savedSession) {
        savedSession = sessionStorage.getItem('srmart_cached_conversations');
      }
      if (savedSession) {
        const parsed = JSON.parse(savedSession);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const userFiltered = cachedUserId
            ? parsed.filter((c) => !c || !c.id || String(c.buyerId || '') === String(cachedUserId) || String(c.sellerId || '') === String(cachedUserId) || String(c.id).startsWith('draft-'))
            : parsed;
          return filterUnsent(userFiltered);
        }
      }
    } catch (err) {
      console.warn('Error loading conversations cache:', err);
    }
    return [];
  });

  const olderInboxIds = useRef({ userId: null, ids: new Set() });

  const mergeConversations = (freshList) => {
    if (!freshList || !Array.isArray(freshList)) return;
    const isAuthoritative = freshList.__fromServer === true;
    const authUserId = freshList.__userId || null;
    setConversations((prev) => {
      if (freshList.length === 0 && !isAuthoritative) {
        return prev;
      }
      if (freshList.length === 0 && isAuthoritative) {
        // Authoritative empty list from server: remove all server UUID chats and foreign chats
        return prev.filter((c) => {
          if (!c || !c.id) return false;
          const idStr = String(c.id);
          const isLocalDraft = idStr.startsWith('draft-') || idStr.startsWith('local-');
          if (authUserId) {
            const owned = String(c.buyerId || '') === authUserId || String(c.sellerId || '') === authUserId;
            return isLocalDraft && owned;
          }
          return isLocalDraft;
        });
      }
      const prevMap = new Map(prev.map((c) => [String(c.id), c]));
      const merged = [];
      const handled = new Set();

      const unsentIds = chatService.getUnsentMessageIds();
      const isMsgValid = (m) => {
        if (!m || !m.id) return false;
        const strId = String(m.id);
        const strClient = m.clientMsgId ? String(m.clientMsgId) : null;
        if (unsentIds.has(strId) || (strClient && unsentIds.has(strClient))) return false;
        const raw = (m.text || '').trim();
        if (raw === '[UNSENT]' || raw.startsWith('[UNSENT]')) return false;
        return true;
      };

      for (const fresh of freshList) {
        const idStr = String(fresh.id);
        handled.add(idStr);

        // Normalize seller role: if product belongs to currentUser, lock role to 'selling'
        const activeUser = currentUserRef.current;
        const activeProds = productsRef.current;
        const myId = activeUser?.id ? String(activeUser.id).trim().toLowerCase() : null;
        if (myId && fresh.productId && Array.isArray(activeProds)) {
          const matchedProd = activeProds.find((p) => p && (String(p.id).toLowerCase() === String(fresh.productId).toLowerCase() || (p.slug && String(p.slug).toLowerCase() === String(fresh.productId).toLowerCase())));
          if (matchedProd) {
            const prodSellerId = matchedProd.seller_id || matchedProd.seller?.id;
            if (prodSellerId && String(prodSellerId).trim().toLowerCase() === myId) {
              fresh.role = 'selling';
              fresh.sellerId = activeUser.id;
            }
          }
        }

        const existing = prevMap.get(idStr) || Array.from(prevMap.values()).find(
          (c) => c && c.productId && String(c.productId) === String(fresh.productId) && (String(c.id).startsWith('draft-') || String(c.id).startsWith('local-'))
        );
        if (existing) {
          handled.add(String(existing.id));
          // Preserve existing loaded messages or optimistic messages
          const cleanExistingMsgs = (existing.messages || []).filter(isMsgValid);
          const freshTime = new Date(fresh.lastMessageAt || fresh.last_message_at || 0).getTime();
          const existingTime = new Date(existing.lastMessageAt || 0).getTime();
          const snapshotBehind = freshTime > 0 && existingTime > freshTime;
          const serverMsgs = (fresh.messages || []).filter(isMsgValid);
          const pendingLocal = cleanExistingMsgs.filter(
            (m) => m && m.id && (String(m.id).startsWith('msg-') || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(m.id)))
          );
          let mergedMsgs = cleanExistingMsgs;
          if (serverMsgs.length > 0 || pendingLocal.length > 0) {
            const msgMap = new Map();
            for (const m of serverMsgs) msgMap.set(String(m.id), m);
            if (!isAuthoritative) {
              for (const m of cleanExistingMsgs) {
                if (!msgMap.has(String(m.id))) msgMap.set(String(m.id), m);
              }
            } else {
              for (const m of [...pendingLocal, ...cleanExistingMsgs.filter(m => snapshotBehind && chatService.getMsgTimeMs(m) > freshTime)]) {
                if (!msgMap.has(String(m.id))) msgMap.set(String(m.id), m);
              }
            }
            mergedMsgs = Array.from(msgMap.values()).filter(isMsgValid);
          }

          const sortedMsgs = [...mergedMsgs].sort(
            (a, b) => chatService.getMsgTimeMs(a) - chatService.getMsgTimeMs(b)
          );

          const lastMsgObj = sortedMsgs.length > 0 ? sortedMsgs[sortedMsgs.length - 1] : null;
          const parsedLast = lastMsgObj ? chatService.parseMessageContent(lastMsgObj.text) : null;
          const freshSnippetSafe = fresh.lastMessage;
          const localLastTs = lastMsgObj ? new Date(lastMsgObj.createdAt || 0).getTime() : 0;
          const serverLastTs = fresh.lastMessageAt ? new Date(fresh.lastMessageAt).getTime() : 0;
          const serverIsNewer = Boolean(freshSnippetSafe) && serverLastTs > localLastTs + 1000;
          let actualSnippet = parsedLast
            ? (parsedLast.imageUrl ? (parsedLast.text ? `📷 Photo: ${parsedLast.text}` : '📷 Photo') : (parsedLast.text || ''))
            : (freshSnippetSafe !== undefined && freshSnippetSafe !== null ? freshSnippetSafe : (existing.lastMessage || ''));
          const effectiveTimestamp = (snapshotBehind ? existing.lastMessageAt : null) || fresh.lastMessageAt || fresh.last_message_at || (lastMsgObj ? (lastMsgObj.createdAt || lastMsgObj.created_at) : null) || fresh.created_at || existing.lastMessageAt;
          let actualTime = effectiveTimestamp ? chatService.formatInboxTime(effectiveTimestamp) : (fresh.lastTime || existing.lastTime || 'Recently');
          if (serverIsNewer) {
            actualSnippet = freshSnippetSafe;
            actualTime = fresh.lastTime || actualTime;
          }

          const isActivelyOpen = isViewingConversation(idStr);

          let unreadCount = 0;
          let isUnread = false;
          let finalMsgs = sortedMsgs;
          if (isActivelyOpen) {
            unreadCount = 0;
            isUnread = false;
          } else {
            const hasAuthoritativeServerCount = typeof fresh.unreadCount === 'number';
            const serverCount = hasAuthoritativeServerCount ? Number(fresh.unreadCount) : (fresh.unread ? 1 : 0);
            if (isAuthoritative && hasAuthoritativeServerCount && serverCount === 0 && !fresh.unread && !snapshotBehind) {
              // Server confirms 0 unread; normalize any stale local read:false flags on prior messages
              finalMsgs = (sortedMsgs || []).map((m) =>
                m && !m.read && m.sender !== 'me' && (!authUserId || String(m.sender_id) !== String(authUserId))
                  ? { ...m, read: true }
                  : m
              );
            }
            const localCount = (finalMsgs || []).filter(
              (m) => !m.read && m.sender !== 'me' && (!authUserId || String(m.sender_id) !== String(authUserId)) && !(typeof m.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:'))
            ).length;
            unreadCount = snapshotBehind ? Math.max(Number(existing.unreadCount || 0), serverCount, localCount) : (hasAuthoritativeServerCount ? serverCount : localCount);
            isUnread = unreadCount > 0 || Boolean(fresh.unread);
          }

          // If conversation has no messages left and snippet is unsent, skip it
          const isSnippetUnsent = actualSnippet === '[UNSENT]' || actualSnippet.startsWith('[UNSENT]');
          if (isSnippetUnsent && finalMsgs.length === 0 && !String(existing.id).startsWith('draft-')) {
            continue;
          }

          merged.push({
            ...existing,
            ...fresh,
            lastMessage: actualSnippet,
            lastTime: actualTime,
            lastMessageAt: (snapshotBehind ? existing.lastMessageAt : fresh.lastMessageAt) || existing.lastMessageAt || (lastMsgObj ? lastMsgObj.createdAt : null),
            messages: finalMsgs,
            unread: isUnread,
            unreadCount: unreadCount,
          });
        } else {
          const filteredMsgs = (fresh.messages || []).filter(
            (m) => m && !unsentIds.has(String(m.id)) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
          );
          const lastMsgObj = filteredMsgs.length > 0 ? filteredMsgs[filteredMsgs.length - 1] : null;
          const parsedLast = lastMsgObj ? chatService.parseMessageContent(lastMsgObj.text) : null;
          const actualSnippet = parsedLast
            ? (parsedLast.imageUrl ? (parsedLast.text ? `📷 Photo: ${parsedLast.text}` : '📷 Photo') : (parsedLast.text || ''))
            : (fresh.lastMessage || '');
          const effectiveTimestamp = fresh.lastMessageAt || fresh.last_message_at || (lastMsgObj ? (lastMsgObj.createdAt || lastMsgObj.created_at) : null) || fresh.created_at;
          const actualTime = effectiveTimestamp ? chatService.formatInboxTime(effectiveTimestamp) : (fresh.lastTime || 'Recently');

          const isActivelyOpen = isViewingConversation(fresh.id);
          const unreadCount = isActivelyOpen ? 0 : (typeof fresh.unreadCount === 'number' ? Number(fresh.unreadCount) : (fresh.unread ? 1 : 0));
          const isUnread = isActivelyOpen ? false : Boolean(fresh.unread || (unreadCount > 0));

          const isSnippetUnsent = actualSnippet === '[UNSENT]' || actualSnippet.startsWith('[UNSENT]');
          if (isSnippetUnsent && filteredMsgs.length === 0) {
            continue;
          }

          merged.push({
            ...fresh,
            lastMessage: actualSnippet,
            lastTime: actualTime,
            messages: filteredMsgs,
            unread: isUnread,
            unreadCount: unreadCount,
          });
        }
      }

      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      for (const c of prev) {
        if (!c || handled.has(String(c.id))) continue;
        if (isAuthoritative) {
          const idStr = String(c.id);
          // Never drop chats marked as deleted items: keep them visible in the inbox if owned
          if (c.isItemDeleted || c.itemDeleted || c.status === 'deleted' || c.status === 'hidden') {
            if (authUserId) {
              const owned = String(c.buyerId || '') === authUserId || String(c.sellerId || '') === authUserId;
              if (!owned) continue;
            }
            merged.push(c);
            continue;
          }
          // Server is the source of truth for synced chats: drop stale cached ones
          const older = olderInboxIds.current;
          if (uuidRe.test(idStr) && !(older.userId === authUserId && older.ids.has(idStr))) continue;
          // Drop unsynced local chats that belong to a different account
          if (authUserId && !idStr.startsWith('draft-')) {
            const owned = String(c.buyerId || '') === authUserId || String(c.sellerId || '') === authUserId;
            if (!owned) continue;
          }
        }
        merged.push(c);
      }
      merged.sort((a, b) => {
        const tA = new Date(a.lastMessageAt || a.lastTime || 0).getTime() || 0;
        const tB = new Date(b.lastMessageAt || b.lastTime || 0).getTime() || 0;
        return tB - tA;
      });
      return merged;
    });
  };

  useEffect(() => {
    if (!Array.isArray(conversations)) return;
    const persist = () => {
      try {
        const serialized = JSON.stringify(conversations);
        const write = (storage, key) => {
          if (storage.getItem(key) !== serialized) storage.setItem(key, serialized);
        };
        if (currentUser?.id) {
          write(localStorage, `srmart_conversations_${currentUser.id}`);
          write(sessionStorage, `srmart_cached_conversations_${currentUser.id}`);
        }
        write(localStorage, 'srmart_conversations');
        write(sessionStorage, 'srmart_cached_conversations');
      } catch { }
    };
    const timer = setTimeout(persist, 150);
    window.addEventListener('pagehide', persist);
    return () => { clearTimeout(timer); window.removeEventListener('pagehide', persist); };
  }, [conversations, currentUser?.id]);

  useEffect(() => {
    try {
      if (isChatDrawerOpen) {
        sessionStorage.setItem('srmart_chat_open', 'true');
      } else {
        sessionStorage.removeItem('srmart_chat_open');
      }
    } catch { }
  }, [isChatDrawerOpen]);

  useEffect(() => {
    try {
      if (activeConversationId) {
        sessionStorage.setItem('srmart_active_conv_id', activeConversationId);
      } else if (!isChatDrawerOpen) {
        sessionStorage.removeItem('srmart_active_conv_id');
      }
    } catch { }
  }, [activeConversationId, isChatDrawerOpen]);

  useEffect(() => {
    try {
      if (activeChatProduct) {
        sessionStorage.setItem('srmart_active_chat_product', JSON.stringify(activeChatProduct));
      } else if (!isChatDrawerOpen) {
        sessionStorage.removeItem('srmart_active_chat_product');
      }
    } catch { }
  }, [activeChatProduct, isChatDrawerOpen]);

  const [activeRoleFilter, setActiveRoleFilter] = useState('all');

  useEffect(() => {
    try {
      sessionStorage.removeItem('srmart_active_role_filter');
    } catch { }
  }, []);
  const [selectedItemFilter, setSelectedItemFilter] = useState('all'); // 'all' | productId
  const [pinnedConvIds, setPinnedConvIds] = useState(() => {
    try {
      const saved = localStorage.getItem('srmart_pinned_conv_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('srmart_pinned_conv_ids', JSON.stringify(pinnedConvIds));
    } catch (err) {
      console.warn('Error persisting pinned conversations:', err);
    }
  }, [pinnedConvIds]);

  const togglePinConv = (convId, e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    setPinnedConvIds((prev) =>
      prev.includes(convId) ? prev.filter((id) => id !== convId) : [...prev, convId]
    );
  };

  const spamChangeRevisionRef = useRef(0);
  const mutedChangeRevisionRef = useRef(0);
  const [mutedConvIds, setMutedConvIds] = useState(() => getNotificationPrefs().mutedConvIds || []);
  useEffect(() => {
    try {
      if (currentUser?.id) {
        updateNotificationPrefs({ mutedConvIds });
      } else {
        updateNotificationPrefs({ mutedConvIds: [] });
      }
    } catch (err) {
      console.warn('Error persisting muted conversations:', err);
    }
  }, [mutedConvIds, currentUser?.id]);
  const [spamConvIds, setSpamConvIds] = useState(() => {
    try {
      const saved = localStorage.getItem('srmart_spam_conv_ids');
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? parsed.map((id) => String(id).trim().toLowerCase()).filter(Boolean) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(currentUser?.id ? spamConvIds : []));
      updateNotificationPrefs({ spamConvIds: currentUser?.id ? spamConvIds : [] });
    } catch (err) {
      console.warn('Error persisting spam conversations:', err);
    }
  }, [spamConvIds, currentUser?.id]);

  const clearAccountScopedState = (prevUserId = null, nextUserId = null) => {
    mutedChangeRevisionRef.current++;
    spamChangeRevisionRef.current++;
    setMutedConvIds([]);
    setSpamConvIds([]);
    setPinnedConvIds([]);
    setReportedListingIds([]);
    setSavedProductIds([]);
    setConversations([]);
    setNotifications([]);
    setActiveConversationId(null);
    setActiveChatProduct(null);
    try {
      if (olderInboxIds?.current) {
        olderInboxIds.current = { userId: null, ids: new Set() };
      }
    } catch {}
    try {
      chatService.clearUserCache?.(prevUserId || undefined);
      savedService.clearCache?.(prevUserId || undefined);
      notificationService.invalidateNotificationCache?.(prevUserId || undefined);
    } catch {}
    try {
      updateNotificationPrefs({ mutedConvIds: [], spamConvIds: [] });
    } catch {}
    try {
      localStorage.removeItem('srmart_notif_prefs_v1');
      localStorage.removeItem('srmart_spam_conv_ids');
      localStorage.removeItem('srmart_pinned_conv_ids');
      localStorage.removeItem('srmart_reported_listing_ids');
      localStorage.removeItem('srmart_saved_product_ids');
      localStorage.removeItem('srmart_notifications');
      localStorage.removeItem('srmart_conversations');
      localStorage.removeItem('srmart_chat_draft_last_key');
      localStorage.removeItem('srmart_unsent_message_ids');
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('srmart_chat_draft_') || k.startsWith('srmart_last_read_timestamps_'))) {
          localStorage.removeItem(k);
        }
      }
      if (prevUserId) {
        localStorage.removeItem(`srmart_conversations_${prevUserId}`);
        localStorage.removeItem(`srmart_convs_synced_${prevUserId}`);
        localStorage.removeItem(`srmart_reported_synced_${prevUserId}`);
      }
      if (nextUserId) {
        localStorage.removeItem(`srmart_convs_synced_${nextUserId}`);
      }
    } catch {}
    try {
      sessionStorage.removeItem('srmart_cached_conversations');
      sessionStorage.removeItem('srmart_active_conv_id');
      sessionStorage.removeItem('srmart_active_chat_product');
      sessionStorage.removeItem('srmart_return_to_chat_conv');
      sessionStorage.removeItem('srmart_return_to_chat_product_path');
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith('srmart_conv_meta_') || k.startsWith('srmart_conv_messages_') || k.startsWith('srmart_msgs_') || k.startsWith('srmart_convs_'))) {
          sessionStorage.removeItem(k);
        }
      }
      if (prevUserId) {
        sessionStorage.removeItem(`srmart_cached_conversations_${prevUserId}`);
      }
    } catch {}
  };

  // Permanent cross-device tracking of reports submitted by the active student
  const [reportedListingIds, setReportedListingIds] = useState(() => {
    try {
      const saved = localStorage.getItem('srmart_reported_listing_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('srmart_reported_listing_ids', JSON.stringify(reportedListingIds));
    } catch (e) { }
  }, [reportedListingIds]);

  // Sync submitted reports from Supabase across all devices (cached for 12 hours)
  useEffect(() => {
    if (!currentUser?.id || !isSupabaseConfigured) return;
    const lastSync = Number(localStorage.getItem(`srmart_reported_synced_${currentUser.id}`) || '0');
    if (Date.now() - lastSync < 12 * 60 * 60 * 1000) return;
    const fetchUserReports = async () => {
      try {
        const { data, error } = await supabase
          .from('reports')
          .select('listing_id')
          .eq('reporter_id', currentUser.id)
          .limit(200);

        if (!error && Array.isArray(data)) {
          const lIds = data.map((r) => r.listing_id).filter(Boolean).map(String);
          if (lIds.length > 0) {
            setReportedListingIds((prev) => Array.from(new Set([...prev, ...lIds])));
          }
          try {
            localStorage.setItem(`srmart_reported_synced_${currentUser.id}`, String(Date.now()));
          } catch (e) { }
        }
      } catch (err) { }
    };
    fetchUserReports();
  }, [currentUser?.id]);

  const isListingReported = (id) => {
    if (!id) return false;
    const str = String(id).toLowerCase();
    return (reportedListingIds || []).some((item) => String(item).toLowerCase() === str);
  };

  const markConvAsSpam = async (convId) => {
    if (!convId) return;
    if (isSupabaseConfigured && currentUser?.id && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to move chats to Spam.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }

    const strId = String(convId).trim().toLowerCase();
    spamChangeRevisionRef.current++;
    const wasSpam = spamConvIds.some(id => String(id).trim().toLowerCase() === strId);
    const wasPinned = pinnedConvIds.some(id => String(id).trim().toLowerCase() === strId);

    setSpamConvIds((prev) => (prev.some((id) => String(id).trim().toLowerCase() === strId) ? prev : [...prev, strId]));
    setPinnedConvIds((prev) => prev.filter((id) => String(id).trim().toLowerCase() !== strId));

    if (currentUser?.id && isSupabaseConfigured) {
      try {
        await chatService.markConversationSpam(currentUser.id, strId);
      } catch (err) {
        if (!wasSpam) setSpamConvIds(prev => prev.filter(id => String(id).trim().toLowerCase() !== strId));
        if (wasPinned) setPinnedConvIds(prev => prev.some(id => String(id).trim().toLowerCase() === strId) ? prev : [...prev, strId]);
        const norm = normalizeError(err, 'chat');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        throw new Error(norm.message);
      }
    }

    dismissConversationPushNotification(strId);
    setConversations((prev) =>
      prev.map((c) =>
        String(c.id).trim().toLowerCase() === strId
          ? {
            ...c,
            unread: false,
            unreadCount: 0,
            messages: (c.messages || []).map((m) =>
              m.sender === 'me' || String(m.sender_id) === String(currentUser?.id) ? m : { ...m, read: true }
            ),
          }
          : c
      )
    );
    setNotifications((prev) =>
      prev.map((n) =>
        String(n.conversationId || n.conversation_id).trim().toLowerCase() === strId ? { ...n, read: true } : n
      )
    );
    if (isSupabaseConfigured && currentUser?.id) {
      chatService.markMessagesRead(strId, currentUser.id).catch(() => { });
      notificationService.markConversationNotificationsRead(strId, currentUser.id).catch(() => { });
    }
  };

  const unmarkConvSpam = async (convId) => {
    if (!convId) return;
    if (isSupabaseConfigured && currentUser?.id && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to restore this chat.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }

    const strId = String(convId).trim().toLowerCase();
    spamChangeRevisionRef.current++;
    const wasSpam = spamConvIds.some(id => String(id).trim().toLowerCase() === strId);
    setSpamConvIds((prev) => prev.filter((id) => String(id).trim().toLowerCase() !== strId));

    if (currentUser?.id && isSupabaseConfigured) {
      try {
        await chatService.unmarkConversationSpam(currentUser.id, strId);
      } catch (err) {
        if (wasSpam) setSpamConvIds(prev => prev.some(id => String(id).trim().toLowerCase() === strId) ? prev : [...prev, strId]);
        const norm = normalizeError(err, 'chat');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        throw new Error(norm.message);
      }
    }
  };

  // Cross-device sync: Load cloud spam conversations for active user
  useEffect(() => {
    if (!currentUser?.id || !isSupabaseConfigured) return;
    let cancelled = false;
    const revision = spamChangeRevisionRef.current;
    chatService.getSpamConversationIds(currentUser.id).then((cloudIds) => {
      if (!cancelled && revision === spamChangeRevisionRef.current) setSpamConvIds(cloudIds);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentUser?.id]);

  // Cross-device sync: Load cloud muted conversations for active user
  useEffect(() => {
    if (!currentUser?.id || !isSupabaseConfigured) return;
    let cancelled = false;
    const revision = mutedChangeRevisionRef.current;
    chatService.getMutedConversationIds(currentUser.id).then((cloudIds) => {
      if (!cancelled && revision === mutedChangeRevisionRef.current) setMutedConvIds(cloudIds);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentUser?.id]);

  const toggleMuteConv = async (convId) => {
    if (!convId) return { muted: false };
    const strId = String(convId).trim().toLowerCase();
    const currentlyMuted = mutedConvIds.some((id) => String(id).trim().toLowerCase() === strId);
    const nextMuted = !currentlyMuted;

    if (isSupabaseConfigured && currentUser?.id && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to update mute settings.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      return { muted: currentlyMuted, error: msg };
    }

    mutedChangeRevisionRef.current++;
    setMutedConvIds((prev) => {
      const filtered = prev.filter((id) => String(id).trim().toLowerCase() !== strId);
      return nextMuted ? [...filtered, strId] : filtered;
    });
    if (nextMuted) {
      dismissConversationPushNotification(strId);
    }

    if (currentUser?.id && isSupabaseConfigured) {
      try {
        if (nextMuted) {
          await chatService.muteConversation(currentUser.id, strId);
        } else {
          await chatService.unmuteConversation(currentUser.id, strId);
        }
      } catch (err) {
        setMutedConvIds((prev) => {
          const filtered = prev.filter((id) => String(id).trim().toLowerCase() !== strId);
          return currentlyMuted ? [...filtered, strId] : filtered;
        });
        const norm = normalizeError(err, 'chat');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        return { muted: currentlyMuted, error: norm.message };
      }
    }

    return { muted: nextMuted };
  };

  // Cross-device sync: Listen to realtime changes on user_spam_conversations (consolidated into userChatChannel)

  const openOwnerRequestsForProduct = (product) => {
    if (!product) return;
    setActiveChatProduct(product);
    setActiveRoleFilter('selling');
    setSelectedItemFilter(product.id || product.slug || 'all');
    setActiveConversationId(null);
    setIsChatDrawerOpen(true);
  };

  const [viewingProfile, setViewingProfile] = useState(null);

  // Live profile propagation: updates active user, listings, active chat product, conversations, and modals
  const applyLiveProfileUpdate = (payload) => {
    if (!payload) return;
    const targetUserId = String(payload.userId || payload.id || '').trim().toLowerCase();
    if (!targetUserId) return;

    const newName = payload.full_name || payload.name;
    const rawAvatar = payload.avatar_url !== undefined ? payload.avatar_url : payload.avatar;
    const newAvatar = rawAvatar !== undefined ? sanitizeAvatar(rawAvatar) : undefined;
    const newDept = payload.department;
    const newYear = payload.year_of_study || payload.year;

    setCachedProfile(targetUserId, {
      name: newName,
      avatar: newAvatar,
      department: newDept,
      year: newYear,
    });

    // 1. Update currentUser if matching
    setCurrentUser((prev) => {
      if (!prev || !prev.id) return prev;
      if (String(prev.id).trim().toLowerCase() !== targetUserId) return prev;
      const updated = { ...prev };
      if (newName) {
        updated.name = newName;
        updated.full_name = newName;
      }
      if (newAvatar !== undefined) {
        updated.avatar = newAvatar;
      }
      if (newDept !== undefined) {
        updated.department = newDept;
      }
      if (newYear !== undefined) {
        updated.year = newYear;
        updated.year_of_study = newYear;
      }
      try {
        localStorage.setItem('srmart_auth_session', JSON.stringify(updated));
      } catch (e) { }
      return updated;
    });

    // 2. Update products in state and localStorage
    setProducts((prev) => {
      let anyChanged = false;
      const next = prev.map((p) => {
        const sId = String(p.seller_id || p.seller?.id || '').trim().toLowerCase();
        if (sId && sId === targetUserId) {
          anyChanged = true;
          const currentSeller = p.seller || {};
          return {
            ...p,
            seller: {
              ...currentSeller,
              name: newName || currentSeller.name || currentSeller.full_name,
              full_name: newName || currentSeller.full_name || currentSeller.name,
              avatar: newAvatar !== undefined ? newAvatar : currentSeller.avatar,
              avatar_url: newAvatar !== undefined ? newAvatar : (currentSeller.avatar_url || currentSeller.avatar),
              department: newDept !== undefined ? newDept : currentSeller.department,
              year: newYear !== undefined ? newYear : (currentSeller.year || currentSeller.year_of_study),
              year_of_study: newYear !== undefined ? newYear : (currentSeller.year_of_study || currentSeller.year),
            },
          };
        }
        return p;
      });

      if (anyChanged) {
        saveProductsToLocalStorage(next);
      }
      return anyChanged ? next : prev;
    });

    // 3. Update activeChatProduct if owned by target user
    setActiveChatProduct((prev) => {
      if (!prev) return prev;
      const sId = String(prev.seller_id || prev.seller?.id || '').trim().toLowerCase();
      if (sId && sId === targetUserId) {
        const currentSeller = prev.seller || {};
        return {
          ...prev,
          seller: {
            ...currentSeller,
            name: newName || currentSeller.name || currentSeller.full_name,
            full_name: newName || currentSeller.full_name || currentSeller.name,
            avatar: newAvatar !== undefined ? newAvatar : currentSeller.avatar,
            avatar_url: newAvatar !== undefined ? newAvatar : (currentSeller.avatar_url || currentSeller.avatar),
            department: newDept !== undefined ? newDept : currentSeller.department,
            year: newYear !== undefined ? newYear : (currentSeller.year || currentSeller.year_of_study),
            year_of_study: newYear !== undefined ? newYear : (currentSeller.year_of_study || currentSeller.year),
          },
        };
      }
      return prev;
    });

    // 4. Update conversations in state (both seller and buyer roles)
    setConversations((prev) => {
      let anyChanged = false;
      const next = prev.map((conv) => {
        let changed = false;
        const patch = { ...conv };

        // Seller match
        const sId = String(conv.sellerId || conv.seller?.id || '').trim().toLowerCase();
        if (sId && sId === targetUserId) {
          changed = true;
          if (newName) patch.sellerName = newName;
          if (newAvatar !== undefined) patch.sellerAvatar = newAvatar;
          if (newDept !== undefined) patch.sellerDepartment = newDept;
          if (newYear !== undefined) patch.sellerYear = newYear;
          if (patch.seller) {
            patch.seller = {
              ...patch.seller,
              name: newName || patch.seller.name || patch.seller.full_name,
              full_name: newName || patch.seller.full_name || patch.seller.name,
              avatar: newAvatar !== undefined ? newAvatar : patch.seller.avatar,
              avatar_url: newAvatar !== undefined ? newAvatar : patch.seller.avatar_url,
              department: newDept !== undefined ? newDept : patch.seller.department,
              year: newYear !== undefined ? newYear : patch.seller.year,
              year_of_study: newYear !== undefined ? newYear : patch.seller.year_of_study,
            };
          }
        }

        // Buyer match
        const bId = String(conv.buyerId || conv.buyer?.id || '').trim().toLowerCase();
        if (bId && bId === targetUserId) {
          changed = true;
          if (newName) patch.buyerName = newName;
          if (newAvatar !== undefined) patch.buyerAvatar = newAvatar;
          if (newDept !== undefined) patch.buyerDepartment = newDept;
          if (newYear !== undefined) patch.buyerYear = newYear;
          if (patch.buyer) {
            patch.buyer = {
              ...patch.buyer,
              name: newName || patch.buyer.name || patch.buyer.full_name,
              full_name: newName || patch.buyer.full_name || patch.buyer.name,
              avatar: newAvatar !== undefined ? newAvatar : patch.buyer.avatar,
              avatar_url: newAvatar !== undefined ? newAvatar : patch.buyer.avatar_url,
              department: newDept !== undefined ? newDept : patch.buyer.department,
              year: newYear !== undefined ? newYear : patch.buyer.year,
              year_of_study: newYear !== undefined ? newYear : patch.buyer.year_of_study,
            };
          }
        }

        if (changed) anyChanged = true;
        return changed ? patch : conv;
      });

      return anyChanged ? next : prev;
    });

    // 5. Update viewingProfile modal if open for this user
    setViewingProfile((prev) => {
      if (!prev) return prev;
      const vId = String(prev.id || '').trim().toLowerCase();
      if (vId && vId === targetUserId) {
        return {
          ...prev,
          name: newName || prev.name,
          avatar: newAvatar !== undefined ? newAvatar : prev.avatar,
          department: newDept !== undefined ? newDept : prev.department,
          year: newYear !== undefined ? newYear : prev.year,
        };
      }
      return prev;
    });
  };

  // Cross-device sync: refresh the server-authoritative inbox on focus / visibility / reconnect
  useEffect(() => {
    if (!isSupabaseConfigured || !currentUser?.id) return;
    let lastRun = 0;
    const refresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastRun < 1200) return;
      lastRun = now;
      chatService.getConversations(currentUser.id).then((fresh) => {
        if (Array.isArray(fresh) && fresh.__fromServer) mergeConversations(fresh);
      }).catch(() => { });
      notificationService.getNotifications(currentUser.id, 20).then((notifs) => {
        if (Array.isArray(notifs)) {
          setNotifications((prev) => {
            const notifMap = new Map();
            // Server rows are authoritative
            notifs.forEach((n) => notifMap.set(String(n.id), n));
            // Keep pending optimistic entries
            prev.forEach((n) => {
              if (!notifMap.has(String(n.id))) notifMap.set(String(n.id), n);
            });
            return Array.from(notifMap.values());
          });
        }
      }).catch(() => { });
    };
    // Notifications arrive live via private WebSocket channel.
    // Refresh only runs if returning online after a network disconnection.
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('online', refresh);
    };
  }, [currentUser?.id]);

  // Realtime cross-tab & multi-window instant synchronization
  useEffect(() => {
    const recentSyncEvents = new Map();
    const applyIncomingListingSync = (data) => {
      if (!data || !data.action) return;
      const dedupKey = `${data.action}:${data.listingId || data.listing?.id || ''}:${data.status || ''}:${data.ts || ''}`;
      const nowTick = Date.now();
      const prevTick = recentSyncEvents.get(dedupKey);
      if (prevTick && nowTick - prevTick < 150) return;
      recentSyncEvents.set(dedupKey, nowTick);
      if (recentSyncEvents.size > 50) {
        for (const [k, t] of recentSyncEvents.entries()) {
          if (nowTick - t > 2000) recentSyncEvents.delete(k);
        }
      }
      if (data.action === 'INSERT' && data.listing) {
        setProducts((prev) => {
          if (prev.some((p) => p.id === data.listing.id || p.slug === data.listing.slug)) {
            return prev.map((p) => (p.id === data.listing.id || p.slug === data.listing.slug) ? { ...p, ...data.listing } : p);
          }
          const next = [data.listing, ...prev];
          saveProductsToLocalStorage(next);
          return next;
        });
        try {
          window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
        } catch (e) { }
      } else if (data.action === 'UPDATE' && data.listing) {
        setProducts((prev) => {
          const next = prev.map((p) =>
            p.id === data.listing.id || p.slug === data.listing.slug
              ? { ...p, ...data.listing }
              : p
          );
          saveProductsToLocalStorage(next);
          return next;
        });
        try {
          window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
        } catch (e) { }
      } else if (data.action === 'STATUS' && data.listingId) {
        const existingItem = (productsRef.current || []).find((p) => p && (p.id === data.listingId || p.slug === data.listingId));
        const prevStatus = existingItem?.status;
        if (prevStatus && prevStatus !== data.status) {
          if (prevStatus === 'available' && data.status === 'sold') {
            updateTotalListingsCount((prev) => Math.max(0, prev - 1));
          } else if (prevStatus !== 'available' && data.status === 'available') {
            updateTotalListingsCount((prev) => prev + 1);
          }
        }
        const nowIso = new Date().toISOString();
        const autoDeleteIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        setProducts((prev) => {
          const next = prev.map((p) =>
            p.id === data.listingId || p.slug === data.listingId
              ? {
                ...p,
                status: data.status,
                sold_at: data.sold_at !== undefined ? data.sold_at : (data.status === 'sold' ? (p.sold_at || nowIso) : null),
                auto_delete_at: data.auto_delete_at !== undefined ? data.auto_delete_at : (data.status === 'sold' ? (p.auto_delete_at || autoDeleteIso) : null),
              }
              : p
          );
          saveProductsToLocalStorage(next);
          return next;
        });
        try {
          window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
        } catch (e) { }
      } else if (data.action === 'DELETE' && data.listingId) {
        const existingItem = (productsRef.current || []).find((p) => p && (p.id === data.listingId || p.slug === data.listingId));
        if (existingItem?.status === 'available') {
          updateTotalListingsCount((prev) => Math.max(0, prev - 1));
        }
        markListingAsDeletedLocal(data.listingId);
        setProducts((prev) => {
          const next = prev.filter((p) => p.id !== data.listingId && p.slug !== data.listingId);
          saveProductsToLocalStorage(next);
          return next;
        });
        setSessionFeedProducts((prev) => prev.filter((p) => p.id !== data.listingId && p.slug !== data.listingId));
        setSavedProductIds((prev) => prev.filter((id) => id !== data.listingId));
        setConversations((prev) => {
          const next = prev.map((c) => {
            if (c.productId === data.listingId || String(c.productId) === String(data.listingId)) {
              return {
                ...c,
                isItemDeleted: true,
                itemDeleted: true,
                productImage: null,
                productPrice: null,
                status: 'deleted',
              };
            }
            return c;
          });
          chatService.setStoredConversations(currentUser?.id, next);
          return next;
        });
        try {
          window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
        } catch (e) { }
      } else if (data.action === 'REFRESH') {
        refreshListings(true);
      }
    };

    const handleStorageChange = (e) => {
      const userKey = currentUser?.id ? `srmart_conversations_${currentUser.id}` : null;
      if (e.key === (userKey || 'srmart_conversations') && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const uidStr = currentUser?.id ? String(currentUser.id) : null;
            const filtered = uidStr
              ? parsed.filter((c) => !c || !c.id || String(c.buyerId || '') === uidStr || String(c.sellerId || '') === uidStr || String(c.id).startsWith('draft-'))
              : parsed;
            mergeConversations(filtered);
          }
        } catch { }
      }
      if (e.key === PRODUCTS_STORAGE_KEY && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) {
            setProducts((prev) => (areProductListsEqual(prev, parsed) ? prev : parsed));
          }
        } catch { }
      }
      if (e.key === 'srmart_saved_product_ids' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) setSavedProductIds(parsed);
        } catch { }
      }
      if (e.key === 'srmart_notifications' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (Array.isArray(parsed)) setNotifications(parsed);
        } catch { }
      }
      if (e.key === 'srmart_listings_ping' && e.newValue) {
        try {
          const data = JSON.parse(e.newValue);
          applyIncomingListingSync(data);
        } catch (err) { }
      }
    };

    let bc = null;
    let listingsBc = null;

    try {
      listingsBc = new BroadcastChannel('srmart_listings_sync_channel');
      listingsBc.onmessage = (event) => {
        applyIncomingListingSync(event.data);
      };
    } catch { }

    try {
      bc = new BroadcastChannel('srmart_chat_sync_channel');
      bc.onmessage = (event) => {
        if (event.data?.type === 'NEW_CHAT_MESSAGE' || event.data?.type === 'SYNC_CONVERSATIONS') {
          if (event.data?.targetUserId && currentUser?.id && String(event.data.targetUserId) !== String(currentUser.id)) {
            return;
          }
          if (currentUser?.id && isSupabaseConfigured) {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
              refreshConvsDebouncedRef.current?.(true);
            }
          }
        } else if (event.data?.type === 'MESSAGES_READ') {
          const convId = event.data.conversationId;
          const readerId = event.data.readerId ? String(event.data.readerId) : null;
          const myId = currentUser?.id ? String(currentUser.id) : null;
          if (!readerId) return;

          const upToTimestamp = event.data.upToTimestamp;
          const upToTsNum = upToTimestamp ? new Date(upToTimestamp).getTime() : Infinity;
          const isOwnDevice = event.data.isOwnDevice || Boolean(myId && readerId.toLowerCase() === myId.toLowerCase());

          if (isOwnDevice) {
            if (convId) {
              setConversations((prev) =>
                prev.map((c) =>
                  String(c.id) === String(convId)
                    ? applyIncomingReadBoundary(c, myId, upToTimestamp, event.data.upToMessageId)
                    : c
                )
              );
            }
            return;
          }

          if (convId) {
            setConversations((prev) =>
              prev.map((c) =>
                String(c.id) === String(convId)
                  ? {
                    ...c,
                    messages: (c.messages || []).map((m) => {
                      const isSentByMe = String(m.sender_id) === String(currentUser?.id) || m.sender === 'me';
                      if (!isSentByMe) return m;
                      const mTime = new Date(m.createdAt || m.created_at || m.time || 0).getTime();
                      if (mTime <= upToTsNum) {
                        return { ...m, read: true };
                      }
                      return m;
                    }),
                  }
                  : c
              )
            );
          }
        } else if (event.data?.type === 'UNSEND_MESSAGE') {
          const unsendMsgId = String(event.data.messageId || '');
          const targetConvId = String(event.data.conversationId || '');
          const newLastMsg = event.data.lastMessage ?? '';
          const newLastTime = event.data.lastTime;
          const hasRemaining = event.data.hasRemaining ?? false;
          const payloadUnreadCount = event.data.unreadCount;

          if (unsendMsgId) {
            chatService.rememberUnsentMessageId(unsendMsgId);
            chatService.purgeMessageFromAllCaches(unsendMsgId, currentUser?.id);
          }

          if (unsendMsgId || targetConvId) {
            setConversations((prev) =>
              prev
                .map((conv) => {
                  const matches =
                    (targetConvId && String(conv.id) === targetConvId) ||
                    (conv.messages && conv.messages.some((m) => String(m.id) === unsendMsgId || (m.clientMsgId && String(m.clientMsgId) === unsendMsgId)));

                  if (matches) {
                    const currentMsgs = conv.messages || [];
                    const updatedMsgs = currentMsgs.filter((m) => {
                      if (!m) return false;
                      if (String(m.id) === unsendMsgId || (m.clientMsgId && String(m.clientMsgId) === unsendMsgId)) return false;
                      if (m.text === '[UNSENT]' || m.text?.startsWith?.('[UNSENT]')) return false;
                      return true;
                    });

                    const isActivelyOpen = isViewingConversation(String(conv.id));
                    if (!hasRemaining || (!newLastMsg && updatedMsgs.length === 0)) {
                      if (!isActivelyOpen) {
                        return null; // Totally remove from inbox when not currently viewing
                      }
                    }

                    const prevCount = Number(conv.unreadCount || (conv.unread ? 1 : 0));
                    let finalUnreadCount = 0;
                    if (isActivelyOpen || !hasRemaining || (!newLastMsg && updatedMsgs.length === 0)) {
                      finalUnreadCount = 0;
                    } else if (typeof payloadUnreadCount === 'number') {
                      finalUnreadCount = payloadUnreadCount;
                    } else if (updatedMsgs.length > 0) {
                      const unreadMsgs = updatedMsgs.filter(
                        (m) => String(m.sender_id) !== String(currentUser?.id) && m.sender !== 'me' && !m.read
                      );
                      finalUnreadCount = Math.max(unreadMsgs.length, Math.max(0, prevCount - 1));
                    } else {
                      finalUnreadCount = Math.max(0, prevCount - 1);
                    }

                    let snippet = newLastMsg;
                    let formattedTime = newLastTime ? formatTimeAmPm(newLastTime) : (conv.lastTime || 'Recently');
                    if (!snippet && updatedMsgs.length > 0) {
                      const lastMsg = updatedMsgs[updatedMsgs.length - 1];
                      const parsed = lastMsg ? chatService.parseMessageContent(lastMsg.text) : null;
                      snippet = parsed ? (parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '')) : '';
                      formattedTime = lastMsg?.time || formattedTime;
                    } else if (!snippet && !hasRemaining && updatedMsgs.length === 0) {
                      snippet = '';
                    }

                    return {
                      ...conv,
                      lastMessage: snippet,
                      lastTime: formattedTime,
                      messages: updatedMsgs,
                      unread: finalUnreadCount > 0,
                      unreadCount: finalUnreadCount,
                    };
                  }
                  return conv;
                })
                .filter(Boolean)
            );

            if (unsendMsgId) {
              setNotifications(prev => prev.filter(n =>
                String(n.messageId || n.message_id) !== unsendMsgId &&
                String(n.id) !== unsendMsgId && String(n.id) !== `notif-msg-${unsendMsgId}`
              ));
            }
          }
        } else if (event.data?.type === 'PROFILE_UPDATED') {
          applyLiveProfileUpdate(event.data);
        } else if (event.data?.type === 'SPAM_CONVERSATION_UPDATED') {
          const targetConvId = event.data.conversationId ? String(event.data.conversationId) : null;
          if (targetConvId) {
            if (event.data.action === 'mark') {
              setSpamConvIds((prev) => (prev.some((id) => String(id) === targetConvId) ? prev : [...prev, targetConvId]));
            } else if (event.data.action === 'unmark') {
              setSpamConvIds((prev) => prev.filter((id) => String(id) !== targetConvId));
            }
          }
        }
      };
    } catch { }

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      if (bc) bc.close();
      if (listingsBc) listingsBc.close();
    };
  }, [currentUser?.id]);

  // Helper to load user profile, saved items, & conversations
  const syncUserData = async (sessionUser, includeMyListings = false) => {
    if (!sessionUser) {
      setCurrentUser(null);
      setSavedProductIds([]);
      setConversations([]);
      setNotifications([]);
      return;
    }

    // Never wipe a cached session when the browser is offline — wait for 'online' event to re-sync
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return null;
    }

    let profile = null;
    try {
      profile = await authService.getProfile(sessionUser.id);
    } catch (err) {
      console.warn('Profile fetch warning:', err);
    }

    const isNetworkErr = (err) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
      const msg = String(err?.message || err || '').toLowerCase();
      return !err?.status && (msg.includes('failed to fetch') || msg.includes('network') || msg.includes('load failed') || msg.includes('abort') || msg.includes('timeout'));
    };

    if (!profile) {
      try {
        const { data: authData, error: authErr } = await supabase.auth.getUser();
        if (authErr && isNetworkErr(authErr)) {
          return null;
        }
        const isConfirmedInvalid = Boolean(
          (!authErr && !authData?.user) ||
          authErr?.status === 401 ||
          authErr?.status === 403 ||
          authErr?.code === 'user_not_found'
        );
        if (isConfirmedInvalid) {
          try { await authService.signOut(); } catch (e) { }
          setCurrentUser(null);
          lastSyncedUserRef.current = null;
          try { localStorage.removeItem('srmart_auth_session'); } catch (e) { }
          return null;
        }
        profile = await authService.ensureProfile(sessionUser);
      } catch (err) {
        if (isNetworkErr(err)) return null;
        console.warn('Profile creation warning:', err);
      }
    }

    if (!profile) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return null;
      }
      return null;
    }

    const isSuspended = sessionUser?.email ? await authService.isEmailSuspended(sessionUser.email) : false;
    if (isSuspended || profile?.is_suspended) {
      try { await authService.signOut(); } catch (e) { }
      setCurrentUser(null);
      lastSyncedUserRef.current = null;
      try {
        localStorage.removeItem('srmart_auth_session');
      } catch (e) { }
      throw new Error('Your account has been suspended for violating community guidelines. Please contact campus support.');
    }

    // Security: Reject unconfirmed email users from being synced as active currentUser
    const isProviderGoogle = sessionUser.app_metadata?.provider === 'google' || sessionUser.identities?.some((id) => id.provider === 'google');
    const isConfirmed = Boolean(sessionUser.email_confirmed_at || sessionUser.confirmed_at || isProviderGoogle);
    if (!isConfirmed) {
      try { await authService.signOut(); } catch (e) { }
      setCurrentUser(null);
      lastSyncedUserRef.current = null;
      try {
        localStorage.removeItem('srmart_auth_session');
      } catch (e) { }
      throw new Error('Your email address has not been confirmed yet. Please click the activation link sent to your email before signing in.');
    }

    const emailName = sessionUser.email ? sessionUser.email.split('@')[0] : 'Student';
    const fallbackName = emailName.charAt(0).toUpperCase() + emailName.slice(1);

    let rawAvatar = sanitizeAvatar(profile?.avatar_url);

    let rawDept = profile?.department || sessionUser.user_metadata?.department || '';
    if (rawDept === 'Engineering' || rawDept === '—') rawDept = '';
    let userDept = rawDept;
    if (userDept === 'Management / MBA' || userDept === 'Management') userDept = 'MBA';
    if (userDept === 'Aerospace / Automotive') userDept = 'Aerospace';
    if (userDept === 'Computer Science & Eng (CSE)' || userDept === 'Computer Science' || userDept === 'CSE') userDept = 'CTech Department';

    let rawYear = profile?.year_of_study || sessionUser.user_metadata?.year_of_study || '';
    if (rawYear === 'Student' || rawYear === '—') rawYear = '';
    let userYear = rawYear;
    if (userYear === 'Postgraduate / M.Tech / MBA' || userYear === 'Post Graduate') userYear = 'Postgraduate';
    if (userYear === 'PhD / Scholar') userYear = 'PhD';

    const userObj = {
      id: sessionUser.id,
      name: profile?.full_name || sessionUser.user_metadata?.full_name || fallbackName,
      email: sessionUser.email,
      year: userYear,
      department: userDept,
      avatar: rawAvatar,
    };

    setCurrentUser(userObj);

    // If user arrived from Google Auth and has unconfigured or default department/year,
    // take them directly to MySpace with Edit Profile opened so they can pick their real details
    const isGoogleAuth =
      sessionUser.app_metadata?.provider === 'google' ||
      sessionUser.identities?.some((id) => id.provider === 'google') ||
      (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('srmart_pending_google_auth') === 'true');

    const isProfileIncomplete =
      !userObj.department ||
      userObj.department === 'Engineering' ||
      userObj.department === '—' ||
      !userObj.year ||
      userObj.year === 'Student' ||
      userObj.year === '—';

    if (isGoogleAuth) {
      try {
        sessionStorage.removeItem('srmart_pending_google_auth');
      } catch (e) { }

      if (isProfileIncomplete) {
        setTimeout(() => {
          if (typeof window !== 'undefined' && (window.location.pathname !== '/myspace' || !window.location.search.includes('edit=true'))) {
            window.history.pushState({}, '', '/myspace?edit=true');
            window.dispatchEvent(new PopStateEvent('popstate'));
          }
        }, 150);
      }
    }

    try {
      const lastConvsSync = Number(localStorage.getItem(`srmart_convs_synced_${sessionUser.id}`) || '0');
      const cachedConvsRaw = localStorage.getItem(`srmart_conversations_${sessionUser.id}`);
      const hasFreshConvs = Boolean(cachedConvsRaw && (Date.now() - lastConvsSync < 5 * 60 * 1000));

      const [userConvs, userNotifs, myListings, rawSavedIds] = await Promise.all([
        hasFreshConvs ? Promise.resolve(null) : chatService.getConversations(sessionUser.id).then((convs) => {
          try { localStorage.setItem(`srmart_convs_synced_${sessionUser.id}`, String(Date.now())); } catch (e) { }
          return convs;
        }).catch(() => null),
        notificationService.getNotifications(sessionUser.id, 20),
        includeMyListings ? listingService.getMyListings(sessionUser.id, true).catch(() => []) : Promise.resolve(null),
        savedService.getSavedListingIds(sessionUser.id, true).then((ids) => {
          safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, `srmart_saved_synced_${sessionUser.id}`, Date.now());
          return ids;
        }).catch(() => null),
      ]);
      const savedIds = Array.isArray(rawSavedIds) ? rawSavedIds.map((id) => String(id)).filter(Boolean) : null;
      if (savedIds !== null) {
        const savedSet = new Set(savedIds);
        const prevSavedSnapshot = Array.isArray(savedProductIdsRef.current)
          ? savedProductIdsRef.current.map(String)
          : [];
        // Strictly synchronize savedProductIds with valid saved items from server
        setSavedProductIds(savedIds);
        safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, 'srmart_saved_product_ids', JSON.stringify(savedIds));
        savedProductIdsRef.current = savedIds;

        setProducts((prev) => {
          const prevSavedSet = new Set(prevSavedSnapshot);
          const toEvict = new Set(
            Array.from(prevSavedSet).filter((id) => !savedSet.has(id))
          );
          let baseList = prev || [];
          if (toEvict.size > 0) {
            baseList = baseList.filter((p) => {
              const pIdStr = String(p?.id || '');
              const sId = p?.seller?.id || p?.seller_id;
              const isUserOwned = Boolean(sId && String(sId) === String(sessionUser.id));
              if (isUserOwned || p?.status === 'available') return true;
              return !toEvict.has(pIdStr);
            });
          }

          if (Array.isArray(myListings) && myListings.length > 0) {
            const map = new Map();
            baseList.forEach((p) => { if (p?.id) map.set(String(p.id), p); });
            myListings.forEach((p) => {
              if (p?.id) {
                const key = String(p.id);
                const prevItem = map.get(key) || {};
                map.set(key, { ...prevItem, ...p });
              }
            });
            baseList = Array.from(map.values());
          }

          if (areProductListsEqual(prev, baseList)) return prev;
          saveProductsToLocalStorage(baseList);
          return baseList;
        });
      } else if (Array.isArray(myListings) && myListings.length > 0) {
        setProducts((prev) => {
          const map = new Map();
          (prev || []).forEach((p) => { if (p?.id) map.set(String(p.id), p); });
          myListings.forEach((p) => {
            if (p?.id) {
              const key = String(p.id);
              const prevItem = map.get(key) || {};
              map.set(key, { ...prevItem, ...p });
            }
          });
          const baseList = Array.from(map.values());
          if (areProductListsEqual(prev, baseList)) return prev;
          saveProductsToLocalStorage(baseList);
          return baseList;
        });
      }
      if (Array.isArray(userConvs)) {
        userConvs.__fromServer = true;
        userConvs.__userId = String(sessionUser.id);
        if (userConvs.length === 0) {
          setConversations([]);
          try {
            localStorage.setItem(`srmart_conversations_${sessionUser.id}`, '[]');
          } catch (e) { }
        } else {
          mergeConversations(userConvs);
        }
      }
      if (userNotifs) setNotifications(userNotifs);
    } catch (err) {
      console.warn('User sub-data sync warning:', err);
    }
    return userObj;
  };

  // Supabase Auth & Initial Data Fetching
  const isInitialBootDoneRef = useRef(false);
  const lastSyncedUserRef = useRef(null);
  const lastSyncTimeRef = useRef(Date.now());
  const authRecoveryChannelRef = useRef(null);

  const handleBystanderRecoveryDisruption = useCallback((targetUserId, targetEmail) => {
    const isTabInRecovery =
      typeof sessionStorage !== 'undefined' && (
        sessionStorage.getItem('isRecoveryTabOwner') === 'true' ||
        sessionStorage.getItem('isPasswordRecovery') === 'true'
      );
    if (isTabInRecovery) return; // Tab is the recovery owner, don't disrupt it!

    const prevLoggedInUserId = lastSyncedUserRef.current || currentUserRef.current?.id;
    const prevLoggedInEmail = (currentUserRef.current?.email || '').trim().toLowerCase();
    const cleanTargetEmail = (targetEmail || '').trim().toLowerCase();

    // If another user is logged in here, do not clear their session for someone else's password reset
    if (prevLoggedInUserId && targetUserId && String(prevLoggedInUserId).toLowerCase() !== String(targetUserId).toLowerCase()) {
      return;
    }
    if (prevLoggedInEmail && cleanTargetEmail && prevLoggedInEmail !== cleanTargetEmail) {
      return;
    }

    setIsPasswordRecoveryMode(false);
    try {
      sessionStorage.removeItem('isPasswordRecovery');
      sessionStorage.removeItem('isRecoveryTabOwner');
    } catch (e) { }

    // In bystander tabs, ALWAYS ensure currentUser is null so it never auto-logs in!
    setCurrentUser(null);
    lastSyncedUserRef.current = null;

    // Bystander tabs must NOT be redirected to /login or show update password!
    if (prevLoggedInUserId) {
      clearAccountScopedState(prevLoggedInUserId);

      showToast({
        type: 'warning',
        title: 'Session Expired',
        message: 'Your previous session has expired. You have been safely signed out.',
      });
    }
  }, [showToast]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setIsAppInitializing(false);
      return;
    }

    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        authRecoveryChannelRef.current = new BroadcastChannel('srmart_auth_recovery_channel');
        authRecoveryChannelRef.current.onmessage = (msg) => {
          if (msg.data?.type === 'PASSWORD_RECOVERY_STARTED' || msg.data?.type === 'PASSWORD_RECOVERY_ENDED') {
            handleBystanderRecoveryDisruption(msg.data.userId, msg.data.email);
          }
        };
      }
    } catch (e) { }

    const initAuthAndData = async () => {
      try {
        setLoading(true);

        const hash = (typeof window !== 'undefined' ? window.location.hash : '') || '';
        const search = (typeof window !== 'undefined' ? window.location.search : '') || '';
        const urlParams = new URLSearchParams(search);
        const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);
        const hasUrlError = Boolean(
          urlParams.get('error') || hashParams.get('error') ||
          urlParams.get('error_code') || hashParams.get('error_code')
        );
        const isUrlOtpExpired =
          hashParams.get('error_code') === 'otp_expired' ||
          urlParams.get('error_code') === 'otp_expired' ||
          (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('expired');

        const isRecoveryContext =
          search.includes('type=recovery') || hash.includes('type=recovery') ||
          urlParams.get('error_code') === 'otp_expired' || hashParams.get('error_code') === 'otp_expired' ||
          (hashParams.get('error_description') || urlParams.get('error_description') || '').toLowerCase().includes('otp');

        if (hasUrlError && isRecoveryContext) {
          const expMsg = isUrlOtpExpired
            ? 'Your password reset link has expired (valid for 1 hour only). Please request a new one.'
            : 'This password reset link has already been used or is expired. Please sign in or request a new one.';
          sessionStorage.setItem('srmart_login_flash_error', expMsg);
          clearRecoveryInProgress();
          sessionStorage.removeItem('isPasswordRecovery');
          sessionStorage.removeItem('recoveryEmail');
          localStorage.removeItem('srmart_active_recovery_token');
          localStorage.removeItem('srmart_active_recovery_session');
          setIsPasswordRecoveryMode(false);
          clearAccountScopedState(lastSyncedUserRef.current);
          setCurrentUser(null);
          lastSyncedUserRef.current = null;
          showToast({
            type: 'error',
            title: isUrlOtpExpired ? 'Reset Link Expired' : 'Link Already Used',
            message: expMsg,
          });
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState(null, '', '/login');
            window.dispatchEvent(new Event('popstate'));
          }
          setLoading(false);
          setIsAppInitializing(false);
          return;
        } else if (hasUrlError) {
          const oauthErr = hashParams.get('error_description') || urlParams.get('error_description') || 'Google sign-in was cancelled or could not be completed. Please try again.';
          sessionStorage.setItem('srmart_login_flash_error', oauthErr);
          if (typeof window !== 'undefined' && window.history?.replaceState) {
            window.history.replaceState(null, '', '/login');
            window.dispatchEvent(new Event('popstate'));
          }
          setLoading(false);
          setIsAppInitializing(false);
          return;
        }

        const hasTabRecoveryIntent =
          hash.includes('type=recovery') ||
          search.includes('type=recovery') ||
          urlParams.get('type') === 'recovery' ||
          hashParams.get('type') === 'recovery' ||
          (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('isRecoveryTabOwner') === 'true' || sessionStorage.getItem('isPasswordRecovery') === 'true'));

        // Fast-path when device has no network: never hang splash or wipe cached auth
        const withTimeout = (promise, ms, timeoutVal) =>
          Promise.race([
            promise,
            new Promise((resolve) => setTimeout(() => resolve(timeoutVal), ms))
          ]);

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setIsOnline(false);
          if (!products || products.length === 0) {
            setListingsError('No internet connection. Please check your Wi-Fi or mobile data and try again.');
          }
          setLoading(false);
          setIsAppInitializing(false);
          isInitialBootDoneRef.current = true;
          return;
        }

        const rejectOnTimeout = (promise, ms, label = 'Network request timed out') =>
          Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms))
          ]);

        // Start public catalog prefetch immediately in parallel with authSession so boot doesn't pay sequential roundtrips
        const lastSyncIso = localStorage.getItem('srmart_last_sync_iso');
        const hasCachedProducts = Array.isArray(products) && products.length > 0;
        const earlyCatalogPromise = (
          hasCachedProducts && lastSyncIso
            ? Promise.all([
                rejectOnTimeout(listingService.getDeltaListings(lastSyncIso), 8500),
                rejectOnTimeout(listingService.getActiveListingIds(), 8500).catch(() => null),
              ]).then(([delta, ids]) => ({ deltaResult: delta, activeIds: ids, earlyListingsRes: null }))
            : rejectOnTimeout(listingService.getListings({
                page: 1,
                limit: 50,
                status: 'available',
                bypassCache: false,
              }), 8500).then(earlyListingsRes => ({ earlyListingsRes }))
        ).catch((err) => ({ __error: err }));

        // Fetch auth session with bounded timeout so slow/dead mobile networks don't hang splash
        const SESSION_TIMEOUT = Symbol('session_timeout');
        const sessionResult = await withTimeout(authService.getSession(), 3500, SESSION_TIMEOUT);
        const session = sessionResult === SESSION_TIMEOUT ? null : sessionResult;
        if (sessionResult === SESSION_TIMEOUT) {
          console.warn('Auth session check timed out during boot; preserving local state.');
        } else if (session?.user) {
          const isGoogleUser =
            session.user.app_metadata?.provider === 'google' ||
            session.user.identities?.some((id) => id.provider === 'google');

          if (isGoogleUser) {
            cleanRecoveryFlagsForNormalLogin();
          }

          const recoveryProgress = getRecoveryInProgress();
          const isGlobalRecoveryActive = Boolean(
            recoveryProgress ||
            (typeof localStorage !== 'undefined' && (
              localStorage.getItem('srmart_active_recovery_token') ||
              localStorage.getItem('srmart_active_recovery_session') ||
              localStorage.getItem('srmart_recovery_in_progress')
            ))
          );

          const hasAuthSession = Boolean(
            typeof localStorage !== 'undefined' &&
            localStorage.getItem('srmart_auth_session')
          );

          if (!hasTabRecoveryIntent && !isGoogleUser && (!hasAuthSession || isRecoverySession(session) || isGlobalRecoveryActive)) {
            // Bystander tab: DO NOT log in! Keep guest state clean!
            setCurrentUser(null);
            lastSyncedUserRef.current = null;
            setIsPasswordRecoveryMode(false);
            setLoading(false);
            setIsAppInitializing(false);
            return;
          }

          const isRecovery = !isGoogleUser && (isRecoverySession(session) || hasTabRecoveryIntent);

          if (isRecovery) {
            const nowSec = Math.floor(Date.now() / 1000);
            const tokenSig = getTokenSignature(session.access_token);
            const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
            const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
            const jwt = decodeJwtPayload(session.access_token);
            const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_recovery_link_timestamp') : null);
            const userEmail = (session?.user?.email || '').toLowerCase();
            const latestReqTime = Number(
              (userEmail && localStorage.getItem(`srmart_recovery_requested_${userEmail}`)) ||
              localStorage.getItem('srmart_latest_recovery_request_time') ||
              0
            );
            const linkTime = Number(reqParam || 0);
            const isSuperseded = Boolean(latestReqTime > 0 && linkTime > 0 && linkTime < latestReqTime - 45000);
            const isExpired = (session.expires_at && nowSec > session.expires_at) ||
              (jwt?.iat && (nowSec - jwt.iat > 3600)) ||
              isSuperseded;
            const isAlreadyConsumed = Boolean(localStorage.getItem(usedTokenKey));

            if (isAlreadyConsumed || isExpired) {
              const expMsg = isExpired
                ? 'Your password reset link has expired (valid for 1 hour only). Please request a new one.'
                : 'This password reset link has already been used. Please request a new one.';
              clearRecoveryInProgress();
              try { authRecoveryChannelRef.current?.postMessage({ type: 'PASSWORD_RECOVERY_ENDED' }); } catch (e) { }
              try {
                await supabase.auth.signOut({ scope: 'local' });
              } catch (e) {
                try { await supabase.auth.signOut({ scope: 'local' }); } catch (err) { }
              }
              clearAccountScopedState(lastSyncedUserRef.current);
              setCurrentUser(null);
              lastSyncedUserRef.current = null;
              localStorage.removeItem('srmart_auth_session');
              localStorage.removeItem('srmart_active_recovery_token');
              localStorage.removeItem('srmart_active_recovery_session');
              sessionStorage.removeItem('isPasswordRecovery');
              sessionStorage.removeItem('recoveryEmail');
              const hasUrlRecovery =
                hash.includes('type=recovery') ||
                search.includes('type=recovery') ||
                urlParams.get('type') === 'recovery' ||
                hashParams.get('type') === 'recovery';

              if (hasUrlRecovery) {
                sessionStorage.setItem('srmart_login_flash_error', expMsg);
                showToast({
                  type: 'error',
                  title: isExpired ? 'Reset Link Expired' : 'Link Already Used',
                  message: expMsg,
                });
              }
              if (typeof window !== 'undefined' && window.history?.replaceState) {
                window.history.replaceState(null, '', '/login');
                window.dispatchEvent(new Event('popstate'));
              }
              setIsPasswordRecoveryMode(false);
              setLoading(false);
              setIsAppInitializing(false);
              return;
            }

            // CRITICAL TAB ISOLATION (Industry Standard Architecture):
            // Only tabs with explicit recovery intent enter recovery UI mode.
            // Bystander tabs keep browsing without being hijacked.
            if (hasTabRecoveryIntent) {
              try {
                sessionStorage.setItem('isRecoveryTabOwner', 'true');
                sessionStorage.setItem('isPasswordRecovery', 'true');
                if (session.user.email) {
                  sessionStorage.setItem('recoveryEmail', session.user.email);
                }
                setRecoveryInProgress({
                  userId: session?.user?.id,
                  email: session?.user?.email,
                  tokenSig,
                });
                try {
                  authRecoveryChannelRef.current?.postMessage({
                    type: 'PASSWORD_RECOVERY_STARTED',
                    userId: session?.user?.id,
                    email: session?.user?.email,
                  });
                } catch (e) { }
              } catch (e) { }
              setIsPasswordRecoveryMode(true);
            } else {
              setIsPasswordRecoveryMode(false);
              // CRITICAL SECURITY HARDENING: A recovery session MUST NOT be usable as a backdoor login in other tabs or without updating password!
              try {
                await supabase.auth.signOut({ scope: 'local' });
              } catch (e) { }
            }
            // In all tabs, currentUser MUST stay null during recovery so it cannot be used as a backdoor login!
            setCurrentUser(null);
            lastSyncedUserRef.current = null;
            setLoading(false);
            setIsAppInitializing(false);

            if (hasTabRecoveryIntent) {
              return;
            }
          } else {
            lastSyncedUserRef.current = session.user.id;
            try {
              await withTimeout(syncUserData(session.user), 1500, null);
            } catch (syncErr) {
              console.warn('initAuthAndData syncUserData notice:', syncErr);
            }
          }
        } else if (sessionResult !== SESSION_TIMEOUT) {
          // If no active cloud session, clear stale cached session so deleted users cannot access the site
          localStorage.removeItem('srmart_auth_session');
          localStorage.removeItem('srmart_active_recovery_token');
          localStorage.removeItem('srmart_active_recovery_session');
          sessionStorage.removeItem('isPasswordRecovery');
          sessionStorage.removeItem('recoveryEmail');
          setIsPasswordRecoveryMode(false);
          clearAccountScopedState(lastSyncedUserRef.current);
          setCurrentUser(null);
          lastSyncedUserRef.current = null;
        }

        // Fetch initial listings from Supabase (Stale-While-Revalidate with bounded network timeout)
        try {
          const curBootPath = typeof window !== 'undefined' ? (window.location.pathname || '/').replace(/\/+$/, '') || '/' : '/';
          const isCatalogLanding = curBootPath === '/' || curBootPath === '/browse';

          // Auth has settled. Render the catalog shell while its listings load.
          setLoading(isCatalogLanding && !hasCachedProducts);
          setIsAppInitializing(false);

            const earlyCatalog = await earlyCatalogPromise;
            if (earlyCatalog?.__error) {
              throw earlyCatalog.__error;
            }
            const activeIds = earlyCatalog?.activeIds ?? null;
            const deltaResult = earlyCatalog?.deltaResult ?? null;
            const earlyListingsRes = earlyCatalog?.earlyListingsRes ?? null;

            const activeIdSet = new Set(Array.isArray(activeIds) ? activeIds.map(String) : []);
            if (Array.isArray(activeIds)) {
              updateTotalListingsCount(activeIds.length);
              setHasMoreListings(activeIds.length > Math.max(18, (products || []).length));
              activeIds.forEach((id) => unmarkListingAsDeletedLocal(id));
              (products || []).forEach((p) => {
                if (p && activeIdSet.has(String(p.id))) {
                  if (p.id) unmarkListingAsDeletedLocal(p.id);
                  if (p.slug) unmarkListingAsDeletedLocal(p.slug);
                }
              });
            }

            const isMissingActiveItems = !hasCachedProducts || !Array.isArray(deltaResult);

            if (isMissingActiveItems) {
              // Cold start or delta sync unavailable: reuse parallel prefetch when sufficient, else fetch active campus listings
              const fetchLimit = Array.isArray(activeIds) && activeIds.length > 0 && activeIds.length <= 100
                ? Math.max(18, activeIds.length)
                : 18;
              const canReuseEarlyListings =
                earlyListingsRes &&
                !earlyListingsRes.error &&
                Array.isArray(earlyListingsRes.data) &&
                !(Array.isArray(activeIds) && activeIds.length > 50 && activeIds.length <= 100);
              const { data: dbListings, count, error: fetchErr } = canReuseEarlyListings
                ? earlyListingsRes
                : await rejectOnTimeout(
                    listingService.getListings({
                      page: 1,
                      limit: fetchLimit,
                      status: 'available',
                      bypassCache: false
                    }),
                    8500
                  );
              if (fetchErr) throw fetchErr;

              if (typeof count === 'number' && count >= 0) {
                updateTotalListingsCount(count);
                setHasMoreListings(count > (dbListings?.length || 0));
              } else if (Array.isArray(activeIds) && activeIds.length > 0) {
                updateTotalListingsCount(activeIds.length);
                setHasMoreListings(activeIds.length > (dbListings?.length || 0));
              } else if (Array.isArray(dbListings)) {
                setHasMoreListings(dbListings.length >= Math.min(50, fetchLimit));
              }

              if (Array.isArray(dbListings)) {
                dbListings.forEach((p) => {
                  if (p?.id) unmarkListingAsDeletedLocal(p.id);
                  if (p?.slug) unmarkListingAsDeletedLocal(p.slug);
                });
                setProducts((prev) => {

                  const activeUserId = session?.user?.id || lastSyncedUserRef.current;
                  const merged = mergeWithUserOwnListings(dbListings, prev, activeUserId);
                  if (areProductListsEqual(prev, merged)) return prev;
                  saveProductsToLocalStorage(merged);
                  updateFeedPulseBaseline(merged, count);
                  return merged;
                });

                const nowTs = String(Date.now());
                const nowIso = new Date().toISOString();
                try {
                  localStorage.setItem('srmart_last_sync_iso', nowIso);
                  localStorage.setItem('srmart_listings_last_fetch', nowTs);
                  sessionStorage.setItem('srmart_listings_last_fetch', nowTs);
                } catch (e) { }
                setListingsError(null);

                try {
                  dbListings.forEach((item) => {
                    const sId = item.seller?.id || item.seller_id;
                    if (sId && item.seller) {
                      setCachedProfile(sId, {
                        name: item.seller.name || item.seller.full_name,
                        avatar: item.seller.avatar || item.seller.avatar_url,
                        department: item.seller.department,
                        year: item.seller.year || item.seller.year_of_study,
                      });
                    }
                  });
                } catch (e) { }
              }
            } else {
              // High-efficiency delta sync: all active IDs are present, just apply delta modifications & prunings
              setProducts((prev) => {
                const map = new Map((prev || []).map((p) => [String(p.id), p]));
                deltaResult.forEach((d) => {
                  if (d && d.id) {
                    if (d.status === 'available') {
                      const existing = map.get(String(d.id)) || {};
                      map.set(String(d.id), { ...existing, ...d });
                    } else {
                      const isOwner = Boolean(session?.user?.id && String(d.seller_id) === String(session.user.id));
                      const isSaved = (savedProductIds || []).some((id) => String(id).toLowerCase() === String(d.id).toLowerCase());
                      if (!isOwner && !isSaved) {
                        map.delete(String(d.id));
                      } else {
                        const existing = map.get(String(d.id)) || {};
                        map.set(String(d.id), { ...existing, ...d });
                      }
                    }
                  }
                });

                // Prune deleted listings
                if (Array.isArray(activeIds)) {
                  for (const [id, item] of map.entries()) {
                    const isOwner = Boolean(
                      (session?.user?.id && String(item?.seller_id) === String(session.user.id)) ||
                      (currentUser?.id && String(item?.seller_id) === String(currentUser.id)) ||
                      (currentUser?.id && String(item?.seller?.id) === String(currentUser.id))
                    );
                    const itemAgeMs = item?.created_at ? (Date.now() - new Date(item.created_at).getTime()) : 0;
                    const isRecent = !item?.created_at || isNaN(itemAgeMs) || itemAgeMs < 2 * 60 * 60 * 1000;
                    const isSaved = (savedProductIds || []).some((sid) => String(sid).toLowerCase() === String(id).toLowerCase());
                    if (!isOwner && !isSaved && !isRecent && item?.status === 'available' && !activeIdSet.has(id)) {
                      map.delete(id);
                    }
                  }
                }

                const merged = Array.from(map.values());
                if (areProductListsEqual(prev, merged)) return prev;
                saveProductsToLocalStorage(merged);
                return merged;
              });

              const nowTs = String(Date.now());
              const nowIso = deltaResult.syncThrough;
              try {
                localStorage.setItem('srmart_last_sync_iso', nowIso);
                localStorage.setItem('srmart_listings_last_fetch', nowTs);
                sessionStorage.setItem('srmart_listings_last_fetch', nowTs);
              } catch (e) { }
              setListingsError(null);
            }
          } catch (fetchErr) {
            console.warn('Error fetching Supabase initial listings:', fetchErr);
            const normalized = normalizeError(fetchErr, 'listing');
            setListingsError(normalized.message || "Couldn't load campus listings. Please check your connection and try again.");
          }
        } catch (err) {
          console.error('Error fetching Supabase initial data:', err);
          if (!products || products.length === 0) {
            setListingsError('No internet connection. Please check your Wi-Fi or mobile data and try again.');
          }
        } finally {
          isInitialBootDoneRef.current = true;
          setLoading(false);
          setIsAppInitializing(false);
        }
      };

      initAuthAndData();

      // Central listener for Supabase Auth Events
      const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
        const hash = (typeof window !== 'undefined' ? window.location.hash : '') || '';
        const search = (typeof window !== 'undefined' ? window.location.search : '') || '';
        const urlParams = new URLSearchParams(search);
        const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.substring(1) : hash);

        const hasUrlRecovery =
          event === 'PASSWORD_RECOVERY' ||
          hash.includes('type=recovery') ||
          search.includes('type=recovery') ||
          urlParams.get('type') === 'recovery' ||
          hashParams.get('type') === 'recovery' ||
          (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem('isRecoveryTabOwner') === 'true' || sessionStorage.getItem('isPasswordRecovery') === 'true'));

        const isGoogleUser =
          session?.user?.app_metadata?.provider === 'google' ||
          session?.user?.identities?.some((id) => id.provider === 'google');

        if (isGoogleUser) {
          cleanRecoveryFlagsForNormalLogin();
        }

        const isTabRecoveryOwner =
          !isGoogleUser &&
          typeof sessionStorage !== 'undefined' &&
          (sessionStorage.getItem('isRecoveryTabOwner') === 'true' || sessionStorage.getItem('isPasswordRecovery') === 'true');

        // CRITICAL: A tab is ONLY the recovery tab if ITS OWN URL has recovery tokens or its own tab was marked owner!
        const isThisTabRecovery = !isGoogleUser && (hasUrlRecovery || isTabRecoveryOwner);

        const recoveryProgress = getRecoveryInProgress();
        const isGlobalRecoveryActive = Boolean(
          recoveryProgress ||
          (typeof localStorage !== 'undefined' && (
            localStorage.getItem('srmart_active_recovery_token') ||
            localStorage.getItem('srmart_active_recovery_session') ||
            localStorage.getItem('srmart_recovery_in_progress')
          ))
        );

        const hasAuthSession = Boolean(
          typeof localStorage !== 'undefined' &&
          localStorage.getItem('srmart_auth_session')
        );
        const isAuthRouteWindow = typeof window !== 'undefined' &&
          ['/login', '/register', '/signup', '/auth'].includes(
            (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase()
          );
        const isExplicitFreshSignIn = event === 'SIGNED_IN' &&
          isAuthRouteWindow &&
          !isRecoverySession(session) &&
          !hasUrlRecovery &&
          !isThisTabRecovery &&
          !isGlobalRecoveryActive;

        // CRITICAL TAB ISOLATION:
        // If this tab is NOT the recovery tab:
        // 1) If recovery is globally active or session is recovery, DO NOT auto-login!
        // 2) If tab has NO established auth session and is NOT Google or an explicit fresh auth-route sign-in, DO NOT auto-login!
        if (!isThisTabRecovery && !isGoogleUser && !isExplicitFreshSignIn && (!hasAuthSession || isRecoverySession(session) || isGlobalRecoveryActive)) {
          setCurrentUser(null);
          lastSyncedUserRef.current = null;
          setIsPasswordRecoveryMode(false);
          handleBystanderRecoveryDisruption(session?.user?.id, session?.user?.email);
          return;
        }

        const isRecovery = !isGoogleUser && ((isRecoverySession(session) && isThisTabRecovery) || hasUrlRecovery);

        if (isRecovery) {
          // Verify token validity before enabling recovery mode
          const nowSec = Math.floor(Date.now() / 1000);
          let isValidRecovery = true;
          let isExpired = false;

          const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_recovery_link_timestamp') : null);
          const userEmail = (session?.user?.email || '').toLowerCase();
          const latestReqTime = Number(
            (userEmail && localStorage.getItem(`srmart_recovery_requested_${userEmail}`)) ||
            localStorage.getItem('srmart_latest_recovery_request_time') ||
            0
          );

          if (session) {
            if (session.expires_at && nowSec > session.expires_at) {
              isValidRecovery = false;
              isExpired = true;
            }
            const jwt = decodeJwtPayload(session.access_token);
            if (jwt?.iat && (nowSec - jwt.iat > 3600)) {
              isValidRecovery = false;
              isExpired = true;
            }
            const linkTime = Number(reqParam || 0);
            if (latestReqTime > 0 && linkTime > 0 && linkTime < latestReqTime - 45000) {
              isValidRecovery = false;
              isExpired = true;
            }
            const tokenSig = getTokenSignature(session.access_token);
            const tokenIdentifier = tokenSig || session.expires_at || session.access_token?.slice(-16) || 'active';
            const usedTokenKey = `srmart_used_recovery_${tokenIdentifier}`;
            if (localStorage.getItem(usedTokenKey)) {
              isValidRecovery = false;
            }
          }

          if (isValidRecovery) {
            // CRITICAL: Ensure currentUser is NEVER populated during recovery mode across any tab!
            setCurrentUser(null);
            lastSyncedUserRef.current = null;

            // INDUSTRY STANDARD TAB ISOLATION (Google, GitHub, Apple, Stripe):
            // Only the tab that received or opened the recovery URL enters recovery mode and redirects!
            // Other tabs (e.g. browsing the store) are NOT hijacked or redirected.
            if (isThisTabRecovery) {
              try {
                sessionStorage.setItem('isRecoveryTabOwner', 'true');
                sessionStorage.setItem('isPasswordRecovery', 'true');
                sessionStorage.removeItem('srmart_has_exited_set_password');
                if (session?.user?.email) {
                  sessionStorage.setItem('recoveryEmail', session.user.email);
                }
                const tokenSig = session?.access_token ? getTokenSignature(session.access_token) : null;
                setRecoveryInProgress({
                  userId: session?.user?.id,
                  email: session?.user?.email,
                  tokenSig,
                });
                try {
                  authRecoveryChannelRef.current?.postMessage({
                    type: 'PASSWORD_RECOVERY_STARTED',
                    userId: session?.user?.id,
                    email: session?.user?.email,
                  });
                } catch (e) { }
              } catch (e) { }
              setIsPasswordRecoveryMode(true);
              if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
                const preservedHash = window.location.hash || '';
                window.history.replaceState({}, '', `/login?type=recovery${preservedHash}`);
                window.dispatchEvent(new Event('popstate'));
              }
            } else {
              // BYSTANDER TABS: Enforce the 3-case isolation
              handleBystanderRecoveryDisruption(session?.user?.id, session?.user?.email);
            }
          } else {
            const jwt = session?.access_token ? decodeJwtPayload(session.access_token) : null;
            const reqParam = urlParams.get('req_t') || hashParams.get('req_t') || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_recovery_link_timestamp') : null);
            const userEmail = (session?.user?.email || '').toLowerCase();
            const latestReqTime = Number(
              (userEmail && localStorage.getItem(`srmart_recovery_requested_${userEmail}`)) ||
              localStorage.getItem('srmart_latest_recovery_request_time') ||
              0
            );
            const linkTime = Number(reqParam || 0);
            const isSuperseded = Boolean(latestReqTime > 0 && linkTime > 0 && linkTime < latestReqTime - 45000);
            const isExpiredCalc = isExpired || (session?.expires_at && nowSec > session.expires_at) || (jwt?.iat && (nowSec - jwt.iat > 3600)) || isSuperseded;
            const expMsg = isExpiredCalc
              ? 'Your password reset link has expired (valid for 1 hour only). Please request a new one.'
              : 'This password reset link has already been used. Please request a new one.';
            clearRecoveryInProgress();
            try { authRecoveryChannelRef.current?.postMessage({ type: 'PASSWORD_RECOVERY_ENDED' }); } catch (e) { }
            try {
              sessionStorage.removeItem('isPasswordRecovery');
              sessionStorage.removeItem('recoveryEmail');
              if (hasUrlRecovery) {
                sessionStorage.setItem('srmart_login_flash_error', expMsg);
              }
              localStorage.removeItem('srmart_active_recovery_token');
              localStorage.removeItem('srmart_active_recovery_session');
              localStorage.removeItem('srmart_auth_session');
            } catch (e) { }
            setIsPasswordRecoveryMode(false);
            setCurrentUser(null);
            lastSyncedUserRef.current = null;
            if (hasUrlRecovery) {
              showToast({
                type: 'error',
                title: isExpired ? 'Reset Link Expired' : 'Link Already Used',
                message: expMsg,
              });
            }
            if (typeof window !== 'undefined' && window.history?.replaceState) {
              window.history.replaceState(null, '', '/login');
              window.dispatchEvent(new Event('popstate'));
            }
            try {
              await supabase.auth.signOut({ scope: 'local' });
            } catch (e) {
              try { await supabase.auth.signOut(); } catch (err) { }
            }
          }
        } else if (
          session?.user &&
          sessionStorage.getItem('isPasswordRecovery') !== 'true' &&
          !isRecoverySession(session) &&
          !isPasswordRecoveryModeRef.current &&
          !hasUrlRecovery &&
          !isGlobalRecoveryActive
        ) {
          if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('srmart_prevent_auto_login_after_reset') === 'true') {
            sessionStorage.removeItem('srmart_prevent_auto_login_after_reset');
            setCurrentUser(null);
            lastSyncedUserRef.current = null;
            try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) { }
            return;
          }
          chatService.ensureRealtimeAuth();
          const isInitialDuplicate = (event === 'INITIAL_SESSION' || !isInitialBootDoneRef.current) && lastSyncedUserRef.current === session.user.id;
          const isTokenRefresh = event === 'TOKEN_REFRESHED';

          if (!isInitialDuplicate && !isTokenRefresh) {
            if (lastSyncedUserRef.current && lastSyncedUserRef.current !== session.user.id) {
              // Account switch detected! Clear previous user's scoped state and cache immediately.
              const prevUid = lastSyncedUserRef.current;
              clearAccountScopedState(prevUid, session.user.id);
              void closeAllNotifications();
              // Only local unsubscribe is safe here because the session JWT already switched to User B.
              if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistration) {
                navigator.serviceWorker.getRegistration('/').then((reg) => reg?.pushManager?.getSubscription()).then((sub) => sub?.unsubscribe?.()).catch(() => {});
              }
            }
            lastSyncedUserRef.current = session.user.id;
            try {
              await syncUserData(session.user);
            } catch (syncErr) {
              console.warn('onAuthStateChange syncUserData notice:', syncErr);
            }
            await refreshListings(true);
          }
        } else if (event === 'SIGNED_OUT') {
          const prevUserId = lastSyncedUserRef.current;
          const isIntentional = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('srmart_intentional_signout') === 'true';
          lastSyncedUserRef.current = null;
          if (!isIntentional) {
            void closeAllNotifications();
            if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistration) {
              navigator.serviceWorker.getRegistration('/').then((reg) => reg?.pushManager?.getSubscription()).then((sub) => sub?.unsubscribe?.()).catch(() => {});
            }
          }
          clearAccountScopedState(prevUserId);
          setCurrentUser(null);
          setSelectedCategory('All');
          setSearchQuery('');
          try {
            localStorage.removeItem('srmart_auth_session');
          } catch (e) { }

          const isPendingGoogle = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('srmart_pending_google_auth') === 'true';
          if (isIntentional || isPendingGoogle) {
            try { sessionStorage.removeItem('srmart_intentional_signout'); } catch (e) { }
          } else if (prevUserId) {
            showToast({
              type: 'warning',
              title: 'Session Expired',
              message: 'Your previous session has expired. You have been safely signed out.',
            });
          }
        }
      });

      // Verify session integrity on window focus (detects if user was deleted in Supabase Dashboard while tab was open)
      let lastFocusCheckTime = 0;
      const handleFocusCheck = async () => {
        if (!isSupabaseConfigured || !lastSyncedUserRef.current) return;
        if (typeof navigator !== 'undefined' && !navigator.onLine) return;
        const now = Date.now();
        // Throttle session check to at most once every 5 minutes (eliminates continuous Auth egress)
        if (now - lastFocusCheckTime < 300000) return;
        lastFocusCheckTime = now;
        try {
          const session = await authService.getSession();
          if (!session?.user) {
            setCurrentUser(null);
            lastSyncedUserRef.current = null;
            return;
          }
          // Only ping Supabase Auth server over network if token is close to expiry (within 5 minutes)
          const nowSec = Math.floor(now / 1000);
          if (session.expires_at && (session.expires_at - nowSec < 300)) {
            const { data: verified, error: verifyErr } = await supabase.auth.getUser();
            const isAuthInvalid = Boolean(
              (!verifyErr && !verified?.user) ||
              verifyErr?.status === 401 ||
              verifyErr?.status === 403 ||
              verifyErr?.code === 'user_not_found'
            );
            if (isAuthInvalid) {
              try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {
                try { await supabase.auth.signOut({ scope: 'local' }); } catch (err) { }
              }
              clearAccountScopedState(lastSyncedUserRef.current);
              setCurrentUser(null);
              lastSyncedUserRef.current = null;
              localStorage.removeItem('srmart_auth_session');
              try {
                sessionStorage.removeItem('isPasswordRecovery');
                sessionStorage.removeItem('isRecoveryTabOwner');
                sessionStorage.removeItem('srmart_active_conv_id');
                sessionStorage.removeItem('srmart_active_chat_product');
                sessionStorage.removeItem('srmart_myspace_active_tab');
              } catch (e) { }
              showToast({
                type: 'warning',
                title: 'Session Expired',
                message: 'Your previous session has expired. Please sign in again.',
              });
            }
          }
        } catch (e) { }
      };

      window.addEventListener('focus', handleFocusCheck);

      return () => {
        authListener?.subscription?.unsubscribe();
        authRecoveryChannelRef.current?.close();
        window.removeEventListener('focus', handleFocusCheck);
      };
    }, []);

  // Realtime Listings & Marketplace Synchronization (Instant multi-device live updates)
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const isSearchBot = typeof navigator !== 'undefined' && /bot|googlebot|crawler|spider|robot|crawling/i.test(navigator.userAgent || '');
    if (isSearchBot) return;

    let isCancelled = false;
    let channel = null;
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    let feedJoining = false;
    let feedRelease = Promise.resolve();
    let isSubscribed = false;
    let lastHiddenTime = 0;
    let lastRecoveryTime = 0;

    // Bounded, throttled recovery helper (Safeguard 4)
    const triggerSafeRecovery = (reason) => {
      const now = Date.now();
      if (now - lastRecoveryTime < 60000) {
        if (import.meta.env.DEV) console.debug('[Recovery Throttled]:', reason);
        return;
      }
      lastRecoveryTime = now;
      if (import.meta.env.DEV) console.warn('[Safe Error Recovery]:', reason);
      refreshListings(true).catch(() => { });
    };

    const isFeedRoute = () => {
      if (typeof window === 'undefined') return true;
      const p = String(window.location.pathname || '/').replace(/\/+$/, '') || '/';
      return p === '/' || p === '/browse';
    };

    const wantsFeed = () => !isCancelled && Boolean(currentUser?.id) && isFeedRoute() && !isChatDrawerOpenRef.current && realtimeDemanded();
    const releaseFeed = () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const old = channel;
      channel = null;
      listingsChannelRef.current = null;
      isSubscribed = false;
      isListingsSubscribedRef.current = false;
      if (old) feedRelease = feedRelease.then(() => releaseRealtimeChannel(old));
      return feedRelease;
    };
    const scheduleFeedRetry = delay => {
      clearTimeout(reconnectTimer);
      if (wantsFeed()) reconnectTimer = setTimeout(() => { reconnectTimer = null; setupMarketplaceChannel(); }, Math.max(delay, realtimeCapacityWait()));
    };
    const setupMarketplaceChannel = async () => {
      if (!wantsFeed() || channel || feedJoining || reconnectTimer) return;
      const wait = realtimeCapacityWait();
      if (wait > 0) { scheduleFeedRetry(wait); return; }
      feedJoining = true;
      try {
        await feedRelease;
        await chatService.ensureRealtimeAuth();
        if (!wantsFeed()) return;
        const existing = supabase.getChannels().find(c => c.topic === 'realtime:marketplace_live_feed');
        if (existing) await releaseRealtimeChannel(existing);
        if (!wantsFeed()) return;
      // Standard public realtime channel for live marketplace updates across all connected students
      channel = supabase
        .channel('marketplace_live_feed', {
          config: {
            private: true,
            broadcast: { ack: true, self: false },
          },
        });
      listingsChannelRef.current = channel;
      const activeFeed = channel;
      activeFeed
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'listings' },
          async (payload) => {
            if (payload.eventType === 'DELETE' || (payload.eventType === 'UPDATE' && (payload.new?.status === 'deleted' || payload.new?.status === 'hidden'))) {
              const deletedId = payload.old?.id || payload.new?.id;
              if (deletedId) {
                markListingAsDeletedLocal(deletedId);
                setProducts((prev) => {
                  const filtered = prev.filter((p) => p.id !== deletedId && p.slug !== deletedId);
                  saveProductsToLocalStorage(filtered);
                  return filtered;
                });
                setSavedProductIds((prev) => prev.filter((id) => id !== deletedId));
                setConversations((prev) => {
                  const updated = prev.map((c) => {
                    if (c.productId === deletedId || String(c.productId) === String(deletedId)) {
                      return {
                        ...c,
                        isItemDeleted: true,
                        itemDeleted: true,
                        productImage: null,
                        productPrice: null,
                        status: 'deleted',
                      };
                    }
                    return c;
                  });
                  try {
                    if (currentUser?.id) {
                      localStorage.setItem(`srmart_conversations_${currentUser.id}`, JSON.stringify(updated));
                      sessionStorage.setItem(`srmart_cached_conversations_${currentUser.id}`, JSON.stringify(updated));
                    }
                    localStorage.setItem('srmart_conversations', JSON.stringify(updated));
                    sessionStorage.setItem('srmart_cached_conversations', JSON.stringify(updated));
                  } catch (e) { }
                  return updated;
                });
                broadcastListingsChange({ action: 'DELETE', listingId: deletedId });
              } else {
                triggerSafeRecovery('DELETE event missing listingId');
              }
            } else if (payload.eventType === 'INSERT') {
              const newRow = payload.new;
              const newId = newRow?.id;
              if (!newId) return;

              try {
                // Safeguard 1: Transform locally from payload.new (0 PostgREST queries)
                let freshListing = null;
                if (newRow.title && newRow.price !== undefined) {
                  freshListing = listingService.transformListing(newRow);
                } else {
                  freshListing = await listingService.getListingBySlug(newId);
                }

                if (freshListing && (freshListing.status === 'available' || freshListing.status === 'sold')) {
                  setProducts((prev) => {
                    const existsIdx = prev.findIndex((p) => p.id === freshListing.id || p.slug === freshListing.slug);
                    const next = existsIdx !== -1
                      ? prev.map((p, i) => (i === existsIdx ? {
                        ...p,
                        ...freshListing,
                        images: hasValidListingImages(freshListing) ? freshListing.images : (p.images || freshListing.images),
                        image: hasValidListingImages(freshListing) ? freshListing.image : (p.image || freshListing.image),
                        coverImage: hasValidListingImages(freshListing) ? freshListing.coverImage : (p.coverImage || freshListing.coverImage),
                        cover_image_url: hasValidListingImages(freshListing) ? freshListing.cover_image_url : (p.cover_image_url || freshListing.cover_image_url),
                      } : p))
                      : [freshListing, ...prev];
                    saveProductsToLocalStorage(next);
                    return next;
                  });

                  broadcastListingsChange({ action: 'INSERT', listing: freshListing });
                  try {
                    window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'INSERT', listing: freshListing } }));
                  } catch (e) { }
                }
              } catch (err) {
                triggerSafeRecovery('INSERT processing exception: ' + (err?.message || err));
              }
            } else if (payload.eventType === 'UPDATE') {
              const updatedId = payload.new?.id;
              if (!updatedId) return;

              const newRow = payload.new || {};
              const updatedStatus = newRow.status;
              const isPastGrace = (updatedStatus === 'sold' || updatedStatus === 'archived') && (
                newRow.specifications?.photos_purged === true ||
                newRow.specifications?.photos_purged === 'true' ||
                (newRow.auto_delete_at && new Date(newRow.auto_delete_at).getTime() <= Date.now()) ||
                (newRow.sold_at && (Date.now() - new Date(newRow.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
              );

              const isOwner = Boolean(
                currentUser?.id &&
                newRow.seller_id &&
                String(newRow.seller_id).toLowerCase() === String(currentUser.id).toLowerCase()
              );

              // ⚡ If the item is marked deleted/hidden OR sold past the 7-day grace period:
              // Immediately evict from saved items in real-time for ALL users (including owner if they saved their own item)
              if (isPastGrace || updatedStatus === 'deleted' || updatedStatus === 'hidden') {
                savedService.clearCache?.(currentUser?.id);
                listingService.clearMyListingsCache?.(currentUser?.id);
                const idStr = String(updatedId).toLowerCase();
                setSavedProductIds((prev) => {
                  const next = (prev || []).filter((id) => String(id).toLowerCase() !== idStr);
                  try {
                    localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next));
                  } catch (e) { }
                  return next;
                });

                const wasSavedLocally = (savedProductIdsRef.current || []).some((id) => String(id).toLowerCase() === String(updatedId).toLowerCase());
                if (currentUser?.id && wasSavedLocally) {
                  supabase
                    .from('saved_items')
                    .delete()
                    .eq('user_id', currentUser.id)
                    .eq('listing_id', updatedId)
                    .then(() => { }, () => { });
                }
              }

              // Non-sellers must also immediately evict it from products memory and broadcast DELETE
              if ((isPastGrace || updatedStatus === 'deleted' || updatedStatus === 'hidden') && !isOwner) {
                const idStr = String(updatedId).toLowerCase();
                setProducts((prev) => {
                  const next = (prev || []).filter((p) => {
                    const pId = String(p?.id || '').toLowerCase();
                    const pSlug = String(p?.slug || '').toLowerCase();
                    return pId !== idStr && pSlug !== idStr;
                  });
                  saveProductsToLocalStorage(next);
                  return next;
                });

                broadcastListingsChange({ action: 'DELETE', listingId: updatedId });
                try {
                  window.dispatchEvent(
                    new CustomEvent('srmart_listing_sync', {
                      detail: { action: 'DELETE', listingId: updatedId },
                    })
                  );
                } catch (e) { }
                return;
              }

              // Safeguard 2: Update in-memory state cleanly using UPDATE payload (0 PostgREST queries)
              try {
                let mergedProductForBroadcast = null;
                setProducts((prev) => {
                  const existsIdx = prev.findIndex((p) => String(p.id).toLowerCase() === String(updatedId).toLowerCase() || (p.slug && String(p.slug).toLowerCase() === String(updatedId).toLowerCase()));
                  if (existsIdx === -1) {
                    if ((updatedStatus === 'available' || updatedStatus === 'sold') && newRow.title && newRow.price !== undefined) {
                      const transformed = listingService.transformListing(newRow);
                      mergedProductForBroadcast = transformed;
                      const next = [transformed, ...prev];
                      saveProductsToLocalStorage(next);
                      return next;
                    }
                    return prev;
                  }

                  const next = prev.map((p, idx) => {
                    if (idx !== existsIdx) return p;

                    const optimizedNewCover = newRow.cover_image_url ? getOptimizedImageUrl(newRow.cover_image_url) : null;
                    const nextCoverUrl = optimizedNewCover || p.cover_image_url || p.coverImage;
                    let nextImages = p.images || [];
                    if (optimizedNewCover) {
                      if (!nextImages.includes(optimizedNewCover)) {
                        nextImages = [optimizedNewCover, ...nextImages];
                      } else {
                        nextImages = [optimizedNewCover, ...nextImages.filter((img) => img !== optimizedNewCover)];
                      }
                    }

                    const nextSpecs = newRow.specifications ? { ...p.specifications, ...newRow.specifications } : p.specifications;
                    const nextStatus = updatedStatus !== undefined ? updatedStatus : p.status;
                    const nextSoldAt = newRow.sold_at !== undefined ? newRow.sold_at : (nextStatus === 'available' ? null : p.sold_at);
                    const nextBoostUntil = newRow.boosted_until !== undefined ? newRow.boosted_until : p.boosted_until;
                    const nextBoostTier = newRow.boost_tier !== undefined ? newRow.boost_tier : p.boost_tier;
                    const nextCreatedAt = newRow.created_at !== undefined ? newRow.created_at : p.created_at;
                    const nextUpdatedAt = newRow.updated_at || new Date().toISOString();
                    const isSoldOrArchived = nextStatus === 'sold' || nextStatus === 'archived' || Boolean(nextSoldAt);
                    const hasExplicitEditFlag = Boolean(
                      nextSpecs?.user_edited === true ||
                      nextSpecs?.user_edited === 'true' ||
                      nextSpecs?.user_edited_at ||
                      nextSpecs?.is_edited === true
                    );
                    const nextIsEdited = isSoldOrArchived ? false : hasExplicitEditFlag;
                    let nextLastUpdated = null;
                    if (!isSoldOrArchived && nextIsEdited) {
                      const editDateRaw = nextSpecs?.user_edited_at || nextSpecs?.edited_at || nextUpdatedAt;
                      const parsedEditDate = editDateRaw ? new Date(editDateRaw) : null;
                      if (parsedEditDate && !isNaN(parsedEditDate.getTime())) {
                        nextLastUpdated = parsedEditDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
                      }
                    }

                    const merged = {
                      ...p,
                      title: newRow.title !== undefined ? newRow.title : p.title,
                      price: newRow.price !== undefined ? parseFloat(newRow.price) : p.price,
                      category: newRow.category !== undefined ? newRow.category : p.category,
                      condition: newRow.condition !== undefined ? newRow.condition : p.condition,
                      description: newRow.description !== undefined ? newRow.description : p.description,
                      short_description: newRow.short_description !== undefined ? newRow.short_description : p.short_description,
                      pickup_location: newRow.pickup_location !== undefined ? newRow.pickup_location : p.pickup_location,
                      pickupLocation: newRow.pickup_location !== undefined ? newRow.pickup_location : (p.pickupLocation || p.pickup_location),
                      negotiable: newRow.negotiable !== undefined ? newRow.negotiable : p.negotiable,
                      status: nextStatus,
                      sold_at: nextSoldAt,
                      created_at: nextCreatedAt,
                      auto_delete_at: newRow.auto_delete_at !== undefined ? newRow.auto_delete_at : p.auto_delete_at,
                      boosted_until: nextBoostUntil || null,
                      boost_tier: nextBoostTier || null,
                      specifications: nextSpecs,
                      isEdited: nextIsEdited,
                      lastUpdated: nextLastUpdated,
                      photos_purged: isPastGrace ? true : Boolean(p.photos_purged || newRow.specifications?.photos_purged),
                      coverImage: isPastGrace ? '/images/placeholder.svg' : (nextCoverUrl || p.coverImage),
                      cover_image_url: isPastGrace ? '/images/placeholder.svg' : (nextCoverUrl || p.cover_image_url),
                      images: isPastGrace ? ['/images/placeholder.svg'] : (nextImages.length > 0 ? nextImages : p.images),
                      image: isPastGrace ? '/images/placeholder.svg' : (nextCoverUrl || p.image),
                      updated_at: nextUpdatedAt,
                    };

                    mergedProductForBroadcast = merged;
                    return merged;
                  });

                  saveProductsToLocalStorage(next);
                  return next;
                });

                if (mergedProductForBroadcast) {
                  broadcastListingsChange({ action: 'UPDATE', listing: mergedProductForBroadcast });
                  try {
                    window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'UPDATE', listing: mergedProductForBroadcast } }));
                  } catch (e) { }
                }
              } catch (err) {
                triggerSafeRecovery('UPDATE processing exception: ' + (err?.message || err));
              }
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'listing_images' },
          async (payload) => {
            const listingId = payload.new?.listing_id || payload.old?.listing_id;
            if (!listingId) return;

            // Safeguard 3: Update images locally whenever event provides sufficient info
            try {
              const eventType = payload.eventType;
              const newImg = payload.new;
              const oldImg = payload.old;

              let updatedListingForBroadcast = null;

              setProducts((prev) => {
                const targetIdx = prev.findIndex((p) => p.id === listingId || p.slug === listingId);
                if (targetIdx === -1) return prev;

                const next = prev.map((p, idx) => {
                  if (idx !== targetIdx) return p;

                  let currentImages = Array.isArray(p.images) ? [...p.images] : [];
                  let currentCover = p.coverImage || p.cover_image_url || null;

                  if (eventType === 'INSERT' && newImg?.image_url) {
                    const optimizedUrl = getOptimizedImageUrl(newImg.image_url);
                    const isCover = newImg.sort_order === 0;
                    if (isCover) {
                      currentCover = optimizedUrl;
                      currentImages = [optimizedUrl, ...currentImages.filter((u) => u !== optimizedUrl)];
                    } else if (!currentImages.includes(optimizedUrl)) {
                      currentImages.push(optimizedUrl);
                    }
                  } else if (eventType === 'DELETE' && oldImg?.image_url) {
                    const optimizedOldUrl = getOptimizedImageUrl(oldImg.image_url);
                    currentImages = currentImages.filter((u) => u !== oldImg.image_url && u !== optimizedOldUrl);
                    if (currentCover === oldImg.image_url || currentCover === optimizedOldUrl) {
                      currentCover = currentImages[0] || null;
                    }
                  } else if (eventType === 'UPDATE' && newImg?.image_url) {
                    const optimizedUrl = getOptimizedImageUrl(newImg.image_url);
                    if (newImg.sort_order === 0) {
                      currentCover = optimizedUrl;
                      currentImages = [optimizedUrl, ...currentImages.filter((u) => u !== optimizedUrl)];
                    }
                  }

                  const updated = {
                    ...p,
                    coverImage: currentCover || p.coverImage,
                    cover_image_url: currentCover || p.cover_image_url,
                    image: currentCover || p.image,
                    images: currentImages,
                  };
                  updatedListingForBroadcast = updated;
                  return updated;
                });

                saveProductsToLocalStorage(next);
                return next;
              });

              if (updatedListingForBroadcast) {
                broadcastListingsChange({ action: 'UPDATE', listing: updatedListingForBroadcast });
                try {
                  window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'UPDATE', listing: updatedListingForBroadcast } }));
                } catch (e) { }
              }
            } catch (err) {
              triggerSafeRecovery('listing_images processing exception: ' + (err?.message || err));
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'profiles', filter: `id=eq.${currentUser.id}` },
          (payload) => {
            const updated = payload?.new;
            if (!updated?.id) return;
            if (updated.is_suspended && updated.id === currentUserRef.current?.id) {
              showToast({
                type: 'error',
                title: 'Account Blocked',
                message: 'Your account has been suspended. Please contact support.',
              });
              void logoutUser();
              return;
            }
            applyLiveProfileUpdate({
              userId: updated.id,
              name: updated.full_name,
              full_name: updated.full_name,
              avatar: updated.avatar_url,
              avatar_url: updated.avatar_url,
              department: updated.department,
              year: updated.year_of_study,
              year_of_study: updated.year_of_study,
            });
          }
        )
        .on(
          'broadcast',
          { event: 'listing_sync' },
          async (payload) => {
            const data = payload?.payload || payload;
            if (!data || !data.action) return;

            if (data.action === 'DELETE' && data.listingId) {
              const existingItem = (productsRef.current || []).find((p) => p && (p.id === data.listingId || p.slug === data.listingId));
              if (existingItem?.status === 'available') {
                updateTotalListingsCount((prev) => Math.max(0, prev - 1));
              }
              setProducts((prev) => {
                const filtered = prev.filter((p) => p.id !== data.listingId && p.slug !== data.listingId);
                saveProductsToLocalStorage(filtered);
                return filtered;
              });
              setSessionFeedProducts((prev) => prev.filter((p) => p.id !== data.listingId && p.slug !== data.listingId));
              setSavedProductIds((prev) => prev.filter((id) => id !== data.listingId));
              setConversations((prev) => {
                const updated = prev.map((c) => {
                  if (c.productId === data.listingId || String(c.productId) === String(data.listingId)) {
                    return {
                      ...c,
                      isItemDeleted: true,
                      itemDeleted: true,
                      status: 'deleted',
                    };
                  }
                  return c;
                });
                try {
                  localStorage.setItem('srmart_conversations', JSON.stringify(updated));
                } catch (e) { }
                return updated;
              });
            } else if (data.action === 'STATUS' && data.listingId) {
              const existingItem = (productsRef.current || []).find((p) => p && (p.id === data.listingId || p.slug === data.listingId));
              const prevStatus = existingItem?.status;
              if (prevStatus && prevStatus !== data.status) {
                if (prevStatus === 'available' && data.status === 'sold') {
                  updateTotalListingsCount((prev) => Math.max(0, prev - 1));
                } else if (prevStatus !== 'available' && data.status === 'available') {
                  updateTotalListingsCount((prev) => prev + 1);
                }
              }
              setProducts((prev) => {
                const updated = prev.map((p) =>
                  p.id === data.listingId || p.slug === data.listingId
                    ? { ...p, status: data.status }
                    : p
                );
                saveProductsToLocalStorage(updated);
                return updated;
              });
              try {
                window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
              } catch (e) { }
            } else if (data.action === 'UPDATE' && data.listing) {
              setProducts((prev) => {
                const exists = prev.some((p) => p.id === data.listing.id || p.slug === data.listing.slug);
                if (!exists && (!data.listing.title || data.listing.price === undefined)) {
                  return prev;
                }
                const updated = exists
                  ? prev.map((p) => {
                    if (p.id === data.listing.id || p.slug === data.listing.slug) {
                      return {
                        ...p,
                        ...data.listing,
                        images: hasValidListingImages(data.listing) ? data.listing.images : (p.images || data.listing.images),
                        image: hasValidListingImages(data.listing) ? data.listing.image : (p.image || data.listing.image),
                      };
                    }
                    return p;
                  })
                  : [data.listing, ...prev];
                saveProductsToLocalStorage(updated);
                return updated;
              });
              try {
                window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
              } catch (e) { }
            } else if (data.action === 'INSERT' && data.listing) {
              setProducts((prev) => {
                if (prev.some((p) => p.id === data.listing.id || p.slug === data.listing.slug)) {
                  return prev.map((p) =>
                    p.id === data.listing.id || p.slug === data.listing.slug
                      ? { ...p, ...data.listing }
                      : p
                  );
                }
                const next = [data.listing, ...prev];
                saveProductsToLocalStorage(next);
                return next;
              });
              try {
                window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: data }));
              } catch (e) { }
            }
          }
        )
        .on(
          'broadcast',
          { event: 'profile_updated' },
          (payload) => {
            const p = payload?.payload || payload;
            if (p?.userId || p?.id) {
              applyLiveProfileUpdate(p);
            }
          }
        )
        .subscribe((status, err) => {
          if (isCancelled || channel !== activeFeed) return;
          if (status === 'SUBSCRIBED') {
            isSubscribed = true;
            isListingsSubscribedRef.current = true;
            reconnectAttempts = 0;
            lastSyncTimeRef.current = Date.now();
          } else if (['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)) {
            const delay = recordRealtimeFailure(++reconnectAttempts, err || status);
            releaseFeed();
            scheduleFeedRetry(delay);
          }
        });
      } catch (err) {
        releaseFeed();
        scheduleFeedRetry(recordRealtimeFailure(++reconnectAttempts, err));
      } finally { feedJoining = false; }
    };

    const handleRouteSwitch = () => {
      if (!wantsFeed()) releaseFeed();
      else setupMarketplaceChannel();
    };
    const unsubDemand = subscribeRealtimeDemand(handleRouteSwitch);
    handleRouteSwitch();
    window.addEventListener('popstate', handleRouteSwitch);
    window.addEventListener('srmart_route_change', handleRouteSwitch);

    let lastFocusSyncTime = 0;
    let lastPulseCheckTime = 0;
    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        lastHiddenTime = Date.now();
        releaseFeed();
      } else if (document.visibilityState === 'visible') {
        const hiddenDuration = lastHiddenTime > 0 ? Date.now() - lastHiddenTime : 0;
        if (wantsFeed()) setupMarketplaceChannel();
        if (!isFeedRoute()) return;
        // Query the ultra-lightweight 65-byte Cloudflare Edge feed-pulse.
        // If nothing changed on campus, 0 bytes are billed to Supabase!
        const staleThreshold = isSubscribed ? 180000 : 60000;
        if (hiddenDuration > staleThreshold || !isSubscribed) {
          lastFocusSyncTime = Date.now();
          lastPulseCheckTime = lastFocusSyncTime;
          listingService.getFeedPulse().then((pulse) => {
            if (!pulse) {
              refreshListings(true).catch(() => { });
              return;
            }
            const currentLocal = feedPulseRef.current;
            if (!currentLocal.v && !currentLocal.head) {
              feedPulseRef.current = pulse;
              refreshListings(true).catch(() => { });
            } else {
              const hasChanged = (pulse.v && pulse.v !== currentLocal.v) ||
                (pulse.c !== undefined && currentLocal.c !== undefined && pulse.c !== currentLocal.c) ||
                (pulse.head && pulse.head !== currentLocal.head);
              if (hasChanged) {
                feedPulseRef.current = pulse;
                refreshListings(true).catch(() => { });
              }
            }
          }).catch(() => {
            refreshListings(true).catch(() => { });
          });
        }
      }
    };

    const handleWindowFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        if (!isFeedRoute()) { releaseFeed(); return; }
        if (wantsFeed()) setupMarketplaceChannel();
        const now = Date.now();
        const focusThreshold = isSubscribed ? 180000 : 60000;
        if (now - lastFocusSyncTime > focusThreshold) {
          lastFocusSyncTime = now;
          lastPulseCheckTime = now;
          listingService.getFeedPulse().then((pulse) => {
            if (!pulse) return;
            const currentLocal = feedPulseRef.current;
            if (!currentLocal.v && !currentLocal.head) {
              feedPulseRef.current = pulse;
              refreshListings(true).catch(() => { });
            } else {
              const hasChanged = (pulse.v && pulse.v !== currentLocal.v) ||
                (pulse.c !== undefined && currentLocal.c !== undefined && pulse.c !== currentLocal.c) ||
                (pulse.head && pulse.head !== currentLocal.head);
              if (hasChanged) {
                feedPulseRef.current = pulse;
                refreshListings(true).catch(() => { });
              }
            }
          }).catch(() => { });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleWindowFocus);

    // Global Shared Edge Pulse Check for >200 Concurrent Users / Disconnected Sockets:
    // - Only runs on / and /browse to protect Cloudflare's 100k/day free Function quota
    // - Healthy WebSocket: 180s background safety check
    // - Disconnected WebSocket (>200 free tier users or mobile network drops): 45s pulse check
    const heartbeatTimer = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (!isFeedRoute() || isChatDrawerOpenRef.current) return;
      const now = Date.now();
      const pulseThreshold = isSubscribed || !realtimeDemanded() ? 180000 : 45000;
      if (now - lastPulseCheckTime < pulseThreshold) return;
      lastPulseCheckTime = now;
      lastFocusSyncTime = now;

      try {
        const pulse = await listingService.getFeedPulse();
        if (!pulse) return;

        const currentLocal = feedPulseRef.current;
        if (!currentLocal.v && !currentLocal.head) {
          feedPulseRef.current = pulse;
          return;
        }

        const hasChanged = (pulse.v && pulse.v !== currentLocal.v) ||
          (pulse.c !== undefined && currentLocal.c !== undefined && pulse.c !== currentLocal.c) ||
          (pulse.head && pulse.head !== currentLocal.head);

        if (hasChanged) {
          feedPulseRef.current = pulse;
          refreshListings(true).catch(() => { });
        }
      } catch (e) { }
    }, 15000);

    return () => {
      isCancelled = true;
      clearTimeout(reconnectTimer);
      clearInterval(heartbeatTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('popstate', handleRouteSwitch);
      window.removeEventListener('srmart_route_change', handleRouteSwitch);
      unsubDemand();
      releaseFeed();
    };
  }, [currentUser?.id]);

  // ⚡ Realtime Grace Period Expiry Watcher (Client-side 0-egress timer)
  // Automatically evicts sold items that cross the 7-day mark while the tab remains open
  useEffect(() => {
    const checkExpiredSold = () => {
      if (document.visibilityState !== 'visible') return;
      const currentList = productsRef.current;
      if (!Array.isArray(currentList) || !currentList.length) return;
      const now = Date.now();
      const userId = String(currentUserRef.current?.id || '').toLowerCase();
      const savedIds = new Set((savedProductIdsRef.current || []).map(id => String(id).toLowerCase()));
      const isExpired = p => p && ['sold', 'archived'].includes(p.status) && Boolean(
        p.photos_purged || p.specifications?.photos_purged ||
        (p.auto_delete_at && new Date(p.auto_delete_at).getTime() <= now) ||
        (p.sold_at && now - new Date(p.sold_at).getTime() > 7 * 86400000)
      );
      const isOwner = p => userId && String(p.seller?.id || p.seller_id || '').toLowerCase() === userId;
      const expired = currentList.filter(isExpired);
      const changed = expired.filter(p => !isOwner(p) || !p.photos_purged || savedIds.has(String(p.id).toLowerCase()));
      if (!changed.length) return;
      const expiredIds = changed.map(p => String(p.id));
      const expiredSet = new Set(expiredIds.map(id => id.toLowerCase()));
      const next = currentList.flatMap(p => {
        if (!p || !expiredSet.has(String(p.id).toLowerCase())) return [p];
        if (!isOwner(p)) return [];
        if (p.photos_purged) return [p];
        return [{ ...p, photos_purged: true, coverImage: '/images/placeholder.svg',
          cover_image_url: '/images/placeholder.svg', image: '/images/placeholder.svg', images: ['/images/placeholder.svg'] }];
      });
      productsRef.current = next;
      setProducts(next);
      saveProductsToLocalStorage(next);
      if ([...expiredSet].some(id => savedIds.has(id))) {
        const nextSaved = (savedProductIdsRef.current || []).filter(id => !expiredSet.has(String(id).toLowerCase()));
        savedProductIdsRef.current = nextSaved;
        setSavedProductIds(nextSaved);
        try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(nextSaved)); } catch {}
        savedService.clearCache?.(currentUserRef.current?.id);
      }
      listingService.clearMyListingsCache?.(currentUserRef.current?.id);
      // Database cleanup is owned by the existing scheduled cleanup and listing trigger.
      // Never issue repeated DELETE requests from this in-memory expiry watcher.
      window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'EXPIRE_SOLD', expiredIds } }));
    };

    const interval = setInterval(checkExpiredSold, 60000);
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkExpiredSold();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('focus', handleVisibility);
      window.addEventListener('popstate', handleVisibility);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('focus', handleVisibility);
        window.removeEventListener('popstate', handleVisibility);
      }
    };
  }, [currentUser?.id]);

  // Realtime Notifications & Conversations Live Synchronization
  useEffect(() => {
    if (!currentUser?.id || !isSupabaseConfigured) return;

    // Deduplicate incoming chat alerts (no in-app toast banner; badge + OS push handle alerts)
    const notifyIncomingChat = (convId, msgId = null) => {
      if (!convId) return;
      const strConvId = String(convId);
      if (isViewingConversation(strConvId)) {
        dismissConversationPushNotification(strConvId);
        return;
      }
      if (msgId) {
        const strMsgId = String(msgId);
        if (notifiedMsgIdsRef.current.has(strMsgId)) return;
        notifiedMsgIdsRef.current.add(strMsgId);
        if (notifiedMsgIdsRef.current.size > 200) {
          const arr = Array.from(notifiedMsgIdsRef.current);
          notifiedMsgIdsRef.current = new Set(arr.slice(-100));
        }
      }
      lastChatToastRef.current = { convId: strConvId, at: Date.now() };
    };

    let userChatChannel = null;
    let isHiddenPause = false;
    let isCancelled = false;
    let isInboxSubscribed = false;
    let inboxJoining = false;
    let inboxAttempts = 0;
    let inboxRelease = Promise.resolve();
    let pollEpoch = 0;
    let refreshTimer = null;
    let reconnectTimer = null;
    let fallbackPollTimer = null;
    let isFallbackPollingActive = false;
    let emptyInboxPolls = 0;
    let lastInboxReconcile = Date.now();
    let lastInboxPolledTs = null;
    let lastInboxPolledId = null;
    let inboxBaselineReady = false;
    let hasMoreDelta = false;
    const seenInboxMsgIds = new Set();
    const creditedNotificationIds = new Set();
    const seenMeetupUpdates = new Set();
    (conversationsRef.current || []).forEach((c) => {
      (c?.messages || []).forEach((m) => {
        if (m?.id) seenInboxMsgIds.add(String(m.id));
      });
    });

    const refreshConvsDebounced = (bypassCache = false) => {
      if (isCancelled) return;
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (currentUser?.id && isSupabaseConfigured) {
          chatService.getConversations(currentUser.id, bypassCache).then((updatedConvs) => {
            if (!isCancelled && String(currentUserRef.current?.id) === String(currentUser.id) && Array.isArray(updatedConvs)) mergeConversations(updatedConvs);
          }).catch(() => { });
        }
      }, 700);
    };
    refreshConvsDebouncedRef.current = refreshConvsDebounced;

    const processIncomingMessageRow = (newRow, metadata = {}) => {
      if (isCancelled || !newRow || !newRow.conversation_id || !newRow.id) return;
      if (chatService.isMessageUnsent(newRow.id) || String(newRow.text || '').startsWith('[UNSENT]')) return;
      const msgIdStr = newRow.id ? String(newRow.id) : '';
      if (msgIdStr) {
        if (seenInboxMsgIds.has(msgIdStr)) return;
        seenInboxMsgIds.add(msgIdStr);
        if (seenInboxMsgIds.size > 200) {
          const oldest = seenInboxMsgIds.values().next().value;
          if (oldest !== undefined) seenInboxMsgIds.delete(oldest);
        }
      }
      const wasCredited = creditedNotificationIds.delete(msgIdStr);
      const isMe = String(newRow.sender_id) === String(currentUser?.id);
      const lastRead = chatService.getLastReadTimestamp(newRow.conversation_id, currentUser?.id);
      const rowTime = new Date(newRow.created_at || 0).getTime();
      const latestKnownTime = new Date((conversationsRef.current || []).find(c => String(c.id) === String(newRow.conversation_id))?.lastMessageAt || 0).getTime();
      const alreadyRead = Boolean(newRow.read || (!isMe && lastRead > 0 && rowTime > 0 && rowTime <= lastRead && rowTime <= latestKnownTime));
      const parsed = chatService.parseMessageContent(newRow.text);
      const isActivelyOpen = isViewingConversation(newRow.conversation_id);
      const formattedMsg = {
        id: msgIdStr,
        sender: isMe ? 'me' : 'seller',
        sender_id: newRow.sender_id,
        text: parsed.text,
        imageUrl: parsed.imageUrl,
        read: isMe ? Boolean(newRow.read) : alreadyRead,
        createdAt: newRow.created_at || new Date().toISOString(),
        time: formatTimeAmPm(newRow.created_at),
      };
      const previewSnippet = parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '');

      // ⚡ Instant real-time badge and notification update
      if (!isMe && !isActivelyOpen && !alreadyRead) {
        chatService.clearLastReadTimestamp(newRow.conversation_id, currentUser?.id);
        const existingConvName = (conversationsRef.current || []).find((c) => c && String(c.id) === String(newRow.conversation_id))?.otherName;
        notifyIncomingChat(newRow.conversation_id, newRow.id, {
          title: existingConvName ? `Message from ${existingConvName}` : 'New message',
          body: previewSnippet || 'New chat message',
        });
        setNotifications((prev) => [
          {
            id: `notif-msg-${newRow.id}`,
            messageId: msgIdStr,
            type: 'chat',
            conversationId: String(newRow.conversation_id),
            title: 'New Message',
            body: previewSnippet || 'New chat message',
            created_at: newRow.created_at || new Date().toISOString(),
            createdAt: newRow.created_at || new Date().toISOString(),
            read: false,
            liveUnread: true,
          },
          ...prev.filter((n) => String(n.messageId) !== msgIdStr && n.id !== `notif-msg-${newRow.id}`),
        ]);
      }

      const existingConvForMsg = (conversationsRef.current || []).find((c) => c && String(c.id) === String(newRow.conversation_id));
      const matchingProdForMsg = (productsRef.current || []).find((p) => p && (String(p.id) === String(newRow.listing_id || '') || (newRow.conversation_id && p.conversations?.some?.((c) => String(c.id) === String(newRow.conversation_id)))));
      let targetProductId = existingConvForMsg?.productId || metadata.productId || matchingProdForMsg?.id || null;

      setConversations((prev) => {
        const idx = prev.findIndex((c) => String(c.id) === String(newRow.conversation_id) || (
          metadata.productId && String(c.id).startsWith('draft-') && String(c.productId) === String(metadata.productId) && isMe
        ));
        if (idx >= 0) {
          const updated = [...prev];
          const conv = updated[idx];
          if (conv.productId) targetProductId = conv.productId;
          const msgs = conv.messages || [];
          const wasConvRead = !conv.unread && Number(conv.unreadCount || 0) === 0;
          const normalizedMsgs = (wasConvRead && !isMe && !isActivelyOpen && !alreadyRead)
            ? msgs.map((m) => (m && !m.read && m.sender !== 'me' && String(m.sender_id) !== String(currentUser?.id) ? { ...m, read: true } : m))
            : msgs;
          const alreadyHasMsg = normalizedMsgs.some((m) => isSameIncomingOrOutgoingMsg(m, formattedMsg));
          const newMsgs = alreadyHasMsg
            ? normalizedMsgs.map((m) =>
              isSameIncomingOrOutgoingMsg(m, formattedMsg)
                ? { ...m, ...formattedMsg, id: String(formattedMsg.id), clientMsgId: m.clientMsgId || formattedMsg.id, read: isMe ? Boolean(formattedMsg.read) : (m.read || Boolean(formattedMsg.read)) }
                : m
            )
            : [...normalizedMsgs, formattedMsg];

          const unreadMsgs = newMsgs.filter(
            (m) => !m.read && m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id)) && !(typeof m.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:'))
          );
          const currentUnreadCount = Number(conv.unreadCount || (conv.unread ? 1 : 0));
          const nextUnreadCount = unreadCountAfterMessage({ currentCount: currentUnreadCount, localUnreadCount: unreadMsgs.length, isMine: isMe, isRead: alreadyRead, isViewing: isActivelyOpen, duplicate: alreadyHasMsg, credited: wasCredited });

          if (!isMe && !isActivelyOpen && !alreadyRead) {
            chatService.clearLastReadTimestamp(newRow.conversation_id, currentUser?.id);
          }

          updated[idx] = {
            ...conv,
            id: String(newRow.conversation_id),
            ...(rowTime >= new Date(conv.lastMessageAt || 0).getTime() ? {
              lastSenderId: newRow.sender_id,
              lastMessage: previewSnippet,
              lastTime: formattedMsg.time,
              lastMessageAt: formattedMsg.createdAt,
            } : {}),
            unread: nextUnreadCount > 0,
            unreadCount: nextUnreadCount,
            messages: newMsgs,
          };
          const [moved] = updated.splice(idx, 1);
          return [moved, ...updated];
        } else {
          if (currentUser?.id && isSupabaseConfigured && newRow.conversation_id) {
            chatService.fetchSingleConversation(newRow.conversation_id, currentUser.id).then((fresh) => {
              if (fresh) {
                const msgs = fresh.messages || [];
                if (!msgs.some((m) => String(m.id) === String(formattedMsg.id))) {
                  fresh.messages = [...msgs, formattedMsg];
                }
                if (rowTime >= new Date(fresh.lastMessageAt || 0).getTime()) {
                  fresh.lastMessage = previewSnippet || fresh.lastMessage;
                  fresh.lastTime = formattedMsg.time || fresh.lastTime;
                  fresh.lastMessageAt = formattedMsg.createdAt || fresh.lastMessageAt;
                }
                if (!isMe && !alreadyRead && !isActivelyOpen) {
                  fresh.unread = true;
                  fresh.unreadCount = Math.max(1, Number(fresh.unreadCount || 0));
                }
                mergeConversations([fresh]);

                if (fresh.productId) {
                  chatService.broadcastSync({
                    type: 'NEW_CHAT_MESSAGE',
                    conversationId: String(newRow.conversation_id),
                    message: formattedMsg,
                    productId: fresh.productId,
                  });
                }
              }
            }).catch(() => { });
          }
          return prev;
        }
        return prev;
      });

      if (targetProductId) {
        chatService.broadcastSync({
          type: 'NEW_CHAT_MESSAGE',
          conversationId: String(newRow.conversation_id),
          message: formattedMsg,
          productId: targetProductId,
        });
      }

      if (!isMe && !alreadyRead) {
        notifyIncomingChat(newRow.conversation_id, newRow.id);
      }
    };

    const handleNotificationEvent = (newNotif, eventType) => {
      if (eventType === 'DELETE' && (newNotif?.id || newNotif?.messageId)) {
        setNotifications((prev) =>
          prev.filter((n) => {
            if (newNotif.id && n.id === newNotif.id) return false;
            if (newNotif.messageId && (String(n.messageId) === String(newNotif.messageId) || String(n.id) === String(newNotif.messageId) || String(n.id) === `notif-msg-${newNotif.messageId}`)) return false;
            return true;
          })
        );
        return;
      }

      if (eventType === 'UPDATE' && newNotif.read) {
        setNotifications((prev) =>
          prev.map((n) => (n.id === newNotif.id || (newNotif.messageId && String(n.messageId) === String(newNotif.messageId)) ? { ...n, read: true, liveUnread: false } : n))
        );
        return;
      }

      const viewing = newNotif.conversationId && isViewingConversation(newNotif.conversationId);
      const isChatNotification = ['chat', 'message'].includes(newNotif.type);
      const mid = newNotif.messageId ? String(newNotif.messageId) : '';
      const notifTime = new Date(newNotif.createdAt || newNotif.created_at || 0).getTime();
      const readWatermark = chatService.getLastReadTimestamp(newNotif.conversationId, currentUser.id);
      const known = (conversationsRef.current || []).find(c => String(c.id) === String(newNotif.conversationId));
      const isOldRead = readWatermark > 0 && notifTime > 0 && notifTime <= readWatermark && notifTime <= new Date(known?.lastMessageAt || 0).getTime();
      const alreadyKnown = mid && (seenInboxMsgIds.has(mid) || creditedNotificationIds.has(mid) || known?.messages?.some(m => String(m.id) === mid));
      const credit = Boolean(eventType === 'INSERT' && isChatNotification && mid && !alreadyKnown && !viewing && !newNotif.read && !isOldRead && !chatService.isMessageUnsent(mid));
      if (credit && known) {
        creditedNotificationIds.add(mid);
        if (creditedNotificationIds.size > 300) creditedNotificationIds.delete(creditedNotificationIds.values().next().value);
      }
      const notifEntry = { ...newNotif, read: Boolean(viewing || newNotif.read || isOldRead), liveUnread: credit };
      setNotifications((prev) => [
        notifEntry,
        ...prev.filter((n) => {
          if (n.id === newNotif.id) return false;
          if (mid && String(n.messageId || '') === mid && String(n.id).startsWith('notif-msg-')) {
            return false;
          }
          return true;
        }),
      ]);

      if (newNotif.conversationId && isChatNotification) {
        if (viewing && !newNotif.read) {
          notificationService.markConversationNotificationsRead(newNotif.conversationId, currentUser.id).catch(() => { });
        } else if (!notifEntry.read) {
          // Instantly update conversations state so unread badge shows in real-time
          setConversations((prev) => {
            const idx = prev.findIndex((c) => String(c.id) === String(newNotif.conversationId));
            if (idx >= 0) {
              const updated = [...prev];
              const conv = updated[idx];
              const notifParsed = chatService.parseMessageContent(newNotif.body || '');
              const notifSnippet = notifParsed.imageUrl ? 'Photo' : (newNotif.body || 'New message');
              updated[idx] = {
                ...conv,
                unread: credit || conv.unread,
                unreadCount: Math.max(0, Number(conv.unreadCount || (conv.unread ? 1 : 0))) + (credit ? 1 : 0),
                ...(notifTime >= new Date(conv.lastMessageAt || 0).getTime() ? {
                  lastMessage: notifSnippet || conv.lastMessage,
                  lastTime: 'Just now',
                  lastMessageAt: newNotif.createdAt || new Date().toISOString(),
                } : {}),
              };
              const [moved] = updated.splice(idx, 1);
              return [moved, ...updated];
            } else {
              // Do NOT insert an incomplete/broken stub into UI state!
              // Fetch the complete conversation immediately from Supabase with zero delay
              if (currentUser?.id && isSupabaseConfigured && newNotif.conversationId) {
                chatService.fetchSingleConversation(newNotif.conversationId, currentUser.id).then((fresh) => {
                  if (fresh) mergeConversations([fresh]);
                }).catch(() => { });
              }
              return prev;
            }
          });
        }
        const notifParsed = chatService.parseMessageContent(newNotif.body || '');
        const notifBody = notifParsed.imageUrl ? '📷 Photo' : (notifParsed.text || newNotif.body || 'New message');
        notifyIncomingChat(newNotif.conversationId, newNotif.id, {
          title: newNotif.title || 'New message',
          body: notifBody,
        });
      }
    };

    const startFallbackPoll = () => {
      if (isFallbackPollingActive || fallbackPollTimer || isCancelled || isHiddenPause) return;
      isFallbackPollingActive = true;
      const epoch = ++pollEpoch;

      const runPoll = async () => {
        if (
          isCancelled ||
          (typeof document !== 'undefined' && document.visibilityState !== 'visible') ||
          (typeof navigator !== 'undefined' && navigator.onLine === false)
        ) {
          return;
        }
        if (!currentUser?.id || !isSupabaseConfigured) return;

        let hadDelta = false;
        let baselineNeedsSync = false;
        hasMoreDelta = false;
        try {
          let query = supabase
            .from('messages')
            .select('id, conversation_id, sender_id, text, created_at, read')
            .neq('sender_id', currentUser.id)
            .eq('read', false);

          if (lastInboxPolledTs) {
            query = query.or(`created_at.gt.${lastInboxPolledTs},and(created_at.eq.${lastInboxPolledTs},id.gt.${lastInboxPolledId})`).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(20);
          } else {
            query = query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(20);
          }

          const isBaselineInit = !inboxBaselineReady;
          const { data: rawDeltaMsgs, error: deltaError } = await query;
          if (isCancelled || isHiddenPause || epoch !== pollEpoch) return;
          if (deltaError) throw deltaError;
          inboxBaselineReady = true;
          hasMoreDelta = !isBaselineInit && rawDeltaMsgs?.length === 20;
          const deltaMsgs = Array.isArray(rawDeltaMsgs)
            ? (lastInboxPolledTs ? rawDeltaMsgs : [...rawDeltaMsgs].reverse())
            : [];

          if (deltaMsgs.length > 0) {
            deltaMsgs.forEach((msg) => {
              if (msg?.created_at && msg?.id) {
                lastInboxPolledTs = msg.created_at;
                lastInboxPolledId = String(msg.id);
              }
              const idStr = msg?.id ? String(msg.id) : '';
              if (isBaselineInit) {
                // First poll only establishes server cursor & marks existing unread rows as baseline
                // so previously loaded unread/read counts are never double-incremented.
                if (idStr) seenInboxMsgIds.add(idStr);
              } else if (idStr && !seenInboxMsgIds.has(idStr)) {
                hadDelta = true;
                processIncomingMessageRow(msg);
              }
            });
            baselineNeedsSync = isBaselineInit;
          }
        } catch (e) { }

        if (isCancelled || isHiddenPause || epoch !== pollEpoch) return;
        emptyInboxPolls = hadDelta ? 0 : Math.min(6, emptyInboxPolls + 1);
        const now = Date.now();
        if ((baselineNeedsSync && !isInboxSubscribed) || inboxReconcileDue({
          elapsed: now - lastInboxReconcile,
          hadDelta,
          subscribed: isInboxSubscribed,
          active: realtimeDemanded(isChatDrawerOpenRef.current),
        })) {
          lastInboxReconcile = now;
          refreshConvsDebounced(true);
          notificationService.getNotifications(currentUser.id, 20).then((freshNotifs) => {
            if (!isCancelled && !isHiddenPause && epoch === pollEpoch && Array.isArray(freshNotifs)) {
              const unsentIds = chatService.getUnsentMessageIds();
              const cleaned = freshNotifs.filter((n) => {
                if (!n) return false;
                if (n.messageId && unsentIds.has(String(n.messageId))) return false;
                return true;
              });
              setNotifications(cleaned);
            }
          }).catch(() => { });
        }
      };

      const scheduleNext = () => {
        if (isCancelled || isHiddenPause || !isFallbackPollingActive || epoch !== pollEpoch) return;
        const interval = chatPollDelay({
          scope: 'inbox',
          active: realtimeDemanded(isChatDrawerOpenRef.current),
          subscribed: isInboxSubscribed,
          emptyPolls: emptyInboxPolls,
          capacityLimited: realtimeCapacityWait() > 0,
          hasMore: hasMoreDelta,
        });
        fallbackPollTimer = setTimeout(async () => {
          fallbackPollTimer = null;
          if (isCancelled || isHiddenPause || !isFallbackPollingActive || epoch !== pollEpoch) return;
          await runPoll();
          scheduleNext();
        }, interval);
      };
      runPoll().then(() => scheduleNext());
    };

    const stopFallbackPoll = () => {
      isFallbackPollingActive = false;
      pollEpoch++;
      if (fallbackPollTimer) {
        clearTimeout(fallbackPollTimer);
        fallbackPollTimer = null;
      }
    };

    const wantsInbox = () => !isCancelled && !isHiddenPause && Boolean(currentUser?.id) && realtimeDemanded(isChatDrawerOpenRef.current);
    const releaseInbox = () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const old = userChatChannel;
      userChatChannel = null;
      isInboxSubscribed = false;
      if (old) inboxRelease = inboxRelease.then(() => releaseRealtimeChannel(old));
      return inboxRelease;
    };
    const scheduleInboxRetry = delay => {
      clearTimeout(reconnectTimer);
      if (wantsInbox()) reconnectTimer = setTimeout(() => { reconnectTimer = null; setupUserChannel(); }, Math.max(delay, realtimeCapacityWait()));
    };
    const setupUserChannel = async () => {
      if (isCancelled || isHiddenPause || document.visibilityState !== 'visible' || navigator.onLine === false) return;
      startFallbackPoll();
      if (!wantsInbox() || userChatChannel || inboxJoining || reconnectTimer) return;
      const wait = realtimeCapacityWait();
      if (wait > 0) { scheduleInboxRetry(wait); return; }
      inboxJoining = true;
      try {
        await inboxRelease;
        await chatService.ensureRealtimeAuth();
        if (!wantsInbox()) return;
        const inboxChannelName = `user_inbox_${currentUser.id}`;
        const existingInbox = supabase.getChannels().find(c => c.topic === `realtime:${inboxChannelName}`);
        if (existingInbox) await releaseRealtimeChannel(existingInbox);
        if (!wantsInbox()) return;
        userChatChannel = supabase
          .channel(inboxChannelName, {
            config: {
              private: true,
              broadcast: { self: false },
            },
          })
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'notifications',
              filter: `user_id=eq.${currentUser.id}`,
            },
            (payload) => {
              if (payload.eventType === 'DELETE' && payload.old) {
                handleNotificationEvent({
                  id: payload.old.id,
                  messageId: payload.old.message_id || null,
                  conversationId: payload.old.conversation_id || null,
                }, 'DELETE');
                return;
              }
              if (payload.new) {
                const notifData = {
                  id: payload.new.id,
                  userId: payload.new.user_id,
                  type: payload.new.type,
                  title: payload.new.title,
                  body: payload.new.body,
                  conversationId: payload.new.conversation_id,
                  listingId: payload.new.listing_id,
                  messageId: payload.new.message_id || null,
                  read: Boolean(payload.new.read),
                  createdAt: payload.new.created_at,
                };
                handleNotificationEvent(notifData, payload.eventType);
              }
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'conversations' },
            (payload) => {
              const updatedConv = payload?.new;
              if (updatedConv && updatedConv.id) {
                const { text: cleanLast, unsentIds } = chatService.decodeConversationLastMessage(updatedConv.last_message);
                unsentIds.forEach((id) => chatService.rememberUnsentMessageId(id));

                const parsed = chatService.parseMessageContent(cleanLast);
                const snippet = parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '');
                const timeStr = updatedConv.last_message_at ? chatService.formatInboxTime(updatedConv.last_message_at) : 'Recently';

                // A conversation metadata change has no sender; only actual messages
                // and unread notification rows may increment the unread badge.
                const updatedAtMs = updatedConv.last_message_at ? new Date(updatedConv.last_message_at).getTime() : 0;

                setConversations((prev) => {
                  const idx = prev.findIndex((c) => String(c.id) === String(updatedConv.id));
                  if (idx >= 0) {
                    const updated = [...prev];
                    const existing = updated[idx];
                    const existingAtMs = existing.lastMessageAt ? new Date(existing.lastMessageAt).getTime() : 0;
                    if (updatedAtMs < existingAtMs) return prev;
                    updated[idx] = {
                      ...existing,
                      lastMessage: snippet,
                      lastTime: timeStr,
                      lastMessageAt: updatedConv.last_message_at || existing.lastMessageAt,
                    };
                    const [moved] = updated.splice(idx, 1);
                    return [moved, ...updated];
                  } else {
                    // Conversation newly created on database; fetch immediately
                    if (currentUser?.id && isSupabaseConfigured && updatedConv.id) {
                      const expectedUserId = currentUser.id;
                      chatService.fetchSingleConversation(updatedConv.id, expectedUserId).then((fresh) => {
                        if (fresh && currentUserRef.current?.id === expectedUserId) mergeConversations([fresh]);
                      }).catch(() => { });
                    }
                  }
                  return prev;
                });
              }
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'messages' },
            (payload) => {
              if (payload.eventType === 'INSERT') {
                processIncomingMessageRow(payload?.new);
              } else if (payload.eventType === 'DELETE') {
                const deletedId = String(payload?.old?.id || '');
                const deletedConvId = payload?.old?.conversation_id ? String(payload.old.conversation_id) : '';
                if (deletedId) {
                  chatService.rememberUnsentMessageId(deletedId);
                  let matchedAnyConv = false;
                  const clearedConvIds = new Set();
                  setConversations((prev) =>
                    prev.map((conv) => {
                      const msgs = conv.messages || [];
                      const matchesMsg = msgs.some((m) => String(m.id) === deletedId || (m.clientMsgId && String(m.clientMsgId) === deletedId));
                      const matchesConv = deletedConvId && String(conv.id) === deletedConvId;

                      if (matchesMsg || matchesConv) {
                        matchedAnyConv = true;
                        const remaining = msgs.filter((m) => String(m.id) !== deletedId && String(m.clientMsgId) !== deletedId);
                        const last = remaining[remaining.length - 1];
                        const parsed = last ? chatService.parseMessageContent(last.text) : null;
                        const snippet = parsed ? (parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '')) : '';

                        const isActivelyOpen = isViewingConversation(String(conv.id));
                        const prevCount = Number(conv.unreadCount || (conv.unread ? 1 : 0));
                        let nextUnreadCount = 0;
                        if (isActivelyOpen) {
                          nextUnreadCount = 0;
                        } else if (remaining.length > 0) {
                          const unreadMsgs = remaining.filter((m) => !m.read && String(m.sender_id) !== String(currentUser?.id) && m.sender !== 'me');
                          nextUnreadCount = Math.max(unreadMsgs.length, Math.max(0, prevCount - 1));
                        } else {
                          nextUnreadCount = Math.max(0, prevCount - 1);
                        }

                        if (nextUnreadCount === 0) {
                          clearedConvIds.add(String(conv.id));
                        }

                        const normalizedRemaining = nextUnreadCount === 0
                          ? remaining.map((m) => (m && !m.read && m.sender !== 'me' && String(m.sender_id) !== String(currentUser?.id) ? { ...m, read: true } : m))
                          : remaining;

                        return {
                          ...conv,
                          messages: normalizedRemaining,
                          lastMessage: snippet || (remaining.length === 0 ? (nextUnreadCount > 0 ? conv.lastMessage : '') : conv.lastMessage),
                          lastMessageAt: last ? (last.createdAt || last.created_at || conv.lastMessageAt) : null,
                          unread: nextUnreadCount > 0,
                          unreadCount: nextUnreadCount,
                        };
                      }
                      return conv;
                    })
                  );

                  if (matchedAnyConv) {
                    refreshConvsDebounced(true);
                  } else if (currentUser?.id) {
                    chatService.getConversations(currentUser.id, true).then((updatedConvs) => {
                      if (Array.isArray(updatedConvs)) mergeConversations(updatedConvs);
                    }).catch(() => { });
                  }
                  setNotifications((prev) =>
                    prev.filter((n) => {
                      if (String(n.messageId) === deletedId || String(n.id) === deletedId || String(n.id) === `notif-msg-${deletedId}`) {
                        return false;
                      }
                      const nConvId = String(n.conversationId || n.conversation_id || '');
                      if (nConvId && clearedConvIds.has(nConvId)) {
                        return false;
                      }
                      return true;
                    })
                  );
                }
              } else if (payload.eventType === 'UPDATE') {
                const updatedRow = payload?.new;
                if (updatedRow && updatedRow.id && updatedRow.conversation_id) {
                  const updatedMsgId = String(updatedRow.id);
                  const isRead = Boolean(updatedRow.read);
                  setConversations((prev) =>
                    prev.map((conv) => {
                      if (String(conv.id) === String(updatedRow.conversation_id)) {
                        const oldMsg = (conv.messages || []).find(m => String(m.id) === updatedMsgId);
                        const messages = (conv.messages || []).map(m => String(m.id) === updatedMsgId ? { ...m, read: isRead } : m);
                        if (isRead && oldMsg && !oldMsg.read && oldMsg.sender !== 'me' && String(oldMsg.sender_id) !== String(currentUser.id)) {
                          const unreadCount = Math.max(0, Number(conv.unreadCount || 0) - 1, messages.filter(m => !m.read && m.sender !== 'me' && String(m.sender_id) !== String(currentUser.id) && !String(m.text || '').startsWith('📍 Previous meetup proposal:')).length);
                          return { ...conv, messages, unreadCount, unread: unreadCount > 0 };
                        }
                        return { ...conv, messages };
                      }
                      return conv;
                    })
                  );
                }
              }
            }
          )
          .on(
            'broadcast',
            { event: 'new_message' },
            (payload) => {
              const p = payload?.payload || payload;
              const row = p?.newMsgRow || p;
              if (!row?.id) return;
              processIncomingMessageRow({ ...row, conversation_id: row.conversation_id || p.conversationId }, p);
            }
          )
          .on(
            'broadcast',
            { event: 'unsend_message' },
            (payload) => {
              const p = payload?.payload || payload;
              const unsendMsgId = String(p?.messageId || '');
              const targetConvId = String(p?.conversationId || '');
              const newLastMsg = p?.lastMessage ?? '';
              const newLastTime = p?.lastTime;
              const hasRemaining = p?.hasRemaining ?? false;
              const payloadUnreadCount = p?.unreadCount;

              const targetText = p?.targetText || null;
              if (unsendMsgId) {
                chatService.rememberUnsentMessageId(unsendMsgId);
                chatService.purgeMessageFromAllCaches(unsendMsgId, currentUser?.id);
              }
              if (targetConvId) {
                chatService.invalidateMessagesCache(targetConvId);
              }

              // Forward to local components (ChatDrawer) so active chat screen reacts instantly
              chatService.broadcastSync({
                type: 'UNSEND_MESSAGE',
                messageId: unsendMsgId,
                conversationId: targetConvId,
                lastMessage: newLastMsg,
                lastTime: newLastTime,
                hasRemaining: hasRemaining,
                unreadCount: payloadUnreadCount,
                targetText: targetText,
              });

              if (!unsendMsgId && !targetConvId) return;

              // INSTANT optimistic real-time update to conversation cards in inbox!
              setConversations((prev) => {
                const nextList = prev
                  .map((conv) => {
                    const matches =
                      (targetConvId && String(conv.id) === targetConvId) ||
                      (conv.messages && conv.messages.some((m) => String(m.id) === unsendMsgId || (m.clientMsgId && String(m.clientMsgId) === unsendMsgId)));

                    if (matches) {
                      const currentMsgs = conv.messages || [];
                      const updatedMsgs = currentMsgs.filter((m) => {
                        if (!m) return false;
                        if (String(m.id) === unsendMsgId || (m.clientMsgId && String(m.clientMsgId) === unsendMsgId)) return false;
                        if (m.text === '[UNSENT]' || m.text?.startsWith?.('[UNSENT]')) return false;
                        return true;
                      });

                      const isActivelyOpen = isViewingConversation(String(conv.id));
                      if (!hasRemaining || (!newLastMsg && updatedMsgs.length === 0)) {
                        if (!isActivelyOpen) {
                          return null; // Totally remove from inbox when not currently viewing
                        }
                      }

                      const prevCount = Number(conv.unreadCount || (conv.unread ? 1 : 0));
                      let finalUnreadCount = 0;
                      if (isActivelyOpen || !hasRemaining || (!newLastMsg && updatedMsgs.length === 0)) {
                        finalUnreadCount = 0;
                      } else if (typeof payloadUnreadCount === 'number') {
                        finalUnreadCount = payloadUnreadCount;
                      } else if (updatedMsgs.length > 0) {
                        const unreadMsgs = updatedMsgs.filter(
                          (m) => String(m.sender_id) !== String(currentUser?.id) && m.sender !== 'me' && !m.read
                        );
                        finalUnreadCount = Math.max(unreadMsgs.length, Math.max(0, prevCount - 1));
                      } else {
                        finalUnreadCount = Math.max(0, prevCount - 1);
                      }

                      let snippet = newLastMsg;
                      let formattedTime = newLastTime ? formatTimeAmPm(newLastTime) : (conv.lastTime || 'Recently');
                      if (!snippet && updatedMsgs.length > 0) {
                        const lastMsg = updatedMsgs[updatedMsgs.length - 1];
                        const parsed = lastMsg ? chatService.parseMessageContent(lastMsg.text) : null;
                        snippet = parsed ? (parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '')) : '';
                        formattedTime = lastMsg?.time || formattedTime;
                      } else if (!snippet && !hasRemaining && updatedMsgs.length === 0) {
                        snippet = '';
                      }

                      const finalMsgs = finalUnreadCount === 0
                        ? updatedMsgs.map((m) => (m && !m.read && m.sender !== 'me' && String(m.sender_id) !== String(currentUser?.id) ? { ...m, read: true } : m))
                        : updatedMsgs;

                      return {
                        ...conv,
                        lastMessage: snippet,
                        lastTime: formattedTime,
                        lastMessageAt: newLastTime || (finalMsgs.length > 0 ? (finalMsgs[finalMsgs.length - 1].createdAt || conv.lastMessageAt) : null),
                        unread: finalUnreadCount > 0,
                        unreadCount: finalUnreadCount,
                        messages: finalMsgs,
                      };
                    }
                    return conv;
                  })
                  .filter(Boolean);
                chatService.setStoredConversations(currentUser?.id, nextList);
                return nextList;
              });

              if (unsendMsgId) {
                setNotifications(prev => prev.filter(n =>
                  String(n.messageId || n.message_id) !== unsendMsgId &&
                  String(n.id) !== unsendMsgId && String(n.id) !== `notif-msg-${unsendMsgId}`
                ));
              }

              // And background refresh from server to confirm
              chatService.getConversations(currentUser.id, true).then((updatedConvs) => {
                if (Array.isArray(updatedConvs)) mergeConversations(updatedConvs);
              }).catch(() => { });
            }
          )
          .on(
            'broadcast',
            { event: 'messages_read' },
            (payload) => {
              const p = payload?.payload || payload;
              const targetConvId = String(p?.conversationId || '');
              const readerId = p?.readerId ? String(p.readerId) : null;
              const myId = currentUser?.id ? String(currentUser.id) : null;
              if (!readerId) return;

              const upToTimestamp = p?.upToTimestamp;
              const upToTsNum = upToTimestamp ? new Date(upToTimestamp).getTime() : Infinity;
              const isOwnDevice = Boolean(myId && readerId.toLowerCase() === myId.toLowerCase());

              if (isOwnDevice) {
                // Multi-device sync: I read this conversation on my PC/phone!
                if (targetConvId) {
                  dismissConversationPushNotification(targetConvId);
                  chatService.setLastReadTimestamp(targetConvId, upToTimestamp ? new Date(upToTimestamp).getTime() : Date.now(), myId);
                  setConversations((prev) =>
                    prev.map((c) => {
                      if (String(c.id) === targetConvId) {
                        return applyIncomingReadBoundary(c, myId, upToTimestamp, p?.upToMessageId);
                      }
                      return c;
                    })
                  );

                  chatService.broadcastSync({
                    type: 'MESSAGES_READ',
                    conversationId: targetConvId,
                    readerId,
                    upToTimestamp,
                    upToMessageId: p?.upToMessageId || null,
                    isOwnDevice: true,
                  });
                }
                return;
              }

              if (targetConvId) {
                setConversations((prev) =>
                  prev.map((c) => {
                    if (String(c.id) === targetConvId) {
                      return {
                        ...c,
                        messages: (c.messages || []).map((m) => {
                          const isSentByMe = String(m.sender_id) === String(currentUser?.id) || m.sender === 'me';
                          if (!isSentByMe) return m;
                          const mTime = new Date(m.createdAt || m.created_at || m.time || 0).getTime();
                          if (mTime <= upToTsNum) {
                            return { ...m, read: true };
                          }
                          return m;
                        }),
                      };
                    }
                    return c;
                  })
                );

                chatService.broadcastSync({
                  type: 'MESSAGES_READ',
                  conversationId: targetConvId,
                  readerId: readerId || null,
                  upToTimestamp,
                  upToMessageId: p?.upToMessageId || null,
                  isOwnDevice: false,
                });
              }
            }
          )
          .on(
            'broadcast',
            { event: 'meetup_updated' },
            (payload) => {
              const p = payload?.payload || payload;
              const targetConvId = String(p?.conversationId || '');
              const meetup = p?.meetup || null;
              const actorId = p?.actorId ? String(p.actorId) : null;
              const myId = currentUser?.id ? String(currentUser.id) : null;
              if (!targetConvId || !meetup) return;
              if (myId && actorId && actorId.toLowerCase() === myId.toLowerCase()) return;
              const eventKey = [targetConvId, meetup.id, meetup.updated_at, meetup.status, meetup.accepted_by_buyer, meetup.accepted_by_seller].join(':');
              if (seenMeetupUpdates.has(eventKey)) return;
              seenMeetupUpdates.add(eventKey);
              if (seenMeetupUpdates.size > 100) seenMeetupUpdates.delete(seenMeetupUpdates.values().next().value);
              chatService.broadcastSync({ type: 'MEETUP_UPDATED', conversationId: targetConvId, meetup, actorId });

              const status = String(meetup.status || 'pending').toLowerCase();
              const priceStr = `₹${Number(meetup.agreed_price || 0).toLocaleString('en-IN')}`;
              const snippet = status === 'confirmed'
                ? `✓ Meetup confirmed · ${priceStr}`
                : status === 'declined'
                  ? 'Meetup declined'
                  : status === 'cancelled'
                    ? 'Meetup cancelled'
                    : `📍 Meetup invite · ${priceStr}`;

              const isActivelyOpen = isViewingConversation(targetConvId);
              if (!isActivelyOpen) {
                chatService.clearLastReadTimestamp(targetConvId, myId);
                const notifKey = `notif-meetup-${targetConvId}-${meetup.updated_at || Date.now()}`;
                notifyIncomingChat(targetConvId, notifKey, {
                  title: status === 'confirmed' ? 'Meetup confirmed' : status === 'declined' ? 'Meetup declined' : status === 'cancelled' ? 'Meetup cancelled' : 'Meetup invite',
                  body: snippet,
                });
                setNotifications((prev) => [
                  {
                    id: notifKey,
                    type: 'chat',
                    conversationId: targetConvId,
                    title: 'Meetup Update',
                    body: snippet,
                    created_at: meetup.updated_at || new Date().toISOString(),
                    createdAt: meetup.updated_at || new Date().toISOString(),
                    read: false,
                  },
                  ...prev.filter((n) => n.id !== notifKey),
                ]);

                setConversations((prev) => {
                  const idx = prev.findIndex((c) => String(c.id) === targetConvId);
                  if (idx < 0) return prev;
                  const updated = [...prev];
                  const conv = updated[idx];
                  updated[idx] = {
                    ...conv,
                    lastMessage: snippet,
                    lastTime: 'Just now',
                    lastMessageAt: meetup.updated_at || new Date().toISOString(),
                    unread: true,
                    unreadCount: Math.max(1, Number(conv.unreadCount || 0) + 1),
                  };
                  const [moved] = updated.splice(idx, 1);
                  return [moved, ...updated];
                });
              }
            }
          )
          .on(
            'broadcast',
            { event: 'profile_updated' },
            (payload) => {
              const p = payload?.payload || payload;
              if (p?.userId || p?.id) {
                applyLiveProfileUpdate(p);
              }
            }
          )
          .on(
            'broadcast',
            { event: 'spam_updated' },
            (payload) => {
              const p = payload?.payload || payload;
              const targetConvId = p?.conversationId ? String(p.conversationId).trim().toLowerCase() : null;
              if (targetConvId) {
                spamChangeRevisionRef.current++;
                if (p.action === 'mark') {
                  setSpamConvIds((prev) => {
                    if (prev.some((id) => String(id).trim().toLowerCase() === targetConvId)) return prev;
                    const next = [...prev, targetConvId];
                    try { localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                } else if (p.action === 'unmark') {
                  setSpamConvIds((prev) => {
                    const next = prev.filter((id) => String(id).trim().toLowerCase() !== targetConvId);
                    try { localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                }
              }
            }
          )
          .on(
            'broadcast',
            { event: 'mute_updated' },
            (payload) => {
              const p = payload?.payload || payload;
              const targetConvId = p?.conversationId ? String(p.conversationId).trim().toLowerCase() : null;
              if (!targetConvId) return;
              mutedChangeRevisionRef.current++;
              if (p.action === 'mute') {
                setMutedConvIds((prev) => (prev.some((id) => String(id).trim().toLowerCase() === targetConvId) ? prev : [...prev, targetConvId]));
              } else if (p.action === 'unmute') {
                setMutedConvIds((prev) => prev.filter((id) => String(id).trim().toLowerCase() !== targetConvId));
              }
            }
          )
          .on(
            'broadcast',
            { event: 'saved_items_changed' },
            (payload) => {
              const p = payload?.payload || payload;
              const listingId = p?.listingId ? String(p.listingId) : null;
              const action = p?.action;
              if (!listingId) return;

              savedService.clearCache(currentUser.id);

              if (action === 'SAVE') {
                setSavedProductIds((prev) => {
                  const next = Array.from(new Set([listingId, ...prev]));
                  try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (e) { }
                  return next;
                });
                if (p.product && p.product.id) {
                  setProducts((prev) => {
                    const map = new Map();
                    (prev || []).forEach((item) => { if (item?.id) map.set(String(item.id), item); });
                    map.set(String(p.product.id), p.product);
                    const next = Array.from(map.values());
                    saveProductsToLocalStorage(next);
                    return next;
                  });
                } else {
                  listingService.getListingBySlug(listingId).then((freshListing) => {
                    if (freshListing && freshListing.id) {
                      setProducts((prev) => {
                        const map = new Map();
                        (prev || []).forEach((item) => { if (item?.id) map.set(String(item.id), item); });
                        map.set(String(freshListing.id), freshListing);
                        const next = Array.from(map.values());
                        saveProductsToLocalStorage(next);
                        return next;
                      });
                    }
                  }).catch(() => { });
                }
              } else if (action === 'UNSAVE') {
                const idLower = listingId.toLowerCase();
                setSavedProductIds((prev) => {
                  const next = (prev || []).filter((id) => String(id).toLowerCase() !== idLower);
                  try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (e) { }
                  return next;
                });
              }

              try {
                window.dispatchEvent(
                  new CustomEvent('srmart_saved_sync', { detail: { action, listingId } })
                );
              } catch (e) { }
            }
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'saved_items', filter: `user_id=eq.${currentUser.id}` },
            (payload) => {
              if (payload.eventType === 'INSERT') {
                const id = payload.new?.listing_id;
                if (id) {
                  setSavedProductIds((prev) => {
                    const next = Array.from(new Set([id, ...prev]));
                    try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                  savedService.clearCache(currentUser.id);
                  listingService.getListingBySlug(id).then((freshListing) => {
                    if (freshListing && freshListing.id) {
                      setProducts((prev) => {
                        const map = new Map();
                        (prev || []).forEach((p) => { if (p?.id) map.set(String(p.id), p); });
                        map.set(String(freshListing.id), freshListing);
                        const next = Array.from(map.values());
                        saveProductsToLocalStorage(next);
                        return next;
                      });
                    }
                  }).catch(() => { });
                }
              } else if (payload.eventType === 'DELETE') {
                savedService.clearCache(currentUser.id);
                const id = payload.old?.listing_id;
                if (id) {
                  const idStr = String(id).toLowerCase();
                  setSavedProductIds((prev) => {
                    const next = (prev || []).filter((x) => String(x).toLowerCase() !== idStr);
                    try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                } else {
                  savedService.getSavedListingIds(currentUser.id, true).then((freshIds) => {
                    if (!Array.isArray(freshIds)) return;
                    setSavedProductIds(freshIds);
                    try { localStorage.setItem('srmart_saved_product_ids', JSON.stringify(freshIds)); } catch (e) { }
                  }).catch(() => { });
                }
              }
            }
          )
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'user_spam_conversations',
              filter: `user_id=eq.${currentUser.id}`,
            },
            (payload) => {
              if (payload.eventType === 'INSERT') {
                const cid = payload.new?.conversation_id ? String(payload.new.conversation_id).trim().toLowerCase() : null;
                if (cid) {
                  spamChangeRevisionRef.current++;
                  setSpamConvIds((prev) => {
                    if (prev.some((id) => String(id).trim().toLowerCase() === cid)) return prev;
                    const next = [...prev, cid];
                    try { localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                }
              } else if (payload.eventType === 'DELETE') {
                const cid = payload.old?.conversation_id ? String(payload.old.conversation_id).trim().toLowerCase() : null;
                if (cid) {
                  spamChangeRevisionRef.current++;
                  setSpamConvIds((prev) => {
                    const next = prev.filter((id) => String(id).trim().toLowerCase() !== cid);
                    try { localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next)); } catch (e) { }
                    return next;
                  });
                }
              }
            }
          )
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'user_muted_conversations',
              filter: `user_id=eq.${currentUser.id}`,
            },
            (payload) => {
              if (payload.eventType === 'INSERT') {
                const cid = payload.new?.conversation_id ? String(payload.new.conversation_id).trim().toLowerCase() : null;
                if (cid) {
                  mutedChangeRevisionRef.current++;
                  setMutedConvIds((prev) => (prev.some((id) => String(id).trim().toLowerCase() === cid) ? prev : [...prev, cid]));
                }
              } else if (payload.eventType === 'DELETE') {
                const cid = payload.old?.conversation_id ? String(payload.old.conversation_id).trim().toLowerCase() : null;
                if (cid) {
                  mutedChangeRevisionRef.current++;
                  setMutedConvIds((prev) => prev.filter((id) => String(id).trim().toLowerCase() !== cid));
                }
              }
            }
          )
        const activeInbox = userChatChannel;
        activeInbox.subscribe((status, err) => {
          if (!wantsInbox() || activeInbox !== userChatChannel) return;
          if (status === 'SUBSCRIBED') {
            inboxAttempts = 0;
            isInboxSubscribed = true;
          } else if (['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(status)) {
            const delay = recordRealtimeFailure(++inboxAttempts, err || status);
            releaseInbox();
            emptyInboxPolls = 0;
            if (fallbackPollTimer) { stopFallbackPoll(); startFallbackPoll(); }
            scheduleInboxRetry(delay);
          }
        });
      } catch (err) {
        releaseInbox();
        scheduleInboxRetry(recordRealtimeFailure(++inboxAttempts, err));
      } finally { inboxJoining = false; }
    };
    const handleDemand = () => {
      if (isCancelled) return;
      if (document.visibilityState !== 'visible' || navigator.onLine === false) {
        isHiddenPause = true;
        stopFallbackPoll(); releaseInbox();
      } else {
        isHiddenPause = false;
        if (!wantsInbox()) { releaseInbox(); startFallbackPoll(); }
        else {
          if (!userChatChannel && fallbackPollTimer) { stopFallbackPoll(); }
          setupUserChannel();
        }
      }
    };
    const unsubInboxDemand = subscribeRealtimeDemand(handleDemand);
    handleDemand();

    let lastUserSyncTime = Date.now();
    let wasTabHidden = false;

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        wasTabHidden = true;
        isHiddenPause = true;
        clearTimeout(reconnectTimer);
        stopFallbackPoll();
        releaseInbox();
      } else if (document.visibilityState === 'visible') {
        isHiddenPause = false;
        setupUserChannel();
        const now = Date.now();
        // Because userChatChannel is paused while the tab is hidden to conserve WebSocket slots,
        // immediately catch up on any messages/notifications that arrived while hidden (2s anti-bounce).
        if (wasTabHidden && now - lastUserSyncTime > 3000 && currentUser?.id && isSupabaseConfigured) {
          wasTabHidden = false;
          lastUserSyncTime = lastInboxReconcile = now;
          const prevConvs = conversationsRef.current || [];
          chatService.getConversations(currentUser.id, true).then((freshConvs) => {
            if (Array.isArray(freshConvs) && freshConvs.length > 0) {
              mergeConversations(freshConvs);
              const newestUnread = freshConvs.find((fc) => {
                if (!fc || (!fc.unread && Number(fc.unreadCount || 0) <= 0)) return false;
                if (isViewingConversation(fc.id)) return false;
                const old = prevConvs.find((oc) => oc && String(oc.id) === String(fc.id));
                const fcTime = fc.lastMessageAt ? new Date(fc.lastMessageAt).getTime() : 0;
                const oldTime = old?.lastMessageAt ? new Date(old.lastMessageAt).getTime() : 0;
                return !old || fcTime > oldTime || (Number(fc.unreadCount || 0) > Number(old.unreadCount || 0));
              });
              if (newestUnread && newestUnread.lastMessage) {
                notifyIncomingChat(newestUnread.id, null, {
                  title: newestUnread.otherName ? `Message from ${newestUnread.otherName}` : 'New message',
                  body: newestUnread.lastMessage,
                });
              }
            }
          }).catch(() => { });
          notificationService.getNotifications(currentUser.id, 20).then((freshNotifs) => {
            if (Array.isArray(freshNotifs)) {
              const unsentIds = chatService.getUnsentMessageIds();
              const cleaned = freshNotifs.filter((n) => {
                if (!n) return false;
                if (n.messageId && unsentIds.has(String(n.messageId))) return false;
                return true;
              });
              setNotifications(cleaned);
            }
          }).catch(() => { });
        }
        wasTabHidden = false;
      }
    };
    const handleFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastUserSyncTime > 30000) {
        lastUserSyncTime = lastInboxReconcile = Date.now();
        chatService.getConversations(currentUser.id, true).then(fresh => {
          if (!isCancelled && Array.isArray(fresh)) mergeConversations(fresh);
        }).catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    const pauseInboxOnPageHide = () => { isHiddenPause = true; stopFallbackPoll(); releaseInbox(); };
    window.addEventListener('pagehide', pauseInboxOnPageHide);
    return () => {
      isCancelled = true;
      window.removeEventListener('pagehide', pauseInboxOnPageHide);
      window.removeEventListener('focus', handleFocus);
      clearTimeout(reconnectTimer);
      stopFallbackPoll();
      if (refreshTimer) clearTimeout(refreshTimer);
      if (refreshConvsDebouncedRef.current === refreshConvsDebounced) refreshConvsDebouncedRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubInboxDemand();
      releaseInbox();
    };
  }, [currentUser?.id]);

  // Handle browser returning online after network loss: refresh listings and conversations safely
  useEffect(() => {
    const handleNetworkRecovery = async () => {
      setIsOnline(true);
      if (!isSupabaseConfigured) return;
      const lastFetch = parseInt(localStorage.getItem('srmart_listings_last_fetch') || '0', 10);
      if (Date.now() - lastFetch < 60000) return;
      try {
        await refreshListings(true, true);
        const nowTs = String(Date.now());
        localStorage.setItem('srmart_listings_last_fetch', nowTs);
        sessionStorage.setItem('srmart_listings_last_fetch', nowTs);
      } catch (e) { }

      if (currentUser?.id) {
        try {
          const freshConvs = await chatService.getConversations(currentUser.id);
          if (freshConvs && Array.isArray(freshConvs) && freshConvs.length > 0) {
            mergeConversations(freshConvs);
          }
        } catch (e) { }
      }
    };

    window.addEventListener('online', handleNetworkRecovery);
    return () => window.removeEventListener('online', handleNetworkRecovery);
  }, [currentUser?.id]);

  // Helper: propagate avatar change to all conversations where current user participates
  const propagateAvatarToConversations = (userId, newAvatar) => {
    if (!userId) return;
    const uid = String(userId).trim().toLowerCase();
    setConversations((prev) =>
      prev.map((conv) => {
        let updated = false;
        const patch = { ...conv };
        if (conv.sellerId && String(conv.sellerId).trim().toLowerCase() === uid) {
          patch.sellerAvatar = newAvatar;
          if (patch.seller) patch.seller = { ...patch.seller, avatar_url: newAvatar };
          updated = true;
        }
        if (conv.buyerId && String(conv.buyerId).trim().toLowerCase() === uid) {
          patch.buyerAvatar = newAvatar;
          if (patch.buyer) patch.buyer = { ...patch.buyer, avatar_url: newAvatar };
          updated = true;
        }
        return updated ? patch : conv;
      })
    );
  };

  const updateUserProfile = async (updatedData) => {
    if (!currentUser?.id) {
      const cleanAvatar = 'avatar' in updatedData ? sanitizeAvatar(updatedData.avatar) : sanitizeAvatar(currentUser?.avatar);
      applyLiveProfileUpdate({
        userId: currentUser?.id,
        name: updatedData.name,
        full_name: updatedData.name,
        avatar: cleanAvatar,
        avatar_url: cleanAvatar,
        department: updatedData.department,
        year: updatedData.year,
        year_of_study: updatedData.year,
      });
      return;
    }

    const payload = {};
    if (updatedData.name !== undefined) payload.full_name = updatedData.name;
    if (updatedData.year !== undefined) payload.year_of_study = updatedData.year;
    if (updatedData.department !== undefined) payload.department = updatedData.department;
    if ('avatar' in updatedData) payload.avatar_url = sanitizeAvatar(updatedData.avatar);

    if (isSupabaseConfigured) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new Error("You're offline. Connect to Wi-Fi or mobile data to save profile changes.");
      }
      try {
        const dbProfile = await authService.updateProfile(currentUser.id, payload);
        const sanitizedDbAvatar = sanitizeAvatar(dbProfile?.avatar_url);
        const sanitizedCurrentAvatar = sanitizeAvatar(currentUser?.avatar);
        const finalAvatar = 'avatar' in updatedData
          ? sanitizeAvatar(updatedData.avatar)
          : (sanitizedDbAvatar ?? sanitizedCurrentAvatar);

        const finalFullName = dbProfile?.full_name || updatedData.name || currentUser.name || currentUser.full_name;
        const finalDept = dbProfile?.department || updatedData.department || currentUser.department || '';
        const finalYear = dbProfile?.year_of_study || updatedData.year || currentUser.year || currentUser.year_of_study || '';

        // 1. Instantly apply locally across all state models
        applyLiveProfileUpdate({
          userId: currentUser.id,
          full_name: finalFullName,
          avatar_url: finalAvatar,
          department: finalDept,
          year_of_study: finalYear,
        });

        // 2. Broadcast across tabs, realtime listings channel, and active counterparties
        authService.broadcastProfileUpdate(
          currentUser.id,
          {
            full_name: finalFullName,
            avatar_url: finalAvatar,
            department: finalDept,
            year_of_study: finalYear,
          },
          conversations
        );

        return;
      } catch (err) {
        console.error('Error updating Supabase profile database:', err);
        const norm = normalizeError(err, 'general');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        throw new Error(norm.message);
      }
    }

    // Local fallback
    const localAvatar = 'avatar' in updatedData ? sanitizeAvatar(updatedData.avatar) : sanitizeAvatar(currentUser?.avatar);
    const localFullName = updatedData.name || currentUser?.name || currentUser?.full_name;
    const localDept = updatedData.department || currentUser?.department || '';
    const localYear = updatedData.year || currentUser?.year || currentUser?.year_of_study || '';

    applyLiveProfileUpdate({
      userId: currentUser?.id,
      full_name: localFullName,
      avatar_url: localAvatar,
      department: localDept,
      year_of_study: localYear,
    });
  };

  const openUserProfileModal = (profile) => {
    if (!profile) return;
    const sellerId = profile.id || profile.seller_id;
    const cached = getCachedProfile(sellerId);

    const resolvedName = (profile.name && profile.name !== 'SRM Student')
      ? profile.name
      : (cached?.name && cached.name !== 'SRM Student' ? cached.name : (profile.full_name || 'SRM Student'));

    const rawAvatar = profile.avatar || profile.avatar_url || cached?.avatar || null;
    const profAvatar = sanitizeAvatar(rawAvatar);

    const resolvedYear = (profile.year && profile.year !== 'Student')
      ? profile.year
      : (cached?.year && cached.year !== 'Student' && cached.year !== '—' ? cached.year : (profile.year_of_study && profile.year_of_study !== 'Student' ? profile.year_of_study : '—'));

    const resolvedDept = (profile.department && profile.department !== 'Engineering')
      ? profile.department
      : (cached?.department && cached.department !== 'Engineering' && cached.department !== '—' ? cached.department : (profile.department && profile.department !== 'Engineering' ? profile.department : '—'));

    // Pre-warm avatar image in browser cache
    if (profAvatar && !isGoogleAvatar(profAvatar)) {
      const prefetchImg = new Image();
      prefetchImg.src = profAvatar;
    }

    // Set viewing profile IMMEDIATELY (0ms delay)
    setViewingProfile({
      name: resolvedName,
      avatar: profAvatar,
      year: resolvedYear,
      department: resolvedDept,
      email: profile.email || null,
      id: sellerId || null,
    });

    // In background, fetch fresh profile from Supabase if sellerId is a valid UUID and not fetched in last 10 minutes
    if (sellerId && isSupabaseConfigured && /^[0-9a-f-]{36}$/i.test(sellerId)) {
      if (cached?._fetchedAt && (Date.now() - cached._fetchedAt < 10 * 60 * 1000)) {
        return;
      }
      supabase
        .from('profiles')
        .select('id, full_name, avatar_url, department, year_of_study')
        .eq('id', sellerId)
        .maybeSingle()
        .then(({ data: dbProf }) => {
          if (dbProf) {
            setCachedProfile(sellerId, {
              name: dbProf.full_name,
              avatar: dbProf.avatar_url,
              department: dbProf.department,
              year: dbProf.year_of_study,
              _fetchedAt: Date.now(),
            });
            setViewingProfile((prev) => {
              if (!prev || String(prev.id).toLowerCase() !== String(sellerId).toLowerCase()) return prev;
              return {
                ...prev,
                name: (dbProf.full_name && dbProf.full_name !== 'SRM Student') ? dbProf.full_name : prev.name,
                avatar: sanitizeAvatar(dbProf.avatar_url) || prev.avatar,
                department: dbProf.department || prev.department,
                year: dbProf.year_of_study || prev.year,
              };
            });
          }
        })
        .catch(() => { });
    }
  };

  const closeUserProfileModal = () => {
    setViewingProfile(null);
  };

  const openAuthModal = (returnPath) => {
    const rawTarget = returnPath || (typeof window !== 'undefined' ? (window.location.pathname + window.location.search) : '') || '/';
    const cleanTarget = (rawTarget || '/').split('?')[0];
    const isAuthRoute = cleanTarget === '/login' || cleanTarget === '/register' || cleanTarget === '/signup' || cleanTarget === '/auth' || cleanTarget === '/forgot-password';
    if (!isAuthRoute && rawTarget.startsWith('/') && !rawTarget.startsWith('//') && !rawTarget.includes('://')) {
      try {
        sessionStorage.setItem('authRedirectUrl', rawTarget);
        sessionStorage.setItem('srmart_auth_entry_path', rawTarget);
        if (!sessionStorage.getItem('srmart_initial_open_page')) {
          sessionStorage.setItem('srmart_initial_open_page', rawTarget);
        }
      } catch (e) { }
    }
    try {
      sessionStorage.removeItem('srmart_scroll_/login');
      sessionStorage.removeItem('srmart_scroll_/register');
      sessionStorage.removeItem('srmart_scroll_/forgot-password');
      if (!isAuthRoute) {
        sessionStorage.setItem('srmart_prev_path', rawTarget);
      }
    } catch (e) { }

    const forceScrollTop = () => {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      const root = document.getElementById('root');
      if (root) root.scrollTop = 0;
    };

    forceScrollTop();
    window.history.pushState({}, '', '/login');
    window.dispatchEvent(new Event('popstate'));

    // Re-enforce top scroll on immediate frames
    requestAnimationFrame(forceScrollTop);
    setTimeout(forceScrollTop, 40);
    setTimeout(forceScrollTop, 120);
  };
  const closeAuthModal = () => setIsAuthModalOpen(false);
  const toggleChatDrawer = (forceOpen) => {
    setIsChatDrawerOpen((prev) => {
      const willBeOpen = forceOpen === true || !prev;
      if (willBeOpen === prev) return prev;
      if (!willBeOpen) {
        setActiveConversationId(null);
        setActiveChatProduct(null);
        try {
          sessionStorage.removeItem('srmart_chat_open');
          sessionStorage.removeItem('srmart_active_conv_id');
          sessionStorage.removeItem('srmart_active_chat_product');
        } catch { }
      } else {
        try {
          sessionStorage.setItem('srmart_chat_open', 'true');
        } catch { }
        setActiveRoleFilter('all');
        setSelectedItemFilter('all');
      }
      return willBeOpen;
    });
  };

  const openChatForProduct = async (product) => {
    if (!currentUser) {
      const productPath = product?.slug ? `/product/${product.slug}` : (product?.id ? `/product/${product.id}` : window.location.pathname);
      openAuthModal(productPath);
      return;
    }

    if (!product) return;
    const sellerId = product.seller?.id || product.seller_id;
    if (currentUser?.id && sellerId && String(currentUser.id) === String(sellerId)) {
      // Seller clicking own item
      showToast("This is your listing. Use 'View Requests' to view messages.");
      return;
    }

    setActiveChatProduct(product);
    setSelectedItemFilter('all');
    setActiveRoleFilter('all');

    // Look for an existing conversation thread for this product where this user is the buyer
    const existing = conversations.find(
      (c) =>
        (c.productId === product.id || c.productId === product.slug) &&
        (!c.buyerId || !currentUser?.id || String(c.buyerId) === String(currentUser.id))
    );
    if (existing) {
      setActiveConversationId(existing.id);
    } else {
      // It's a draft! Use draft ID so the chat drawer opens the chat view immediately
      setActiveConversationId(`draft-${product.id}`);
    }

    setIsChatDrawerOpen(true);
  };

  const addMessageToActiveChat = async (
    text = '',
    imageUrl = null,
    customClientMsgId = null,
    explicitTargetConvId = null,
    explicitProduct = null
  ) => {
    const trimmed = text ? text.trim() : '';
    if (!trimmed && !imageUrl) return null;

    const previewSnippet = imageUrl ? (trimmed ? `📷 Photo: ${trimmed}` : '📷 Photo') : trimmed;

    const clientMsgId = customClientMsgId || generateUUID();
    try {
      const s = new Set(JSON.parse(localStorage.getItem('srmart_synced_local_msgs') || '[]'));
      s.add(String(clientMsgId));
      localStorage.setItem('srmart_synced_local_msgs', JSON.stringify(Array.from(s)));
    } catch (e) { }

    const optimisticNowIso = new Date().toISOString();
    const optimisticNowTime = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    const optimisticSentMsg = {
      id: clientMsgId,
      clientMsgId: clientMsgId,
      sender: 'me',
      sender_id: currentUser?.id || null,
      text: trimmed,
      imageUrl: imageUrl,
      read: false,
      time: optimisticNowTime,
      createdAt: optimisticNowIso,
    };

    const resolvedActiveProduct = explicitProduct || activeChatProduct;
    const currentActiveId = explicitTargetConvId || activeConversationIdRef.current || activeConversationId;
    const targetConvId =
      currentActiveId && !String(currentActiveId).startsWith('draft-') && !String(currentActiveId).startsWith('local-')
        ? currentActiveId
        : resolvedActiveProduct
          ? (currentActiveId || `draft-${resolvedActiveProduct.id}`)
          : `chat-${Date.now()}`;

    // Helper: upsert conversation in state & ensure it is at the top of inbox
    const upsertConversation = (convId, msg) => {
      setConversations((prev) => {
        const existingIdx = prev.findIndex(
          (c) =>
            String(c.id) === String(convId) ||
            (!explicitTargetConvId && resolvedActiveProduct &&
              (String(c.productId) === String(resolvedActiveProduct.id) ||
                (resolvedActiveProduct.slug && String(c.productId) === String(resolvedActiveProduct.slug))))
        );

        if (existingIdx >= 0) {
          const updated = [...prev];
          const conv = updated[existingIdx];
          const msgs = conv.messages || [];
          const hasMsg = msgs.some(
            (m) =>
              (m.id && msg.id && String(m.id) === String(msg.id)) ||
              (m.clientMsgId && msg.id && String(m.clientMsgId) === String(msg.id)) ||
              (m.id && msg.clientMsgId && String(m.id) === String(msg.clientMsgId)) ||
              (m.clientMsgId && msg.clientMsgId && String(m.clientMsgId) === String(msg.clientMsgId))
          );
          const newMsgs = hasMsg
            ? msgs.map((m) =>
              (m.id && msg.id && String(m.id) === String(msg.id)) ||
                (m.clientMsgId && msg.id && String(m.clientMsgId) === String(msg.id)) ||
                (m.id && msg.clientMsgId && String(m.id) === String(msg.clientMsgId)) ||
                (m.clientMsgId && msg.clientMsgId && String(m.clientMsgId) === String(msg.clientMsgId))
                ? {
                  ...m,
                  ...msg,
                  id: String(msg.id || m.id),
                  clientMsgId: m.clientMsgId || msg.clientMsgId,
                  createdAt: m.createdAt || msg.createdAt,
                  time: m.time || msg.time,
                  read: m.sender === 'me' ? Boolean(msg.read) : (m.read || Boolean(msg.read))
                }
                : m
            )
            : [...msgs, msg];
          updated[existingIdx] = {
            ...conv,
            id: convId || conv.id,
            lastMessage: previewSnippet,
            lastTime: optimisticNowTime,
            lastSenderId: currentUser?.id,
            unread: false,
            unreadCount: 0,
            messages: newMsgs,
          };
          if (convId || conv.id) {
            chatService.setLastReadTimestamp(convId || conv.id, Date.now(), currentUser?.id);
          }
          const [moved] = updated.splice(existingIdx, 1);
          return [moved, ...updated];
        }

        const isCurrentSeller = (resolvedActiveProduct?.seller_id && resolvedActiveProduct.seller_id === currentUser?.id) ||
          (resolvedActiveProduct?.seller?.id && resolvedActiveProduct.seller?.id === currentUser?.id);

        const newDelivered = {
          id: convId,
          role: isCurrentSeller ? 'selling' : 'buying',
          productId: resolvedActiveProduct?.id || resolvedActiveProduct?.slug,
          productTitle: resolvedActiveProduct?.title || 'Campus Item',
          productPrice: resolvedActiveProduct?.price || 0,
          productImage:
            resolvedActiveProduct?.cover_image_url || resolvedActiveProduct?.coverImage || (typeof resolvedActiveProduct?.images?.[0] === 'string' ? resolvedActiveProduct.images[0] : resolvedActiveProduct?.images?.[0]?.image_url) || resolvedActiveProduct?.image || '/images/placeholder.svg',
          sellerName: isCurrentSeller
            ? (currentUser?.name || currentUser?.full_name || 'Student Seller')
            : (resolvedActiveProduct?.seller?.name ||
              resolvedActiveProduct?.seller?.full_name ||
              resolvedActiveProduct?.specifications?.seller_name ||
              'Student Seller'),
          sellerAvatar: isCurrentSeller
            ? sanitizeAvatar(currentUser?.avatar || null)
            : sanitizeAvatar(resolvedActiveProduct?.seller?.avatar || resolvedActiveProduct?.seller?.avatar_url || null),
          sellerId: isCurrentSeller ? currentUser?.id : (resolvedActiveProduct?.seller?.id || resolvedActiveProduct?.seller_id || null),
          sellerDepartment: isCurrentSeller ? (currentUser?.department && currentUser.department !== 'Engineering' ? currentUser.department : '—') : (resolvedActiveProduct?.seller?.department && resolvedActiveProduct.seller.department !== 'Engineering' ? resolvedActiveProduct.seller.department : '—'),
          sellerYear: isCurrentSeller ? (currentUser?.year && currentUser.year !== 'Student' ? currentUser.year : '—') : (resolvedActiveProduct?.seller?.year && resolvedActiveProduct.seller.year !== 'Student' ? resolvedActiveProduct.seller.year : '—'),
          buyerId: isCurrentSeller ? (resolvedActiveProduct?.buyerId || null) : (currentUser?.id || null),
          buyerName: isCurrentSeller ? (resolvedActiveProduct?.buyerName || 'Buyer') : (currentUser?.name || currentUser?.full_name || 'Buyer'),
          buyerAvatar: isCurrentSeller ? sanitizeAvatar(resolvedActiveProduct?.buyerAvatar || null) : sanitizeAvatar(currentUser?.avatar || null),
          lastMessage: previewSnippet,
          lastTime: optimisticNowTime,
          lastSenderId: currentUser?.id,
          unread: false,
          unreadCount: 0,
          messages: [msg],
        };
        if (convId) {
          chatService.setLastReadTimestamp(convId, Date.now(), currentUser?.id);
        }
        return [newDelivered, ...prev];
      });

      if (!activeConversationId || String(activeConversationId).startsWith('draft-') || String(activeConversationId).startsWith('local-')) {
        setActiveConversationId(convId);
      }
    };

    // Optimistically insert conversation & message into inbox immediately
    upsertConversation(targetConvId, optimisticSentMsg);

    chatService.broadcastSync({
      type: 'NEW_CHAT_MESSAGE',
      conversationId: targetConvId,
      message: optimisticSentMsg,
      productId: resolvedActiveProduct?.id || null,
    });

    if (isSupabaseConfigured && currentUser?.id) {
      try {
        let convId = explicitTargetConvId || activeConversationIdRef.current || activeConversationId;
        const isDraft = !convId || String(convId).startsWith('draft-') || String(convId).startsWith('local-');
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId));

        const targetProduct = resolvedActiveProduct || (() => {
          const match = conversations.find(
            (c) => String(c.id) === String(convId) || String(c.id) === String(activeConversationId)
          );
          if (!match) return null;
          return {
            id: match.productId,
            slug: match.productId,
            title: match.productTitle,
            price: match.productPrice,
            image: match.productImage,
            seller: { id: match.sellerId, name: match.sellerName },
            seller_id: match.sellerId,
            buyerId: match.buyerId,
            buyerName: match.buyerName,
          };
        })();

        // Create conversation if this is a draft or not yet a valid database UUID
        if ((isDraft || !isUuid) && targetProduct) {
          try {
            const productKey = String(targetProduct.id || targetProduct.slug || 'item');
            let createPromise = pendingCreationsRef.current.get(productKey);
            if (!createPromise) {
              createPromise = chatService.createOrGetConversation(targetProduct, currentUser.id)
                .finally(() => pendingCreationsRef.current.delete(productKey));
              pendingCreationsRef.current.set(productKey, createPromise);
            }
            const newConvId = await createPromise;

            if (newConvId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(newConvId))) {
              const previousTempIds = new Set([
                String(convId || ''),
                String(targetConvId || ''),
                `draft-${targetProduct.id}`,
                `draft-${targetProduct.slug}`,
                `local-conv-${targetProduct.id}-${currentUser.id}`,
                `local-conv-${targetProduct.slug}-${currentUser.id}`,
              ].filter(Boolean));

              convId = newConvId;
              activeConversationIdRef.current = newConvId;
              setActiveConversationId(newConvId);
              try {
                sessionStorage.setItem('srmart_active_conv_id', convId);
              } catch (e) { }

              try {
                const syncedMap = JSON.parse(localStorage.getItem('srmart_synced_local_convs') || '{}');
                previousTempIds.forEach((tId) => { syncedMap[tId] = newConvId; });
                localStorage.setItem('srmart_synced_local_convs', JSON.stringify(syncedMap));
              } catch (e) { }

              setConversations((prev) => {
                const updated = [];
                const seenIds = new Set();
                for (const c of prev) {
                  if (!c) continue;
                  const isMatchingOld =
                    previousTempIds.has(String(c.id)) ||
                    String(c.id) === String(newConvId) ||
                    (c.productId && (String(c.productId) === String(targetProduct.id) || String(c.productId) === String(targetProduct.slug)) && (String(c.id).startsWith('draft-') || String(c.id).startsWith('local-')));

                  const finalId = isMatchingOld ? newConvId : c.id;
                  const strFinalId = String(finalId);

                  if (seenIds.has(strFinalId)) {
                    const existingIdx = updated.findIndex((u) => String(u.id) === strFinalId);
                    if (existingIdx >= 0) {
                      const existingMsgs = updated[existingIdx].messages || [];
                      const combinedMsgs = [...existingMsgs];
                      for (const m of (c.messages || [])) {
                        if (!combinedMsgs.some((em) => String(em.id) === String(m.id) || (m.clientMsgId && em.clientMsgId === m.clientMsgId))) {
                          combinedMsgs.push(m);
                        }
                      }
                      updated[existingIdx].messages = combinedMsgs;
                    }
                    continue;
                  }

                  seenIds.add(strFinalId);
                  updated.push(isMatchingOld ? { ...c, id: newConvId } : c);
                }

                try {
                  localStorage.setItem('srmart_conversations', JSON.stringify(updated));
                } catch (e) { }
                return updated;
              });
            }
          } catch (createErr) {
            console.error('[CHAT] addMessage: Conversation creation notice:', createErr);
          }
        }

        const effectiveConvId = convId || targetConvId;
        const existingConv = conversations.find((c) => String(c.id) === String(effectiveConvId));

        const sId =
          targetProduct?.seller_id ||
          targetProduct?.seller?.id ||
          targetProduct?.sellerId ||
          activeChatProduct?.seller_id ||
          activeChatProduct?.seller?.id ||
          activeChatProduct?.sellerId ||
          existingConv?.sellerId ||
          existingConv?.seller_id ||
          existingConv?.seller?.id;

        const bId =
          targetProduct?.buyerId ||
          targetProduct?.buyer_id ||
          targetProduct?.buyer?.id ||
          activeChatProduct?.buyerId ||
          activeChatProduct?.buyer_id ||
          activeChatProduct?.buyer?.id ||
          existingConv?.buyerId ||
          existingConv?.buyer_id ||
          existingConv?.buyer?.id;

        const isMeSeller = currentUser?.id && sId && String(currentUser.id) === String(sId);
        const recipientId = isMeSeller ? bId : sId;

        const participantIds = [
          isMeSeller ? currentUser?.id : recipientId,
          isMeSeller ? recipientId : currentUser?.id,
          sId,
          bId,
        ].filter(Boolean);

        // Build rich convMeta for live websocket broadcasting
        const convMeta = {
          productId: targetProduct?.id || activeChatProduct?.id || existingConv?.productId,
          productTitle: targetProduct?.title || activeChatProduct?.title || existingConv?.productTitle || 'Campus Item',
          productPrice: targetProduct?.price || activeChatProduct?.price || existingConv?.productPrice || 0,
          productImage: targetProduct?.cover_image_url || targetProduct?.coverImage || targetProduct?.image || activeChatProduct?.cover_image_url || (typeof activeChatProduct?.images?.[0] === 'string' ? activeChatProduct.images[0] : activeChatProduct?.images?.[0]?.image_url) || activeChatProduct?.image || existingConv?.productImage || '/images/placeholder.svg',
          sellerId: isMeSeller ? currentUser?.id : recipientId,
          sellerName: isMeSeller ? (currentUser?.name || 'Seller') : (existingConv?.sellerName || targetProduct?.seller?.name || 'Seller'),
          buyerId: isMeSeller ? recipientId : currentUser?.id,
          buyerName: isMeSeller ? (existingConv?.buyerName || 'Buyer') : (currentUser?.name || 'Buyer'),
          recipientId: recipientId,
          participantIds: participantIds,
          senderName: currentUser?.name || 'Student',
          senderAvatar: currentUser?.avatar || null,
        };

        const sentMsg = await chatService.sendMessage(effectiveConvId, currentUser.id, trimmed, imageUrl, convMeta, clientMsgId);
        if (chatService.isMessageUnsent(clientMsgId)) {
          return null;
        }
        if (sentMsg) {
          const resolvedConvId = sentMsg?.conversation_id || effectiveConvId;
          if (resolvedConvId && String(resolvedConvId) !== String(effectiveConvId)) {
            activeConversationIdRef.current = resolvedConvId;
            setActiveConversationId(resolvedConvId);
            try {
              sessionStorage.setItem('srmart_active_conv_id', String(resolvedConvId));
            } catch (e) { }
            setConversations((prev) =>
              prev.map((c) => (c && String(c.id) === String(effectiveConvId) ? { ...c, id: resolvedConvId } : c))
            );
          }

          upsertConversation(resolvedConvId, sentMsg);
          // NOTE: do NOT call markMessagesRead here — "Seen" must only be triggered by the recipient viewing the chat
          markConversationNotificationsRead(resolvedConvId);
          chatService.broadcastSync({
            type: 'NEW_CHAT_MESSAGE',
            conversationId: resolvedConvId,
            message: sentMsg,
            productId: targetProduct?.id || activeChatProduct?.id || null,
          });
          sendChatPushAlert({
            conversationId: resolvedConvId,
            messageId: sentMsg?.id,
            fallbackSnippet: previewSnippet,
          }).then((res) => {
            if (res && res.ok === false && !res.skipped) {
              console.warn('[PUSH] Chat push dispatch issue:', res.error || res);
            }
          }).catch((err) => {
            console.warn('[PUSH] Chat push dispatch exception:', err?.message || err);
          });

          return sentMsg;
        }

        return null;
      } catch (err) {
        console.error('[CHAT] addMessage: FAILED:', err);
        throw err;
      }
    } else {
      console.warn('[CHAT] addMessage: Supabase not configured or no user, using local only');
      return optimisticSentMsg;
    }
  };

  const unsendMessage = async (messageId, targetConvId = null, passedUniqueIds = [], passedTargetMsg = null) => {
    if (!messageId) return false;

    const convId = targetConvId || activeConversationId;
    const strMsgId = String(messageId);

    // Look for target message in memory to resolve both server id and clientMsgId
    const targetConv = conversations.find((c) => String(c.id) === String(convId));
    const targetMsg = passedTargetMsg || targetConv?.messages?.find(
      (m) => m && (String(m.id) === strMsgId || (m.clientMsgId && String(m.clientMsgId) === strMsgId))
    );

    const idList = [strMsgId, ...(Array.isArray(passedUniqueIds) ? passedUniqueIds : [])];
    if (targetMsg) {
      if (targetMsg.id) idList.push(String(targetMsg.id));
      if (targetMsg.clientMsgId) idList.push(String(targetMsg.clientMsgId));
    }
    const uniqueIds = [...new Set(idList.filter(Boolean))];
    const isLocalFailedOnly = Boolean(targetMsg?.failed);

    if (isSupabaseConfigured && !isLocalFailedOnly && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data to unsend this message.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }

    const previousConversationsSnapshot = conversations;

    uniqueIds.forEach((id) => {
      chatService.rememberUnsentMessageId(id);
      chatService.purgeMessageFromAllCaches(id, currentUser?.id);
    });

    const recipientId = (targetConv?.buyerId || targetConv?.buyer_id) && (targetConv?.sellerId || targetConv?.seller_id)
      ? (String(currentUser?.id) === String(targetConv.sellerId || targetConv.seller_id) ? (targetConv.buyerId || targetConv.buyer_id) : (targetConv.sellerId || targetConv.seller_id))
      : (targetConv?.sellerId || targetConv?.seller_id || targetConv?.buyerId || targetConv?.buyer_id || null);
    const participantIds = [targetConv?.sellerId || targetConv?.seller_id, targetConv?.buyerId || targetConv?.buyer_id].filter(Boolean);

    setConversations((prev) => {
      const updatedList = prev
        .map((conv) => {
          const matchesConv =
            (convId && String(conv.id) === String(convId)) ||
            (conv.messages && conv.messages.some((m) => uniqueIds.includes(String(m.id)) || (m.clientMsgId && uniqueIds.includes(String(m.clientMsgId)))));

          if (matchesConv) {
            const currentMsgs = (conv.messages || []).filter(
              (m) => m && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
            );
            const updatedMsgs = currentMsgs.filter((m) => {
              if (!m) return false;
              if (uniqueIds.includes(String(m.id))) return false;
              if (m.clientMsgId && uniqueIds.includes(String(m.clientMsgId))) return false;
              return true;
            });

            let lastMsgSnippet = conv.lastMessage || '';
            let lastMsgTime = conv.lastTime || 'Recently';

            if (updatedMsgs.length > 0) {
              const lastMsgObj = updatedMsgs[updatedMsgs.length - 1];
              const parsed = chatService.parseMessageContent(lastMsgObj.text);
              lastMsgSnippet = parsed.imageUrl
                ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
                : (parsed.text || '');
              lastMsgTime = lastMsgObj.time || (lastMsgObj.createdAt ? formatTimeAmPm(lastMsgObj.createdAt || lastMsgObj.time) : (conv.lastTime || 'Recently'));
            } else if (currentMsgs.length > 0) {
              lastMsgSnippet = '';
            }

            const unreadMsgs = updatedMsgs.filter(
              (m) => (m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))) && !m.read
            );

            return {
              ...conv,
              messages: updatedMsgs,
              lastMessage: lastMsgSnippet,
              lastTime: lastMsgTime,
              lastMessageAt: updatedMsgs.length > 0 ? (updatedMsgs[updatedMsgs.length - 1].createdAt || conv.lastMessageAt) : null,
              unread: unreadMsgs.length > 0,
              unreadCount: unreadMsgs.length,
            };
          }
          return conv;
        })
        .filter(Boolean);

      chatService.setStoredConversations(currentUser?.id, updatedList);
      return updatedList;
    });

    if (isSupabaseConfigured) {
      try {
        let userId = currentUser?.id;
        try {
          const session = await authService.getSession();
          if (session?.user?.id) userId = session.user.id;
        } catch (e) { }

        if (uniqueIds.length > 0) {
          await chatService.unsendMessage(uniqueIds[0], userId, convId, recipientId, participantIds, uniqueIds, targetMsg);
        }
      } catch (err) {
        console.warn('Error unsending message in Supabase:', err);
        chatService.forgetUnsentMessageIds(uniqueIds);
        if (targetMsg && convId) {
          setConversations((prev) => {
            const existsInPrev = prev.some((c) => c && String(c.id) === String(convId));
            if (!existsInPrev) {
              chatService.setStoredConversations(currentUser?.id, previousConversationsSnapshot);
              return previousConversationsSnapshot;
            }
            const restored = prev.map((c) => {
              if (!c || String(c.id) !== String(convId)) return c;
              const msgs = Array.isArray(c.messages) ? c.messages : [];
              const exists = msgs.some((m) => m && uniqueIds.includes(String(m.id)));
              if (exists) return c;
              const nextMsgs = [...msgs, targetMsg].sort(
                (a, b) => new Date(a.createdAt || a.created_at || 0).getTime() - new Date(b.createdAt || b.created_at || 0).getTime()
              );
              const last = nextMsgs[nextMsgs.length - 1];
              const parsed = last ? chatService.parseMessageContent(last.text) : { text: '', imageUrl: null };
              const imgUrl = last?.imageUrl || parsed.imageUrl;
              const snippet = imgUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '');
              return { ...c, messages: nextMsgs, lastMessage: snippet };
            });
            chatService.setStoredConversations(currentUser?.id, restored);
            return restored;
          });
        } else {
          setConversations(previousConversationsSnapshot);
          chatService.setStoredConversations(currentUser?.id, previousConversationsSnapshot);
        }
        const norm = normalizeError(err, 'chat');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        throw new Error(norm.message);
      }
    }

    // Remove only alerts tied to the selected message.
    setNotifications(prev => prev.filter(n =>
      !uniqueIds.some(id => String(n.messageId || n.message_id) === id ||
        String(n.id) === id || String(n.id) === `notif-msg-${id}`)
    ));

    return true;
  };

  const addProduct = async (newProduct) => {
    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data before publishing.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }
    const opKey = `add_${newProduct?.title || ''}_${newProduct?.price || ''}`;
    if (inFlightListingOpsRef.current.has(opKey)) {
      return null;
    }
    inFlightListingOpsRef.current.add(opKey);

    try {
      let created = null;

      if (isSupabaseConfigured) {
        const session = await authService.getSession();
        const sellerId = session?.user?.id || currentUser?.id;
        const activeName = currentUser?.name || currentUser?.full_name || session?.user?.user_metadata?.full_name;
        const activeDept = currentUser?.department || session?.user?.user_metadata?.department;
        const activeYear = currentUser?.year || currentUser?.year_of_study || session?.user?.user_metadata?.year_of_study;
        created = await listingService.createListing(sellerId, {
          ...newProduct,
          sellerName: activeName,
          sellerDepartment: activeDept,
          sellerYear: activeYear,
        });

        if (!created) {
          throw new Error("Couldn't save listing to server. Please try again.");
        }
      } else {
        // Offline / Local fallback only if Supabase is completely unconfigured
        const todayStr = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        const slug = `${(newProduct.title || 'campus-item').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-4)}`;
        const mainImg = newProduct.images && newProduct.images.length > 0 ? newProduct.images[0] : (newProduct.image || '/images/placeholder.svg');
        created = {
          id: `prod-${Date.now()}`,
          slug: slug,
          created_at: new Date().toISOString(),
          listedDate: todayStr,
          status: 'available',
          image: mainImg,
          images: newProduct.images && newProduct.images.length > 0 ? newProduct.images : [mainImg],
          seller: {
            id: currentUser?.id || 'demo-user',
            name: currentUser?.name || 'Student Seller',
            year: (currentUser?.year && currentUser.year !== 'Student') ? currentUser.year : '—',
            department: (currentUser?.department && currentUser.department !== 'Engineering') ? currentUser.department : '—',
            avatar: currentUser?.avatar || null,
          },
          ...newProduct,
        };
      }

      setProducts((prev) => [created, ...prev.filter((p) => p.id !== created.id)]);
      if (created.status !== 'available') return created;
      updateTotalListingsCount((prev) => (typeof prev === 'number' ? prev + 1 : prev));

      try {
        localStorage.setItem('srmart_last_sync_iso', new Date().toISOString());
        sessionStorage.removeItem('srmart_browse_scroll_pos');
        sessionStorage.removeItem('srmart_scroll_/browse');
      } catch (e) { }

      broadcastMarketplaceEvent({ action: 'INSERT', listing: created });

      if (created) {
        feedPulseRef.current = {
          v: created.updated_at || created.created_at || new Date().toISOString(),
          c: (feedPulseRef.current.c || 0) + 1,
          head: String(created.id || ''),
        };
      }

      return created;
    } finally {
      inFlightListingOpsRef.current.delete(opKey);
    }
  };

  const refreshListings = async (silent = false, bypassCache = false) => {
    if (!isSupabaseConfigured) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsOnline(false);
      setListingsError('No internet connection. Please check your Wi-Fi or mobile data and try again.');
      if (!silent) {
        setLoading(false);
        showToast({
          type: 'error',
          title: 'No Internet Connection',
          message: 'Check your Wi-Fi or mobile data and try again.',
        });
      }
      return;
    }
    const now = Date.now();
    const lastFetch = parseInt(sessionStorage.getItem('srmart_listings_last_fetch') || localStorage.getItem('srmart_listings_last_fetch') || '0', 10);
    // If silent heartbeat, use dynamic cooldown (4s if disconnected / >200 users, 25s if connected)
    const minSilentInterval = (isListingsSubscribedRef.current) ? 25000 : 4000;
    if (silent && !bypassCache && now - lastFetch < minSilentInterval) return;

    if (inFlightRefreshPromiseRef.current) {
      return inFlightRefreshPromiseRef.current;
    }

    const runRefresh = async () => {
      try {
        const latestProducts = productsRef.current || [];
        const latestUser = currentUserRef.current || null;
        const latestSavedIds = savedProductIdsRef.current || [];
        if (!silent && latestProducts.length === 0) setLoading(true);

        // ⚡ High-efficiency Delta Sync: only during silent background heartbeats when cache is valid
        const lastSyncIso = localStorage.getItem('srmart_last_sync_iso');
        const hasCachedProducts = Array.isArray(latestProducts) && latestProducts.length > 0;
        const lastSyncTime = lastSyncIso ? new Date(lastSyncIso).getTime() : 0;
        const isSyncValid = !isNaN(lastSyncTime) && lastSyncTime > 0 && (now - lastSyncTime < 24 * 60 * 60 * 1000);

        let activeIds = null;
        if (silent && !bypassCache && hasCachedProducts && lastSyncIso && isSyncValid) {
          // Query delta listings first (transfers only items created or updated since last visit; 20 bytes if nothing changed)
          const delta = await listingService.getDeltaListings(lastSyncIso);
          if (Array.isArray(delta) && (delta.length > 0 || !totalListingsCountRef.current || feedPulseRef.current.c !== totalListingsCountRef.current)) {
            activeIds = await listingService.getActiveListingIds();
          }

          if (Array.isArray(activeIds) && activeIds.length >= 0) {
            updateTotalListingsCount(activeIds.length);
            setHasMoreListings(activeIds.length > Math.max(18, latestProducts.length));
          }

          if (Array.isArray(delta)) {
            const nextSyncIso = delta.syncThrough;
            try {
              localStorage.setItem('srmart_last_sync_iso', nextSyncIso);
              localStorage.setItem('srmart_listings_last_fetch', String(now));
              sessionStorage.setItem('srmart_listings_last_fetch', String(now));
            } catch (e) { }

            setProducts((prev) => {
              const map = new Map((prev || []).map((p) => [String(p.id), p]));
              delta.forEach((d) => {
                if (d && d.id) {
                  if (d.status === 'available') {
                    const existing = map.get(String(d.id)) || {};
                    const mergedItem = { ...existing, ...d };
                    map.set(String(d.id), mergedItem);
                    try {
                      window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'INSERT', listing: mergedItem } }));
                    } catch (e) { }
                  } else {
                    const isOwner = Boolean(latestUser?.id && String(d.seller_id) === String(latestUser.id));
                    if (!isOwner) {
                      map.delete(String(d.id));
                    } else {
                      const existing = map.get(String(d.id)) || {};
                      map.set(String(d.id), { ...existing, ...d });
                    }
                    try {
                      if (d.status === 'sold') {
                        window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'STATUS', listingId: d.id, status: 'sold' } }));
                      } else {
                        window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail: { action: 'DELETE', listingId: d.id } }));
                      }
                    } catch (e) { }
                  }
                }
              });

              // Prune deleted listings using activeIds (respecting Edge Cache latency for newly created listings)
              if (Array.isArray(activeIds)) {
                const activeIdSet = new Set(activeIds.map(String));
                for (const [id, item] of map.entries()) {
                  const isOwner = Boolean(
                    (latestUser?.id && String(item?.seller_id) === String(latestUser.id)) ||
                    (latestUser?.id && String(item?.seller?.id) === String(latestUser.id))
                  );
                  const itemAgeMs = item?.created_at ? (Date.now() - new Date(item.created_at).getTime()) : 0;
                  // Never prune recent listings (created within 2 hours) or owner's listings because of Cloudflare Edge caching
                  const isRecent = !item?.created_at || isNaN(itemAgeMs) || itemAgeMs < 2 * 60 * 60 * 1000;
                  const isSaved = (latestSavedIds || []).some((sid) => String(sid).toLowerCase() === String(id).toLowerCase());
                  if (!isOwner && !isSaved && !isRecent && item?.status === 'available' && !activeIdSet.has(id)) {
                    map.delete(id);
                  }
                }
              }

              const merged = Array.from(map.values());
              updateFeedPulseBaseline(merged);
              if (areProductListsEqual(prev, merged)) {
                return prev;
              }
              saveProductsToLocalStorage(merged);
              return merged;
            });

            if (!silent) setLoading(false);
            return;
          }
        }

        // Initial, manual, or full sync when cache is empty (up to 100 items so all 4 sort options have full catalog ordered upfront)
        const fetchLimit = Array.isArray(activeIds) && activeIds.length > 0 && activeIds.length <= 100
          ? Math.max(18, activeIds.length)
          : 18;
        const { data: dbListings, count, error: fetchErr } = await listingService.getListings({
          page: 1,
          limit: fetchLimit,
          status: 'available',
          bypassCache
        });
        if (fetchErr) throw fetchErr;
        currentPageRef.current = 1;
        const nextSyncIso = new Date(now).toISOString();
        try {
          localStorage.setItem('srmart_last_sync_iso', nextSyncIso);
          localStorage.setItem('srmart_listings_last_fetch', String(now));
          sessionStorage.setItem('srmart_listings_last_fetch', String(now));
        } catch (e) { }

        if (typeof count === 'number' && count >= 0) {
          updateTotalListingsCount(count);
          setHasMoreListings(count > (dbListings?.length || 0));
        } else if (Array.isArray(dbListings)) {
          setHasMoreListings(dbListings.length >= Math.min(50, fetchLimit));
        }
        if (Array.isArray(dbListings)) {
          dbListings.forEach((p) => {
            if (p?.id) unmarkListingAsDeletedLocal(p.id);
            if (p?.slug) unmarkListingAsDeletedLocal(p.slug);
          });
          setProducts((prev) => {
            const activeUserId = currentUserRef.current?.id || lastSyncedUserRef.current;
            const merged = mergeWithUserOwnListings(dbListings, prev, activeUserId);
            updateFeedPulseBaseline(merged, count);
            if (areProductListsEqual(prev, merged)) {
              return prev;
            }
            saveProductsToLocalStorage(merged);
            return merged;
          });
          setListingsError(null);
        }
      } catch (err) {
        if (!silent) {
          console.warn('Listing fetch retry notice:', err);
          const normalized = normalizeError(err, 'listing');
          setListingsError(normalized.message || "Couldn't load campus listings. Please check your connection and try again.");
        }
      } finally {
        if (!silent) setLoading(false);
        inFlightRefreshPromiseRef.current = null;
      }
    };

    inFlightRefreshPromiseRef.current = runRefresh();
    return inFlightRefreshPromiseRef.current;
  };
  refreshListingsRef.current = refreshListings;

  /**
   * Fast, 0-egress Edge Pulse Checker on Navigation & Click.
   * Hits Cloudflare Edge /api/feed-pulse (~65 bytes). If campus feed has updated,
   * performs a precision delta sync so new posts arrive on navigation and clicks without F5 reload.
   */
  const checkFeedPulseAndSync = useCallback(async (force = false) => {
    if (!isSupabaseConfigured) return;
    try {
      const pulse = await listingService.getFeedPulse(force);
      if (!pulse) return;
      const currentLocal = feedPulseRef.current;
      const hasChanged = force ||
        (!currentLocal.v && !currentLocal.head) ||
        (pulse.v && pulse.v !== currentLocal.v) ||
        (pulse.c !== undefined && currentLocal.c !== undefined && pulse.c !== currentLocal.c) ||
        (pulse.head && pulse.head !== currentLocal.head);

      if (hasChanged) {
        const lastSyncIso = localStorage.getItem('srmart_last_sync_iso');
        if (lastSyncIso) {
          const delta = await listingService.getDeltaListings(lastSyncIso);
          if (delta === null) {
            await refreshListings(true, true).catch(() => {});
            feedPulseRef.current = pulse;
            return;
          }
          if (Array.isArray(delta) && delta.length > 0) {
            const nextSyncIso = delta.syncThrough;
            try {
              localStorage.setItem('srmart_last_sync_iso', nextSyncIso);
              localStorage.setItem('srmart_listings_last_fetch', String(Date.now()));
              sessionStorage.setItem('srmart_listings_last_fetch', String(Date.now()));
            } catch (e) { }

            const currentList = Array.isArray(productsRef.current) ? productsRef.current : [];
            const map = new Map(currentList.map((p) => [String(p.id), p]));
            const pendingEvents = [];
            let availableDeltaCount = 0;

            delta.forEach((d) => {
              if (d && d.id) {
                const prevItem = map.get(String(d.id));
                if (d.status === 'available') {
                  if (!prevItem || prevItem.status !== 'available') availableDeltaCount += 1;
                  const mergedItem = { ...(prevItem || {}), ...d };
                  map.set(String(d.id), mergedItem);
                  pendingEvents.push({ action: 'INSERT', listing: mergedItem });
                } else {
                  if (prevItem && prevItem.status === 'available') availableDeltaCount -= 1;
                  const isOwner = Boolean(currentUser?.id && String(d.seller_id) === String(currentUser.id));
                  if (!isOwner) {
                    map.delete(String(d.id));
                  } else {
                    map.set(String(d.id), { ...(prevItem || {}), ...d });
                  }
                  pendingEvents.push(
                    d.status === 'sold'
                      ? { action: 'STATUS', listingId: d.id, status: 'sold', listing: d }
                      : { action: 'DELETE', listingId: d.id }
                  );
                }
              }
            });

            if (typeof pulse.c === 'number' && Number.isFinite(pulse.c) && pulse.c >= 0) {
              updateTotalListingsCount(pulse.c);
            } else if (availableDeltaCount !== 0) {
              updateTotalListingsCount((prevCount) => Math.max(0, prevCount + availableDeltaCount));
            }
            const merged = Array.from(map.values());
            setProducts(merged);
            saveProductsToLocalStorage(merged);
            feedPulseRef.current = pulse;
            if (!pulse.v || !pulse.head) {
              updateFeedPulseBaseline(merged, typeof pulse.c === 'number' ? pulse.c : undefined);
            }
            pendingEvents.forEach((detail) => {
              try {
                window.dispatchEvent(new CustomEvent('srmart_listing_sync', { detail }));
              } catch (e) { }
            });
            return;
          }
        }
        await refreshListings(true, true).catch(() => { });
        feedPulseRef.current = pulse;
      }
    } catch (e) {
      console.warn('checkFeedPulseAndSync error:', e);
    }
  }, [currentUser?.id]);

  const toggleSaveProduct = async (productId, explicitProductObj = null) => {
    if (!currentUser) {
      openAuthModal();
      return;
    }
    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      showToast({
        type: 'error',
        title: "You're offline",
        message: 'Connect to Wi-Fi or mobile data to update saved items.',
      });
      return;
    }

    const strTargetId = String(productId || '');
    const targetProd = explicitProductObj || products.find((p) => p && (String(p.id).toLowerCase() === strTargetId.toLowerCase() || (p.slug && String(p.slug).toLowerCase() === strTargetId.toLowerCase())));
    const resolvedId = targetProd?.id || productId;
    const strResolvedId = String(resolvedId || '');

    // Collect ALL matching keys (UUID, slug, target ID) in lowercase
    const idSet = new Set();
    if (strTargetId) idSet.add(strTargetId.toLowerCase());
    if (strResolvedId) idSet.add(strResolvedId.toLowerCase());
    if (targetProd?.id) idSet.add(String(targetProd.id).toLowerCase());
    if (targetProd?.slug) idSet.add(String(targetProd.slug).toLowerCase());
    if (explicitProductObj?.id) idSet.add(String(explicitProductObj.id).toLowerCase());
    if (explicitProductObj?.slug) idSet.add(String(explicitProductObj.slug).toLowerCase());

    const opKey = strResolvedId.toLowerCase();
    const lastOpTime = inFlightSaveOpsRef.current.get(opKey) || 0;
    const nowTime = Date.now();
    if (nowTime - lastOpTime < 350) {
      return; // Debounce rapid accidental double-clicks within 350ms
    }
    inFlightSaveOpsRef.current.set(opKey, nowTime);

    try {
      if (targetProd) {
        const nowMs = Date.now();
        const isSold = targetProd.status === 'sold' || targetProd.status === 'archived';
        const isPastGrace = isSold && Boolean(
          targetProd.photos_purged ||
          targetProd.specifications?.photos_purged ||
          (targetProd.auto_delete_at && new Date(targetProd.auto_delete_at).getTime() <= nowMs) ||
          (targetProd.sold_at && (nowMs - new Date(targetProd.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
        );
        if (isPastGrace) {
          showToast({
            type: 'info',
            title: 'Item Expired',
            message: 'This item was sold more than 7 days ago and can no longer be saved.',
          });
          return;
        }
      }

      const currentSaved = savedProductIdsRef.current || savedProductIds || [];
      const isSaved = currentSaved.some((id) => idSet.has(String(id).toLowerCase()));

      const nextSavedIds = isSaved
        ? currentSaved.filter((id) => !idSet.has(String(id).toLowerCase()))
        : Array.from(new Set([resolvedId, ...currentSaved]));

      setSavedProductIds(nextSavedIds);
      savedProductIdsRef.current = nextSavedIds;
      try {
        localStorage.setItem('srmart_saved_product_ids', JSON.stringify(nextSavedIds));
      } catch (e) { }

      // When newly saving, guarantee full product object is in products state and localStorage
      if (!isSaved && targetProd) {
        setProducts((prev) => {
          const exists = (prev || []).some((p) => p && idSet.has(String(p.id).toLowerCase()));
          if (!exists) {
            const next = [targetProd, ...(prev || [])];
            saveProductsToLocalStorage(next);
            return next;
          }
          return prev;
        });
      }

      // Immediately bust saved cache so any sync sees fresh state
      savedService.clearCache(currentUser.id);

      // Multi-device instant WebSocket broadcast directly to user's other devices (e.g. PC / phone)
      try {
        const userChannel = chatService.getOrCreateUserChannel(currentUser.id);
        if (userChannel) {
          chatService.sendBroadcast(userChannel, 'saved_items_changed', {
            action: isSaved ? 'UNSAVE' : 'SAVE',
            listingId: strResolvedId,
            product: targetProd || null,
          });
        }
        window.dispatchEvent(
          new CustomEvent('srmart_saved_sync', {
            detail: { action: isSaved ? 'UNSAVE' : 'SAVE', listingId: strResolvedId },
          })
        );
      } catch (e) { }

      if (isSupabaseConfigured && currentUser?.id) {
        try {
          await savedService.toggleSaveListing(currentUser.id, resolvedId, isSaved);
        } catch (err) {
          console.error('Error toggling save in Supabase:', err);
          // Rollback state if DB write fails
          setSavedProductIds((prev) =>
            isSaved ? Array.from(new Set([...prev, resolvedId])) : prev.filter((id) => !idSet.has(String(id).toLowerCase()))
          );
          try {
            const rollbackIds = isSaved
              ? Array.from(new Set([...currentSaved, resolvedId]))
              : currentSaved.filter((id) => !idSet.has(String(id).toLowerCase()));
            localStorage.setItem('srmart_saved_product_ids', JSON.stringify(rollbackIds));
            savedProductIdsRef.current = rollbackIds;
          } catch (e) { }
          showToast({
            type: 'error',
            title: "Couldn't update saved item",
            message: 'Please check your connection and try again.',
          });
        }
      }
    } finally {
      // Cooldown timer automatically releases key after 350ms without holding locks across network lag
    }
  };

  const evictEdgeListingCache = async (keys = []) => {
    if (typeof fetch !== 'function') return;
    const uniqueKeys = Array.from(new Set((keys || []).filter(Boolean)));
    if (uniqueKeys.length === 0) return;
    const headers = { 'Cache-Control': 'no-cache' };
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.access_token) {
        headers.Authorization = `Bearer ${sessionData.session.access_token}`;
      }
    } catch { }
    await Promise.race([
      Promise.allSettled(
        uniqueKeys.map((key) =>
          fetch(`/api/listing/${encodeURIComponent(String(key).toLowerCase())}`, {
            method: 'HEAD',
            headers,
          })
        )
      ),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  };

  const toggleSoldStatus = async (productIdOrItem, explicitNewStatus = null) => {
    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data to update listing status.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }
    const itemObj = (typeof productIdOrItem === 'object' && productIdOrItem !== null) ? productIdOrItem : null;
    const rawId = itemObj ? (itemObj.id || itemObj.slug) : productIdOrItem;
    const strProductId = String(rawId || '').toLowerCase().trim();

    const target = itemObj || products.find(
      (p) => p && (String(p.id).toLowerCase() === strProductId || (p.slug && String(p.slug).toLowerCase() === strProductId))
    );
    const targetId = target?.id || rawId;
    const targetIdLower = String(targetId).toLowerCase().trim();
    const targetSlugLower = target?.slug ? String(target.slug).toLowerCase().trim() : '';
    const previousStatus = target?.status || itemObj?.status || 'available';
    const isTargetSold = previousStatus === 'sold';
    const newStatus = explicitNewStatus
      ? explicitNewStatus
      : (isTargetSold ? 'available' : 'sold');

    // Upfront ownership verification
    const sellerId = target?.seller_id || target?.seller?.id || itemObj?.seller_id || itemObj?.seller?.id;
    if (sellerId && currentUser?.id && String(sellerId).toLowerCase() !== String(currentUser.id).toLowerCase()) {
      throw new Error('Unauthorized: You can only modify your own listings.');
    }

    if (isTargetSold && newStatus === 'available' && target) {
      const now = Date.now();
      const pastGrace = Boolean(
        target.photos_purged ||
        target.specifications?.photos_purged ||
        (target.auto_delete_at && new Date(target.auto_delete_at).getTime() <= now) ||
        (target.sold_at && (now - new Date(target.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
      );
      if (pastGrace) {
        throw new Error('This listing has expired after 7 days and photos were deleted. Please upload a new listing.');
      }
    }

    const now = new Date();
    const autoDelete = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    // Track recently toggled status to protect from premature network re-fetch overwrites
    recentlyToggledSoldRef.current.set(targetIdLower, { status: newStatus, timestamp: Date.now() });
    if (targetSlugLower) {
      recentlyToggledSoldRef.current.set(targetSlugLower, { status: newStatus, timestamp: Date.now() });
    }

    // Instantly update listed item count only when status actually transitions
    const prevEffectiveStatus = isTargetSold ? 'sold' : 'available';
    if (prevEffectiveStatus !== newStatus) {
      if (newStatus === 'sold') {
        updateTotalListingsCount((prev) => Math.max(0, prev - 1));
      } else if (newStatus === 'available') {
        updateTotalListingsCount((prev) => prev + 1);
      }
    }

    setProducts((prev) => {
      const next = prev.map((p) => {
        const pId = String(p?.id || '').toLowerCase().trim();
        const pSlug = String(p?.slug || '').toLowerCase().trim();
        const isMatch = (pId && pId === targetIdLower) ||
          (targetSlugLower && (pSlug === targetSlugLower || pId === targetSlugLower)) ||
          (strProductId && (pId === strProductId || pSlug === strProductId));
        if (isMatch) {
          return {
            ...p,
            status: newStatus,
            sold_at: newStatus === 'sold' ? now.toISOString() : null,
            auto_delete_at: newStatus === 'sold' ? autoDelete.toISOString() : null,
          };
        }
        return p;
      });
      saveProductsToLocalStorage(next);
      return next;
    });

    const previousConvsSnapshot = conversations;
    if (newStatus === 'available') {
      unmarkListingAsDeletedLocal(targetId);
      if (target?.slug) unmarkListingAsDeletedLocal(target.slug);
      if (target?.id) unmarkListingAsDeletedLocal(target.id);
    }
    setConversations((prev) =>
      prev.map((c) => {
        if (!c) return c;
        const match = String(c.productId).toLowerCase() === targetIdLower ||
          (targetSlugLower && String(c.productId).toLowerCase() === targetSlugLower) ||
          (target?.id && String(c.productId).toLowerCase() === String(target.id).toLowerCase());
        if (match) {
          return {
            ...c,
            isItemDeleted: newStatus === 'deleted',
            itemDeleted: newStatus === 'deleted',
            status: newStatus,
          };
        }
        return c;
      })
    );

    listingService.invalidateListingCache(targetId);
    if (target?.slug) listingService.invalidateListingCache(target.slug);
    if (currentUser?.id) listingService.clearMyListingsCache?.(currentUser.id);

    if (isSupabaseConfigured) {
      try {
        await listingService.toggleSoldStatus(targetId, previousStatus);
        broadcastMarketplaceEvent({
          action: 'STATUS',
          listingId: targetId,
          status: newStatus,
          sold_at: newStatus === 'sold' ? now.toISOString() : null,
          auto_delete_at: newStatus === 'sold' ? autoDelete.toISOString() : null,
        });
        await evictEdgeListingCache([targetId, target?.slug]).catch(() => { });
      } catch (err) {
        recentlyToggledSoldRef.current.delete(targetIdLower);
        if (targetSlugLower) recentlyToggledSoldRef.current.delete(targetSlugLower);

        // Rollback optimistic state, conversations, and count if DB write fails
        if (newStatus === 'sold') {
          updateTotalListingsCount((prev) => prev + 1);
        } else if (newStatus === 'available') {
          updateTotalListingsCount((prev) => Math.max(0, prev - 1));
        }
        setConversations(previousConvsSnapshot);
        setProducts((prev) => {
          const rolledBack = prev.map((p) => {
            const pId = String(p?.id || '').toLowerCase().trim();
            const pSlug = String(p?.slug || '').toLowerCase().trim();
            const isMatch = (pId && pId === targetIdLower) ||
              (targetSlugLower && (pSlug === targetSlugLower || pId === targetSlugLower)) ||
              (strProductId && (pId === strProductId || pSlug === strProductId));
            if (isMatch) {
              return {
                ...p,
                status: previousStatus,
                sold_at: target?.sold_at ?? null,
                auto_delete_at: target?.auto_delete_at ?? null,
              };
            }
            return p;
          });
          saveProductsToLocalStorage(rolledBack);
          return rolledBack;
        });
        const norm = normalizeError(err, 'listing');
        showToast({
          type: 'error',
          title: norm.title || 'Update failed',
          message: norm.message || 'Failed to update listing status. Please try again.',
        });
        throw new Error(norm.message);
      } finally {
        setTimeout(() => {
          recentlyToggledSoldRef.current.delete(targetIdLower);
          if (targetSlugLower) recentlyToggledSoldRef.current.delete(targetSlugLower);
        }, 10000);
      }
    } else {
      broadcastMarketplaceEvent({
        action: 'STATUS',
        listingId: targetId,
        status: newStatus,
        sold_at: newStatus === 'sold' ? now.toISOString() : null,
        auto_delete_at: newStatus === 'sold' ? autoDelete.toISOString() : null,
      });
    }
  };

  const updateProduct = async (productId, updatedFields) => {
    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data to save listing changes.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }
    const opKey = `update_${productId}`;
    if (inFlightListingOpsRef.current.has(opKey)) {
      return null;
    }
    inFlightListingOpsRef.current.add(opKey);

    const todayStr = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    const nowIso = new Date().toISOString();
    const previousProducts = products;
    const updatedSpecs = {
      ...(updatedFields.specifications || {}),
      user_edited: true,
      user_edited_at: updatedFields.user_edited_at || nowIso,
    };
    const fieldsToSave = {
      ...updatedFields,
      isEdited: true,
      lastUpdated: todayStr,
      user_edited: true,
      user_edited_at: updatedFields.user_edited_at || nowIso,
      specifications: updatedSpecs,
    };

    if (updatedFields.status === 'available') {
      unmarkListingAsDeletedLocal(productId);
      const targetP = products.find((p) => p.id === productId || p.slug === productId);
      if (targetP?.slug) unmarkListingAsDeletedLocal(targetP.slug);
      if (targetP?.id) unmarkListingAsDeletedLocal(targetP.id);
      setConversations((prev) =>
        prev.map((c) => {
          if (!c) return c;
          const match = String(c.productId) === String(productId) ||
            (targetP?.slug && String(c.productId) === String(targetP.slug)) ||
            (targetP?.id && String(c.productId) === String(targetP.id));
          if (match) {
            return {
              ...c,
              isItemDeleted: false,
              itemDeleted: false,
              status: 'available',
            };
          }
          return c;
        })
      );
    }

    try {
      setProducts((prev) =>
        prev.map((p) => {
          if (p.id === productId || p.slug === productId) {
            const updated = {
              ...p,
              ...fieldsToSave,
              isEdited: true,
              lastUpdated: todayStr,
              user_edited: true,
              user_edited_at: fieldsToSave.user_edited_at,
            };
            const effCover =
              updatedFields.specifications?.coverViewImages?.[0] ||
              updatedFields.specifications?.coverViewImages?.['0'] ||
              updatedFields.cover_image_url ||
              updatedFields.coverImage ||
              updatedFields.specifications?.coverImage ||
              updatedFields.image ||
              (updatedFields.images && updatedFields.images[0]);
            if (effCover) {
              updated.cover_image_url = effCover;
              updated.coverImage = effCover;
              updated.image = effCover;
            }
            if (updatedFields.images && updatedFields.images.length > 0) {
              updated.images = updatedFields.images;
            }
            return updated;
          }
          return p;
        })
      );

      const sanitizedOptimistic = { id: productId, ...fieldsToSave };
      if (sanitizedOptimistic.images && sanitizedOptimistic.images.some((img) => typeof img === 'string' && img.startsWith('data:'))) {
        delete sanitizedOptimistic.images;
        delete sanitizedOptimistic.image;
      }
      if (sanitizedOptimistic.specifications) {
        sanitizedOptimistic.specifications = listingService.sanitizeSpecifications(sanitizedOptimistic.specifications);
      }
      if (!isSupabaseConfigured) broadcastMarketplaceEvent({ action: 'UPDATE', listing: sanitizedOptimistic });

      if (isSupabaseConfigured) {
        try {
          const savedListing = await listingService.updateListing(productId, fieldsToSave);
          if (savedListing) {
            setProducts((prev) =>
              prev.map((p) => {
                if (p.id === savedListing.id || p.slug === savedListing.slug) {
                  return {
                    ...savedListing,
                    images: hasValidListingImages(savedListing) ? savedListing.images : (p.images || savedListing.images),
                    image: hasValidListingImages(savedListing) ? savedListing.image : (p.image || savedListing.image),
                    cover_image_url: savedListing.cover_image_url || p.cover_image_url,
                    coverImage: savedListing.coverImage || p.coverImage,
                    specifications: savedListing.specifications || p.specifications,
                  };
                }
                return p;
              })
            );
            // Immediately synchronize sessionFeedProducts so Browse feed reflects the updated cover view without needing reload
            setSessionFeedProducts((prev) => {
              if (!Array.isArray(prev) || prev.length === 0) return prev;
              return prev.map((item) => {
                if (item.id === savedListing.id || item.slug === savedListing.slug) {
                  return {
                    ...item,
                    ...savedListing,
                    images: hasValidListingImages(savedListing) ? savedListing.images : (item.images || savedListing.images),
                    image: hasValidListingImages(savedListing) ? savedListing.image : (item.image || savedListing.image),
                    cover_image_url: savedListing.cover_image_url || item.cover_image_url,
                    coverImage: savedListing.coverImage || item.coverImage,
                    specifications: savedListing.specifications || item.specifications,
                  };
                }
                return item;
              });
            });
            if (savedListing.status === 'pending_review') {
              window.dispatchEvent(new CustomEvent('srmart_listing_sync', {
                detail: { action: 'UNAVAILABLE', identifiers: [savedListing.id, savedListing.slug].filter(Boolean).map(value => String(value).toLowerCase()) },
              }));
              await evictEdgeListingCache([savedListing.id, savedListing.slug]).catch(() => {});
              return savedListing;
            }
            broadcastMarketplaceEvent({ action: 'UPDATE', listing: savedListing });
            listingService.invalidateListingCache(savedListing.id);
            if (savedListing.slug) listingService.invalidateListingCache(savedListing.slug);
            await evictEdgeListingCache([savedListing.id, savedListing.slug]).catch(() => { });
            return savedListing;
          }
          // Rollback if service rejected (e.g. unauthenticated / unauthorized / not found)
          setProducts(previousProducts);
          saveProductsToLocalStorage(previousProducts);
          throw new Error('Could not update listing. Please verify you own this listing and try again.');
        } catch (err) {
          console.error('Error updating listing in Supabase:', err);
          // Rollback optimistic state if DB write fails
          setProducts(previousProducts);
          saveProductsToLocalStorage(previousProducts);
          throw err;
        }
      }
    } finally {
      inFlightListingOpsRef.current.delete(opKey);
    }
  };

  /**
   * Synchronizes verified Razorpay Boost state locally across cards, session feed, caches, and tabs.
   */
  const applyListingBoost = (listingId, { boostTier, boostedUntil } = {}) => {
    if (!listingId || !boostTier) return;
    const strTarget = String(listingId).toLowerCase();
    const targetListing = products.find(
      (p) => p && (String(p.id).toLowerCase() === strTarget || (p.slug && String(p.slug).toLowerCase() === strTarget))
    );
    const ownerId = targetListing?.seller?.id || targetListing?.seller_id;
    if (ownerId && currentUser?.id && String(ownerId).toLowerCase() !== String(currentUser.id).toLowerCase()) {
      return;
    }

    const patchItem = (p) => {
      if (!p) return p;
      const matches =
        String(p.id || '').toLowerCase() === strTarget ||
        (p.slug && String(p.slug).toLowerCase() === strTarget);
      if (!matches) return p;
      return {
        ...p,
        boost_tier: boostTier,
        boosted_until: boostedUntil || p.boosted_until || null,
        updated_at: new Date().toISOString(),
      };
    };

    setProducts((prev) => {
      const next = (prev || []).map(patchItem);
      saveProductsToLocalStorage(next);
      return next;
    });

    setSessionFeedProducts((prev) => {
      if (!Array.isArray(prev) || prev.length === 0) return prev;
      return prev.map(patchItem);
    });

    const canonicalId = targetListing?.id || listingId;
    const canonicalSlug = targetListing?.slug;
    listingService.invalidateListingCache(canonicalId);
    if (canonicalSlug) listingService.invalidateListingCache(canonicalSlug);
    evictEdgeListingCache([canonicalId, canonicalSlug].filter(Boolean)).catch(() => { });
    broadcastMarketplaceEvent({
      action: 'UPDATE',
      listing: {
        id: canonicalId,
        ...(canonicalSlug ? { slug: canonicalSlug } : {}),
        boost_tier: boostTier,
        boosted_until: boostedUntil || null,
      },
    });
  };

  const deleteListing = async (listingId, options = {}) => {
    if (isSupabaseConfigured && !options.isAutoModeration && typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data to delete this listing.";
      showToast({ type: 'error', title: "You're offline", message: msg });
      throw new Error(msg);
    }
    const target = products.find((p) => p.id === listingId || p.slug === listingId);
    const targetId = target?.id || listingId;
    const targetSlug = target?.slug || listingId;
    const targetTitle = target?.title;
    const previousProducts = products;
    const previousSessionFeed = sessionFeedProducts;
    const previousSaved = savedProductIds;
    const previousConvs = conversations;

    // Upfront ownership verification
    if (!options.isAutoModeration && target?.seller_id && currentUser?.id && String(target.seller_id) !== String(currentUser.id)) {
      throw new Error('Unauthorized: You can only delete your own listings.');
    }

    // 1. Optimistically purge from local state and local storage
    savedService.clearCache?.(currentUser?.id);
    if (target?.status === 'available') {
      updateTotalListingsCount((prev) => Math.max(0, prev - 1));
    }
    setProducts((prev) => {
      const updated = prev.filter(
        (p) =>
          p.id !== targetId &&
          p.slug !== targetId &&
          p.id !== targetSlug &&
          p.slug !== targetSlug
      );
      saveProductsToLocalStorage(updated);
      return updated;
    });
    setSessionFeedProducts((prev) =>
      prev.filter(
        (p) =>
          p.id !== targetId &&
          p.slug !== targetId &&
          p.id !== targetSlug &&
          p.slug !== targetSlug
      )
    );

    setSavedProductIds((prev) => {
      const updatedSaved = prev.filter((id) => id !== targetId && id !== targetSlug);
      safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, 'srmart_saved_product_ids', JSON.stringify(updatedSaved));
      return updatedSaved;
    });

    // Record in persistent deleted listings cache
    markListingAsDeletedLocal(targetId);
    if (targetSlug) markListingAsDeletedLocal(targetSlug);

    setConversations((prev) => {
      const updatedConvs = prev.map((c) => {
        if (
          c.productId === targetId ||
          c.productId === targetSlug ||
          String(c.productId) === String(targetId) ||
          String(c.productId) === String(targetSlug)
        ) {
          return {
            ...c,
            isItemDeleted: true,
            itemDeleted: true,
            productId: c.productId || targetId,
            productTitle: c.productTitle || targetTitle || 'Campus Listing',
            productImage: null,
            productPrice: null,
            status: 'deleted',
          };
        }
        return c;
      });
      chatService.setStoredConversations(currentUser?.id, updatedConvs);
      return updatedConvs;
    });

    // 2. Soft-delete in Supabase DB (marks status as 'deleted', preserving all chats and messages)
    if (isSupabaseConfigured) {
      try {
        const deletedOk = await listingService.deleteListing(targetId || targetSlug);
        if (!deletedOk) {
          throw new Error('Could not delete listing. Please verify you own this listing and try again.');
        }
        broadcastMarketplaceEvent({ action: 'DELETE', listingId: targetId });
        await evictEdgeListingCache([targetId, targetSlug]);
      } catch (err) {
        console.error('Error deleting listing in Supabase:', err);
        // Rollback state if DB delete fails
        unmarkListingAsDeletedLocal(targetId);
        if (targetSlug) unmarkListingAsDeletedLocal(targetSlug);
        if (target?.status === 'available') {
          updateTotalListingsCount((prev) => prev + 1);
        }
        setProducts(previousProducts);
        setSessionFeedProducts(previousSessionFeed);
        setSavedProductIds(previousSaved);
        setConversations(previousConvs);
        saveProductsToLocalStorage(previousProducts);
        safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, 'srmart_saved_product_ids', JSON.stringify(previousSaved));
        chatService.setStoredConversations(currentUser?.id, previousConvs);
        const norm = normalizeError(err, 'listing');
        showToast({ type: 'error', title: norm.title, message: norm.message });
        throw new Error(norm.message);
      }
    } else {
      broadcastMarketplaceEvent({ action: 'DELETE', listingId: targetId });
    }
  };

  const getProductBySlug = (slug) => {
    if (!slug) return null;
    try {
      const deletedIds = getDeletedListingIds();
      let decodedSlug = String(slug);
      try {
        decodedSlug = decodeURIComponent(decodedSlug);
      } catch (e) { }
      const clean = decodedSlug.replace(/\/+$/, '').trim().toLowerCase();
      if (deletedIds.has(clean)) return null;
      const found = products.find(
        (p) =>
          p &&
          !p.isDeleted &&
          ((p.slug && p.slug.toLowerCase() === clean) ||
            (p.id && String(p.id).toLowerCase() === clean) ||
            (p.title && p.title.toLowerCase().trim() === clean))
      );
      if (found && (deletedIds.has(String(found.id).toLowerCase()) || (found.slug && deletedIds.has(String(found.slug).toLowerCase())))) {
        return null;
      }
      return found || null;
    } catch (e) {
      return products.find((p) => p && !p.isDeleted && (p.slug === slug || String(p.id) === String(slug))) || null;
    }
  };

  const cleanRecoveryFlagsForNormalLogin = () => {
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('isRecoveryTabOwner');
        sessionStorage.removeItem('isPasswordRecovery');
        sessionStorage.removeItem('recoveryEmail');
        sessionStorage.removeItem('srmart_login_flash_success');
        sessionStorage.removeItem('srmart_login_flash_error');
        sessionStorage.removeItem('srmart_recovery_stage');
        sessionStorage.removeItem('srmart_is_forgot_password');
        sessionStorage.removeItem('srmart_forgot_email');
        sessionStorage.removeItem('srmart_unconfirmed_email');
        sessionStorage.removeItem('srmart_prevent_auto_login_after_reset');
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('srmart_active_recovery_token');
        localStorage.removeItem('srmart_active_recovery_session');
        localStorage.removeItem('srmart_recovery_in_progress');
      }
      setIsPasswordRecoveryMode(false);
    } catch (e) { }
  };

  const loginUser = async (email, password) => {
    cleanRecoveryFlagsForNormalLogin();
    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return { user: null, error: 'Please enter your email address.' };
    }
    if (!password) {
      return { user: null, error: 'Please enter your password.' };
    }

    if (!isSupabaseConfigured) {
      return { user: null, error: 'Authentication service is unavailable. Please check your connection.' };
    }

    try {
      logger.debug('Context: Calling authService.signIn');
      const user = await authService.signIn({ email: cleanEmail, password });

      if (user) {
        lastSyncedUserRef.current = user.id;
        logger.debug('Context: Syncing authenticated user data');
        await syncUserData(user, true);
        setSelectedCategory('All');
        setSearchQuery('');
        if (!products || products.length === 0) {
          try {
            const { data: dbListings } = await listingService.getListings({ limit: 18, status: 'available' });
            if (dbListings && Array.isArray(dbListings)) {
              setProducts(dbListings);
              saveProductsToLocalStorage(dbListings);
            }
          } catch (e) { }
        }
        logger.info('Context: Login successful');
        return { user, error: null };
      } else {
        return { user: null, error: 'Incorrect email or password. Please try again.' };
      }
    } catch (err) {
      logger.warn('Context: Login failed:', err?.message || err);
      return {
        user: null,
        error: err.message || 'Incorrect email or password. Please try again.',
        requiresEmailConfirmation: Boolean(err?.requiresEmailConfirmation),
        unconfirmedEmail: err?.unconfirmedEmail || cleanEmail,
      };
    }
  };

  const registerUser = async (name, email, departmentOrPassword, yearOfStudyOrPhone, password, phone) => {
    cleanRecoveryFlagsForNormalLogin();
    let dept = 'Engineering';
    let year = 'Student';
    let pwd = password;
    let ph = phone;

    if (password !== undefined) {
      dept = departmentOrPassword || 'Engineering';
      year = yearOfStudyOrPhone || 'Student';
      pwd = password;
      ph = phone || null;
    } else {
      pwd = departmentOrPassword;
      ph = yearOfStudyOrPhone || null;
    }

    const cleanEmail = (email || '').trim().toLowerCase();
    if (!cleanEmail) {
      return { user: null, error: 'Please enter a valid email address.' };
    }
    if (!name || name.trim().length < 2) {
      return { user: null, error: 'Please enter your full name (minimum 2 characters).' };
    }
    if (!pwd || pwd.length < 6) {
      return { user: null, error: 'Password must be at least 6 characters long.' };
    }

    if (!isSupabaseConfigured) {
      return { user: null, error: 'Registration service is unavailable. Please check your connection.' };
    }

    try {
      const result = await authService.signUp({
        name: name.trim(),
        email: cleanEmail,
        department: dept,
        yearOfStudy: year,
        phone: ph,
        password: pwd,
      });

      const user = result?.user || (result?.id ? result : null);
      const requiresConfirmation = Boolean(result?.requiresConfirmation);

      if (user) {
        if (requiresConfirmation) {
          return { user, requiresConfirmation: true, error: null };
        }

        await syncUserData(user);
        setSelectedCategory('All');
        setSearchQuery('');
        if (!products || products.length === 0) {
          try {
            const { data: dbListings } = await listingService.getListings({ limit: 18, status: 'available' });
            if (dbListings && Array.isArray(dbListings)) {
              setProducts(dbListings);
              saveProductsToLocalStorage(dbListings);
            }
          } catch (e) { }
        }
        return { user, requiresConfirmation: false, error: null };
      } else {
        return { user: null, error: 'Could not complete registration. Please check your details.' };
      }
    } catch (err) {
      console.error('Supabase registration error:', err);
      return { user: null, error: err.message || 'Registration failed.' };
    }
  };

  const resendVerificationEmail = async (email) => {
    return await authService.resendVerificationEmail(email);
  };

  const loginWithGoogle = async () => {
    if (!isSupabaseConfigured) {
      return { user: null, error: 'Google sign-in is currently unavailable.' };
    }

    try {
      cleanRecoveryFlagsForNormalLogin();
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('srmart_pending_google_auth', 'true');
      }
      const data = await authService.signInWithGoogle();
      return { data, error: null };
    } catch (err) {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('srmart_pending_google_auth');
      }
      console.error('Google Sign-In Error:', err);
      return { user: null, error: err.message || 'Google sign-in could not be completed.' };
    }
  };

  const loginWithGoogleIdToken = async (idToken) => {
    if (!isSupabaseConfigured) {
      return { user: null, error: 'Google sign-in is currently unavailable.' };
    }

    try {
      cleanRecoveryFlagsForNormalLogin();
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem('srmart_pending_google_auth', 'true');
      }
      const data = await authService.signInWithGoogleIdToken(idToken);
      const sessionUser = data?.session?.user || data?.user;
      let syncedUser = null;
      if (sessionUser) {
        lastSyncedUserRef.current = sessionUser.id;
        setSelectedCategory('All');
        setSearchQuery('');
        try {
          syncedUser = await syncUserData(sessionUser);
        } catch (syncErr) {
          if (syncErr?.isSuspended || /suspend|confirm|verif/i.test(syncErr?.message || '')) {
            throw syncErr;
          }
          console.warn('syncUserData background error on Google sign-in:', syncErr);
        }
        try {
          await refreshListings(true);
        } catch (listingErr) {
          console.warn('refreshListings background error on Google sign-in:', listingErr);
        }
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('srmart_pending_google_auth');
      }
      return { data, user: syncedUser || sessionUser, error: null };
    } catch (err) {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('srmart_pending_google_auth');
      }
      console.error('Google ID Token Sign-In Error:', err);
      return { user: null, error: err.message || 'Google sign-in could not be completed.' };
    }
  };

  const fetchMyListings = useCallback(async (userId = null, bypassCache = false) => {
    const targetUserId = userId || currentUser?.id || lastSyncedUserRef.current;
    if (!targetUserId || !isSupabaseConfigured) return [];
    try {
      const myListings = await listingService.getMyListings(targetUserId, bypassCache);
      if (Array.isArray(myListings)) {
        const serverOwnedIds = new Set(myListings.map((p) => String(p.id).toLowerCase()));
        setProducts((prev) => {
          const map = new Map();
          (prev || []).forEach((p) => { if (p?.id) map.set(String(p.id), p); });
          myListings.forEach((p) => {
            if (p?.id) {
              const key = String(p.id);
              const pIdLower = String(p.id).toLowerCase();
              const pSlugLower = p.slug ? String(p.slug).toLowerCase() : '';
              const recentToggle = recentlyToggledSoldRef.current.get(pIdLower) ||
                (pSlugLower ? recentlyToggledSoldRef.current.get(pSlugLower) : null);
              const prevItem = map.get(key) || {};
              const effectiveStatus = (recentToggle && Date.now() - recentToggle.timestamp < 10000)
                ? recentToggle.status
                : p.status;
              map.set(key, { ...prevItem, ...p, status: effectiveStatus });
              unmarkListingAsDeletedLocal(p.id);
              if (p.slug) unmarkListingAsDeletedLocal(p.slug);
            }
          });
          const merged = Array.from(map.values()).filter((p) => {
            const pId = String(p?.id || '').toLowerCase();
            const sId = String(p?.seller?.id || p?.seller_id || '').toLowerCase();
            const isOwner = Boolean(targetUserId && sId === String(targetUserId).toLowerCase());
            if (isOwner && !serverOwnedIds.has(pId)) {
              return false;
            }
            return true;
          });
          if (areProductListsEqual(prev, merged)) return prev;
          saveProductsToLocalStorage(merged);
          return merged;
        });
      }
      return myListings;
    } catch (e) {
      console.warn('fetchMyListings error:', e);
      return [];
    }
  }, [currentUser?.id]);

  const refreshUserData = async (includeMyListings = false) => {
    try {
      if (!isSupabaseConfigured) return;
      const session = await authService.getSession();
      if (session?.user?.id) {
        await syncUserData(session.user, includeMyListings);
      }
    } catch (e) {
      console.warn('refreshUserData notice:', e);
    }
  };

  const logoutUser = async (options = { scope: 'local' }) => {
    const sess = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    const loc = typeof localStorage !== 'undefined' ? localStorage : null;
    safeStorageSet(sess, 'srmart_intentional_signout', 'true');
    safeStorageRemove(sess, 'isPasswordRecovery');
    safeStorageRemove(sess, 'recoveryEmail');
    clearRecoveryInProgress();
    if (typeof window !== 'undefined' && (window.location.search.includes('type=recovery') || window.location.hash.includes('type=recovery'))) {
      try {
        window.history.replaceState(null, '', '/login');
      } catch (e) { }
    }
    if (isSupabaseConfigured) {
      try {
        await unsubscribeFromPushNotifications(currentUserRef.current?.id);
        await authService.signOut(options);
      } catch (err) {
        console.error('Logout error:', err);
      }
    }
    chatService.clearUserCache(currentUser?.id);
    listingService.clearMyListingsCache?.(currentUser?.id);
    savedService.clearCache?.(currentUser?.id);
    notificationService.invalidateNotificationCache?.(currentUser?.id);
    safeStorageRemove(loc, 'srmart_saved_product_ids');
    safeStorageRemove(loc, 'srmart_auth_session');
    safeStorageRemove(loc, 'srmart_notifications');
    safeStorageRemove(loc, 'srmart_spam_conv_ids');
    safeStorageRemove(loc, 'srmart_pinned_conv_ids');
    safeStorageRemove(loc, 'srmart_reported_listing_ids');
    safeStorageRemove(loc, 'srmart_publish_draft_new');
    safeStorageRemove(loc, 'srmart_publish_draft');
    safeStorageRemove(loc, 'srmart_chat_draft_last_key');
    safeStorageRemove(loc, 'srmart_synced_local_msgs');

    // Clean all user-scoped publish drafts and chat drafts from localStorage and sessionStorage
    try {
      const cleanKeys = (storage) => {
        if (!storage) return;
        const keysToRemove = [];
        for (let i = 0; i < storage.length; i++) {
          const k = storage.key(i);
          if (
            k &&
            (k.startsWith('srmart_publish_draft') ||
              k.startsWith('srmart_chat_draft') ||
              k.startsWith('discarded_draft_'))
          ) {
            keysToRemove.push(k);
          }
        }
        keysToRemove.forEach((k) => safeStorageRemove(storage, k));
      };
      cleanKeys(loc);
      cleanKeys(sess);
    } catch (e) { }

    safeStorageRemove(sess, 'srmart_selected_category');
    safeStorageRemove(sess, 'srmart_search_query');
    safeStorageRemove(sess, 'srmart_myspace_active_tab');
    safeStorageRemove(sess, 'srmart_active_conv_id');
    safeStorageRemove(sess, 'srmart_active_chat_product');

    clearAccountScopedState(currentUser?.id);
    setCurrentUser(null);
    setSelectedCategory('All');
    setSearchQuery('');
    // Direct directly to login page on logout
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
      window.history.pushState({}, '', '/login');
      window.dispatchEvent(new Event('popstate'));
    }
  };

  const sendPasswordResetEmail = async (email) => {
    if (!isSupabaseConfigured) {
      throw new Error('Password reset requires Supabase configuration.');
    }
    const cleanEmail = (email || '').trim().toLowerCase();
    try {
      const res = await authService.sendPasswordRecovery(cleanEmail);
      try {
        const nowMs = Date.now();
        localStorage.setItem(`srmart_recovery_requested_${cleanEmail}`, String(nowMs));
        localStorage.setItem('srmart_latest_recovery_request_time', String(nowMs));
      } catch (e) { }
      return { success: true, message: res?.message, rateLimit: res?.rateLimit, error: null };
    } catch (err) {
      const msg = err?.message || '';
      const isGenericSupabaseRate = msg.toLowerCase().includes('over_email_send_rate_limit') ||
        msg.toLowerCase().includes('for security purposes');
      return {
        success: false,
        error: isGenericSupabaseRate ? 'Please wait 60 seconds before requesting another email.' : (msg || 'Mail not received, try again later.'),
      };
    }
  };

  const verifyRecoveryOtp = async (email, token) => {
    if (!isSupabaseConfigured) {
      throw new Error('Password recovery requires Supabase configuration.');
    }
    try {
      const session = await authService.verifyRecoveryOtp(email, token);
      setIsPasswordRecoveryMode(true);
      return { success: true, session, error: null };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  const cancelPasswordRecovery = async () => {
    try {
      sessionStorage.removeItem('isRecoveryTabOwner');
      sessionStorage.removeItem('isPasswordRecovery');
      sessionStorage.removeItem('recoveryEmail');
      clearRecoveryInProgress();
      try { authRecoveryChannelRef.current?.postMessage({ type: 'PASSWORD_RECOVERY_ENDED' }); } catch (e) { }
      localStorage.removeItem('srmart_active_recovery_token');
      localStorage.removeItem('srmart_active_recovery_session');
      localStorage.removeItem('srmart_auth_session');
      setIsPasswordRecoveryMode(false);
      setCurrentUser(null);
      lastSyncedUserRef.current = null;
      if (typeof window !== 'undefined' && window.history?.replaceState) {
        try {
          const cleanPath = (window.location.pathname || '/').split('?')[0];
          window.history.replaceState(null, '', cleanPath);
        } catch (e) { }
      }
      if (isSupabaseConfigured) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch (e) {
          try { await supabase.auth.signOut(); } catch (err) { }
        }
      }
    } catch (err) {
      console.warn('cancelPasswordRecovery notice:', err);
    }
  };

  const updateUserPassword = async (newPassword) => {
    if (!isSupabaseConfigured) {
      throw new Error('Supabase is not configured.');
    }
    setCurrentUser(null);
    lastSyncedUserRef.current = null;
    const sess = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    const loc = typeof localStorage !== 'undefined' ? localStorage : null;
    safeStorageSet(sess, 'srmart_prevent_auto_login_after_reset', 'true');
    let user = null;
    try {
      user = await authService.updatePassword(newPassword);
    } catch (err) {
      safeStorageRemove(sess, 'srmart_prevent_auto_login_after_reset');
      throw err;
    }
    safeStorageSet(sess, 'srmart_login_flash_success', 'Password updated successfully! Kindly login with your new one.');
    // Cleanly clear recovery state and sign out temporary recovery session
    safeStorageRemove(sess, 'isRecoveryTabOwner');
    safeStorageRemove(sess, 'isPasswordRecovery');
    safeStorageRemove(sess, 'recoveryEmail');
    clearRecoveryInProgress();
    try { authRecoveryChannelRef.current?.postMessage({ type: 'PASSWORD_RECOVERY_ENDED' }); } catch (e) { }
    safeStorageRemove(loc, 'srmart_active_recovery_token');
    safeStorageRemove(loc, 'srmart_active_recovery_session');
    safeStorageRemove(loc, 'srmart_auth_session');
    try {
      if (typeof localStorage !== 'undefined') {
        Object.keys(localStorage).forEach((key) => {
          if (key.startsWith('sb-') && key.endsWith('-auth-token')) {
            localStorage.removeItem(key);
          }
        });
      }
    } catch (e) { }
    setIsPasswordRecoveryMode(false);
    setCurrentUser(null);
    lastSyncedUserRef.current = null;
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      try {
        window.history.replaceState(null, '', '/login');
      } catch (e) { }
    }
    try {
      await logoutUser({ scope: 'global' });
    } catch (e) { }
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch (e) { }
    setCurrentUser(null);
    lastSyncedUserRef.current = null;
    return user;
  };

  const submitReport = async (target, reason, description) => {
    if (!currentUser) {
      openAuthModal();
      return { success: false, error: 'Authentication required' };
    }

    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: "You're offline. Connect to Wi-Fi or mobile data to submit a report." };
    }

    if (!isSupabaseConfigured) {
      return { success: false, error: 'Reporting is temporarily unavailable.' };
    }

    try {
      let res = null;
      let targetListingId = null;
      let targetSlug = null;
      if (target && typeof target === 'object') {
        const { listingId, slug } = target;
        targetListingId = listingId;
        targetSlug = slug;
        res = await listingService.submitReport(currentUser.id, listingId || slug || null, reason, description);
      } else {
        targetListingId = target;
        res = await listingService.submitReport(currentUser.id, target, reason, description);
      }

      // Permanently record submitted report for persistent listing alerts
      if (res && res.success !== false) {
        if (res.listingId) void notifyModeration('report', res.listingId);
        const idsToAdd = [targetListingId, targetSlug, res?.listingId].filter(Boolean).map(String);
        if (idsToAdd.length > 0) {
          setReportedListingIds((prev) => {
            const next = Array.from(new Set([...prev, ...idsToAdd]));
            try { localStorage.setItem('srmart_reported_listing_ids', JSON.stringify(next)); } catch (e) { }
            return next;
          });
        }
      }

      return { success: true, ...res };
    } catch (err) {
      console.error('Error submitting report:', err);
      if (err.message && (err.message.includes('already submitted') || err.message.includes('unique'))) {
        const fallbackIds = [
          (typeof target === 'object' ? target.listingId : target),
          (typeof target === 'object' ? target.slug : null)
        ].filter(Boolean).map(String);
        if (fallbackIds.length > 0) {
          setReportedListingIds((prev) => {
            const next = Array.from(new Set([...prev, ...fallbackIds]));
            try { localStorage.setItem('srmart_reported_listing_ids', JSON.stringify(next)); } catch (e) { }
            return next;
          });
        }
      }
      return { success: false, error: normalizeError(err, 'general').message || 'Submission failed' };
    }
  };

  const unreadNotificationCount = useMemo(() => {
    const spamSet = new Set((spamConvIds || []).map((id) => String(id).trim().toLowerCase()));
    return notifications.filter(
      (n) => !n.read && (!n.conversationId || !spamSet.has(String(n.conversationId).trim().toLowerCase()))
    ).length;
  }, [notifications, spamConvIds]);

  // Number of distinct unread inboxes / conversations (strictly excluding spam, unsent, and read chats)
  const unreadInboxesCount = useMemo(() => {
    const spamSet = new Set((spamConvIds || []).map((id) => String(id).trim().toLowerCase()));
    const unsentSet = chatService.getUnsentMessageIds();
    const myId = currentUser?.id ? String(currentUser.id) : null;
    const unreadConversationIdSet = new Set();

    conversations.forEach((c) => {
      if (!c) return;
      const cid = String(c.id).trim().toLowerCase();

      // 1. Exclude spam
      if (spamSet.has(cid)) return;

      // 2. Exclude actively open conversation in drawer
      if (isChatDrawerOpen && activeConversationId && String(activeConversationId) === cid) {
        return;
      }

      // 3. Exclude explicitly unsent or completely empty conversations
      const rawSnippet = String(c.lastMessage || '').trim();
      const isSnippetUnsent = rawSnippet === '[UNSENT]' || rawSnippet.startsWith('[UNSENT]');
      const cleanDecoded = chatService.decodeConversationLastMessage(c.lastMessage);
      const isDecodedUnsent = !cleanDecoded.text || cleanDecoded.text === '[UNSENT]' || cleanDecoded.text?.startsWith?.('[UNSENT]');

      const validMsgs = (c.messages || []).filter(
        (m) => m && (m.text || m.imageUrl) && !unsentSet.has(String(m.id)) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
      );

      if (Array.isArray(c.messages) && c.messages.length > 0 && validMsgs.length === 0) {
        return;
      }
      if (validMsgs.length === 0 && (!rawSnippet || isSnippetUnsent || isDecodedUnsent)) {
        return;
      }

      // 4. Check unread status from both server and local messages
      const serverUnreadCount = Number(c.unreadCount || 0);
      const isServerUnread = Boolean(c.unread) || serverUnreadCount > 0;

      const hasUnreadLocal = validMsgs.some(
        (m) => !m.read && m.sender !== 'me' && (!myId || String(m.sender_id) !== myId) && !(typeof m.text === 'string' && m.text.startsWith('📍 Previous meetup proposal:'))
      );

      if (isServerUnread || hasUnreadLocal) {
        unreadConversationIdSet.add(cid);
      }
    });

    // 5. Check real-time incoming chat notifications for live updates
    notifications
      .filter((n) => !n.read && (n.type === 'chat' || n.type === 'message') && (!n.messageId || !unsentSet.has(String(n.messageId))))
      .forEach((n) => {
        const convId = n.conversationId || n.conversation_id;
        if (!convId) return;
        const cid = String(convId);
        if (spamSet.has(cid)) return;
        if (isChatDrawerOpen && activeConversationId && String(activeConversationId) === cid) return;

        // Notification from myself must not be counted
        if (myId && (String(n.sender_id || n.senderId || '') === myId)) return;

        const bodyText = String(n.body || n.message || '').trim();
        if (!bodyText || bodyText === '[UNSENT]' || bodyText.startsWith('[UNSENT]')) return;

        // Check if lastReadTimestamp for this conversation already covers this notification (within 8s grace window)
        const lastReadTs = chatService.getLastReadTimestamp(cid, currentUser?.id);
        if (lastReadTs > 0 && (Date.now() - lastReadTs) < 8000 && (n.created_at || n.createdAt)) {
          const notifTime = new Date(n.created_at || n.createdAt).getTime();
          if (notifTime > 0 && notifTime <= lastReadTs) return;
        }

        // If conversation does not exist or is already marked read or has 0 unread, skip orphaned notification
        const matchingConv = conversations.find((c) => String(c.id) === cid);
        if (!matchingConv) {
          if (n.liveUnread && Date.now() - new Date(n.createdAt || n.created_at || 0).getTime() < 30000) unreadConversationIdSet.add(cid);
          return;
        }
        if (!matchingConv.unread && Number(matchingConv.unreadCount || 0) === 0) {
          return;
        }
        const validConvMsgs = (matchingConv.messages || []).filter(
          (m) => m && (m.text || m.imageUrl) && !unsentSet.has(String(m.id)) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
        );
        if (Array.isArray(matchingConv.messages) && matchingConv.messages.length > 0 && validConvMsgs.length === 0) {
          return;
        }
        if (validConvMsgs.length > 0 && !validConvMsgs.some((m) => !m.read && m.sender !== 'me' && (!myId || String(m.sender_id) !== myId))) {
          return;
        }

        unreadConversationIdSet.add(cid);
      });

    return unreadConversationIdSet.size;
  }, [conversations, notifications, spamConvIds, currentUser?.id, isChatDrawerOpen, activeConversationId]);

  const unreadUsersCount = unreadInboxesCount;
  const unreadConversationsCount = unreadInboxesCount;
  const unreadCount = unreadInboxesCount;
  const unreadTotalCount = unreadInboxesCount;

  const markNotificationRead = async (notificationId) => {
    const prevNotifications = notifications;
    setNotifications((prev) =>
      prev.map((n) => (n.id === notificationId ? { ...n, read: true } : n))
    );
    if (isSupabaseConfigured && currentUser?.id) {
      const ok = await notificationService.markNotificationRead(notificationId, currentUser.id).catch(() => false);
      if (ok === false) {
        setNotifications(prevNotifications);
      }
    }
  };

  const markAllNotificationsRead = async () => {
    const prevNotifications = notifications;
    const prevConvs = conversations;
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setConversations((prev) =>
      prev.map((c) => ({
        ...c,
        unread: false,
        unreadCount: 0,
        messages: (c.messages || []).map((m) =>
          m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))
            ? { ...m, read: true }
            : m
        ),
      }))
    );
    if (isSupabaseConfigured && currentUser?.id) {
      const ok = await notificationService.markAllNotificationsRead(currentUser.id).catch(() => false);
      if (ok === false) {
        setNotifications(prevNotifications);
        setConversations(prevConvs);
      }
    }
  };

  const markConversationNotificationsRead = async (conversationId) => {
    if (!conversationId) return;
    const strId = String(conversationId);
    dismissConversationPushNotification(strId);
    chatService.setLastReadTimestamp(strId, Date.now(), currentUser?.id);
    setNotifications((prev) =>
      prev.map((n) => (String(n.conversationId || n.conversation_id) === strId ? { ...n, read: true } : n))
    );
    setConversations((prev) =>
      prev.map((c) =>
        String(c.id) === strId
          ? {
            ...c,
            unread: false,
            unreadCount: 0,
            messages: (c.messages || []).map((m) =>
              m.sender !== 'me' && (!currentUser?.id || String(m.sender_id) !== String(currentUser.id))
                ? { ...m, read: true }
                : m
            ),
          }
          : c
      )
    );
    if (isSupabaseConfigured && currentUser?.id) {
      await notificationService.markConversationNotificationsRead(conversationId, currentUser.id);
    }
  };

  const [isDeepSearching, setIsDeepSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreListings, setHasMoreListings] = useState(true);
  const currentPageRef = useRef(1);
  const activeCategoryReqRef = useRef(0);
  const activeSearchReqRef = useRef(0);

  const hasServerSearch = (searchQuery || '').trim().length >= 2;
  // Reset pagination & perform deep category fetch across full database when category changes
  useEffect(() => {
    currentPageRef.current = 1;
    setHasMoreListings(true);

    const reqId = ++activeCategoryReqRef.current;
    if (!isSupabaseConfigured || !selectedCategory || selectedCategory === 'All') return;
    const curProducts = productsRef.current;
    const curTotal = totalListingsCountRef.current;
    const curAvailCount = Array.isArray(curProducts)
      ? curProducts.filter((p) => p && !p.isDeleted && String(p.status || 'available').toLowerCase() === 'available').length
      : 0;
    if (curTotal > 0 && curTotal <= 100 && curAvailCount >= curTotal) {
      setHasMoreListings(false);
      return;
    }

    if (hasServerSearch) return;
    const activeSort = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_sort_by') : null) || 'recent';

    listingService.getListings({
      category: selectedCategory,
      limit: 18,
      page: 1,
      sortBy: activeSort,
      status: 'available',
    }).then(({ data: catListings, count }) => {
      if (reqId !== activeCategoryReqRef.current || !Array.isArray(catListings)) return;
      if (catListings.length < 18 || count === catListings.length) {
        setHasMoreListings(false);
      }
      if (catListings.length === 0) return;
      setProducts((prev) => {
        const existingIds = new Set(prev.map((p) => String(p.id)));
        const newItems = catListings.filter((c) => c && c.id && !existingIds.has(String(c.id)));
        if (newItems.length === 0) return prev;
        const merged = [...prev, ...newItems];
        saveProductsToLocalStorage(merged);
        return merged;
      });
    }).catch((err) => {
      console.debug('Category fetch notice:', err);
    });
  }, [selectedCategory, isSupabaseConfigured, hasServerSearch]);

  // Deep Server Search Fallback: Searches full database beyond local memory without lagging typing
  useEffect(() => {
    const reqId = ++activeSearchReqRef.current;
    const trimmed = (searchQuery || '').trim();
    if (!trimmed || trimmed.length < 2 || !isSupabaseConfigured) {
      setIsDeepSearching(false);
      setBrowseActionError(null);
      return;
    }

    const curProducts = productsRef.current;
    const curTotal = totalListingsCountRef.current;
    const curAvailCount = Array.isArray(curProducts)
      ? curProducts.filter((p) => p && !p.isDeleted && String(p.status || 'available').toLowerCase() === 'available').length
      : 0;
    if (curTotal > 0 && curTotal <= 100 && curAvailCount >= curTotal) {
      setHasMoreListings(false);
      setIsDeepSearching(false);
      setBrowseActionError(null);
      return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setIsDeepSearching(false);
      setBrowseActionError("You're offline. Showing locally cached results only.");
      return;
    }

    currentPageRef.current = 1;
    setHasMoreListings(true);
    setBrowseActionError(null);
    setIsDeepSearching(true);

    const timer = setTimeout(async () => {
      try {
        const activeSort = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_sort_by') : null) || 'recent';
        const { data: serverMatches, count, error: searchErr } = await listingService.getListings({
          searchQuery: trimmed,
          category: selectedCategory,
          sortBy: activeSort,
          status: 'available',
          limit: 18,
        });

        if (reqId !== activeSearchReqRef.current) return; // Stale search result discarded
        if (searchErr) throw searchErr;

        setBrowseActionError(null);
        if (Array.isArray(serverMatches)) {
          setHasMoreListings(typeof count === 'number' ? count > serverMatches.length : serverMatches.length === 18);
          if (serverMatches.length > 0) {
            setProducts((prev) => {
              const existingIds = new Set(prev.map((p) => String(p.id)));
              const newItems = serverMatches.filter((m) => m && m.id && !existingIds.has(String(m.id)));
              if (newItems.length === 0) return prev;
              const updated = [...prev, ...newItems];
              saveProductsToLocalStorage(updated);
              return updated;
            });
          }
        }
      } catch (err) {
        if (reqId === activeSearchReqRef.current) {
          console.debug('Deep search notice:', err);
          setBrowseActionError(normalizeError(err, 'listing').message);
        }
      } finally {
        if (reqId === activeSearchReqRef.current) {
          setIsDeepSearching(false);
        }
      }
    }, 500);

    return () => {
      clearTimeout(timer);
    };
  }, [searchQuery, selectedCategory, isSupabaseConfigured]);

  const productsRef = useRef(products);
  productsRef.current = products;
  conversationsRef.current = conversations;
  const totalListingsCountRef = useRef(totalListingsCount);
  totalListingsCountRef.current = totalListingsCount;
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const selectedCategoryRef = useRef(selectedCategory);
  selectedCategoryRef.current = selectedCategory;
  const sortedFetchReqRef = useRef(0);

  const fetchSortedListings = useCallback(async (sortByValue, categoryValue) => {
    if (!isSupabaseConfigured) return;
    const reqId = ++sortedFetchReqRef.current;
    const activeSearch = (searchQueryRef.current || '').trim();
    try {
      currentPageRef.current = 1;
      const activeCategory = categoryValue || selectedCategoryRef.current;
      const activeSort = sortByValue || 'recommended';
      const isMainFeed = activeSort !== 'urgent' && (!activeCategory || activeCategory === 'All') && !activeSearch;

      // MAXIMUM EGRESS CONSERVATION: If all catalog items are already loaded in memory (e.g. <= 100 items),
      // client-side sort handles it instantly in 0ms with 0 bytes of network egress!
      const curProducts = productsRef.current;
      const curTotal = totalListingsCountRef.current;
      const curAvailCount = Array.isArray(curProducts)
        ? curProducts.filter((p) => p && !p.isDeleted && String(p.status || 'available').toLowerCase() === 'available').length
        : 0;
      const isEntireCatalogInMemory =
        curTotal > 0 &&
        curTotal <= 100 &&
        curAvailCount >= curTotal;

      if (isEntireCatalogInMemory) {
        setHasMoreListings(false);
        setBrowseActionError(null);
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setBrowseActionError("You're offline. Sorting locally cached listings only.");
        return;
      }

      const { data: sortedData, count, error: sortErr } = await listingService.getListings({
        page: 1,
        sortBy: activeSort,
        category: activeCategory,
        searchQuery: activeSearch,
        status: 'available',
        limit: 18,
      });
      if (sortErr) throw sortErr;

      if (reqId !== sortedFetchReqRef.current || activeSearch !== (searchQueryRef.current || '').trim()) return;
      setBrowseActionError(null);

      if (Array.isArray(sortedData)) {
        if (typeof count === 'number' && count >= 0) {
          if (isMainFeed) {
            updateTotalListingsCount(count);
          }
          setHasMoreListings(count > sortedData.length);
        } else {
          setHasMoreListings(sortedData.length >= 18);
        }

        const activeUserId = currentUserRef.current?.id || lastSyncedUserRef.current;
        const mergedSorted = mergeWithUserOwnListings(sortedData, [], activeUserId);

        setProducts((prev) => {
          const sortedIds = new Set(mergedSorted.map((p) => String(p.id)));
          const preserved = (Array.isArray(prev) ? prev : []).filter((p) => p && p.id && !sortedIds.has(String(p.id)));
          const combined = [...mergedSorted, ...preserved];
          saveProductsToLocalStorage(combined);
          return combined;
        });

        setSessionFeedProducts((prev) => {
          const sortedIds = new Set(mergedSorted.map((p) => String(p.id)));
          const preserved = (Array.isArray(prev) ? prev : []).filter((p) => p && p.id && !sortedIds.has(String(p.id)) && !p.isDeleted && String(p.status || '').toLowerCase().trim() === 'available');
          return [...mergedSorted, ...preserved];
        });
      }
    } catch (err) {
      if (reqId !== sortedFetchReqRef.current || activeSearch !== (searchQueryRef.current || '').trim()) return;
      console.warn('Error fetching server sorted listings:', err);
      const norm = normalizeError(err, 'listing');
      setBrowseActionError(norm.message);
      showToast({ type: 'error', title: norm.title, message: norm.message });
    }
  }, [isSupabaseConfigured]);

  const loadMoreListings = async (options = {}) => {
    if (isLoadingMore || !hasMoreListings || !isSupabaseConfigured) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const msg = "You're offline. Connect to Wi-Fi or mobile data to load more listings.";
      setBrowseActionError(msg);
      showToast({ type: 'error', title: "You're offline", message: msg });
      return false;
    }
    const sortId = sortedFetchReqRef.current;
    const searchId = activeSearchReqRef.current;
    const stale = () => sortId !== sortedFetchReqRef.current || searchId !== activeSearchReqRef.current ||
      selectedCategory !== selectedCategoryRef.current || searchQuery !== searchQueryRef.current;
    try {
      setIsLoadingMore(true);
      setBrowseActionError(null);
      const nextPage = currentPageRef.current + 1;
      const activeSort = options?.sortBy || (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('srmart_sort_by') : null) || 'recent';
      const activeSearch = (searchQuery || '').trim();
      const isMainFeed = activeSort !== 'urgent' && (!selectedCategory || selectedCategory === 'All') && !activeSearch;
      const { data: moreListings, count, error: loadErr } = await listingService.getListings({
        page: nextPage,
        limit: 18,
        category: selectedCategory,
        sortBy: activeSort,
        searchQuery: activeSearch,
        status: 'available',
      });
      if (stale()) return false;
      if (loadErr) throw loadErr;

      if (isMainFeed && typeof count === 'number' && count >= 0) {
        updateTotalListingsCount(count);
      }

      if (Array.isArray(moreListings) && moreListings.length > 0) {
        currentPageRef.current = nextPage;
        setSessionFeedProducts((prev) => {
          const existingIds = new Set((prev || []).map((p) => String(p.id)));
          const toAdd = moreListings.filter((m) => m && m.id && !existingIds.has(String(m.id)));
          return toAdd.length > 0 ? [...(prev || []), ...toAdd] : prev;
        });
        setProducts((prev) => {
          const existingIds = new Set(prev.map((p) => String(p.id)));
          const newItems = moreListings.filter((m) => m && m.id && !existingIds.has(String(m.id)));
          if (newItems.length === 0) {
            return prev;
          }
          const merged = [...prev, ...newItems];
          saveProductsToLocalStorage(merged);
          if (isMainFeed) updateFeedPulseBaseline(merged, count);
          return merged;
        });
        if (moreListings.length < 18 || (typeof count === 'number' && nextPage * 18 >= count)) {
          setHasMoreListings(false);
        }
      } else {
        setHasMoreListings(false);
      }
      return true;
    } catch (err) {
      if (stale()) return false;
      console.warn('Error loading more listings:', err);
      const norm = normalizeError(err, 'listing');
      setBrowseActionError(norm.message);
      showToast({ type: 'error', title: norm.title, message: norm.message });
      return false;
    } finally {
      setIsLoadingMore(false);
    }
  };

  // Filtered products calculation driven by stable sessionFeedProducts:
  // - Preserves sold items in place (with Sold Out status) across navigation until page reload
  // - Prevents new items arriving in background from disrupting active feed until page reload
  const filteredProducts = useMemo(() => {
    const cat = String(selectedCategory || 'All').trim().toLowerCase();
    const isBooksFilter = ['books', 'books & notes', 'textbooks & notes'].includes(cat);
    const rawQ = String(searchQuery || '').toLowerCase().trim();
    const tokens = rawQ ? rawQ.split(/\s+/).filter(Boolean) : [];

    let sourceList = (Array.isArray(sessionFeedProducts) && sessionFeedProducts.length > 0)
      ? sessionFeedProducts
      : (hasInitializedSessionFeedRef.current
        ? []
        : (Array.isArray(products) ? products.filter((p) => p && !p.isDeleted && String(p.status || '').toLowerCase().trim() === 'available') : []));

    // When a category or search filter is active, include extra matching items fetched into `products`.
    if ((cat !== 'all' || tokens.length > 0) && Array.isArray(products) && products.length > 0 && sourceList !== products) {
      const seenIds = new Set(sourceList.map((p) => String(p?.id || '').toLowerCase()).filter(Boolean));
      const extras = products.filter((p) => {
        if (!p || p.isDeleted || String(p.status || '').toLowerCase().trim() !== 'available') return false;
        const pid = String(p.id || '').toLowerCase();
        return pid && !seenIds.has(pid);
      });
      if (extras.length > 0) sourceList = [...sourceList, ...extras];
    }
    return sourceList.filter((product) => {
      if (!product || product.status === 'pending_review') return false;

      const productCat = String(product.category || '').trim().toLowerCase();
      const isBooksProduct = ['books', 'books & notes', 'textbooks & notes'].includes(productCat);
      const matchesCategory =
        cat === 'all' ||
        (productCat && productCat === cat) ||
        (isBooksFilter && isBooksProduct);

      if (!matchesCategory) return false;
      return tokens.length === 0 ||
        tokens.every((token) => {
          const specs = product.specifications || {};
          return (
            (product.title && String(product.title).toLowerCase().includes(token)) ||
            ((product.description || product.short_description) && String(product.description || product.short_description).toLowerCase().includes(token)) ||
            (product.category && String(product.category).toLowerCase().includes(token)) ||
            (product.brand && String(product.brand).toLowerCase().includes(token)) ||
            (product.model && String(product.model).toLowerCase().includes(token)) ||
            (product.author && String(product.author).toLowerCase().includes(token)) ||
            (product.edition && String(product.edition).toLowerCase().includes(token)) ||
            (product.subject && String(product.subject).toLowerCase().includes(token)) ||
            (specs.brand && String(specs.brand).toLowerCase().includes(token)) ||
            (specs.model && String(specs.model).toLowerCase().includes(token)) ||
            (specs.author && String(specs.author).toLowerCase().includes(token)) ||
            (specs.edition && String(specs.edition).toLowerCase().includes(token)) ||
            (specs.subject && String(specs.subject).toLowerCase().includes(token)) ||
            (specs.projectCourse && String(specs.projectCourse).toLowerCase().includes(token)) ||
            (product.seller?.name && String(product.seller.name).toLowerCase().includes(token)) ||
            (product.seller?.department && String(product.seller.department).toLowerCase().includes(token)) ||
            ((product.pickupLocation || product.pickup_location) && String(product.pickupLocation || product.pickup_location).toLowerCase().includes(token))
          );
        });
    });
  }, [sessionFeedProducts, products, selectedCategory, searchQuery]);

  return (
    <MarketplaceContext.Provider
      value={{
        products,
        setProducts,
        removeUnavailableListing,
        totalListingsCount,
        filteredProducts,
        isDeepSearching,
        isLoadingMore,
        hasMoreListings,
        loadMoreListings,
        fetchSortedListings,
        searchQuery,
        setSearchQuery,
        selectedCategory,
        setSelectedCategory,
        savedProductIds,
        setSavedProductIds,
        toggleSaveProduct,
        toggleSoldStatus,
        updateProduct,
        applyListingBoost,
        deleteListing,
        getProductBySlug,
        activeChatProduct,
        setActiveChatProduct,
        fetchOlderConversations: async (cursor) => {
          const id = currentUserRef.current?.id;
          if (!id) throw new Error('Sign in to load conversations.');
          const first = cursor ? null : await chatService.getConversations(id);
          if (first && !Object.hasOwn(first, 'nextCursor')) throw new Error('Could not load conversations.');
          const next = cursor || first?.nextCursor;
          if (!next) return null;
          const older = await chatService.getConversations(id, true, next);
          if (!older || currentUserRef.current?.id !== id) throw new Error('Could not load conversations.');
          if (olderInboxIds.current.userId !== id) olderInboxIds.current = { userId: id, ids: new Set() };
          older.forEach(conversation => olderInboxIds.current.ids.add(String(conversation.id)));
          mergeConversations(older);
          return older.nextCursor;
        },
        refreshChatInbox: async () => {
          const id = currentUserRef.current?.id;
          if (!id) return;
          chatService.invalidateConversationsCache(id);
          const fresh = await chatService.getConversations(id, true);
          if (String(currentUserRef.current?.id) === String(id) && Array.isArray(fresh)) mergeConversations(fresh);
        },
        isChatDrawerOpen,
        setIsChatDrawerOpen,
        toggleChatDrawer,
        conversations,
        setConversations,
        activeConversationId,
        setActiveConversationId,
        activeRoleFilter,
        setActiveRoleFilter,
        selectedItemFilter,
        setSelectedItemFilter,
        pinnedConvIds,
        setPinnedConvIds,
        togglePinConv,
        spamConvIds,
        setSpamConvIds,
        markConvAsSpam,
        unmarkConvSpam,
        mutedConvIds,
        toggleMuteConv,
        openOwnerRequestsForProduct,
        openChatForProduct,
        addMessageToActiveChat,
        unsendMessage,
        isAuthModalOpen,
        setIsAuthModalOpen,
        openAuthModal,
        closeAuthModal,
        currentUser,
        viewingProfile,
        openUserProfileModal,
        closeUserProfileModal,
        updateUserProfile,
        addProduct,
        loginUser,
        registerUser,
        resendVerificationEmail,
        loginWithGoogle,
        loginWithGoogleIdToken,
        logoutUser,
        sendPasswordResetEmail,
        verifyRecoveryOtp,
        updateUserPassword,
        cancelPasswordRecovery,
        isPasswordRecoveryMode,
        setIsPasswordRecoveryMode,
        submitReport,
        reportedListingIds,
        isListingReported,
        notifications,
        unreadNotificationCount,
        unreadConversationsCount,
        unreadUsersCount,
        unreadCount,
        unreadTotalCount,
        unreadInboxesCount,
        markNotificationRead,
        markAllNotificationsRead,
        markConversationNotificationsRead,
        loading,
        isAppInitializing,
        isSupabaseConfigured,
        toast,
        showToast,
        dismissToast,
        isOnline,
        listingsError,
        browseActionError,
        setBrowseActionError,
        refreshListings,
        checkFeedPulseAndSync,
        refreshUserData,
        fetchMyListings,
      }}
    >
      {children}
    </MarketplaceContext.Provider>
  );
}

export function useMarketplace() {
  const context = useContext(MarketplaceContext);
  if (!context) {
    throw new Error('useMarketplace must be used within a MarketplaceProvider');
  }
  return context;
}
