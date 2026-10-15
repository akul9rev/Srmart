/**
 * SRMART Campus Marketplace — Algorithmic Ranking Strategy
 * 
 * Bounded 50-point scoring model (₹0 cost, client-side, zero runaway effect):
 * 1. Availability  -> Mandatory tier (Available items bucket 1, Sold bucket 2)
 * 2. Freshness     -> 0 to 15 pts (linear decay over 7 days / 168 hours)
 * 3. Saves         -> 0 to 15 pts (scalable log2 curve, 31+ saves = 15 pts max)
 * 4. Inquiries     -> 0 to 15 pts (scalable log2 curve, 15+ chats = 15 pts max)
 * 5. Photo Quality -> 0 to 5 pts (2+ real photos = 5, 1 photo = 3, placeholder = 0)
 * ─────────────────────────────────────────────────────────────
 * Maximum Score    -> 50 pts
 */

export const SORT_OPTIONS = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'recent', label: 'Newly Listed' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
];

export function calculateRecommendedScore(product, { conversations = [], savedProductIds = [], now = null } = {}) {
  if (!product) return 0;

  // 1. Freshness (0–15 pts decaying over 7 days = 168 hours)
  const currentTime = now || Date.now();
  const dateVal = product.created_at || product.createdAt || product.listedDate;
  const parsedTime = dateVal ? new Date(dateVal).getTime() : NaN;
  const createdAt = !isNaN(parsedTime) && parsedTime > 0 ? parsedTime : currentTime;
  const ageHours = Math.max(0, (currentTime - createdAt) / (1000 * 60 * 60));
  const freshnessScore = Math.max(0, 15 - (ageHours / 168) * 15);

  // 2. Saves (0–15 pts: Scalable logarithmic diminishing returns)
  // 1 save = 3.0 pts, 3 saves = 6.0 pts, 7 saves = 9.0 pts, 15 saves = 12.0 pts, 31+ saves = 15.0 pts
  // Prevents gaming by small friend groups while scaling gracefully to hundreds of campus saves.
  const isSavedByUser = (savedProductIds || []).some(
    (id) => String(id) === String(product.id) || String(id) === String(product.slug)
  );
  const baseSaves = Number(product.specifications?.saves_count || product.saves || product.save_count || 0);
  const totalSaves = Math.max(0, (Number.isFinite(baseSaves) ? baseSaves : 0) + (isSavedByUser ? 1 : 0));
  const savesScore = Math.min(15, Math.log2(1 + totalSaves) * 3);

  // 3. Inquiries / Active chats (0–15 pts: Scalable logarithmic diminishing returns)
  // 1 chat = 3.75 pts, 3 chats = 7.5 pts, 7 chats = 11.25 pts, 15+ chats = 15.0 pts
  // High-intent buyer signal that cannot be artificially inflated with 2-3 quick messages.
  const matchingChats = (conversations || []).filter((c) => {
    if (!c) return false;
    if (c.productId && (String(c.productId) === String(product.id) || String(c.productId) === String(product.slug))) {
      return true;
    }
    const sellerId = product.seller?.id || product.seller_id;
    if (sellerId && c.sellerId && String(c.sellerId) === String(sellerId) && c.productTitle && product.title && c.productTitle.trim().toLowerCase() === product.title.trim().toLowerCase()) {
      return true;
    }
    return false;
  }).length;
  const baseInquiries = Number(product.specifications?.inquiries || product.inquiries || 0);
  const totalInquiries = Math.max(0, matchingChats + (Number.isFinite(baseInquiries) ? baseInquiries : 0));
  const inquiriesScore = Math.min(15, Math.log2(1 + totalInquiries) * 3.75);

  // 4. Photo Quality (0–5 pts: 2+ valid photos = 5, 1 photo = 3, placeholder = 0)
  const rawImages = Array.isArray(product.images)
    ? product.images
    : product.image
    ? [product.image]
    : [];
  const validPhotos = rawImages.filter((img) => {
    const url = typeof img === 'string' ? img : img?.image_url;
    return url && url !== '/images/placeholder.svg' && !url.includes('placeholder');
  });
  let photoScore = 0;
  if (validPhotos.length >= 2) {
    photoScore = 5;
  } else if (validPhotos.length === 1) {
    photoScore = 3;
  }

  // 5. Category Affinity Boost (0–5 pts: Personalized relevance based on user's saves & inquiries)
  // If the student has saved or messaged about items in this category, surface new/popular items from that category higher
  let affinityScore = 0;
  if (userCategoryWeights && product.category) {
    const catKey = product.category.toLowerCase().trim();
    const interactions = userCategoryWeights.get ? userCategoryWeights.get(catKey) : userCategoryWeights[catKey];
    if (interactions && interactions > 0) {
      // 1 interaction = 2.5 pts, 2 interactions = 4.0 pts, 3+ interactions = 5.0 pts max
      affinityScore = Math.min(5, Math.log2(1 + interactions) * 2.5);
    }
  }

  // Bounded total out of 55
  const validFreshness = Number.isFinite(freshnessScore) ? freshnessScore : 0;
  const validSaves = Number.isFinite(savesScore) ? savesScore : 0;
  const validInquiries = Number.isFinite(inquiriesScore) ? inquiriesScore : 0;
  const validPhoto = Number.isFinite(photoScore) ? photoScore : 0;
  const validAffinity = Number.isFinite(affinityScore) ? affinityScore : 0;
  return validFreshness + validSaves + validInquiries + validPhoto + validAffinity;
}

