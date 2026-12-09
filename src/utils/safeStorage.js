/**
 * Safe Web Storage helpers preventing crashes on QuotaExceededError,
 * blocked cookies/storage in Private Browsing, or SSR environments.
 */

export function safeStorageGet(storage, key, fallback = null) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return fallback;
    const val = storage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

export function safeStorageSet(storage, key, value) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(storage, key) {
  try {
    if (!storage || typeof storage.removeItem !== 'function') return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageClear(storage) {
  try {
    if (!storage || typeof storage.clear !== 'function') return false;
    storage.clear();
    return true;
  } catch {
    return false;
  }
}
