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
      req.onblocked = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

export function getDraftKeys(userId, editId) {
  if (editId) {
    let cleanEdit = String(editId).trim();
    try {
      cleanEdit = decodeURIComponent(cleanEdit).trim();
    } catch {}
    return [`srmart_publish_draft_edit_${cleanEdit}`];
  }
  const keys = [];
  if (userId) {
    return [`srmart_publish_draft_new_${userId}`];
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

  for (const key of keys) {
    let newest = null;
    for (const store of ['sessionStorage', 'localStorage']) {
      try {
        const draft = JSON.parse(window[store].getItem(key));
        if (draft && typeof draft === 'object' && (!newest || (draft.updatedAt || 0) > (newest.updatedAt || 0))) {
          newest = draft;
        }
      } catch {}
    }
    if (newest) return newest;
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
const pendingDrafts = new Map();
const draftWriteTokens = new Map();

function flushPublishDraft(key) {
  const pending = pendingDrafts.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingDrafts.delete(key);
  persistPublishDraft(pending.userId, pending.editId, pending.draftData);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    for (const key of pendingDrafts.keys()) flushPublishDraft(key);
  });
}

export function savePublishDraft(userId, editId, draftData) {
  if (typeof window === 'undefined' || !draftData) return;
  const [key] = getDraftKeys(userId, editId);
  clearTimeout(pendingDrafts.get(key)?.timer);
  pendingDrafts.set(key, {
    userId, editId, draftData,
    timer: setTimeout(() => flushPublishDraft(key), 250),
  });
}

function persistPublishDraft(userId, editId, draftData) {
  const [primaryKey] = getDraftKeys(userId, editId);
  const durableUrl = value => typeof value === 'string' && !/^(data:|blob:)/i.test(value) ? value : '';
  const hasLocalPhotos =
    (draftData.images || []).some(v => typeof v === 'string' && /^(data:|blob:)/i.test(v)) ||
    (draftData.originalImages || []).some(v => typeof v === 'string' && /^(data:|blob:)/i.test(v)) ||
    Object.values(draftData.coverViewImages || {}).some(v => typeof v === 'string' && /^(data:|blob:)/i.test(v));
  const textDraft = {
    ...draftData,
    images: (draftData.images || []).map(durableUrl),
    originalImages: (draftData.originalImages || []).map(durableUrl),
    coverViewImages: Object.fromEntries(Object.entries(draftData.coverViewImages || {})
      .map(([key, value]) => [key, durableUrl(value)])),
    ...(hasLocalPhotos ? { _hasStrippedImages: true } : {}),
  };
  const json = JSON.stringify(textDraft);
  try { window.sessionStorage.setItem(primaryKey, json); } catch {}
  try { window.localStorage.setItem(primaryKey, json); } catch {}

  // Avoid resurrecting a draft that was discarded while IndexedDB was opening.
  const writeToken = Symbol();
  draftWriteTokens.set(primaryKey, writeToken);
  openDraftDB().then(db => {
    if (draftWriteTokens.get(primaryKey) !== writeToken) {
      db?.close();
      return;
    }
    draftWriteTokens.delete(primaryKey);
    if (!db) return;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(draftData, primaryKey);
      if (!editId && !userId) {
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
  for (const key of keys) {
    clearTimeout(pendingDrafts.get(key)?.timer);
    pendingDrafts.delete(key);
    draftWriteTokens.delete(key);
  }

  for (const k of keys) {
    try { window.sessionStorage.removeItem(k); } catch (e) {}
    try { window.localStorage.removeItem(k); } catch (e) {}
  }
  try { window.sessionStorage.removeItem(`srmart_publish_preview_${editId || 'new'}`); } catch (e) {}
  if (editId) {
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
      if (!editId && !userId) {
        store.delete('srmart_publish_draft');
      }
    } catch (e) {}
  }).catch(() => {});
}

