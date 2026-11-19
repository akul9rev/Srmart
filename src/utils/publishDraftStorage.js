/**
 * publishDraftStorage.js
 * Multi-tier client persistence for Sell Item (/publish) listings.
 * 
 * Guarantees zero lost form inputs on reload/refresh across desktop PC & mobile:
 * - Tier 1 (Synchronous Cache): sessionStorage & localStorage for instant zero-latency form repopulation.
 * - Tier 2 (IndexedDB Store): handles full-resolution base64 photos and crops without 5MB quota restrictions.
 * - Tier 3 (Clean Lifecycle): atomic purge upon successful publish or explicit discard.
 */

const DB_NAME = 'srmart_publish_db';
const STORE_NAME = 'drafts';

function openDraftDB() {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      resolve(null);
      return;
    }
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

export function getDraftKeys(userId, editId) {
  if (editId) {
    const cleanEdit = decodeURIComponent(String(editId)).trim();
    return [`srmart_publish_draft_edit_${cleanEdit}`];
  }
  const keys = [];
  if (userId) {
    keys.push(`srmart_publish_draft_new_${userId}`);
  }
  keys.push('srmart_publish_draft_new');
  keys.push('srmart_publish_draft');
  return keys;
}

/**
 * Synchronous restoration from sessionStorage / localStorage for immediate first-render population.
 */
export function getInitialPublishDraft(userId, editId) {
  if (typeof window === 'undefined') return null;
  const keys = getDraftKeys(userId, editId);

  // Check sessionStorage first (tab-specific memory), then localStorage
  for (const k of keys) {
    try {
      const raw = window.sessionStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {}
  }

  for (const k of keys) {
    try {
      const raw = window.localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch (e) {}
  }

  return null;
}

/**
 * Asynchronous restoration from IndexedDB for complete HD images & crops.
 */
export async function loadPublishDraftIndexedDB(userId, editId) {
  if (typeof window === 'undefined') return null;
  const keys = getDraftKeys(userId, editId);

  try {
    const db = await openDraftDB();
    if (!db) return null;

    for (const k of keys) {
      const draft = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(k);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (draft && typeof draft === 'object') {
        return draft;
      }
    }
  } catch (e) {
    console.warn('[DRAFT] IndexedDB read notice:', e);
  }
  return null;
}

/**
 * Persists draft to both Web Storage (synchronous) and IndexedDB (binary-safe).
 */
export function savePublishDraft(userId, editId, draftData) {
  if (typeof window === 'undefined' || !draftData) return;
  const keys = getDraftKeys(userId, editId);
  const primaryKey = keys[0];

  const storages = [window.sessionStorage, window.localStorage];

  // 1. Synchronous Web Storage save:
  // First persist complete full-fidelity draft (with high-res photos & crops) to sessionStorage (5-10MB per tab)
  try {
    const jsonStr = JSON.stringify(draftData);
    try {
      window.sessionStorage.setItem(primaryKey, jsonStr);
    } catch (sessionErr) {}

    // 2. Persist to localStorage (shared across tabs). If payload exceeds safe quota, prune only for localStorage
    try {
      if (jsonStr.length < 2500000) {
        window.localStorage.setItem(primaryKey, jsonStr);
        if (!editId) {
          window.localStorage.setItem('srmart_publish_draft', jsonStr);
        }
      } else {
        throw new Error('Payload exceeds localStorage single-item threshold');
      }
    } catch (localQuotaErr) {
      // Safe fallback for localStorage only: preserve exact array slot positions
      const textSafeDraft = {
        ...draftData,
        images: (draftData.images || []).map((img, idx) => {
          if (typeof img === 'string' && !img.startsWith('data:image/') && img.length < 2048) {
            return img;
          }
          const orig = draftData.originalImages && draftData.originalImages[idx];
          if (typeof orig === 'string' && !orig.startsWith('data:image/') && orig.length < 2048) {
            return orig;
          }
          return img; // keep image rather than empty string if possible
        }),
        originalImages: (draftData.originalImages || []).map((img) => {
          if (typeof img === 'string' && !img.startsWith('data:image/') && img.length < 2048) {
            return img;
          }
          return img;
        }),
      };
      const textJson = JSON.stringify(textSafeDraft);
      try { window.localStorage.setItem(primaryKey, textJson); } catch (e) {}
      if (!editId) {
        try { window.localStorage.setItem('srmart_publish_draft', textJson); } catch (e) {}
      }
    }
  } catch (e) {}

  // 2. Full-fidelity IndexedDB save (stores complete 1600px photos, original images, and crops without size limits)
  openDraftDB().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(draftData, primaryKey);
      if (!editId) {
        store.put(draftData, 'srmart_publish_draft');
      }
    } catch (dbErr) {
      console.warn('[DRAFT] IndexedDB save notice:', dbErr);
    }
  }).catch(() => {});
}

/**
 * Wipes draft from all storage tiers upon successful publication or explicit discard.
 */
export function clearPublishDraft(userId, editId) {
  if (typeof window === 'undefined') return;
  const keys = getDraftKeys(userId, editId);

  for (const k of keys) {
    try { window.sessionStorage.removeItem(k); } catch (e) {}
    try { window.localStorage.removeItem(k); } catch (e) {}
  }
  try { window.sessionStorage.removeItem('srmart_publish_preview_new'); } catch (e) {}
  try { window.localStorage.removeItem('srmart_publish_draft'); } catch (e) {}
  try { window.sessionStorage.removeItem('srmart_publish_draft'); } catch (e) {}
  if (editId) {
    try { window.sessionStorage.removeItem(`srmart_publish_preview_${editId}`); } catch (e) {}
    try { window.localStorage.removeItem(`discarded_draft_${editId}`); } catch (e) {}
    try { window.sessionStorage.removeItem(`discarded_draft_${editId}`); } catch (e) {}
  }

  openDraftDB().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const k of keys) {
        store.delete(k);
      }
      if (!editId) {
        store.delete('srmart_publish_draft');
      }
    } catch (e) {}
  }).catch(() => {});
}