export function sortProducts(products, sortBy = 'recommended', { conversations = [], savedProductIds = [], allProducts = [] } = {}) {
  if (!Array.isArray(products)) return [];
  const sortTimestamp = Date.now();

  // Pre-calculate userCategoryWeights once for high performance across all items
  const userCategoryWeights = new Map();
  const catalog = (Array.isArray(allProducts) && allProducts.length > 0) ? allProducts : products;

  if (Array.isArray(savedProductIds) && savedProductIds.length > 0) {
    for (const sid of savedProductIds) {
      const match = catalog.find((p) => p && (String(p.id) === String(sid) || String(p.slug) === String(sid)));
      if (match && match.category && match.category !== 'All') {
        const k = match.category.toLowerCase().trim();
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
        const match = catalog.find((p) => p && (String(p.id) === String(pid) || String(p.slug) === String(pid)));
        if (match) cat = match.category;
      }
      if (cat && cat !== 'All') {
        const k = cat.toLowerCase().trim();
        userCategoryWeights.set(k, (userCategoryWeights.get(k) || 0) + 1);
      }
    }
  }

  return [...products].sort((a, b) => {
    // 1. Mandatory Availability Tier: Available items always appear before Sold items
    const aAvailable = a.status !== 'sold';
    const bAvailable = b.status !== 'sold';
    if (aAvailable && !bAvailable) return -1;
    if (!aAvailable && bAvailable) return 1;

    // 2. Explicit sort options
    if (sortBy === 'price-asc') {
      const diff = Number(a.price || 0) - Number(b.price || 0);
      if (diff !== 0) return diff;
      return String(a.id || '').localeCompare(String(b.id || ''));
    }
    if (sortBy === 'price-desc') {
      const diff = Number(b.price || 0) - Number(a.price || 0);
      if (diff !== 0) return diff;
      return String(a.id || '').localeCompare(String(b.id || ''));
    }
    if (sortBy === 'recent') {
      const dateA = a.created_at || a.createdAt || a.listedDate;
      const dateB = b.created_at || b.createdAt || b.listedDate;
      const timeA = dateA ? new Date(dateA).getTime() : 0;
      const timeB = dateB ? new Date(dateB).getTime() : 0;
      const safeTimeA = !isNaN(timeA) ? timeA : 0;
      const safeTimeB = !isNaN(timeB) ? timeB : 0;
      if (safeTimeB !== safeTimeA) return safeTimeB - safeTimeA;
      return String(a.id || '').localeCompare(String(b.id || ''));
    }

    // 3. Default: ⭐ Recommended (Bounded score with personalized Category Affinity)
    const rawA = calculateRecommendedScore(a, { conversations, savedProductIds, userCategoryWeights, now: sortTimestamp });
    const rawB = calculateRecommendedScore(b, { conversations, savedProductIds, userCategoryWeights, now: sortTimestamp });
    const scoreA = Number.isFinite(rawA) ? rawA : 0;
    const scoreB = Number.isFinite(rawB) ? rawB : 0;

    // Use a stable 0.5 point threshold to prevent tiny millisecond rounding from flapping items
    if (Math.abs(scoreB - scoreA) >= 0.5) {
      return scoreB - scoreA;
    }

    // Tie-breaker: newest first
    const dateA = a.created_at || a.createdAt || a.listedDate;
    const dateB = b.created_at || b.createdAt || b.listedDate;
    const timeA = dateA ? new Date(dateA).getTime() : 0;
    const timeB = dateB ? new Date(dateB).getTime() : 0;
    const safeTimeA = !isNaN(timeA) ? timeA : 0;
    const safeTimeB = !isNaN(timeB) ? timeB : 0;
    if (safeTimeB !== safeTimeA) {
      return safeTimeB - safeTimeA;
    }

    // Deterministic tie-breaker by ID to prevent random swapping/flickering
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}
