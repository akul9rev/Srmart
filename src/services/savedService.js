import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { listingService } from './listingService';
import { isUUID } from './authService';
import { normalizeError } from '../utils/errorHandler';

function setBoundedCache(map, key, value, maxSize = 50) {
  if (map.size >= maxSize && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

const savedIdsCache = new Map();
const inFlightSavedIdsReq = new Map();
const SAVED_IDS_CACHE_TTL_MS = 10000;

const savedListingsCache = new Map();
const inFlightSavedListingsReq = new Map();
const SAVED_LISTINGS_CACHE_TTL_MS = 10000;

export const savedService = {
  /**
   * Clears saved listings cache so subsequent calls fetch fresh database state
   */
  clearCache(userId = null) {
    if (userId) {
      const key = String(userId);
      savedIdsCache.delete(key);
      savedListingsCache.delete(key);
      inFlightSavedIdsReq.delete(key);
      inFlightSavedListingsReq.delete(key);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(`srmart_saved_ids_${key}`);
          sessionStorage.removeItem(`srmart_saved_items_${key}`);
        }
      } catch (e) {}
    } else {
      savedIdsCache.clear();
      savedListingsCache.clear();
      inFlightSavedIdsReq.clear();
      inFlightSavedListingsReq.clear();
      try {
        if (typeof sessionStorage !== 'undefined') {
          const keysToRemove = [];
          for (let i = 0; i < sessionStorage.length; i++) {
            const k = sessionStorage.key(i);
            if (k && (k.startsWith('srmart_saved_ids_') || k.startsWith('srmart_saved_items_'))) {
              keysToRemove.push(k);
            }
          }
          keysToRemove.forEach((k) => sessionStorage.removeItem(k));
        }
      } catch (e) {}
    }
  },

  /**
   * Fetch list of saved listing IDs for current authenticated user
   */
  async getSavedListingIds(userId, bypassCache = false) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];

    const userKey = String(userId);
    if (!bypassCache) {
      const cached = savedIdsCache.get(userKey);
      if (cached && (Date.now() - cached.timestamp < SAVED_IDS_CACHE_TTL_MS)) {
        return cached.data;
      }
      try {
        const sess = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_saved_ids_${userKey}`) : null;
        if (sess) {
          const parsed = JSON.parse(sess);
          if (parsed && Array.isArray(parsed.data) && (Date.now() - parsed.timestamp < SAVED_IDS_CACHE_TTL_MS)) {
            setBoundedCache(savedIdsCache, userKey, parsed);
            return parsed.data;
          }
        }
      } catch (e) {}
      if (inFlightSavedIdsReq.has(userKey)) {
        return inFlightSavedIdsReq.get(userKey);
      }
    } else {
      savedIdsCache.delete(userKey);
      inFlightSavedIdsReq.delete(userKey);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(`srmart_saved_ids_${userKey}`);
        }
      } catch (e) {}
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('saved_items')
          .select(`
            listing_id,
            listing:listings!listing_id (
              status,
              sold_at,
              auto_delete_at,
              created_at,
              photos_purged:specifications->>photos_purged
            )
          `)
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(200);

        if (error) {
          console.warn('Supabase getSavedListingIds notice:', error.message);
          throw error;
        }

      const nowMs = Date.now();
      const validIds = [];
      const expiredIds = [];

      (data || []).forEach((item) => {
        if (!item.listing) {
          expiredIds.push(item.listing_id);
          return;
        }
        const l = item.listing;
        const isSold = l.status === 'sold' || l.status === 'archived';
        const isPastGrace = isSold && Boolean(
          l.photos_purged === true ||
          l.photos_purged === 'true' ||
          (l.auto_delete_at && new Date(l.auto_delete_at).getTime() <= nowMs) ||
          (l.sold_at && (nowMs - new Date(l.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
        );

        if (isPastGrace || l.status === 'deleted' || l.status === 'hidden') {
          expiredIds.push(item.listing_id);
        } else {
          validIds.push(item.listing_id);
        }
      });

      if (expiredIds.length > 0 && userId) {
        supabase.from('saved_items').delete().eq('user_id', userId).in('listing_id', expiredIds).then(() => {}, () => {});
      }

        const cacheEntry = { timestamp: Date.now(), data: validIds };
        setBoundedCache(savedIdsCache, userKey, cacheEntry, 50);
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_saved_ids_${userKey}`, JSON.stringify(cacheEntry));
          }
        } catch (e) {}
        return validIds;
      } catch (err) {
        console.warn('getSavedListingIds warning:', err);
        throw new Error(normalizeError(err, 'listing').message);
      } finally {
        inFlightSavedIdsReq.delete(userKey);
      }
    })();

    inFlightSavedIdsReq.set(userKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Fetch full saved listings for user
   */
  async getSavedListings(userId, bypassCache = false) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];

    const userKey = String(userId);
    if (!bypassCache) {
      const cached = savedListingsCache.get(userKey);
      if (cached && (Date.now() - cached.timestamp < SAVED_LISTINGS_CACHE_TTL_MS)) {
        return cached.data;
      }
      try {
        const sess = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_saved_items_${userKey}`) : null;
        if (sess) {
          const parsed = JSON.parse(sess);
          if (parsed && Array.isArray(parsed.data) && (Date.now() - parsed.timestamp < SAVED_LISTINGS_CACHE_TTL_MS)) {
            setBoundedCache(savedListingsCache, userKey, parsed);
            return parsed.data;
          }
        }
      } catch (e) {}
      if (inFlightSavedListingsReq.has(userKey)) {
        return inFlightSavedListingsReq.get(userKey);
      }
    } else {
      savedListingsCache.delete(userKey);
      inFlightSavedListingsReq.delete(userKey);
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(`srmart_saved_items_${userKey}`);
        }
      } catch (e) {}
    }

    const fetchPromise = (async () => {
      try {
        const savedSelectFields = (includeBoostCols = true) => `
            listing_id,
            listing:listings!listing_id (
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
              ${includeBoostCols ? 'boosted_until, boost_tier,' : ''}
              photos_purged:specifications->>photos_purged,
              user_edited:specifications->>user_edited,
              user_edited_at:specifications->>user_edited_at,
              brokerage:specifications->>brokerage,
              peopleCount:specifications->>peopleCount,
              brand:specifications->>brand,
              seller:profiles!seller_id!left (
                id,
                full_name,
                year_of_study,
                department,
                avatar_url
              )
            )
          `;
        let { data, error } = await supabase
          .from('saved_items')
          .select(savedSelectFields(true))
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(100);
        if (error && (String(error.code || '') === '42703' || /boosted_until|boost_tier/i.test(String(error.message || '')))) {
          ({ data, error } = await supabase
            .from('saved_items')
            .select(savedSelectFields(false))
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .limit(100));
        }

        if (error) throw error;
        const nowMs = Date.now();
        const validSaved = [];
        const expiredListingIds = [];

        (data || []).forEach((item) => {
          if (!item.listing) {
            expiredListingIds.push(item.listing_id);
            return;
          }
          const p = listingService.transformListing(item.listing);
          const isSold = p.status === 'sold' || p.status === 'archived';
          const isPastGrace = isSold && Boolean(
            p.photos_purged ||
            p.specifications?.photos_purged ||
            (p.auto_delete_at && new Date(p.auto_delete_at).getTime() <= nowMs) ||
            (p.sold_at && (nowMs - new Date(p.sold_at).getTime()) > 7 * 24 * 60 * 60 * 1000)
          );
          if (isPastGrace || p.status === 'deleted' || p.status === 'hidden') {
            expiredListingIds.push(item.listing_id);
          } else {
            validSaved.push(p);
          }
        });

        // Automatically un-save expired/deleted listings from database in the background
        if (expiredListingIds.length > 0 && userId) {
          supabase
            .from('saved_items')
            .delete()
            .eq('user_id', userId)
            .in('listing_id', expiredListingIds)
            .then(() => {})
            .catch(() => {});
        }

        const cacheEntry = { timestamp: Date.now(), data: validSaved };
        setBoundedCache(savedListingsCache, userKey, cacheEntry, 50);
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_saved_items_${userKey}`, JSON.stringify(cacheEntry));
          }
        } catch (e) {}
        return validSaved;
      } catch (err) {
        console.warn('getSavedListings warning:', err);
        throw new Error(normalizeError(err, 'listing').message);
      } finally {
        inFlightSavedListingsReq.delete(userKey);
      }
    })();

    inFlightSavedListingsReq.set(userKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Toggle save / unsave item
   */
  async toggleSaveListing(userId, listingId, isCurrentlySaved) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return !isCurrentlySaved;

    // Verify authenticated session matches caller to prevent cross-account cache poisoning
    let effectiveUserId = userId;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user?.id) {
        effectiveUserId = sessionData.session.user.id;
      }
    } catch (e) {}

    if (!effectiveUserId || !isUUID(String(effectiveUserId))) return !isCurrentlySaved;

    const userKey = String(effectiveUserId);
    this.clearCache(effectiveUserId);

    // Validate if listingId is a valid UUID format for PostgreSQL foreign key
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(listingId);
    if (!isUuid) {
      // Mock listing (non-UUID), maintain local state without throwing DB exception
      return !isCurrentlySaved;
    }

    if (isCurrentlySaved) {
      const { error } = await supabase
        .from('saved_items')
        .delete()
        .eq('user_id', effectiveUserId)
        .eq('listing_id', listingId);

      this.clearCache(effectiveUserId);
      if (error) {
        console.warn('Supabase unsave notice:', error.message);
        throw new Error(normalizeError(error, 'listing').message);
      }
      return false;
    } else {
      const { error } = await supabase
        .from('saved_items')
        .upsert(
          { user_id: effectiveUserId, listing_id: listingId },
          { onConflict: 'user_id, listing_id' }
        );

      this.clearCache(effectiveUserId);
      if (error) {
        console.warn('Supabase save notice:', error.message);
        // If error is foreign key constraint (listing not in DB), keep local save active
        const msg = String(error?.message || '');
        if (error.code === '23503' || msg.includes('foreign key constraint') || msg.includes('invalid input syntax')) {
          return true;
        }
        throw new Error(normalizeError(error, 'listing').message);
      }
      return true;
    }
  },
};
