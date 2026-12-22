import { moderateListingWithAI } from '../utils/postSafetyCheck';
import { supabase, isSupabaseConfigured, supabaseUrl } from '../lib/supabaseClient';
import { compressImage } from '../utils/imageCompressor';
import { sanitizeAvatar } from '../utils/avatarUtils';
import { deleteStorageFiles, extractStoragePathFromUrl } from '../utils/storageUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { logger } from '../utils/logger';
import { isUUID } from './authService';
import { normalizeError } from '../utils/errorHandler';

async function fetchEdgeWithTimeout(url, options = {}, timeoutMs = 3000) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Device offline');
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...options,
      signal: controller ? controller.signal : undefined,
    });
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function setBoundedCache(map, key, value, maxSize = 100) {
  if (map.size >= maxSize && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

let supportsBoostColumns = true;

function isMissingBoostColumnError(error) {
  if (!error) return false;
  const msg = String(error.message || error.details || error.hint || '');
  return (
    String(error.code || '') === '42703' ||
    /boosted_until|boost_tier/i.test(msg)
  );
}

function withBoostColumns(fields) {
  if (!supportsBoostColumns) return fields;
  const trimmed = String(fields || '').trim();
  if (trimmed.includes('boosted_until')) return trimmed;
  return `${trimmed}, boosted_until, boost_tier`;
}

async function runWithBoostColumnFallback(buildQuery) {
  let result = await buildQuery(true);
  if (result?.error && supportsBoostColumns && isMissingBoostColumnError(result.error)) {
    supportsBoostColumns = false;
    result = await buildQuery(false);
  }
  return result;
}

const LISTING_DETAIL_FIELDS =
  'id, seller_id, slug, title, price, category, condition, description, pickup_location, negotiable, status, sold_at, auto_delete_at, specifications, cover_image_url, created_at, updated_at,' +
  ' images:listing_images ( image_url, sort_order ), seller:profiles!seller_id!left ( id, full_name, year_of_study, department, avatar_url )';

const listingSlugCache = new Map();
const inFlightSlugRequests = new Map();
const LISTING_CACHE_TTL_MS = 120000;
const listingsQueryCache = new Map();
const inFlightListingsRequests = new Map();
const LISTINGS_QUERY_CACHE_TTL_MS = 90000;
const myListingsCache = new Map();
const inFlightMyListingsReq = new Map();
const MY_LISTINGS_CACHE_TTL_MS = 10000;
const relatedListingsCache = new Map();
const inFlightRelatedReq = new Map();
const RELATED_LISTINGS_CACHE_TTL_MS = 90000;
let activeIdsCache = null;
let activeIdsCacheTime = 0;
const ACTIVE_IDS_CACHE_TTL_MS = 15000;
let feedPulseCache = null;
let feedPulseCacheTime = 0;
let inFlightPulsePromise = null;
const FEED_PULSE_CACHE_TTL_MS = 30000;
let isAtomicRpcSupported = null; // Caches whether save_listing_atomically exists to eliminate redundant 404 network egress

function getLocalCachedProfile(id) {
  if (!id) return null;
  try {
    const raw = localStorage.getItem('srmart_profiles_cache');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed[String(id).trim().toLowerCase()] || null;
  } catch {
    return null;
  }
}

function getSessionCache(key, ttlMs) {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(`srmart_sc_${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && (Date.now() - parsed.timestamp < ttlMs)) {
      return parsed.data;
    }
  } catch (e) { }
  return null;
}

function setSessionCache(key, data) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(`srmart_sc_${key}`, JSON.stringify({ timestamp: Date.now(), data }));
  } catch (e) { }
}

function clearSessionQueryCache(slugOrId = null) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!slugOrId) {
      const keysToRemove = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k && (k.startsWith('srmart_sc_') || k.startsWith('srmart_my_listings_'))) keysToRemove.push(k);
      }
      keysToRemove.forEach((k) => sessionStorage.removeItem(k));
      return;
    }
    const clean = String(slugOrId).toLowerCase().trim();
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && ((k.startsWith('srmart_sc_') && k.toLowerCase().includes(clean)) || k.startsWith('srmart_my_listings_'))) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch (e) { }
}

export const listingService = {
  /**
   * Explicitly purge cached listings for a specific seller or all sellers
   */
  clearMyListingsCache(sellerId = null) {
    if (sellerId) {
      const sellerKey = String(sellerId);
      myListingsCache.delete(sellerKey);
      inFlightMyListingsReq.delete(sellerKey);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(`srmart_my_listings_${sellerKey}`);
        }
      } catch (e) { }
    } else {
      myListingsCache.clear();
      inFlightMyListingsReq.clear();
      try {
        if (typeof sessionStorage !== 'undefined') {
          const keysToRemove = [];
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k && k.startsWith('srmart_my_listings_')) keysToRemove.push(k);
          }
          keysToRemove.forEach((k) => sessionStorage.removeItem(k));
        }
      } catch (e) { }
    }
  },

  /**
   * Invalidate local in-memory listing cache for a specific slug or ID (or clear all if omitted)
   */
  invalidateListingCache(slugOrId = null) {
    listingsQueryCache.clear();
    inFlightListingsRequests.clear();
    inFlightSlugRequests.clear();
    myListingsCache.clear();
    relatedListingsCache.clear();
    feedPulseCache = null;
    feedPulseCacheTime = 0;
    this.clearMyListingsCache();
    clearSessionQueryCache();
    if (!slugOrId) {
      listingSlugCache.clear();
      return;
    }
    const clean = String(slugOrId).toLowerCase().trim();
    for (const [key, item] of listingSlugCache.entries()) {
      if (
        key === clean ||
        (item?.data?.id && String(item.data.id).toLowerCase() === clean) ||
        (item?.data?.slug && String(item.data.slug).toLowerCase() === clean)
      ) {
        listingSlugCache.delete(key);
      }
    }
  },

  /**
   * Helper: Normalize any CDN, Edge proxy, or custom domain URL back to canonical Supabase Storage URL
   * to guarantee deterministic 1:1 database row comparisons and zero duplicate/deleted images
   */
  normalizeStorageUrl(url) {
    if (!url || typeof url !== 'string') return url;
    const trimmed = url.trim();
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('/images/')) {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      const pathname = parsed.pathname;
      if (pathname.includes('/storage/v1/object/public/') || pathname.includes('/storage/v1/render/image/public/')) {
        const supabaseHost = new URL(supabaseUrl).host;
        const cleanPath = pathname.replace('/storage/v1/render/image/public/', '/storage/v1/object/public/');
        return `https://${supabaseHost}${cleanPath}`;
      }
    } catch (e) { }
    return trimmed;
  },

  /**
   * Helper: Strip any raw base64 or oversized binary payloads from specifications
   * to guarantee zero base64 bytes enter Postgres
   */
  sanitizeSpecifications(specs) {
    if (!specs || typeof specs !== 'object') return {};
    let copy = {};
    try {
      copy = JSON.parse(JSON.stringify(specs));
    } catch (e) {
      return {};
    }
    const cleanObject = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj)) {
        for (let i = obj.length - 1; i >= 0; i--) {
          const val = obj[i];
          if (typeof val === 'string' && (/^(data:|blob:)/i.test(val) || val.length > 2048)) {
            obj[i] = null; // NEVER splice - replace with null to preserve exact array index positions!
          } else if (typeof val === 'object' && val !== null) {
            cleanObject(val);
          }
        }
      } else {
        for (const k of Object.keys(obj)) {
          const val = obj[k];
          if (typeof val === 'string' && (/^(data:|blob:)/i.test(val) || val.length > 2048)) {
            delete obj[k];
          } else if (typeof val === 'object' && val !== null) {
            cleanObject(val);
          }
        }
      }
    };
    cleanObject(copy);
    if (copy.originalImages && Array.isArray(copy.originalImages)) {
      copy.originalImages = copy.originalImages.map((img) => (typeof img === 'string' && !img.startsWith('data:image/') && img.length <= 2048 ? img : null));
      const hasAnyValid = copy.originalImages.some(Boolean);
      if (!hasAnyValid) delete copy.originalImages;
    }
    if (copy.coverViewImages && typeof copy.coverViewImages === 'object') {
      for (const k of Object.keys(copy.coverViewImages)) {
        const v = copy.coverViewImages[k];
        if (typeof v === 'string' && (v.startsWith('data:image/') || v.length > 2048)) {
          delete copy.coverViewImages[k];
        }
      }
      if (Object.keys(copy.coverViewImages).length === 0) delete copy.coverViewImages;
    }
    return copy;
  },

  /**
   * Helper: Validate that an image URL originates from trusted storage domains
   */
  isTrustedImageUrl(url) {
    if (!url || typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (trimmed.startsWith('/images/')) return true;
    if (trimmed.startsWith('/storage/v1/object/public/') || trimmed.startsWith('/storage/v1/render/image/public/')) return true;
    if (/^blob:/i.test(trimmed)) return true;
    if (/^data:image\/(?:jpeg|jpg|png|webp|gif|avif|heic|heif);base64,/i.test(trimmed)) return true;
    if (/^data:/i.test(trimmed)) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      const host = parsed.hostname.toLowerCase();
      const pathname = parsed.pathname.toLowerCase();
      if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') return false;
      if ((host.endsWith('.supabase.co') || host === 'srmart.pages.dev' || host === 'www.srmart.pages.dev' || host.endsWith('.srmart.pages.dev') || host === 'parsewave.ai' || host.endsWith('.parsewave.ai') || host.endsWith('.pages.dev') || (typeof window !== 'undefined' && host === window.location.hostname.toLowerCase())) && (pathname.includes('/storage/v1/') || pathname.includes('/object/'))) {
        return true;
      }
      if ((host === 'srmart.pages.dev' || host === 'parsewave.ai' || host.endsWith('.pages.dev') || (typeof window !== 'undefined' && host === window.location.hostname.toLowerCase())) && pathname.startsWith('/images/')) return true;
      if (host === 'localhost' || host === '127.0.0.1') return true;
      if (host === 'images.unsplash.com') return true;
      if (host === 'res.cloudinary.com' || host.endsWith('.cloudinary.com')) return true;
      return false;
    } catch {
      return false;
    }
  },

  /**
   * Fetch paginated listings with search, category filtering & sorting
   */
  async getListings({ page = 1, limit = 18, category = 'All', searchQuery = '', sortBy = 'recent', status = 'available', bypassCache = false } = {}) {
    if (!isSupabaseConfigured) return { data: [], count: 0 };

    page = Math.max(1, Math.trunc(Number(page)) || 1);
    limit = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 18));
    if (!['price-asc', 'price-desc', 'urgent'].includes(sortBy)) sortBy = 'recent';
    if (['Books & Notes', 'Textbooks & Notes'].includes(category)) category = 'Books';
    const cleanSearch = (searchQuery || '').trim().toLowerCase();
    const cleanStatus = Array.isArray(status) ? [...status].sort().join(',') : String(status || 'available');
    const cacheKey = `v3|${page}|${limit}|${category}|${cleanSearch}|${sortBy}|${cleanStatus}`;

    // 1. Return fresh cached query result if available within TTL
    if (!bypassCache) {
      const cached = listingsQueryCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < LISTINGS_QUERY_CACHE_TTL_MS)) {
        return cached.data;
      }
      const sessionCached = getSessionCache(cacheKey, LISTINGS_QUERY_CACHE_TTL_MS);
      if (sessionCached) {
        setBoundedCache(listingsQueryCache, cacheKey, { timestamp: Date.now(), data: sessionCached }, 50);
        return sessionCached;
      }
    }

    // 2. Coalesce in-flight identical requests to eliminate duplicate simultaneous queries
    if (!bypassCache && inFlightListingsRequests.has(cacheKey)) {
      return inFlightListingsRequests.get(cacheKey);
    }

    const fetchPromise = Promise.resolve().then(async () => {
      try {
        // ⚡ Try Cloudflare Edge Cached API first (0 Supabase PostgREST bytes!)
        if (typeof window !== 'undefined' && typeof fetch === 'function') {
          try {
            const params = new URLSearchParams({
              page: String(page),
              limit: String(limit),
              category: category || 'All',
              searchQuery: cleanSearch,
              sortBy: sortBy || 'recent',
              status: cleanStatus,
            });
            const edgeRes = await fetchEdgeWithTimeout(`/api/listings?${params.toString()}`, {
              headers: bypassCache ? { 'Cache-Control': 'no-cache' } : {},
            });
            if (edgeRes.ok) {
              const edgeJson = await edgeRes.json();
              if (edgeJson && Array.isArray(edgeJson.data)) {
                const transformed = edgeJson.data.map((row) => listingService.transformListing(row));
                const result = { data: transformed, count: typeof edgeJson.count === 'number' ? edgeJson.count : null };
                if (inFlightListingsRequests.get(cacheKey) !== fetchPromise) return result;
                setBoundedCache(listingsQueryCache, cacheKey, { timestamp: Date.now(), data: result }, 50);
                setSessionCache(cacheKey, result);
                return result;
              }
            }
          } catch (edgeErr) {
            // Silently fall through to direct Supabase query below
          }
        }

        const from = (page - 1) * limit;
        const to = from + limit - 1;

        const LIST_FEED_FIELDS = `
            id,
            seller_id,
            slug,
            title,
            price,
            category,
            condition,
            short_description,
            pickup_location,
            negotiable,
            status,
            sold_at,
            auto_delete_at,
            cover_image_url,
            created_at,
            updated_at,
            brokerage:specifications->>brokerage,
            card_thumbnail:specifications->coverViewImages->>cardThumbnail,
            peopleCount:specifications->>peopleCount,
            brand:specifications->>brand,
            isBundle:specifications->>isBundle,
            canSplitBundle:specifications->>canSplitBundle,
            user_edited:specifications->>user_edited,
            user_edited_at:specifications->>user_edited_at,
            seller:profiles!seller_id!left (
              id,
              full_name,
              year_of_study,
              department,
              avatar_url
            )
          `;

        const { data, error, count } = await runWithBoostColumnFallback(() => {
          let query = supabase
            .from('listings')
            .select(withBoostColumns(LIST_FEED_FIELDS), page === 1 ? { count: 'exact' } : {});

          // Status Filter (defaults to 'available' only so sold items do not inflate catalog count)
          if (status) {
            if (Array.isArray(status)) {
              query = query.in('status', status);
            } else if (status !== 'all') {
              query = query.eq('status', status);
            }
          } else {
            query = query.eq('status', 'available');
          }

          // Filter by Category
          if (category && category !== 'All') {
            if (['Books', 'Books & Notes', 'Textbooks & Notes'].includes(category)) {
              query = query.in('category', ['Books', 'Books & Notes', 'Textbooks & Notes']);
            } else {
              query = query.eq('category', category);
            }
          }

          // Filter by Search Query (targets pg_trgm GIN indexed columns: title, short_description, category)
          if (searchQuery && searchQuery.trim()) {
            const q = searchQuery.trim().replace(/[,()"'\\;%]/g, ' ').replace(/\s+/g, ' ').trim();
            if (q) {
              query = query.or(`title.ilike.%${q}%,short_description.ilike.%${q}%,category.ilike.%${q}%`);
            }
          }

          // Apply Sorting (explicitly placing NULL prices last so null rows don't hijack top spots)
          if (sortBy === 'urgent') {
            if (!supportsBoostColumns) return { data: [], count: 0 };
            query = query.in('boost_tier', ['urgent', 'spotlight_ext'])
              .gt('boosted_until', new Date().toISOString())
              .order('boosted_until', { ascending: false })
              .order('created_at', { ascending: false, nullsFirst: false });
          } else if (sortBy === 'price-asc') {
            query = query.order('price', { ascending: true, nullsFirst: false });
          } else if (sortBy === 'price-desc') {
            query = query.order('price', { ascending: false, nullsFirst: false });
          } else {
            query = query.order('created_at', { ascending: false, nullsFirst: false });
          }

          return query.order('id', { ascending: true }).range(from, to);
        });
        if (error) throw error;

        // Transform DB snake_case to frontend camelCase
        const transformed = (data || []).map((row) => listingService.transformListing(row));
        const result = { data: transformed, count };

        if (inFlightListingsRequests.get(cacheKey) !== fetchPromise) return result;
        setBoundedCache(listingsQueryCache, cacheKey, { timestamp: Date.now(), data: result }, 50);
        setSessionCache(cacheKey, result);
        return result;
      } finally {
        // A forced refresh may already own this key.
        if (inFlightListingsRequests.get(cacheKey) === fetchPromise) inFlightListingsRequests.delete(cacheKey);
      }
    });

    inFlightListingsRequests.set(cacheKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Delta Sync: Fetch ONLY listings created or updated since `sinceTimestamp`
   * Reduces network egress to ~0 KB if no changes occurred!
   */
  async getDeltaListings(sinceTimestamp) {
    if (!isSupabaseConfigured || !sinceTimestamp) return null;

    try {
      // ⚡ Try Cloudflare Edge Cached API first
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        try {
          const edgeRes = await fetchEdgeWithTimeout(`/api/listings?sinceTimestamp=${encodeURIComponent(sinceTimestamp)}`);
          if (edgeRes.ok) {
            const edgeJson = await edgeRes.json();
            if (edgeJson && Array.isArray(edgeJson.data)) {
              const syncThroughMs = Date.parse(edgeJson.syncThrough);
              const sinceMs = Date.parse(sinceTimestamp);
              if (edgeJson.data.length < 100 && Number.isFinite(syncThroughMs) && Number.isFinite(sinceMs) && syncThroughMs >= sinceMs) {
                const hasInvalidUpdatedAt = edgeJson.data.some((row) => !Number.isFinite(Date.parse(row?.updated_at)));
                if (!hasInvalidUpdatedAt) {
                  const delta = edgeJson.data.filter(row => Date.parse(row.updated_at) >= sinceMs)
                    .map(row => listingService.transformListing(row));
                  return Object.assign(delta, { syncThrough: edgeJson.syncThrough });
                }
              }
            }
          }
        } catch (edgeErr) { }
      }

      const data = [];
      const syncEnd = new Date().toISOString();
      const DELTA_FEED_FIELDS = `
          id,
          seller_id,
          slug,
          title,
          price,
          category,
          condition,
          short_description,
          pickup_location,
          negotiable,
          status,
          sold_at,
          auto_delete_at,
          cover_image_url,
          created_at,
          updated_at,
          brokerage:specifications->>brokerage,
            card_thumbnail:specifications->coverViewImages->>cardThumbnail,
          peopleCount:specifications->>peopleCount,
          brand:specifications->>brand,
          isBundle:specifications->>isBundle,
          canSplitBundle:specifications->>canSplitBundle,
          user_edited:specifications->>user_edited,
          user_edited_at:specifications->>user_edited_at,
          seller:profiles!seller_id!left (
            id,
            full_name,
            year_of_study,
            department,
            avatar_url
          )
        `;
      for (let offset = 0; offset < 2000; offset += 100) {
        const { data: batch, error } = await runWithBoostColumnFallback(() =>
          supabase
            .from('listings')
            .select(withBoostColumns(DELTA_FEED_FIELDS))
            .gt('updated_at', sinceTimestamp)
            .order('updated_at', { ascending: true }).order('id')
            .lte('updated_at', syncEnd).range(offset, offset + 99)
        );

        if (error) throw error;
        data.push(...(batch || []));
        if (!batch || batch.length < 100) break;
      }


      // A full final page does not prove the delta is complete. Ask callers
      // for a bounded feed refresh instead of advancing a partial cursor.
      if (data.length >= 2000) return null;
      return Object.assign(data.map(row => listingService.transformListing(row)), { syncThrough: syncEnd });
    } catch (err) {
      console.warn('Delta sync error:', err);
      return null;
    }
  },

  /**
   * Ultra-lightweight Shared Feed Pulse (~65 bytes).
   * Checks the latest updated_at timestamp, count, and head ID across available listings.
   * Leverages Cloudflare Edge micro-caching (3s) to coalesce all campus traffic.
   */
  async getFeedPulse(bypassCache = false) {
    if (!isSupabaseConfigured) return null;
    const now = Date.now();
    if (!bypassCache && feedPulseCache && (now - feedPulseCacheTime < FEED_PULSE_CACHE_TTL_MS)) {
      return feedPulseCache;
    }
    if (!bypassCache && inFlightPulsePromise) {
      return inFlightPulsePromise;
    }

    inFlightPulsePromise = (async () => {
      try {
        // ⚡ Try Cloudflare Edge Shared Pulse API first (0 Supabase PostgREST queries for 99.9% of users)
        if (typeof window !== 'undefined' && typeof fetch === 'function') {
          try {
            const edgeRes = await fetchEdgeWithTimeout('/api/feed-pulse', bypassCache ? { headers: { 'Cache-Control': 'no-cache' } } : {});
            if (edgeRes.ok) {
              const pulse = await edgeRes.json();
              if (pulse && typeof pulse.v === 'string') {
                feedPulseCache = pulse;
                feedPulseCacheTime = Date.now();
                return pulse;
              }
            }
          } catch (edgeErr) { }
        }

        // Fallback for localhost development / testing environments without Edge Worker proxy
        const { data, count, error } = await supabase
          .from('listings')
          .select('id, updated_at', { count: 'exact' })
          .eq('status', 'available')
          .order('updated_at', { ascending: false }).order('id')
          .limit(1);

        if (error) {
          console.warn('Feed pulse notice:', error.message);
          return null;
        }

        const latest = Array.isArray(data) && data[0] ? data[0] : null;
        const result = {
          v: latest?.updated_at || '',
          c: count !== null && count !== undefined ? count : (data ? data.length : 0),
          head: latest?.id ? String(latest.id) : '',
        };
        feedPulseCache = result;
        feedPulseCacheTime = Date.now();
        return result;
      } catch (err) {
        console.warn('Feed pulse error:', err);
        return null;
      } finally {
        inFlightPulsePromise = null;
      }
    })();

    return inFlightPulsePromise;
  },

  /**
   * Invalidate local feed pulse cache
   */
  invalidateFeedPulseCache() {
    feedPulseCache = null;
    feedPulseCacheTime = 0;
    clearSessionQueryCache();
  },

  /**
   * Invalidate active IDs cache
   */
  invalidateActiveIdsCache() {
    activeIdsCache = null;
    activeIdsCacheTime = 0;
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('srmart_sc_active_ids');
        sessionStorage.removeItem('srmart_sc_active_ids_v2');
      }
    } catch (e) { }
  },

  /**
   * Invalidate all in-memory and session-storage caches across listings, active IDs, and feed pulse
   */
  clearAllCaches() {
    listingsQueryCache.clear();
    inFlightListingsRequests.clear();
    inFlightSlugRequests.clear();
    inFlightMyListingsReq.clear();
    listingSlugCache.clear();
    myListingsCache.clear();
    relatedListingsCache.clear();
    activeIdsCache = null;
    activeIdsCacheTime = 0;
    feedPulseCache = null;
    feedPulseCacheTime = 0;
    clearSessionQueryCache();
  },

  /**
   * Ultra-lightweight ID projection to reconcile deleted items against local cache.
   * Returns null when completeness cannot be guaranteed.
   */
  async getActiveListingIds(bypassCache = false) {
    if (!isSupabaseConfigured) return [];
    const now = Date.now();
    if (bypassCache) {
      activeIdsCache = null;
      activeIdsCacheTime = 0;
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem('srmart_sc_active_ids');
          sessionStorage.removeItem('srmart_sc_active_ids_v2');
        }
      } catch (e) { }
    }
    if (!bypassCache && activeIdsCache && (now - activeIdsCacheTime < ACTIVE_IDS_CACHE_TTL_MS)) {
      return activeIdsCache;
    }
    if (!bypassCache) {
      const sessionCached = getSessionCache('active_ids_v2', ACTIVE_IDS_CACHE_TTL_MS);
      if (Array.isArray(sessionCached) && sessionCached.length < 2000) {
        activeIdsCache = sessionCached;
        activeIdsCacheTime = now;
        return sessionCached;
      }
    }
    try {
      // ⚡ Try Cloudflare Edge Cached API first
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        try {
          const edgeRes = await fetchEdgeWithTimeout('/api/active-ids', bypassCache ? { headers: { 'Cache-Control': 'no-cache' } } : {});
          if (edgeRes.ok) {
            const ids = await edgeRes.json();
            if (ids?.complete === false) return null;
            if (Array.isArray(ids)) {
              if (ids.length >= 2000) return null;
              activeIdsCache = ids;
              activeIdsCacheTime = now;
              setSessionCache('active_ids_v2', ids);
              return ids;
            }
          }
        } catch (edgeErr) { }
      }

      const result = [];
      let expectedTotal = null;
      for (let offset = 0; offset < 2000; offset += 500) {
        const { data, count, error } = await supabase
          .from('listings')
          .select('id', offset === 0 ? { count: 'exact' } : undefined)
          .eq('status', 'available')
          .order('id')
          .range(offset, offset + 499);
        if (error) throw error;
        if (offset === 0 && typeof count === 'number') {
          expectedTotal = count;
          if (expectedTotal >= 2000) return null;
        }
        if (data && Array.isArray(data)) {
          result.push(...data.map(row => String(row.id)));
          if (data.length < 500 || (expectedTotal !== null && result.length >= expectedTotal)) break;
        } else {
          return null;
        }
      }
      const uniqueIds = Array.from(new Set(result));
      if (uniqueIds.length >= 2000 || uniqueIds.length !== result.length || (expectedTotal !== null && uniqueIds.length !== expectedTotal)) {
        return null;
      }
      activeIdsCache = uniqueIds;
      activeIdsCacheTime = now;
      setSessionCache('active_ids_v2', uniqueIds);
      return uniqueIds;
    } catch (err) {
      console.warn('Active IDs sync error:', err);
      return null;
    }
  },

  /**
   * Fetch listings belonging to a specific seller ID
   */
  async getMyListings(sellerId, bypassCache = false) {
    if (!isSupabaseConfigured || !sellerId) return [];

    const sellerKey = String(sellerId);
    if (!bypassCache) {
      const cached = myListingsCache.get(sellerKey);
      if (cached && (Date.now() - cached.timestamp < MY_LISTINGS_CACHE_TTL_MS)) {
        return cached.data;
      }
      try {
        const sess = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_my_listings_${sellerKey}`) : null;
        if (sess) {
          const parsed = JSON.parse(sess);
          if (parsed && Array.isArray(parsed.data) && (Date.now() - parsed.timestamp < MY_LISTINGS_CACHE_TTL_MS)) {
            setBoundedCache(myListingsCache, sellerKey, parsed);
            return parsed.data;
          }
        }
      } catch (e) { }
      if (inFlightMyListingsReq.has(sellerKey)) {
        return inFlightMyListingsReq.get(sellerKey);
      }
    } else {
      myListingsCache.delete(sellerKey);
      inFlightMyListingsReq.delete(sellerKey);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(`srmart_my_listings_${sellerKey}`);
        }
      } catch (e) { }
    }

    const fetchPromise = Promise.resolve().then(async () => {
      try {
        const MY_LISTINGS_FIELDS = `
            id,
            seller_id,
            slug,
            title,
            price,
            category,
            condition,
            short_description,
            cover_image_url,
            pickup_location,
            negotiable,
            status,
            sold_at,
            auto_delete_at,
            created_at,
            updated_at,
            photos_purged:specifications->>photos_purged,
            user_edited:specifications->>user_edited,
            user_edited_at:specifications->>user_edited_at,
            brokerage:specifications->>brokerage,
            card_thumbnail:specifications->coverViewImages->>cardThumbnail,
            peopleCount:specifications->>peopleCount,
            brand:specifications->>brand,
            isBundle:specifications->>isBundle,
            canSplitBundle:specifications->>canSplitBundle
          `;
        const { data, error } = await runWithBoostColumnFallback(() =>
          supabase
            .from('listings')
            .select(withBoostColumns(MY_LISTINGS_FIELDS))
            .eq('seller_id', sellerId)
            .not('status', 'in', '("deleted","hidden")')
            .order('created_at', { ascending: false })
            .limit(60)
        );

        if (error) throw error;
        const transformed = (data || []).map((row) => listingService.transformListing(row));
        const cacheEntry = { timestamp: Date.now(), data: transformed };
        if (inFlightMyListingsReq.get(sellerKey) !== fetchPromise) return transformed;
        setBoundedCache(myListingsCache, sellerKey, cacheEntry, 50);
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_my_listings_${sellerKey}`, JSON.stringify(cacheEntry));
          }
        } catch (e) { }
        return transformed;
      } finally {
        // A forced refresh may already own this key.
        if (inFlightMyListingsReq.get(sellerKey) === fetchPromise) inFlightMyListingsReq.delete(sellerKey);
      }
    });

    inFlightMyListingsReq.set(sellerKey, fetchPromise);
    return fetchPromise;
  },

  getCachedListingBySlug(slug) {
    if (!slug) return null;
    let decodedSlug = String(slug);
    try {
      decodedSlug = decodeURIComponent(decodedSlug);
    } catch (e) { }
    const cacheKey = decodedSlug.replace(/\/+$/, '').trim().toLowerCase();
    if (!cacheKey) return null;
    const cached = listingSlugCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < LISTING_CACHE_TTL_MS)) {
      return cached.data;
    }
    const sessionCached = getSessionCache(`slug_${cacheKey}`, LISTING_CACHE_TTL_MS);
    if (sessionCached) {
      setBoundedCache(listingSlugCache, cacheKey, { data: sessionCached, timestamp: Date.now() }, 100);
      return sessionCached;
    }
    return null;
  },

  prefetchListingBySlug(slug) {
    if (!isSupabaseConfigured || !slug) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this.getCachedListingBySlug(slug)) return;
    this.getListingBySlug(slug, false).catch(() => { });
  },

  /**
   * Fetch single listing by slug or ID
   */
  async getListingBySlug(slug, bypassCache = false) {
    if (!isSupabaseConfigured || !slug) return null;

    let decodedSlug = String(slug);
    try {
      decodedSlug = decodeURIComponent(decodedSlug);
    } catch (e) { }
    const cleanSlug = decodedSlug.replace(/\/+$/, '').trim();
    const cacheKey = cleanSlug.toLowerCase();

    if (!bypassCache) {
      // Check fast in-memory cache to eliminate duplicate roundtrips
      const cached = listingSlugCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < LISTING_CACHE_TTL_MS)) {
        return cached.data;
      }
      const sessionCached = getSessionCache(`slug_${cacheKey}`, LISTING_CACHE_TTL_MS);
      if (sessionCached) {
        const cacheEntry = { data: sessionCached, timestamp: Date.now() };
        setBoundedCache(listingSlugCache, cacheKey, cacheEntry, 100);
        return sessionCached;
      }

      // Check in-flight requests to eliminate duplicate simultaneous queries
      if (inFlightSlugRequests.has(cacheKey)) {
        return inFlightSlugRequests.get(cacheKey);
      }
    }

    const fetchPromise = Promise.resolve().then(async () => {
      try {
        // ⚡ Try Cloudflare Edge Cached API first (0 Supabase PostgREST bytes!)
        if (!bypassCache && typeof window !== 'undefined' && typeof fetch === 'function') {
          try {
            const fetchOptions = {};
            const edgeRes = await fetchEdgeWithTimeout(`/api/listing/${encodeURIComponent(cleanSlug)}`, fetchOptions);
            if (edgeRes.ok) {
              const edgeData = await edgeRes.json();
              if (edgeData && (edgeData.id || edgeData.slug)) {
                const transformed = listingService.transformListing(edgeData);
                if (inFlightSlugRequests.get(cacheKey) !== fetchPromise) return transformed;
                if (transformed) {
                  const cacheEntry = { data: transformed, timestamp: Date.now() };
                  setBoundedCache(listingSlugCache, cacheKey, cacheEntry, 100);
                  if (transformed.id && String(transformed.id).toLowerCase() !== cacheKey) {
                    setBoundedCache(listingSlugCache, String(transformed.id).toLowerCase(), cacheEntry, 100);
                  }
                  if (transformed.slug && transformed.slug.toLowerCase() !== cacheKey) {
                    setBoundedCache(listingSlugCache, transformed.slug.toLowerCase(), cacheEntry, 100);
                  }
                  return transformed;
                }
              }
            }
          } catch (edgeErr) {
            // Silently fall through to direct Supabase query
          }
        }

        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanSlug);

        const { data, error } = await runWithBoostColumnFallback(() => {
          let query = supabase
            .from('listings')
            .select(withBoostColumns(LISTING_DETAIL_FIELDS));

          if (isUuid) {
            query = query.or(`slug.eq.${cleanSlug},id.eq.${cleanSlug}`);
          } else {
            query = query.eq('slug', cleanSlug);
          }

          return query.maybeSingle();
        });

        if (error) throw error;
        const transformed = data ? listingService.transformListing(data) : null;
        if (inFlightSlugRequests.get(cacheKey) !== fetchPromise) return transformed;
        if (!transformed) {
          listingSlugCache.delete(cacheKey);
          clearSessionQueryCache(cacheKey);
        } else {
          const cacheEntry = { data: transformed, timestamp: Date.now() };
          setBoundedCache(listingSlugCache, cacheKey, cacheEntry, 200);
          if (transformed.id) setBoundedCache(listingSlugCache, String(transformed.id).toLowerCase(), cacheEntry, 200);
          if (transformed.slug) setBoundedCache(listingSlugCache, String(transformed.slug).toLowerCase(), cacheEntry, 200);
          setSessionCache(`slug_${cacheKey}`, transformed);
          if (transformed.id) setSessionCache(`slug_${String(transformed.id).toLowerCase()}`, transformed);
          if (transformed.slug) setSessionCache(`slug_${String(transformed.slug).toLowerCase()}`, transformed);
        }
        return transformed;
      } finally {
        // A forced refresh may already own this key.
        if (inFlightSlugRequests.get(cacheKey) === fetchPromise) inFlightSlugRequests.delete(cacheKey);
      }
    });

    inFlightSlugRequests.set(cacheKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Fetch active, available related listings from same category (strictly excludes sold, deleted, hidden)
   */
  async getRelatedListings(category, excludeId = null, limit = 4) {
    if (!isSupabaseConfigured || !category) return [];

    const cacheKey = `${String(category).toLowerCase()}_${String(excludeId || '').toLowerCase()}_${limit}`;
    const cached = relatedListingsCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < RELATED_LISTINGS_CACHE_TTL_MS)) {
      return cached.data;
    }

    if (inFlightRelatedReq.has(cacheKey)) {
      return inFlightRelatedReq.get(cacheKey);
    }

    const fetchPromise = (async () => {
      try {
        // ⚡ Try Cloudflare Edge Cached API first (0 Supabase PostgREST bytes!)
        if (typeof window !== 'undefined' && typeof fetch === 'function') {
          try {
            const edgeRes = await fetchEdgeWithTimeout(`/api/listings?category=${encodeURIComponent(category)}&limit=${limit + 4}&status=available`);
            if (edgeRes.ok) {
              const edgeJson = await edgeRes.json();
              if (edgeJson && Array.isArray(edgeJson.data)) {
                const cleanExclude = String(excludeId || '').trim().toLowerCase();
                const filtered = edgeJson.data
                  .filter((item) => {
                    if (!item || !item.id) return false;
                    const itemId = String(item.id || '').toLowerCase();
                    const itemSlug = String(item.slug || '').toLowerCase();
                    const itemStatus = String(item.status || '').toLowerCase().trim();
                    const isSold = itemStatus === 'sold' || itemStatus === 'archived' || Boolean(item.isSold) || Boolean(item.sold_at);
                    const isDeleted = itemStatus === 'deleted' || itemStatus === 'hidden' || Boolean(item.isDeleted);
                    if (isSold || isDeleted || itemStatus !== 'available') return false;
                    return itemId !== cleanExclude && itemSlug !== cleanExclude;
                  })
                  .slice(0, limit)
                  .map((item) => listingService.transformListing(item))
                  .filter(Boolean);
                setBoundedCache(relatedListingsCache, cacheKey, { timestamp: Date.now(), data: filtered }, 50);
                return filtered;
              }
            }
          } catch (edgeErr) { }
        }

        const RELATED_FIELDS = `
            id,
            seller_id,
            slug,
            title,
            price,
            category,
            condition,
            short_description,
            pickup_location,
            negotiable,
            status,
            cover_image_url,
            brokerage:specifications->>brokerage,
            card_thumbnail:specifications->coverViewImages->>cardThumbnail,
            peopleCount:specifications->>peopleCount,
            brand:specifications->>brand,
            isBundle:specifications->>isBundle,
            canSplitBundle:specifications->>canSplitBundle,
            user_edited:specifications->>user_edited,
            user_edited_at:specifications->>user_edited_at,
            seller:profiles!seller_id!left (
              id,
              full_name,
              avatar_url,
              department
            )
          `;

        const { data, error } = await runWithBoostColumnFallback(() => {
          let query = supabase
            .from('listings')
            .select(withBoostColumns(RELATED_FIELDS));

          if (['Books', 'Books & Notes', 'Textbooks & Notes'].includes(category)) {
            query = query.in('category', ['Books', 'Books & Notes', 'Textbooks & Notes']);
          } else {
            query = query.eq('category', category);
          }

          query = query
            .eq('status', 'available')
            .order('created_at', { ascending: false })
            .limit(limit + 4);

          if (excludeId) {
            const cleanExclude = String(excludeId).trim();
            if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanExclude)) {
              query = query.neq('id', cleanExclude);
            } else {
              query = query.neq('slug', cleanExclude);
            }
          }

          return query;
        });
        if (error) {
          console.warn('Error fetching related listings:', error);
          return [];
        }

        const transformed = (data || [])
          .map((row) => listingService.transformListing(row))
          .filter((item) => {
            if (!item || !item.id) return false;
            const cleanExclude = String(excludeId || '').trim().toLowerCase();
            const itemId = String(item.id || '').toLowerCase();
            const itemSlug = String(item.slug || '').toLowerCase();
            const itemStatus = String(item.status || '').toLowerCase().trim();
            const isSold = itemStatus === 'sold' || itemStatus === 'archived' || Boolean(item.isSold) || Boolean(item.sold_at);
            const isDeleted = itemStatus === 'deleted' || itemStatus === 'hidden' || Boolean(item.isDeleted);
            if (isSold || isDeleted || itemStatus !== 'available') return false;
            return itemId !== cleanExclude && itemSlug !== cleanExclude;
          })
          .slice(0, limit);

        setBoundedCache(relatedListingsCache, cacheKey, { timestamp: Date.now(), data: transformed }, 50);
        return transformed;
      } catch (err) {
        console.warn('Error fetching related listings:', err);
        return [];
      } finally {
        inFlightRelatedReq.delete(cacheKey);
      }
    })();

    inFlightRelatedReq.set(cacheKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Upload listing photos to Supabase Storage bucket 'listing-images' with deduplication caching
   */
  async uploadImages(userId, filesOrDataUrls, uploadCache = null) {
    if (!isSupabaseConfigured || !filesOrDataUrls || filesOrDataUrls.length === 0) return [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('No internet connection. Please connect to Wi-Fi or mobile data before uploading photos.');
    }

    let effectiveUserId = userId;
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.user?.id) {
        effectiveUserId = data.session.user.id;
      }
    } catch (e) { }
    if (!effectiveUserId || !isUUID(String(effectiveUserId))) {
      throw new Error('Please sign in with your student account before uploading photos.');
    }

    const newStoragePaths = [];
    const cache = uploadCache || new Map();
    if (!Array.isArray(cache._uploadedStoragePaths)) {
      cache._uploadedStoragePaths = [];
    }

    const processOne = async (item, i) => {
      if (!item) return null;

      // Ignore bundled local UI placeholder assets cleanly
      if (typeof item === 'string' && item.startsWith('/images/')) {
        return null;
      }

      // If already a public HTTP URL, verify it is hosted on trusted storage
      if (typeof item === 'string' && item.startsWith('http')) {
        if (this.isTrustedImageUrl(item)) {
          const canonical = this.normalizeStorageUrl(item);
          cache.set(item, canonical);
          return canonical;
        }
        return null;
      }

      // Check upload cache to avoid uploading identical data URLs / files multiple times
      if (cache.has(item)) {
        return cache.get(item);
      }

      let fileToUpload;

      if (item instanceof File) {
        fileToUpload = await compressImage(item, 1600, 0.85);
      } else if (typeof item === 'string' && item.startsWith('blob:')) {
        try {
          const blobRes = await fetch(item);
          const blob = await blobRes.blob();
          if (!blob || blob.size === 0) throw new Error('Empty blob');
          fileToUpload = await compressImage(new File([blob], `photo_${Date.now()}_${i}.webp`, { type: blob.type || 'image/webp' }), 1600, 0.85);
        } catch (blobErr) {
          throw new Error('One of your selected photos could not be read. Please remove and re-select it.');
        }
      } else if (typeof item === 'string' && item.startsWith('data:image')) {
        const mimeMatch = item.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,/i);
        if (!mimeMatch) {
          throw new Error('Unsupported image format. Please upload JPEG, PNG, or WebP photos.');
        }
        const safeMime = mimeMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : mimeMatch[1].toLowerCase();
        // Convert Base64 dataUrl directly to File blob without re-compressing (eliminates multi-pass quality loss!)
        try {
          const res = await fetch(item);
          const blob = await res.blob();
          if (!blob || blob.size === 0 || blob.size > 5 * 1024 * 1024) throw new Error('Invalid blob size');
          fileToUpload = new File([blob], `photo_${Date.now()}_${i}.webp`, { type: safeMime });
        } catch (fetchErr) {
          // Manual base64 decode fallback (handles mobile browsers where fetch(dataUrl) fails)
          try {
            const [, b64] = item.split(',');
            if (!b64 || b64.length > 7 * 1024 * 1024) throw new Error('Image too large');
            const binary = atob(b64);
            const arr = new Uint8Array(binary.length);
            for (let j = 0; j < binary.length; j++) arr[j] = binary.charCodeAt(j);
            const blob = new Blob([arr], { type: safeMime });
            if (!blob || blob.size === 0 || blob.size > 5 * 1024 * 1024) throw new Error('Invalid decoded blob');
            fileToUpload = new File([blob], `photo_${Date.now()}_${i}.webp`, { type: safeMime });
          } catch (decodeErr) {
            throw new Error('One of your selected photos appears damaged or too large. Please remove and re-upload it.');
          }
        }
      }

      if (!fileToUpload) {
        throw new Error('One of your selected photos could not be processed. Please re-select it.');
      }

      const fileName = `${effectiveUserId}/${Date.now()}_${i}_${Math.random().toString(36).substring(2, 7)}.webp`;

      const { error: uploadError } = await supabase.storage
        .from('listing-images')
        .upload(fileName, fileToUpload, {
          cacheControl: '31536000, immutable',
          upsert: false,
        });

      if (uploadError) {
        console.error('Image upload error:', uploadError);
        throw new Error(normalizeError(uploadError, 'upload').message);
      }

      newStoragePaths.push(fileName);
      cache._uploadedStoragePaths.push(fileName);

      const { data: publicUrlData } = supabase.storage
        .from('listing-images')
        .getPublicUrl(fileName);

      if (publicUrlData?.publicUrl) {
        cache.set(item, publicUrlData.publicUrl);
        return publicUrlData.publicUrl;
      }
      return null;
    };

    try {
      // A slow sibling may still create an object after a faster upload fails.
      const results = await Promise.allSettled(filesOrDataUrls.map(processOne));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      return results.map(result => result.value).filter(Boolean);
    } catch (err) {
      // Clean up any newly uploaded files in this batch to prevent orphan storage leaks
      if (newStoragePaths.length > 0) {
        try {
          await supabase.storage.from('listing-images').remove(newStoragePaths);
        } catch (cleanErr) {
          console.warn('Notice cleaning up partial uploads:', cleanErr);
        }
      }
      throw err;
    }
  },

  // Generate a separate small card-only image from the local cover; never download
  // existing remote photos or pay for hosted image transformations.
  async uploadCardThumbnail(userId, source, uploadCache) {
    try {
      let file = source;
      if (typeof source === 'string' && /^(data:image\/|blob:)/i.test(source)) {
        file = await (await fetch(source)).blob();
      }
      if (!(file instanceof Blob)) return null;
      const thumb = await compressImage(file, 400, 0.8, 60000);
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(thumb);
      });
      const [url] = await this.uploadImages(userId, [dataUrl], uploadCache);
      return url || null;
    } catch (err) {
      console.warn('Optional listing thumbnail unavailable:', err);
      return null;
    }
  },

  async uploadCoverViewImagesMap(userId, coverViewImagesMap, uploadCache = null) {
    if (!coverViewImagesMap || typeof coverViewImagesMap !== 'object') return coverViewImagesMap;
    const cache = uploadCache || new Map();
    const result = { ...coverViewImagesMap };
    for (const [key, val] of Object.entries(coverViewImagesMap)) {
      if (!val) continue;
      if (cache.has(val)) {
        result[key] = this.normalizeStorageUrl(cache.get(val));
      } else if (typeof val === 'string' && (val.startsWith('data:image/') || val.startsWith('blob:'))) {
        try {
          const uploaded = await this.uploadImages(userId, [val], cache);
          if (uploaded && uploaded.length > 0) {
            result[key] = this.normalizeStorageUrl(uploaded[0]);
          }
        } catch (e) {
          console.warn('Cover view images map upload notice:', e);
        }
      } else if (typeof val === 'string' && val.startsWith('http')) {
        if (this.isTrustedImageUrl(val)) {
          result[key] = this.normalizeStorageUrl(val);
        }
      }
    }
    return result;
  },

  /**
   * Upload list of full uncropped original photos to Supabase Storage
   * Returns array of permanent storage URLs preserving exact indices
   */
  async uploadOriginalImagesList(userId, originalImagesList, uploadCache = null) {
    if (!originalImagesList || !Array.isArray(originalImagesList)) return [];
    const cache = uploadCache || new Map();
    const resolved = [];
    const needed = [];

    for (let i = 0; i < originalImagesList.length; i++) {
      const o = originalImagesList[i];
      if (!o || typeof o !== 'string' || o.includes('placeholder')) continue;
      if (cache.has(o)) {
        resolved[i] = this.normalizeStorageUrl(cache.get(o));
      } else if (o.startsWith('data:image/') || o.startsWith('blob:')) {
        needed.push({ index: i, data: o });
      } else if (o.startsWith('http://') || o.startsWith('https://')) {
        if (this.isTrustedImageUrl(o)) {
          resolved[i] = this.normalizeStorageUrl(o);
        }
      }
    }

    if (needed.length > 0) {
      try {
        const uploaded = await this.uploadImages(
          userId,
          needed.map((n) => n.data),
          cache
        );
        needed.forEach((n, idx) => {
          if (uploaded[idx]) {
            resolved[n.index] = this.normalizeStorageUrl(uploaded[idx]);
          }
        });
      } catch (origErr) {
        console.warn('Original photos storage upload notice:', origErr);
      }
    }

    // Preserve exact 1:1 index mapping! Never filter out empty slots to prevent index shifting!
    return originalImagesList.map((orig, i) => resolved[i] || (typeof orig === 'string' && !orig.startsWith('data:image/') ? orig : null));
  },

  /**
   * Create new product listing
   */
  async createListing(sellerId, listingData) {
    if (!isSupabaseConfigured) return null;

    // Fetch active session user from Supabase
    const { data: sessionData } = await supabase.auth.getSession();
    const activeUser = sessionData?.session?.user;
    let effectiveSellerId = activeUser?.id || sellerId;

    const isUuid = effectiveSellerId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(effectiveSellerId);
    if (!isUuid || !activeUser?.id) {
      throw new Error('Please sign in with your student account to publish an item.');
    }

    const ensureProfile = async () => {
      // Ensure seller profile row exists in public.profiles table (respecting email immutability)
      try {
        const { data: existingProf } = await supabase
          .from('profiles')
          .select('id')
          .eq('id', effectiveSellerId)
          .maybeSingle();

        if (!existingProf) {
          await supabase.from('profiles').insert({
            id: effectiveSellerId,
            full_name: listingData.sellerName || activeUser?.user_metadata?.full_name || 'SRM Student',
            email: activeUser?.email || `${effectiveSellerId.slice(0, 8)}@srmist.edu.in`,
            department: (listingData.sellerDepartment && listingData.sellerDepartment !== 'Engineering' && listingData.sellerDepartment !== '—') ? listingData.sellerDepartment : '—',
            year_of_study: (listingData.sellerYear && listingData.sellerYear !== 'Student' && listingData.sellerYear !== '—') ? listingData.sellerYear : '—',
          });
        }
      } catch (profErr) {
        console.warn('Seller profile sync notice:', profErr);
      }
    };

    const slug = `${(listingData.title || 'item').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString().slice(-6)}-${Math.random().toString(36).substring(2, 6)}`;

    const specifications = this.sanitizeSpecifications({
      ...(listingData.specifications || {}),
      ...(listingData.brand ? { brand: listingData.brand } : {}),
      ...(listingData.model ? { model: listingData.model } : {}),
      ...(listingData.usageDuration ? { usageDuration: listingData.usageDuration } : {}),
      ...(listingData.accessories ? { accessories: listingData.accessories } : {}),
      ...(listingData.gearCount ? { gearCount: listingData.gearCount } : {}),
      ...(listingData.engine ? { engine: listingData.engine } : {}),
      ...(listingData.age ? { age: listingData.age } : {}),
      ...(listingData.material ? { material: listingData.material } : {}),
      ...(listingData.dimensions ? { dimensions: listingData.dimensions } : {}),
      ...(listingData.size ? { size: listingData.size } : {}),
      ...(listingData.departmentSpec ? { departmentSpec: listingData.departmentSpec } : {}),
      ...(listingData.author ? { author: listingData.author } : {}),
      ...(listingData.edition ? { edition: listingData.edition } : {}),
      ...(listingData.subject ? { subject: listingData.subject } : {}),
      ...(listingData.notesIncluded ? { notesIncluded: listingData.notesIncluded } : {}),
      ...(listingData.brokerage !== undefined ? { brokerage: listingData.brokerage } : {}),
      ...(listingData.securityDeposit !== undefined ? { securityDeposit: listingData.securityDeposit } : {}),
      ...(listingData.peopleCount ? { peopleCount: listingData.peopleCount } : {}),
      ...(listingData.projectCourse ? { projectCourse: listingData.projectCourse } : {}),
      ...(listingData.components ? { components: listingData.components } : {}),
      ...(listingData.projectStatus ? { projectStatus: listingData.projectStatus } : {}),
      ...(listingData.specifications?.isBundle || listingData.isBundle ? { isBundle: true } : {}),
      ...(Array.isArray(listingData.specifications?.bundleItems || listingData.bundleItems) && (listingData.specifications?.bundleItems || listingData.bundleItems).length > 0
        ? { bundleItems: (listingData.specifications?.bundleItems || listingData.bundleItems).slice(0, 20) }
        : {}),
      ...(listingData.specifications?.canSplitBundle !== undefined || listingData.canSplitBundle !== undefined
        ? { canSplitBundle: Boolean(listingData.specifications?.canSplitBundle ?? listingData.canSplitBundle) }
        : {}),
      coverViewImages: {},
      seller_name: (listingData.sellerName && listingData.sellerName !== 'SRM Student')
        ? listingData.sellerName
        : (activeUser?.user_metadata?.full_name || activeUser?.full_name || 'SRM Student'),
      seller_year: (listingData.sellerYear && listingData.sellerYear !== 'Student' && listingData.sellerYear !== '—') ? listingData.sellerYear : '—',
      seller_department: (listingData.sellerDepartment && listingData.sellerDepartment !== 'Engineering' && listingData.sellerDepartment !== '—') ? listingData.sellerDepartment : '—',
    });

    const listingRow = {
      seller_id: effectiveSellerId,
      slug,
      title: listingData.title,
      category: listingData.category,
      price: Math.max(0, Number(listingData.price) || 0),
      condition: listingData.condition,
      description: listingData.description,
      pickup_location: listingData.pickupLocation,
      negotiable: listingData.negotiable ?? true,
      specifications,
    };
    const createdRow = { ...listingRow };

    // 2. Upload photos to storage and insert into listing_images with rollback guarantee & deduplication
    let finalUrls = [];
    const rawSourceImages = listingData.images && listingData.images.length > 0
      ? listingData.images
      : (listingData.image ? [listingData.image] : []);

    // Deduplicate input source images to avoid uploading the same image multiple times
    const sourceImages = [];
    const seenSrc = new Set();
    for (const img of rawSourceImages) {
      if (img && !seenSrc.has(img)) {
        seenSrc.add(img);
        sourceImages.push(img);
      }
    }

    const uploadCache = new Map();
    const targetCoverImage = listingData.specifications?.coverImage || listingData.coverImage;
    const localCover = listingData.specifications?.coverViewImages?.[0] || targetCoverImage || sourceImages[0];
    // Only speculate when the cover is a required photo. A failed crop may fall back
    // to another image, so keep the existing canonical URL check for separate crops.
    const parallelThumb = Boolean(localCover && seenSrc.has(localCover));
    try {
      const [photos, thumbnailResult] = await Promise.allSettled([
        this.uploadImages(effectiveSellerId, sourceImages, uploadCache),
        parallelThumb ? this.uploadCardThumbnail(effectiveSellerId, localCover, uploadCache) : null,
        ensureProfile(),
      ]);
      if (photos.status === 'rejected') throw photos.reason;
      if (sourceImages.length > 0) {
        const imageUrls = photos.value;
        if (imageUrls.length !== sourceImages.length) throw new Error('A listing photo could not be uploaded. Please retry.');
        if (imageUrls.length > 0) {
          finalUrls = imageUrls;
        }
      }

      if (finalUrls.length === 0 && /^https?:\/\//i.test(listingData.image) && this.isTrustedImageUrl(listingData.image)) {
        finalUrls = [listingData.image];
      } else if (finalUrls.length === 0) {
        finalUrls = ['/images/placeholder.svg'];
      }

      // Deduplicate final URLs to strictly guarantee no duplicate rows in listing_images
      const uniqueFinalUrls = [];
      const seenFinal = new Set();
      finalUrls.forEach((u) => {
        if (u && !seenFinal.has(u)) {
          seenFinal.add(u);
          uniqueFinalUrls.push(u);
        }
      });

      const imageRecords = uniqueFinalUrls.slice(0, 5).map((url, index) => ({
        image_url: url,
        sort_order: index,
      }));

      createdRow.images = imageRecords;

      // 3. Upload and persist coverImage & original uncropped images if provided in specifications (reusing URLs without duplicate uploads)
      let uploadedCoverUrl = null;
      if (targetCoverImage) {
        if (uploadCache.has(targetCoverImage)) {
          uploadedCoverUrl = this.normalizeStorageUrl(uploadCache.get(targetCoverImage));
        } else if (typeof targetCoverImage === 'string' && targetCoverImage.startsWith('data:image/')) {
          // If matches any sourceImage that was already uploaded, reuse its URL
          const matchIdx = sourceImages.findIndex((si) => si === targetCoverImage);
          if (matchIdx !== -1 && finalUrls[matchIdx]) {
            uploadedCoverUrl = this.normalizeStorageUrl(finalUrls[matchIdx]);
            uploadCache.set(targetCoverImage, uploadedCoverUrl);
          } else {
            try {
              const coverUploads = await this.uploadImages(effectiveSellerId, [targetCoverImage], uploadCache);
              if (coverUploads && coverUploads.length > 0) {
                uploadedCoverUrl = this.normalizeStorageUrl(coverUploads[0]);
              }
            } catch (coverErr) {
              console.warn('Cover view image storage upload notice:', coverErr);
            }
          }
        } else if (/^https?:\/\//i.test(targetCoverImage) && this.isTrustedImageUrl(targetCoverImage)) {
          uploadedCoverUrl = this.normalizeStorageUrl(targetCoverImage);
        }
      }

      let originalUrls = undefined;
      if (listingData.specifications?.originalImages && Array.isArray(listingData.specifications.originalImages)) {
        try {
          originalUrls = await this.uploadOriginalImagesList(
            effectiveSellerId,
            listingData.specifications.originalImages,
            uploadCache
          );
        } catch (origErr) {
          console.warn('Original photos storage upload notice:', origErr);
        }
      }

      let uploadedCoverViewImages = undefined;
      if (listingData.specifications?.coverViewImages && typeof listingData.specifications.coverViewImages === 'object') {
        try {
          uploadedCoverViewImages = this.sanitizeSpecifications(await this.uploadCoverViewImagesMap(
            effectiveSellerId,
            listingData.specifications.coverViewImages,
            uploadCache
          ));
        } catch (cvErr) {
          console.warn('Cover view images storage upload notice:', cvErr);
        }
      }

      const effectiveCoverCropUrl = uploadedCoverViewImages?.[0] || uploadedCoverViewImages?.['0'];
      const targetCoverUrl = effectiveCoverCropUrl || uploadedCoverUrl || (finalUrls && finalUrls[0]) || null;
      // Only associate the derivative with the actual uploaded canonical cover.
      if (targetCoverUrl && localCover && this.normalizeStorageUrl(uploadCache.get(localCover) || '') === this.normalizeStorageUrl(targetCoverUrl)) {
        const thumbnail = parallelThumb ? thumbnailResult.value : await this.uploadCardThumbnail(effectiveSellerId, localCover, uploadCache);
        if (thumbnail) uploadedCoverViewImages = { ...uploadedCoverViewImages, cardThumbnail: thumbnail };
      }
      if (targetCoverUrl || (originalUrls && originalUrls.length > 0) || uploadedCoverViewImages) {
        const updatePayload = {
          specifications: this.sanitizeSpecifications({
            ...specifications,
            ...(originalUrls?.length ? { originalImages: originalUrls } : {}),
            ...(targetCoverUrl ? { coverImage: targetCoverUrl } : {}),
            ...(uploadedCoverViewImages ? { coverViewImages: uploadedCoverViewImages } : {}),
          }),
        };
        if (targetCoverUrl) updatePayload.cover_image_url = targetCoverUrl;
        Object.assign(createdRow, updatePayload);
      }
    } catch (step2Err) {
      console.error('Image handling failed during listing creation:', step2Err);
      // Roll back newly uploaded storage objects AND listing row to prevent orphaned leaks
      if (Array.isArray(uploadCache._uploadedStoragePaths) && uploadCache._uploadedStoragePaths.length > 0) {
        try {
          await supabase.storage.from('listing-images').remove(uploadCache._uploadedStoragePaths);
        } catch (storageCleanErr) {
          console.warn('Storage rollback notice:', storageCleanErr);
        }
      }
      throw new Error(normalizeError(step2Err, 'publish').message);
    }

    const { images, ...draft } = createdRow;
    const decision = await moderateListingWithAI(null, { draft, images: images.map(image => image.image_url) });
    if (!decision.allowed || !decision.saved?.id) {
      // Never remove photos when the server may have committed before a timeout.
      if (decision.notPublished && uploadCache._uploadedStoragePaths?.length) {
        try { await supabase.storage.from('listing-images').remove(uploadCache._uploadedStoragePaths); }
        catch { /* Orphan cleanup handles interrupted storage requests. */ }
      }
      const message = decision.reason || 'Check MySpace before trying to publish again.';
      throw Object.assign(new Error(message), { publishMessage: message });
    }
    this.invalidateListingCache(decision.saved.id);
    return this.transformListing({ ...createdRow, ...decision.saved, status: 'available' });
  },

  async updateListing(listingId, updatedFields) {
    if (!isSupabaseConfigured || !listingId) return null;

    let targetUuid = listingId;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId);
    if (!isUuid) {
      const resolved = await this.getListingBySlug(listingId, true);
      if (resolved?.id) {
        targetUuid = resolved.id;
      } else {
        return null;
      }
    }

    // Security check: caller must be authenticated and own the listing
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const activeUser = sessionData?.session?.user;
    if (!activeUser?.id) {
      logger.warn('[SECURITY] Unauthorized updateListing attempt: user not authenticated');
      return null;
    }

    const { data: existingListing, error: readError } = await supabase
      .from('listings')
      .select('id, seller_id, specifications, cover_image_url')
      .eq('id', targetUuid)
      .maybeSingle();

    if (readError) throw new Error(normalizeError(readError, 'listing').message);
    if (!existingListing || String(existingListing.seller_id) !== String(activeUser.id)) {
      logger.warn('[SECURITY] Unauthorized updateListing attempt: user is not the listing owner');
      return null;
    }

    // 1. Process and upload updated images if provided
    const uploadCache = new Map();
    let finalUrls = [];

    if (updatedFields.images && updatedFields.images.length > 0) {
      const sources = [...new Set(updatedFields.images.map(image =>
        typeof image === 'string' && image.startsWith('http') ? this.normalizeStorageUrl(image) : image
      ).filter(img => Boolean(img) && !(typeof img === 'string' && img.startsWith('/images/'))))];
      if (sources.length > 0) {
        finalUrls = await this.uploadImages(activeUser.id, sources, uploadCache);
        if (finalUrls.length !== sources.length) throw new Error('A listing photo could not be uploaded. Please retry.');
      } else {
        finalUrls = updatedFields.images.filter(img => typeof img === 'string' && img.startsWith('/images/'));
      }
    }

    // 2. Also upload and persist coverImage & original uncropped images if provided in specifications (reusing URLs without duplicate uploads)
    const knownSpecKeys = [
      'brand', 'model', 'usageDuration', 'accessories', 'gearCount', 'engine', 'age',
      'material', 'dimensions', 'size', 'departmentSpec', 'author', 'edition', 'subject',
      'notesIncluded', 'brokerage', 'securityDeposit', 'peopleCount', 'projectCourse',
      'components', 'projectStatus', 'fitMode', 'fit_mode',
      'isBundle', 'bundleItems', 'canSplitBundle'
    ];
    const baseSpecs = (existingListing?.specifications && typeof existingListing.specifications === 'object')
      ? { ...existingListing.specifications }
      : {};
    let finalSpecifications = updatedFields.specifications
      ? { ...baseSpecs, ...updatedFields.specifications }
      : (knownSpecKeys.some((k) => updatedFields[k] !== undefined) ? { ...baseSpecs } : undefined);

    if (finalSpecifications) {
      knownSpecKeys.forEach((key) => {
        if (updatedFields[key] !== undefined && finalSpecifications[key] === undefined) {
          finalSpecifications[key] = updatedFields[key];
        }
      });
      try {
        if (activeUser?.id) {
          const targetCover = finalSpecifications.coverImage || updatedFields.coverImage;
          if (targetCover) {
            if (uploadCache.has(targetCover)) {
              finalSpecifications.coverImage = this.normalizeStorageUrl(uploadCache.get(targetCover));
            } else if (typeof targetCover === 'string' && targetCover.startsWith('data:image/')) {
              const coverUploads = await this.uploadImages(activeUser.id, [targetCover], uploadCache);
              if (coverUploads && coverUploads.length > 0) {
                finalSpecifications.coverImage = this.normalizeStorageUrl(coverUploads[0]);
              }
            } else if (typeof targetCover === 'string' && this.isTrustedImageUrl(targetCover)) {
              finalSpecifications.coverImage = this.normalizeStorageUrl(targetCover);
            }
          }
          if (!finalSpecifications.coverImage && finalUrls[0]) {
            finalSpecifications.coverImage = this.normalizeStorageUrl(finalUrls[0]);
          }
          if (finalSpecifications.originalImages && Array.isArray(finalSpecifications.originalImages)) {
            try {
              finalSpecifications.originalImages = await this.uploadOriginalImagesList(
                activeUser.id,
                finalSpecifications.originalImages,
                uploadCache
              );
            } catch (origErr) {
              console.warn('Update original photos storage upload notice:', origErr);
            }
          }
          if (finalSpecifications.coverViewImages && typeof finalSpecifications.coverViewImages === 'object') {
            finalSpecifications.coverViewImages = await this.uploadCoverViewImagesMap(
              activeUser.id,
              finalSpecifications.coverViewImages,
              uploadCache
            );
          }
        }
      } catch (origErr) {
        console.warn('Update photos storage upload notice:', origErr);
      }
    }

    // 3. Update the listings table now that all photos and specs are stored
    const dbPayload = {};
    if (updatedFields.title) dbPayload.title = updatedFields.title;
    if (updatedFields.category) dbPayload.category = updatedFields.category;
    if (updatedFields.price !== undefined) dbPayload.price = Math.max(0, Number(updatedFields.price));
    if (updatedFields.condition) dbPayload.condition = updatedFields.condition;
    if (updatedFields.description !== undefined) {
      dbPayload.description = updatedFields.description;
    }
    if (updatedFields.pickupLocation) dbPayload.pickup_location = updatedFields.pickupLocation;
    if (updatedFields.negotiable !== undefined) dbPayload.negotiable = updatedFields.negotiable;
    if (updatedFields.status) dbPayload.status = updatedFields.status;
    if (updatedFields.status === 'available') {
      dbPayload.sold_at = null;
      dbPayload.auto_delete_at = null;
    }
    if (updatedFields.sold_at !== undefined) dbPayload.sold_at = updatedFields.sold_at;
    if (updatedFields.auto_delete_at !== undefined) dbPayload.auto_delete_at = updatedFields.auto_delete_at;
    if (updatedFields.user_edited || updatedFields.specifications?.user_edited) {
      if (!finalSpecifications) {
        finalSpecifications = existingListing?.specifications || {};
      }
      finalSpecifications.user_edited = true;
      finalSpecifications.user_edited_at = updatedFields.user_edited_at || new Date().toISOString();
    }
    if (finalSpecifications) {
      dbPayload.specifications = this.sanitizeSpecifications(finalSpecifications);
    }
    const specs = dbPayload.specifications;
    const hasExplicitCoverView = Boolean(updatedFields.specifications?.coverViewImages?.[0]);
    const coverCandidates = hasExplicitCoverView
      ? [specs?.coverViewImages?.[0], updatedFields.cover_image_url, finalUrls[0], specs?.coverImage, specs?.cover_image]
      : [updatedFields.cover_image_url, finalUrls[0], specs?.coverViewImages?.[0], specs?.coverImage, specs?.cover_image];
    const coverUrl = coverCandidates.find(url => typeof url === 'string' && !/^(data:|blob:)/i.test(url.trim()) && this.isTrustedImageUrl(url));
    if (coverUrl) {
      dbPayload.cover_image_url = coverUrl;
      if (specs) specs.coverImage = coverUrl;
    }
    const oldThumbnail = existingListing.specifications?.coverViewImages?.cardThumbnail;
    if (specs && coverUrl) {
      const sameCover = this.normalizeStorageUrl(coverUrl) === this.normalizeStorageUrl(existingListing.cover_image_url || '');
      const localCover = updatedFields.specifications?.coverViewImages?.[0] || updatedFields.specifications?.coverImage || updatedFields.coverImage || updatedFields.images?.[0];
      let thumbnail = sameCover ? oldThumbnail : null;
      if (!thumbnail && localCover && this.normalizeStorageUrl(uploadCache.get(localCover) || '') === this.normalizeStorageUrl(coverUrl)) {
        thumbnail = await this.uploadCardThumbnail(activeUser.id, localCover, uploadCache);
      }
      specs.coverViewImages = { ...specs.coverViewImages };
      delete specs.coverViewImages.cardThumbnail;
      if (thumbnail) specs.coverViewImages.cardThumbnail = thumbnail;
    }
    if (!updatedFields.is_status_toggle_only) {
      dbPayload.updated_at = new Date().toISOString();
    }

    try {
      let rpcSuccess = false;
      if (isAtomicRpcSupported !== false) {
        try {
          const { data: rpcData, error: rpcErr } = await supabase.rpc('save_listing_atomically', {
            p_id: targetUuid,
            p_patch: dbPayload,
            p_images: (Array.isArray(updatedFields.images) && finalUrls.length > 0) ? finalUrls : null,
          });

          if (!rpcErr) {
            rpcSuccess = true;
            isAtomicRpcSupported = true;
          } else if (rpcErr.code === 'PGRST202') {
            isAtomicRpcSupported = false;
          } else {
            console.error('Supabase updateListing RPC error:', rpcErr);
            throw rpcErr;
          }
        } catch (rpcCallErr) {
          if (rpcCallErr?.code === 'PGRST202') {
            isAtomicRpcSupported = false;
          } else {
            throw rpcCallErr;
          }
        }
      }

      if (!rpcSuccess) {
        // Graceful fallback: perform verified direct mutations when atomic RPC has not been migrated yet
        if (finalUrls && finalUrls.length > 0) {
          const canonicalFinalUrls = finalUrls.map((u) => this.normalizeStorageUrl(u));
          const targetUrls = Array.from(new Set(canonicalFinalUrls)).slice(0, 5);
          const { data: existingImgRows } = await supabase
            .from('listing_images')
            .select('id, image_url, sort_order')
            .eq('listing_id', targetUuid)
            .order('sort_order', { ascending: true })
            .limit(10);

          const existingRows = Array.isArray(existingImgRows) ? existingImgRows : [];
          const existingUrls = existingRows.map((r) => this.normalizeStorageUrl(r.image_url));
          const isIdentical = existingUrls.length === targetUrls.length &&
            existingUrls.every((u, idx) => u === targetUrls[idx]);

          if (!isIdentical) {
            const existingByUrl = new Map();
            existingRows.forEach((r) => {
              const normUrl = this.normalizeStorageUrl(r?.image_url);
              if (normUrl && !existingByUrl.has(normUrl)) {
                existingByUrl.set(normUrl, r);
              }
            });

            const targetUrlsSet = new Set(targetUrls);
            const rowsToRemove = existingRows.filter((r) => {
              const normUrl = this.normalizeStorageUrl(r?.image_url);
              return normUrl && !targetUrlsSet.has(normUrl);
            });
            const rowsToUpdate = [];
            const recordsToInsert = [];

            targetUrls.forEach((url, newSortOrder) => {
              const existingRow = existingByUrl.get(url);
              if (existingRow) {
                if (existingRow.sort_order !== newSortOrder) {
                  rowsToUpdate.push({ id: existingRow.id, sort_order: newSortOrder });
                }
              } else {
                recordsToInsert.push({
                  listing_id: targetUuid,
                  image_url: url,
                  sort_order: newSortOrder,
                });
              }
            });

            // 1. Remove rows explicitly deleted or replaced FIRST to vacate unique sort_orders
            if (rowsToRemove.length > 0) {
              const idsToRemove = rowsToRemove.map((r) => r.id);
              const { error: delErr } = await supabase
                .from('listing_images')
                .delete()
                .in('id', idsToRemove);
              if (delErr) throw delErr;
            }

            // 2. Two-pass sort_order update on surviving image rows
            for (let i = 0; i < rowsToUpdate.length; i++) {
              const item = rowsToUpdate[i];
              const { error: tempErr } = await supabase
                .from('listing_images')
                .update({ sort_order: 1000 + i })
                .eq('id', item.id);
              if (tempErr) throw tempErr;
            }

            for (const item of rowsToUpdate) {
              const { error: finalErr } = await supabase
                .from('listing_images')
                .update({ sort_order: item.sort_order })
                .eq('id', item.id);
              if (finalErr) throw finalErr;
            }

            // 3. Insert newly added / cropped photos
            if (recordsToInsert.length > 0) {
              const { error: insErr } = await supabase
                .from('listing_images')
                .insert(recordsToInsert);
              if (insErr) throw insErr;
            }
          }
        }

        // Update listings table
        const { error: updateErr } = await supabase
          .from('listings')
          .update(dbPayload)
          .eq('id', targetUuid);

        if (updateErr) {
          console.error('Supabase updateListing error:', updateErr);
          throw updateErr;
        }
      }
    } catch (persistErr) {
      if (Array.isArray(uploadCache._uploadedStoragePaths) && uploadCache._uploadedStoragePaths.length > 0) {
        try {
          await supabase.storage.from('listing-images').remove(uploadCache._uploadedStoragePaths);
        } catch (storageCleanErr) {
          console.warn('Update storage rollback notice:', storageCleanErr);
        }
      }
      throw new Error(normalizeError(persistErr, 'listing').message);
    }

    if (oldThumbnail && specs && coverUrl && oldThumbnail !== specs.coverViewImages?.cardThumbnail) {
      deleteStorageFiles([oldThumbnail], 'listing-images').catch(() => {});
    }
    this.invalidateListingCache(targetUuid);
    if (listingId && listingId !== targetUuid) this.invalidateListingCache(listingId);
    let saved = await this.getListingBySlug(targetUuid, true);
    if (saved?.status === 'pending_review' && !updatedFields.is_status_toggle_only) {
      const review = await moderateListingWithAI(targetUuid);
      if (review.allowed) {
        this.invalidateListingCache(targetUuid);
        saved = { ...saved, status: review.status };
      } else {
        saved = { ...saved, reviewMessage: review.reason };
      }
    }
    return saved;
  },

  async deleteListing(listingId) {
    if (!isSupabaseConfigured || !listingId) return false;

    const cleanId = String(listingId).trim();
    this.invalidateListingCache(cleanId);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);

    // Security check: caller must be authenticated
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const activeUser = sessionData?.session?.user;
    if (!activeUser?.id) {
      logger.warn('[SECURITY] Unauthorized deleteListing attempt: user not authenticated');
      return false;
    }

    // 1. Try atomic security-definer RPC delete_listing_permanently first (1 single roundtrip)
    // This executes all authorization checks, child dissociations, cascading deletions,
    // and returns the storage paths to delete in a single database roundtrip!
    let rpcDone = false;
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('delete_listing_permanently', {
      p_listing_id: cleanId,
    });
    if (!rpcErr && rpcRes?.success) {
      rpcDone = true;
      if (Array.isArray(rpcRes.image_urls) && rpcRes.image_urls.length > 0) {
        deleteStorageFiles(rpcRes.image_urls, 'listing-images').catch(() => { });
      }
      return true;
    }
    if (rpcErr) {
      const rpcMsg = String(rpcErr.message || '').toLowerCase();
      const isMissingRpc = rpcErr.code === 'PGRST202' || rpcErr.code === '42883' || rpcMsg.includes('does not exist');
      if (!isMissingRpc) {
        throw new Error(normalizeError(rpcErr, 'listing').message);
      }
    }

    // 2. Direct Supabase deletion fallback (only if RPC is not deployed on active DB)
    let targetUuid = isUuid ? cleanId : null;
    let listingData = null;
    try {
      let q = supabase.from('listings').select('id, seller_id, cover_image_url, specifications');
      if (isUuid) q = q.eq('id', cleanId);
      else q = q.eq('slug', cleanId);
      const { data } = await q.maybeSingle();
      if (data) {
        targetUuid = data.id;
        listingData = data;
      }
    } catch (e) { }

    if (!listingData?.seller_id) {
      return false;
    }
    if (String(listingData.seller_id) !== String(activeUser.id)) {
      logger.warn('[SECURITY] Unauthorized deleteListing attempt: user is not the listing owner');
      return false;
    }

    if (!targetUuid) targetUuid = cleanId;

    // Collect image URLs from listing_images and specifications to purge from Supabase Storage
    const candidateUrls = [];
    try {
      const { data: imgRows } = await supabase
        .from('listing_images')
        .select('image_url')
        .eq('listing_id', targetUuid)
        .limit(10);
      (imgRows || []).forEach((row) => {
        if (row?.image_url) candidateUrls.push(row.image_url);
      });
    } catch (e) { }

    if (listingData?.cover_image_url) {
      candidateUrls.push(listingData.cover_image_url);
    }

    const specs = listingData?.specifications;
    if (specs && typeof specs === 'object') {
      if (specs.coverImage && typeof specs.coverImage === 'string') candidateUrls.push(specs.coverImage);
      if (specs.cover_image && typeof specs.cover_image === 'string') candidateUrls.push(specs.cover_image);
      if (Array.isArray(specs.originalImages)) {
        specs.originalImages.forEach((u) => { if (typeof u === 'string') candidateUrls.push(u); });
      }
      if (specs.coverViewImages && typeof specs.coverViewImages === 'object') {
        Object.values(specs.coverViewImages).forEach((u) => { if (typeof u === 'string') candidateUrls.push(u); });
      }
    }

    if (candidateUrls.length > 0) {
      try {
        await deleteStorageFiles(candidateUrls, 'listing-images');
      } catch (e) { }
    }

    // Direct deletion fallback:
    if (!rpcDone) {
      try {
        await supabase.from('conversations').update({ listing_id: null }).eq('listing_id', targetUuid);
      } catch (e) { }

      try {
        await supabase.from('notifications').update({ listing_id: null }).eq('listing_id', targetUuid);
      } catch (e) { }

      try {
        await supabase.from('listing_images').delete().eq('listing_id', targetUuid);
      } catch (e) { }

      try {
        await supabase.from('saved_items').delete().eq('listing_id', targetUuid);
      } catch (e) { }

      try {
        await supabase.from('reports').delete().eq('listing_id', targetUuid);
      } catch (e) { }

      let delQuery = supabase.from('listings').delete().eq('seller_id', activeUser.id);
      if (isUuid) {
        delQuery = delQuery.eq('id', targetUuid);
      } else {
        delQuery = delQuery.eq('slug', targetUuid);
      }
      const { error: delError } = await delQuery;

      if (delError) {
        console.error('Supabase direct permanent delete listing error:', delError);
        throw new Error(normalizeError(delError, 'listing').message);
      }
    }

    return true;
  },

  /**
   * Permanently purge all photos from Supabase Storage bucket 'listing-images'
   * and clean up the listing_images table records for a given listing.
   */
  async purgeImagesForListing(listingId) {
    if (!isSupabaseConfigured || !listingId) return { success: false, removedCount: 0 };
    const cleanId = String(listingId).trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const activeUserId = sessionData?.session?.user?.id || null;
      if (!activeUserId) {
        return { success: false, removedCount: 0 };
      }

      // 1. Prioritize atomic security-definer RPC purge_expired_sold_listing_images first (1 single roundtrip)
      if (isUuid) {
        try {
          const { data: rpcRes, error: rpcErr } = await supabase.rpc('purge_expired_sold_listing_images', { p_listing_id: cleanId });
          if (!rpcErr && rpcRes?.success) {
            const toRemove = [];
            if (Array.isArray(rpcRes.image_urls)) toRemove.push(...rpcRes.image_urls);
            if (Array.isArray(rpcRes.storage_paths)) toRemove.push(...rpcRes.storage_paths);
            if (toRemove.length > 0) {
              deleteStorageFiles(toRemove, 'listing-images').catch(() => { });
            }
            return { success: true, removedCount: rpcRes.rows_deleted || 1 };
          }
        } catch (rpcErr) { }
      }

      // 2. Direct fallback (owner-only): resolve UUID strictly by id or exact slug
      let targetUuid = isUuid ? cleanId : null;
      let listingData = null;

      try {
        let listingQuery = supabase.from('listings').select('id, seller_id, cover_image_url, specifications');
        if (isUuid) {
          listingQuery = listingQuery.eq('id', cleanId);
        } else {
          listingQuery = listingQuery.eq('slug', cleanId).limit(1);
        }
        const { data } = await listingQuery.maybeSingle();
        if (data) {
          targetUuid = data.id;
          listingData = data;
        }
      } catch (err) { }

      if (!targetUuid || !listingData?.seller_id || String(listingData.seller_id) !== String(activeUserId)) {
        return { success: false, removedCount: 0 };
      }

      // 2. Fetch all image URLs and storage paths from listing_images table
      const { data: imgRows } = await supabase
        .from('listing_images')
        .select('image_url, storage_path')
        .eq('listing_id', targetUuid)
        .limit(20);

      const candidateUrls = [];
      (imgRows || []).forEach((row) => {
        if (row?.image_url) candidateUrls.push(row.image_url);
        if (row?.storage_path) candidateUrls.push(row.storage_path);
      });

      if (listingData?.cover_image_url) {
        candidateUrls.push(listingData.cover_image_url);
      }

      // 3. Also include coverImage, originalImages, coverViewImages from specifications
      const specs = listingData?.specifications;
      if (specs && typeof specs === 'object') {
        if (specs.coverImage && typeof specs.coverImage === 'string') {
          candidateUrls.push(specs.coverImage);
        }
        if (specs.cover_image && typeof specs.cover_image === 'string') {
          candidateUrls.push(specs.cover_image);
        }
        if (Array.isArray(specs.originalImages)) {
          specs.originalImages.forEach((u) => {
            if (typeof u === 'string') candidateUrls.push(u);
          });
        }
        if (specs.coverViewImages && typeof specs.coverViewImages === 'object') {
          Object.values(specs.coverViewImages).forEach((u) => {
            if (typeof u === 'string') candidateUrls.push(u);
          });
        }
      }

      // 4. Permanently remove all storage files from bucket 'listing-images' via Storage API
      const { removedCount } = await deleteStorageFiles(candidateUrls, 'listing-images');

      // 5. Invoke security definer RPC function to clean database records across tables
      try {
        const { data: rpcRes } = await supabase.rpc('purge_expired_sold_listing_images', { p_listing_id: targetUuid });
        if (rpcRes?.image_urls && Array.isArray(rpcRes.image_urls) && rpcRes.image_urls.length > 0) {
          deleteStorageFiles(rpcRes.image_urls, 'listing-images').catch(() => { });
        }
        if (rpcRes?.storage_paths && Array.isArray(rpcRes.storage_paths) && rpcRes.storage_paths.length > 0) {
          deleteStorageFiles(rpcRes.storage_paths, 'listing-images').catch(() => { });
        }
      } catch (rpcErr) { }

      // 6. Explicitly delete records from listing_images and saved_items tables
      try {
        await supabase.from('listing_images').delete().eq('listing_id', targetUuid);
        await supabase.from('saved_items').delete().eq('listing_id', targetUuid);
      } catch (delErr) { }

      // 7. Clean image references from specifications and preserve sold status for seller
      try {
        const rawSpecs = specs && typeof specs === 'object' ? specs : {};
        const cleanedSpecs = { ...rawSpecs };
        delete cleanedSpecs.coverImage;
        delete cleanedSpecs.cover_image;
        delete cleanedSpecs.originalImages;
        delete cleanedSpecs.coverViewImages;
        delete cleanedSpecs.coverViewConfigs;
        delete cleanedSpecs.savedCropConfigs;
        delete cleanedSpecs.image;
        delete cleanedSpecs.images;
        delete cleanedSpecs.photos;

        await supabase
          .from('listings')
          .update({
            status: 'sold',
            cover_image_url: null,
            auto_delete_at: null,
            specifications: {
              ...cleanedSpecs,
              photos_purged: true,
            },
            updated_at: new Date().toISOString(),
          })
          .eq('id', targetUuid)
          .eq('seller_id', activeUserId);
      } catch (e) { }

      return { success: true, removedCount };
    } catch (storageErr) {
      if (import.meta.env.DEV) {
        console.debug('Notice purging listing images from storage:', storageErr);
      }
      return { success: false, error: storageErr };
    }
  },

  /**
   * Sweeps orphan storage objects from 'listing-images' bucket that are no longer
   * referenced by any active available listing, profile avatar, or chat message.
   */
  async cleanupOrphanStorageFiles() {
    if (!isSupabaseConfigured) return { purged: 0 };
    try {
      const { data: orphanRows, error } = await supabase.rpc('get_orphan_storage_paths');
      if (error || !Array.isArray(orphanRows) || orphanRows.length === 0) {
        return { purged: 0 };
      }
      const paths = orphanRows
        .map((r) => r.storage_path || r.name || r)
        .filter((p) => typeof p === 'string' && p.trim().length > 0 && !p.includes('/chat_'));
      if (paths.length > 0) {
        const { data, error: delErr } = await supabase.storage.from('listing-images').remove(paths);
        if (!delErr && import.meta.env.DEV) {
          console.debug(`[STORAGE] Swept ${paths.length} orphan files from listing-images bucket`);
        }
        return { purged: paths.length };
      }
      return { purged: 0 };
    } catch (e) {
      return { purged: 0 };
    }
  },

  /**
   * Toggle or set sold status for a listing
   */
  async toggleSoldStatus(listingId, currentStatus) {
    if (!isSupabaseConfigured || !listingId) return null;
    const isCurrentlySold = currentStatus === 'sold';

    // Safety check: verify item is not expired before relisting
    if (isCurrentlySold) {
      try {
        const cleanLookup = String(listingId).trim();
        const isUuidLookup = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanLookup);
        let q = supabase
          .from('listings')
          .select('id, status, sold_at, auto_delete_at, photos_purged:specifications->>photos_purged');
        q = isUuidLookup ? q.eq('id', cleanLookup) : q.eq('slug', cleanLookup);
        const { data: currentListing } = await q.maybeSingle();

        if (currentListing) {
          const now = Date.now();
          const isExpired = Boolean(
            currentListing.photos_purged === true ||
            currentListing.photos_purged === 'true' ||
            (currentListing.auto_delete_at && new Date(currentListing.auto_delete_at).getTime() <= now) ||
            (currentListing.sold_at && (now - new Date(currentListing.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
          );
          if (isExpired) {
            const expErr = new Error('This listing was marked sold more than 7 days ago and cannot be re-listed. Photos have been automatically removed.');
            expErr.isExpired = true;
            throw expErr;
          }
        }
      } catch (err) {
        if (err?.isExpired || err.message?.includes('7 days') || err.message?.includes('expired') || err.message?.includes('7-day')) {
          throw err;
        }
      }
    }

    const newStatus = isCurrentlySold ? 'available' : 'sold';
    const now = new Date();
    const autoDelete = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    return this.updateListing(listingId, {
      status: newStatus,
      sold_at: newStatus === 'sold' ? now.toISOString() : null,
      auto_delete_at: newStatus === 'sold' ? autoDelete.toISOString() : null,
      is_status_toggle_only: true,
    });
  },

  /**
   * Automatically check for and purge images of sold listings that have passed 7 days.
   * If currentUserId is passed, filters to the authenticated user's sold listings to comply with storage RLS.
   */
  async cleanupExpiredSoldImages(currentUserId = null) {
    if (!isSupabaseConfigured) return { purged: 0 };

    try {
      const nowIso = new Date().toISOString();
      const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

      let effectiveUserId = currentUserId;
      if (!effectiveUserId) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          effectiveUserId = sessionData?.session?.user?.id || null;
        } catch (e) { }
      }

      if (!effectiveUserId) {
        return { purged: 0 };
      }

      const { data: soldListings, error: fetchErr } = await supabase
        .from('listings')
        .select('id, seller_id, status, sold_at, auto_delete_at')
        .eq('seller_id', effectiveUserId)
        .or('status.eq.sold,status.eq.archived')
        .or(`auto_delete_at.lte.${nowIso},sold_at.lte.${sevenDaysAgoIso}`)
        .limit(20);
      let count = 0;

      if (!fetchErr && Array.isArray(soldListings) && soldListings.length > 0) {
        for (const item of soldListings) {
          const res = await this.purgeImagesForListing(item.id);
          if (res.success) {
            count++;
          }
        }
      }

      // Proactively sweep orphan storage files from listing-images bucket
      // Orphan sweeps handled by maintenance cron

      return { purged: count };
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug('cleanupExpiredSoldImages error:', err);
      }
      return { purged: 0 };
    }
  },

  /**
   * Submit item report
   */
  async submitReport(reporterId, listingId, reason, description) {
    if (!isSupabaseConfigured) throw new Error('Reporting is temporarily unavailable.');

    const { data: sessionData } = await supabase.auth.getSession();
    const activeUserId = sessionData?.session?.user?.id;
    if (!activeUserId) {
      throw new Error('Please sign in to report this listing.');
    }
    const effectiveReporterId = activeUserId;

    const trimmedDesc = description ? String(description).trim() : '';
    if (!trimmedDesc || trimmedDesc.length < 2) {
      throw new Error('Please provide a description with at least 2 characters.');
    }
    const safeDesc = trimmedDesc.length > 1000 ? trimmedDesc.slice(0, 1000) : trimmedDesc;
    const safeReason = (reason && String(reason).trim().length >= 2)
      ? String(reason).trim().slice(0, 100)
      : 'Spam or misleading information';

    const identifier = String(listingId || '').trim();
    if (!identifier) throw new Error('Listing could not be identified. Please refresh the page and try again.');

    const { data: listing, error: lookupError } = await supabase
      .from('listings')
      .select('id,seller_id')
      .eq(isUUID(identifier) ? 'id' : 'slug', identifier)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (!listing?.id) throw new Error('This listing is no longer available to report.');
    if (String(listing.seller_id) === String(effectiveReporterId)) throw new Error('You cannot report your own listing.');
    const effectiveListingId = listing.id;

    const payload = {
      reporter_id: effectiveReporterId,
      listing_id: effectiveListingId,
      reason: safeReason,
      description: safeDesc,
    };

    const { error } = await supabase.from('reports').insert(payload);

    if (error) {
      if (
        error.code === '23505' ||
        error.message?.includes('duplicate key') ||
        error.message?.includes('unique') ||
        error.message?.includes('idx_unique_report')
      ) {
        throw new Error('You have already submitted a report for this listing.');
      }
      if (error.message?.includes('cannot report your own')) {
        throw new Error('You cannot report your own listing.');
      }
      if (error.message?.includes('Too many reports')) {
        throw new Error('Too many reports submitted recently. Please try again later.');
      }
      if (error.message?.includes('must reference a valid listing')) {
        throw new Error('A report must reference a valid listing.');
      }
      if (error.message?.includes('violates row-level security policy')) {
        const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: null }));
        if (sessionData?.session?.user) {
          throw new Error('Your account is currently suspended and cannot submit reports.');
        }
        throw new Error('Please sign in to report this listing.');
      }
      console.error('Supabase submitReport error:', error);
      throw new Error(normalizeError(error, 'general').message || "Couldn't submit report. Please check your connection and try again.");
    }

    // Invalidate listing cache so any moderation changes take effect immediately
    if (listingId) {
      this.invalidateListingCache(listingId);
    }

    return {
      success: true,
      listingId: effectiveListingId,
    };
  },

  /**
   * Helper: Map database row format to frontend camelCase object
   */
  transformListing(row) {
    if (!row) return null;

    let imageList = [];
    if (Array.isArray(row.images)) {
      imageList = [...row.images]
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((img) => (typeof img === 'string' ? img : img.image_url || ''))
        .filter((url) => listingService.isTrustedImageUrl(url) && !url.includes('placeholder'));
    }

    const nowMs = Date.now();
    const isSold = row.status === 'sold' || row.status === 'archived';
    const alreadyPurged = Boolean(
      row.photos_purged === true ||
      row.photos_purged === 'true' ||
      row.specifications?.photos_purged === true ||
      row.specifications?.photos_purged === 'true'
    );
    const isPastGrace = isSold && (
      alreadyPurged ||
      (row.auto_delete_at && new Date(row.auto_delete_at).getTime() <= nowMs) ||
      (row.sold_at && (nowMs - new Date(row.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
    );

    const hasCoverInSpecs = Boolean(row.specifications?.coverImage || row.specifications?.cover_image);
    const hasRealImages = !isPastGrace && (imageList.length > 0 || Boolean(row.cover_image_url) || hasCoverInSpecs);
    const mainImage = hasRealImages
      ? (row.cover_image_url || row.specifications?.coverImage || row.specifications?.cover_image || imageList[0] || '/images/placeholder.svg')
      : '/images/placeholder.svg';
    const rawCoverVal = hasRealImages
      ? (row.cover_image_url || row.specifications?.coverImage || row.specifications?.cover_image || null)
      : null;
    const rawCover = typeof rawCoverVal === 'string' ? rawCoverVal : (rawCoverVal?.image_url || null);
    const coverImage = rawCover && !rawCover.includes('placeholder') ? rawCover : mainImage;
    const optimizedCover = getOptimizedImageUrl(coverImage);
    const optimizedImages = hasRealImages
      ? (imageList.length > 0 ? imageList.map(getOptimizedImageUrl) : [optimizedCover])
      : ['/images/placeholder.svg'];

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      price: Number.isFinite(Number(row.price)) ? Number(row.price) : 0,
      category: row.category,
      condition: row.condition,
      description: row.description,
      short_description: row.short_description || (row.description ? (row.description.length > 100 ? row.description.substring(0, 100) + '...' : row.description) : ''),
      pickupLocation: row.pickup_location,
      negotiable: row.negotiable,
      cardThumbnail: hasRealImages && listingService.isTrustedImageUrl(row.card_thumbnail || row.specifications?.coverViewImages?.cardThumbnail)
        ? getOptimizedImageUrl(row.card_thumbnail || row.specifications?.coverViewImages?.cardThumbnail) : null,
      coverImage: optimizedCover,
      cover_image_url: optimizedCover,
      image: optimizedCover,
      images: optimizedImages,
      seller_id: row.seller_id || row.seller?.id,
      seller: (() => {
        const sId = row.seller?.id || row.seller_id;
        const cached = getLocalCachedProfile(sId);
        const name = (row.seller?.full_name && row.seller.full_name !== 'SRM Student')
          ? row.seller.full_name
          : (cached?.name && cached.name !== 'SRM Student')
            ? cached.name
            : (cached?.full_name && cached.full_name !== 'SRM Student')
              ? cached.full_name
              : (row.specifications?.seller_name && row.specifications.seller_name !== 'SRM Student')
                ? row.specifications.seller_name
                : (row.seller?.full_name || 'SRM Student');

        const year = (row.seller?.year_of_study && row.seller.year_of_study !== 'Student' && row.seller.year_of_study !== '—')
          ? row.seller.year_of_study
          : (cached?.year && cached.year !== 'Student' && cached.year !== '—')
            ? cached.year
            : (cached?.year_of_study && cached.year_of_study !== 'Student' && cached.year_of_study !== '—')
              ? cached.year_of_study
              : (row.specifications?.seller_year && row.specifications.seller_year !== 'Student' && row.specifications.seller_year !== '—')
                ? row.specifications.seller_year
                : '—';

        const department = (row.seller?.department && row.seller.department !== 'Engineering' && row.seller.department !== '—')
          ? row.seller.department
          : (cached?.department && cached.department !== 'Engineering' && cached.department !== '—')
            ? cached.department
            : (row.specifications?.seller_department && row.specifications.seller_department !== 'Engineering' && row.specifications.seller_department !== '—')
              ? row.specifications.seller_department
              : '—';

        const avatar = getOptimizedImageUrl(sanitizeAvatar(row.seller?.avatar_url || cached?.avatar || cached?.avatar_url));

        return { id: sId, name, year, department, avatar };
      })(),
      listedDate: (() => {
        if (!row.created_at) return new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        const d = new Date(row.created_at);
        return isNaN(d.getTime())
          ? new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
          : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
      })(),
      isEdited: (() => {
        const hasExplicitFlag = Boolean(
          row.specifications?.user_edited === true ||
          row.specifications?.user_edited === 'true' ||
          row.specifications?.user_edited_at ||
          row.specifications?.is_edited === true ||
          row.user_edited === true ||
          row.user_edited === 'true' ||
          row.user_edited_at
        );
        if (hasExplicitFlag) return true;
        // Do not misclassify Boost or Sold/Re-list timestamp bumps as owner edits when explicit user_edited flag is absent
        if (row.boosted_until || row.boost_tier || row.specifications?.user_edited === false || row.user_edited === false) {
          return false;
        }
        return false;
      })(),
      lastUpdated: (() => {
        if (row.status === 'sold' || row.status === 'archived' || row.sold_at) {
          return null;
        }
        const userEditedDate = row.specifications?.user_edited_at || row.specifications?.edited_at || row.user_edited_at;
        if (userEditedDate) {
          const d = new Date(userEditedDate);
          if (!isNaN(d.getTime())) {
            return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
          }
        }
        const hasExplicitFlag = Boolean(
          row.specifications?.user_edited === true ||
          row.specifications?.user_edited === 'true' ||
          row.specifications?.is_edited === true ||
          row.user_edited === true ||
          row.user_edited === 'true'
        );
        if (!row.updated_at || !row.created_at) return null;
        const dUpdated = new Date(row.updated_at);
        const dCreated = new Date(row.created_at);
        if (isNaN(dUpdated.getTime()) || isNaN(dCreated.getTime())) return null;
        if (hasExplicitFlag) {
          return dUpdated.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        }
        if (row.boosted_until || row.boost_tier || row.specifications?.user_edited === false || row.user_edited === false) {
          return null;
        }
        return (dUpdated.getTime() - dCreated.getTime() > 60000)
          ? dUpdated.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
          : null;
      })(),
      created_at: row.created_at,
      updated_at: row.updated_at,
      specifications: row.specifications || {},
      ...row.specifications,
      ...(row.brokerage !== undefined && row.brokerage !== null && row.specifications?.brokerage === undefined ? { brokerage: row.brokerage } : {}),
      ...(row.peopleCount !== undefined && row.peopleCount !== null && row.specifications?.peopleCount === undefined ? { peopleCount: row.peopleCount } : {}),
      ...(row.brand !== undefined && row.brand !== null && row.specifications?.brand === undefined ? { brand: row.brand } : {}),
      ...(row.user_edited !== undefined && row.user_edited !== null && row.specifications?.user_edited === undefined ? { user_edited: row.user_edited === true || row.user_edited === 'true' } : {}),
      ...(row.user_edited_at && !row.specifications?.user_edited_at ? { user_edited_at: row.user_edited_at } : {}),
      ...(row.isBundle !== undefined && row.isBundle !== null && row.specifications?.isBundle === undefined ? { isBundle: row.isBundle === true || row.isBundle === 'true' } : {}),
      ...(Array.isArray(row.bundleItems) && row.specifications?.bundleItems === undefined ? { bundleItems: row.bundleItems } : {}),
      ...(row.canSplitBundle !== undefined && row.canSplitBundle !== null && row.specifications?.canSplitBundle === undefined ? { canSplitBundle: row.canSplitBundle === true || row.canSplitBundle === 'true' } : {}),
      status: row.status,
      sold_at: row.sold_at || null,
      auto_delete_at: row.auto_delete_at || null,
      boosted_until: row.boosted_until || null,
      boost_tier: row.boost_tier || null,
      photos_purged: isPastGrace,
    };
  },
};
