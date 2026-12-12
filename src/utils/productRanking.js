import { BOOST_PLAN_PRIORITY, getActiveBoostInfo } from '../services/paymentService';

function hashString32(input) {
  const str = String(input || '');
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * SRMART Campus Marketplace — Production Algorithmic Ranking Strategy
 * 
 * Bounded 55-point scoring model (₹0 cost, client-side, zero runaway effect):
 * 1. Availability  -> Mandatory tier (Available items bucket 1, Sold bucket 2)
 * 2. Freshness     -> 0 to 15 pts (linear decay over 7 days / 168 hours)
 * 3. Saves         -> 0 to 15 pts (scalable log2 curve, 31+ saves = 15 pts max)
 * 4. Inquiries     -> 0 to 15 pts (scalable log2 curve, 15+ chats = 15 pts max)
 * 5. Photo Quality -> 0 to 5 pts (2+ real photos = 5, 1 photo = 3, placeholder = 0)
 * 6. Category Affinity -> 0 to 5 pts (personalized relevance from user's saves & inquiries)
 * ─────────────────────────────────────────────────────────────
 * Maximum Score    -> 55 pts
 */

export const SORT_OPTIONS = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'recent', label: 'Newly Listed' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
];

/**
 * Calculates the algorithmic recommendation score (0–55) for an individual product.
 */
export function calculateRecommendedScore(
  product,
  { conversations = [], savedProductIds = [], userCategoryWeights = null, now = null } = {}
) {
  if (!product || typeof product !== 'object') return 0;

  // 1. Freshness (0–15 pts decaying linearly over 7 days / 168 hours)
  const currentTime = Number.isFinite(now) ? now : Date.now();
  const dateVal = product.created_at || product.createdAt || product.listedDate;
  const parsedTime = dateVal ? new Date(dateVal).getTime() : NaN;
  const createdAt = !isNaN(parsedTime) && parsedTime > 0 ? parsedTime : currentTime;
  const ageHours = Math.max(0, (currentTime - createdAt) / (1000 * 60 * 60));
  const freshnessScore = Math.min(15, Math.max(0, 15 - (ageHours / 168) * 15));

  // 2. Saves (0–15 pts: Scalable logarithmic diminishing returns)
  // 1 save = 3.0 pts, 3 saves = 6.0 pts, 7 saves = 9.0 pts, 15 saves = 12.0 pts, 31+ saves = 15.0 pts
  // Prevents gaming by small friend groups while scaling gracefully to hundreds of campus saves.
  const isSavedByUser = Array.isArray(savedProductIds) && savedProductIds.some(
    (id) => String(id) === String(product.id) || String(id) === String(product.slug)
  );
  const baseSaves = Number(product.specifications?.saves_count || product.saves || product.save_count || 0);
  const totalSaves = Math.max(0, (Number.isFinite(baseSaves) ? baseSaves : 0) + (isSavedByUser ? 1 : 0));
  const savesScore = Math.min(15, Math.log2(1 + totalSaves) * 3);

  // 3. Inquiries / Active chats (0–15 pts: Scalable logarithmic diminishing returns)
  // 1 chat = 3.75 pts, 3 chats = 7.5 pts, 7 chats = 11.25 pts, 15+ chats = 15.0 pts
  // Matches both camelCase and snake_case DB fields to prevent inquiry dropouts.
  const matchingChats = Array.isArray(conversations) ? conversations.filter((c) => {
    if (!c || typeof c !== 'object') return false;
    const convProdId = c.productId || c.product_id;
    if (convProdId && (String(convProdId) === String(product.id) || String(convProdId) === String(product.slug))) {
      return true;
    }
    const sellerId = product.seller?.id || product.seller_id;
    const convSellerId = c.sellerId || c.seller_id;
    const convProdTitle = c.productTitle || c.product_title;
    if (
      sellerId &&
      convSellerId &&
      String(convSellerId) === String(sellerId) &&
      convProdTitle &&
      product.title &&
      String(convProdTitle).trim().toLowerCase() === String(product.title).trim().toLowerCase()
    ) {
      return true;
    }
    return false;
  }).length : 0;

  const baseInquiries = Number(product.specifications?.inquiries || product.inquiries || 0);
  const totalInquiries = Math.max(0, matchingChats + (Number.isFinite(baseInquiries) ? baseInquiries : 0));
  const inquiriesScore = Math.min(15, Math.log2(1 + totalInquiries) * 3.75);

  // 4. Photo Quality (0–5 pts: 2+ valid photos = 5, 1 photo = 3, placeholder = 0)
  const candidateImages = [
    ...(Array.isArray(product.images) ? product.images : []),
    product.coverImage,
    product.cover_image_url,
    product.image,
  ];
  const seenPhotos = new Set();
  const validPhotos = candidateImages.filter((img) => {
    const url = typeof img === 'string' ? img : img?.image_url;
    if (!url || url === '/images/placeholder.svg' || String(url).includes('placeholder')) return false;
    if (seenPhotos.has(url)) return false;
    seenPhotos.add(url);
    return true;
  });
  let photoScore = 0;
  if (validPhotos.length >= 2) {
    photoScore = 5;
  } else if (validPhotos.length === 1) {
    photoScore = 3;
  }

  // 5. Category Affinity Boost (0–5 pts: Personalized relevance from user's saves & inquiries)
  let affinityScore = 0;
  if (userCategoryWeights && product.category) {
    const catKey = String(product.category).toLowerCase().trim();
    const interactions = typeof userCategoryWeights.get === 'function'
      ? userCategoryWeights.get(catKey)
      : userCategoryWeights[catKey];
    if (interactions && Number(interactions) > 0) {
      // 1 interaction = 2.5 pts, 2 interactions = 4.0 pts, 3+ interactions = 5.0 pts max
      affinityScore = Math.min(5, Math.log2(1 + Number(interactions)) * 2.5);
    }
  }

  // 6. New Listing Launch Boost (0-20 pts: New items posted in last 24h get immediate visibility on campus)
  const newLaunchBoost = ageHours < 24 ? 20 : (ageHours < 48 ? 10 : 0);

  // Bounded total score
  const validFreshness = Number.isFinite(freshnessScore) ? freshnessScore : 0;
  const validSaves = Number.isFinite(savesScore) ? savesScore : 0;
  const validInquiries = Number.isFinite(inquiriesScore) ? inquiriesScore : 0;
  const validPhoto = Number.isFinite(photoScore) ? photoScore : 0;
  const validAffinity = Number.isFinite(affinityScore) ? affinityScore : 0;
  return validFreshness + validSaves + validInquiries + validPhoto + validAffinity + newLaunchBoost;
}

/**
 * Safely check if a listing is owned by a given user ID
 */
export function isItemOwnedBy(item, myId) {
  if (!item || !myId) return false;
  const myIdStr = String(myId).trim().toLowerCase();
  const sellerUid =
    item.seller_id ||
    item.sellerId ||
    (typeof item.seller === 'string'
      ? item.seller
      : (item.seller?.id || item.seller?.user_id || item.seller?.uid)) ||
    item.userId ||
    item.user_id ||
    item.user?.id ||
    item.profile?.id;
  return Boolean(sellerUid && String(sellerUid).trim().toLowerCase() === myIdStr);
}

/**
 * Production-grade sorting engine with Schwartzian Transform (Map-Sort-Unmap).
 * Precomputes metadata in a single O(N) pass for high performance and zero jitter.
 */
export function sortProducts(
  products,
  sortBy = 'recommended',
  { conversations = [], savedProductIds = [], allProducts = [], currentUserId = null, isSearchActive = false } = {}
) {
  if (!Array.isArray(products) || products.length === 0) return [];

  // Filter out any null/undefined items safely
  const cleanProducts = products.filter((p) => p && typeof p === 'object');
  if (cleanProducts.length === 0) return [];

  const rawUserId = typeof currentUserId === 'object' && currentUserId !== null ? currentUserId.id : currentUserId;
  const myIdStr = rawUserId ? String(rawUserId).trim().toLowerCase() : null;

  const compareAvailabilityFirst = (a, b) => {
    const availA = a.status === 'available';
    const availB = b.status === 'available';
    if (availA !== availB) return availA ? -1 : 1;
    return 0;
  };

  // 1. Explicit sorts (Price, Recent)
  if (sortBy === 'price-asc') {
    return cleanProducts.slice().sort((a, b) => {
      const availOrder = compareAvailabilityFirst(a, b);
      if (availOrder !== 0) return availOrder;

      const priceA = Number(a.price);
      const priceB = Number(b.price);
      const safePriceA = Number.isFinite(priceA) && priceA >= 0 ? priceA : Infinity;
      const safePriceB = Number.isFinite(priceB) && priceB >= 0 ? priceB : Infinity;
      if (safePriceA !== safePriceB) return safePriceA - safePriceB;

      // Tie-breaker: Newer items first
      const dateA = a.created_at || a.createdAt || a.listedDate;
      const dateB = b.created_at || b.createdAt || b.listedDate;
      const timeA = dateA ? new Date(dateA).getTime() : 0;
      const timeB = dateB ? new Date(dateB).getTime() : 0;
      const safeTimeA = !isNaN(timeA) ? timeA : 0;
      const safeTimeB = !isNaN(timeB) ? timeB : 0;
      if (safeTimeB !== safeTimeA) return safeTimeB - safeTimeA;

      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  if (sortBy === 'price-desc') {
    return cleanProducts.slice().sort((a, b) => {
      const availOrder = compareAvailabilityFirst(a, b);
      if (availOrder !== 0) return availOrder;

      const priceA = Number(a.price);
      const priceB = Number(b.price);
      const safePriceA = Number.isFinite(priceA) && priceA >= 0 ? priceA : -Infinity;
      const safePriceB = Number.isFinite(priceB) && priceB >= 0 ? priceB : -Infinity;
      if (safePriceA !== safePriceB) return safePriceB - safePriceA;

      // Tie-breaker: Newer items first
      const dateA = a.created_at || a.createdAt || a.listedDate;
      const dateB = b.created_at || b.createdAt || b.listedDate;
      const timeA = dateA ? new Date(dateA).getTime() : 0;
      const timeB = dateB ? new Date(dateB).getTime() : 0;
      const safeTimeA = !isNaN(timeA) ? timeA : 0;
      const safeTimeB = !isNaN(timeB) ? timeB : 0;
      if (safeTimeB !== safeTimeA) return safeTimeB - safeTimeA;

      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  if (sortBy === 'recent') {
    return cleanProducts.slice().sort((a, b) => {
      const availOrder = compareAvailabilityFirst(a, b);
      if (availOrder !== 0) return availOrder;

      const dateA = a.created_at || a.createdAt || a.listedDate;
      const dateB = b.created_at || b.createdAt || b.listedDate;
      const timeA = dateA ? new Date(dateA).getTime() : 0;
      const timeB = dateB ? new Date(dateB).getTime() : 0;
      const safeTimeA = !isNaN(timeA) ? timeA : 0;
      const safeTimeB = !isNaN(timeB) ? timeB : 0;
      if (safeTimeB !== safeTimeA) return safeTimeB - safeTimeA;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  // 2. Default: Recommended (Schwartzian Transform for high performance & stability)
  const sortTimestamp = Date.now();
  const catalog = Array.isArray(allProducts) && allProducts.length > 0 ? allProducts : cleanProducts;

  // Build category affinity weights once with O(1) indexed Map lookup
  const userCategoryWeights = new Map();
  const catalogMap = new Map();
  for (const p of catalog) {
    if (!p) continue;
    if (p.id) catalogMap.set(String(p.id), p);
    if (p.slug) catalogMap.set(String(p.slug), p);
  }

  if (Array.isArray(savedProductIds) && savedProductIds.length > 0) {
    for (const sid of savedProductIds) {
      const match = catalogMap.get(String(sid));
      if (match && match.category && match.category !== 'All') {
        const k = String(match.category).toLowerCase().trim();
        userCategoryWeights.set(k, (userCategoryWeights.get(k) || 0) + 1);
      }
    }
  }

  if (Array.isArray(conversations) && conversations.length > 0) {
    for (const c of conversations) {
      if (!c) continue;
      let cat = c.category;
      if (!cat && (c.productId || c.product_id)) {
        const pid = c.productId || c.product_id;
        const match = catalogMap.get(String(pid));
        if (match) cat = match.category;
      }
      if (cat && cat !== 'All') {
        const k = String(cat).toLowerCase().trim();
        userCategoryWeights.set(k, (userCategoryWeights.get(k) || 0) + 1);
      }
    }
  }

  // Map phase: compute metadata once per item
  const boostBucket = Math.floor(sortTimestamp / 900_000); // 15-min deterministic fair rotation window
  const mapped = cleanProducts.map((product) => {
    const rawScore = calculateRecommendedScore(product, {
      conversations,
      savedProductIds,
      userCategoryWeights,
      now: sortTimestamp,
    });
    const dateVal = product.created_at || product.createdAt || product.listedDate;
    const parsedTime = dateVal ? new Date(dateVal).getTime() : 0;

    const isOwnListing = isItemOwnedBy(product, myIdStr);

    const boostInfo = getActiveBoostInfo(product, sortTimestamp);
    const boostTierPriority = boostInfo.isActive ? (BOOST_PLAN_PRIORITY[boostInfo.tier] || 0) : 0;
    const boostScoreBonus = boostTierPriority === 2 ? 15 : (boostTierPriority === 1 ? 10 : 0);
    const idStr = String(product.id || '');
    const rotationRank = boostTierPriority > 0 ? hashString32(`${boostBucket}:${idStr}`) : 0;

    return {
      product,
      isAvailable: product.status === 'available',
      boostTierPriority: isSearchActive ? 0 : boostTierPriority,
      rotationRank,
      isOwnListing,
      // Round score to 2 decimal places to avoid microsecond floating-point flutter
      score: Math.round((Number.isFinite(rawScore) ? rawScore + (isSearchActive ? boostScoreBonus : 0) : 0) * 100) / 100,
      timestamp: !isNaN(parsedTime) ? parsedTime : 0,
      idStr,
    };
  });

  // Sort phase: compare lightweight precomputed numbers
  mapped.sort((a, b) => {
    // 0. Mandatory availability tier: Available items always outrank Sold items
    if (a.isAvailable !== b.isAvailable) {
      return a.isAvailable ? -1 : 1;
    }

    // 0b. Paid Boost tier (Spotlight / Spotlight Extended > Standard, Urgent stays organic with badge)
    if (b.boostTierPriority !== a.boostTierPriority) {
      return b.boostTierPriority - a.boostTierPriority;
    }

    // 0c. Fair 15-min deterministic rotation among sellers sharing the same paid boost tier
    if (a.boostTierPriority > 0 && a.rotationRank !== b.rotationRank) {
      return a.rotationRank - b.rotationRank;
    }

    // 1. Score comparison (55-point recommendation model including freshness, launch boost, saves, and inquiries)
    if (b.score !== a.score) {
      return b.score - a.score;
    }

    // 2. Tie-breaker: Newer items first
    if (b.timestamp !== a.timestamp) {
      return b.timestamp - a.timestamp;
    }

    // 3. Deterministic Tie-breaker: Consistent string order by ID
    return a.idStr.localeCompare(b.idStr);
  });

  // Interleave excess paid boosts when browsing so top 4 appear first while free organic items remain visible on Screen 1
  if (!isSearchActive) {
    const promotedAvail = mapped.filter((m) => m.isAvailable && m.boostTierPriority > 0);
    if (promotedAvail.length > 4) {
      const organicAvail = mapped.filter((m) => m.isAvailable && m.boostTierPriority === 0);
      const soldItems = mapped.filter((m) => !m.isAvailable);
      const topPromoted = promotedAvail.slice(0, 4);
      const extraPromoted = promotedAvail.slice(4);
      const interleaved = [...topPromoted];
      let oIdx = 0;
      let pIdx = 0;
      while (oIdx < organicAvail.length || pIdx < extraPromoted.length) {
        for (let k = 0; k < 3 && oIdx < organicAvail.length; k++) {
          interleaved.push(organicAvail[oIdx++]);
        }
        if (pIdx < extraPromoted.length) {
          interleaved.push(extraPromoted[pIdx++]);
        }
      }
      return [...interleaved, ...soldItems].map((m) => m.product);
    }
  }

  // Unmap phase: return original product objects
  return mapped.map((m) => m.product);
}
