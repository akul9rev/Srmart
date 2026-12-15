import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { notificationService } from './notificationService';
import { authService, isUUID } from './authService';
import { compressImage } from '../utils/imageCompressor';
import { logger } from '../utils/logger';
import { sanitizeAvatar } from '../utils/avatarUtils';
import { deleteStorageFile } from '../utils/storageUtils';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import { normalizeError } from '../utils/errorHandler';
import { safeStorageGet, safeStorageSet } from '../utils/safeStorage';

const convsCache = new Map();
const inFlightConvsReq = new Map();
const CONVS_CACHE_TTL_MS = 60000;
const inFlightMessagesReq = new Map();
const messagesCache = new Map();
const MESSAGES_CACHE_TTL_MS = 45000;

function setBoundedCache(map, key, value, maxSize = 30) {
  if (map.size >= maxSize && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

/**
 * Resolves primary and fallback thumbnails from a conversation's joined listing row.
 */
function resolveListingThumb(listing) {
  const sortedGallery = Array.isArray(listing?.images)
    ? [...listing.images]
      .sort((a, b) => (a?.sort_order ?? 0) - (b?.sort_order ?? 0))
      .map((img) => (typeof img === 'string' ? img : (img?.image_url || '')))
      .filter((u) => typeof u === 'string' && u.trim() && !u.includes('placeholder'))
    : [];
  const rawCoverStr = typeof listing?.cover_image_url === 'string' ? listing.cover_image_url.trim() : '';
  const validCover = rawCoverStr && !rawCoverStr.includes('placeholder') ? rawCoverStr : '';
  const fallbackGalleryImg = sortedGallery[0] || '';
  const primaryRaw = validCover || fallbackGalleryImg;
  const fallbackRaw = sortedGallery.find((u) => u !== primaryRaw) || '';
  return {
    primaryPhoto: primaryRaw ? getOptimizedImageUrl(primaryRaw) : '/images/placeholder.svg',
    fallbackPhoto: fallbackRaw ? getOptimizedImageUrl(fallbackRaw) : null,
  };
}

export const chatService = {
  recentlyReadConvMap: new Map(),

  /**
   * Invalidate in-memory conversations cache
   */
  invalidateConversationsCache(userId = null) {
    if (!userId) {
      convsCache.clear();
      try {
        if (typeof sessionStorage !== 'undefined') {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('srmart_convs_')) sessionStorage.removeItem(k);
          });
        }
      } catch (e) { }
      return;
    }
    const cleanUser = String(userId);
    convsCache.delete(cleanUser);
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(`srmart_convs_${cleanUser}`);
      }
    } catch (e) { }
  },

  /**
   * Invalidate in-memory messages cache
   */
  invalidateMessagesCache(conversationId = null) {
    if (!conversationId) {
      messagesCache.clear();
      try {
        if (typeof sessionStorage !== 'undefined') {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('srmart_msgs_')) sessionStorage.removeItem(k);
          });
        }
      } catch (e) { }
      return;
    }
    const clean = String(conversationId);
    for (const key of messagesCache.keys()) {
      if (key.startsWith(clean)) {
        messagesCache.delete(key);
      }
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(`srmart_msgs_${clean}`);
      }
    } catch (e) { }
  },

  getResolvedUserId(userId = null) {
    if (userId) return String(userId);
    try {
      const raw = localStorage.getItem('srmart_auth_session');
      if (raw) {
        const u = JSON.parse(raw);
        if (u?.id) return String(u.id);
      }
    } catch (e) { }
    return null;
  },

  getReadTimestampKey(userId = null) {
    const resolvedId = this.getResolvedUserId(userId);
    if (resolvedId) return `srmart_last_read_timestamps_${resolvedId}`;
    return 'srmart_last_read_timestamps_shared';
  },

  /**
   * Track conversation read timestamps so previous messages are never counted as new
   */
  getLastReadTimestamp(convId, userId = null) {
    if (!convId) return 0;
    const strConvId = String(convId);
    const resolvedId = this.getResolvedUserId(userId);
    let maxTs = 0;

    // 1. In-memory map (isolated per user)
    const memKey = resolvedId ? `${resolvedId}:${strConvId}` : strConvId;
    const memTs = Number(this.recentlyReadConvMap.get(memKey)) || 0;
    if (memTs > maxTs) maxTs = memTs;

    // 2. Storage partitioned by user key
    try {
      const storageKey = this.getReadTimestampKey(userId);
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const map = JSON.parse(raw);
        const ts = Number(map?.[strConvId]) || 0;
        if (ts > maxTs) maxTs = ts;
      }
    } catch (e) { }

    return maxTs;
  },

  setLastReadTimestamp(convId, timestamp = Date.now(), userId = null) {
    if (!convId) return;
    const strConvId = String(convId);
    const numTs = Number(timestamp) || 0;

    // If caller passed 0 or negative, ignore it to prevent blowing away read history
    if (numTs <= 0) return;

    const resolvedId = this.getResolvedUserId(userId);
    const memKey = resolvedId ? `${resolvedId}:${strConvId}` : strConvId;
    this.recentlyReadConvMap.set(memKey, numTs);

    try {
      const storageKey = this.getReadTimestampKey(userId);
      const raw = localStorage.getItem(storageKey);
      const map = raw ? JSON.parse(raw) : {};
      map[strConvId] = numTs;
      localStorage.setItem(storageKey, JSON.stringify(map));
    } catch (e) { }
  },

  clearLastReadTimestamp(convId, userId = null) {
    if (!convId) return;
    const strConvId = String(convId);
    const resolvedId = this.getResolvedUserId(userId);
    const memKey = resolvedId ? `${resolvedId}:${strConvId}` : strConvId;
    this.recentlyReadConvMap.delete(memKey);
    try {
      const storageKey = this.getReadTimestampKey(userId);
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const map = JSON.parse(raw);
        delete map[strConvId];
        localStorage.setItem(storageKey, JSON.stringify(map));
      }
    } catch (e) { }
  },

  formatTimeAmPm(dateInput) {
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
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    } catch (e) {
      return new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }
  },

  /**
   * Format timestamp for chat inbox:
   * - < 24 hours: 12-hour clock (e.g. "10:30 AM")
   * - 1 to 6 days: days ago (e.g. "1d ago", "2d ago")
   * - 7 to 29 days: weeks ago (e.g. "1w ago", "2w ago")
   * - 30 to 364 days: months ago (e.g. "1mo ago", "3mo ago")
   * - >= 365 days: years ago (e.g. "1y ago", "2y ago")
   */
  formatInboxTime(dateInput, fallbackMsgs = []) {
    if (!dateInput && (!fallbackMsgs || fallbackMsgs.length === 0)) {
      return 'Recently';
    }

    let dateObj = null;

    if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
      dateObj = dateInput;
    } else if (typeof dateInput === 'number') {
      dateObj = new Date(dateInput);
    } else if (typeof dateInput === 'string') {
      const trimmed = dateInput.trim();
      if (trimmed === 'Just now' || trimmed === 'Recently') {
        return trimmed;
      }
      const timeMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
      if (timeMatch && Array.isArray(fallbackMsgs) && fallbackMsgs.length > 0) {
        const lastMsg = fallbackMsgs[fallbackMsgs.length - 1];
        if (lastMsg?.createdAt || lastMsg?.created_at) {
          const parsedMsgDate = new Date(lastMsg.createdAt || lastMsg.created_at);
          if (!isNaN(parsedMsgDate.getTime())) {
            dateObj = parsedMsgDate;
          }
        }
      }

      if (!dateObj) {
        const parsed = new Date(trimmed);
        if (!isNaN(parsed.getTime())) {
          dateObj = parsed;
        } else if (timeMatch) {
          return `${timeMatch[1]}:${timeMatch[2]} ${timeMatch[3].toUpperCase()}`;
        }
      }
    }

    if (!dateObj && Array.isArray(fallbackMsgs) && fallbackMsgs.length > 0) {
      const lastMsg = fallbackMsgs[fallbackMsgs.length - 1];
      if (lastMsg?.createdAt || lastMsg?.created_at) {
        const parsed = new Date(lastMsg.createdAt || lastMsg.created_at);
        if (!isNaN(parsed.getTime())) {
          dateObj = parsed;
        }
      }
    }

    if (!dateObj || isNaN(dateObj.getTime())) {
      return dateInput ? String(dateInput) : 'Recently';
    }

    const now = Date.now();
    const diffMs = now - dateObj.getTime();

    if (diffMs < 60 * 1000 && diffMs >= -60 * 1000) {
      return 'Just now';
    }

    const diffSeconds = Math.floor(diffMs / 1000);
    const diffMinutes = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    // Within 24 hours: show 12-hour clock (e.g. "10:30 AM")
    if (diffHours < 24 && diffDays < 1) {
      return dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    }

    // Days: 1 day to 6 days
    if (diffDays < 7) {
      return `${Math.max(1, diffDays)}d ago`;
    }

    // Weeks: 7 days to 29 days
    const diffWeeks = Math.floor(diffDays / 7);
    if (diffDays < 30) {
      return `${Math.max(1, diffWeeks)}w ago`;
    }

    // Months: 30 days to 364 days
    const diffMonths = Math.floor(diffDays / 30);
    if (diffDays < 365) {
      return `${Math.max(1, diffMonths)}mo ago`;
    }

    // Years: 365 days or more
    const diffYears = Math.floor(diffDays / 365);
    return `${Math.max(1, diffYears)}y ago`;
  },

  /**
   * Format timestamp for individual chat bubbles:
  /**
   * Universal message timestamp extractor (supports ISO, created_at, createdAt, epoch, and 12h time string)
   */
  getMsgTimeMs(m) {
    if (!m) return 0;
    const iso = m.createdAt || m.created_at;
    if (iso) {
      const t = new Date(iso).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
    if (m.time) {
      const str = String(m.time).trim();
      const t = new Date(str).getTime();
      if (!isNaN(t) && t > 0) return t;
      const match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
      if (match) {
        const now = new Date();
        let hours = parseInt(match[1], 10);
        const minutes = parseInt(match[2], 10);
        const isPm = match[3].toUpperCase() === 'PM';
        if (isPm && hours < 12) hours += 12;
        if (!isPm && hours === 12) hours = 0;
        now.setHours(hours, minutes, 0, 0);
        return now.getTime();
      }
    }
    return 0;
  },

  /**
   * Format message timestamp for rendering inside chat bubble
   * - Today / Just now: "Just now" or "10:30 AM"
   * - < 24 hours: "10:30 AM" (or "Just now")
   * - 1 to 6 days: "1d ago · 10:30 AM", "2d ago · 10:30 AM"
   * - 7 to 29 days: "1w ago · 10:30 AM", "2w ago · 10:30 AM"
   * - 30 to 364 days: "1mo ago · 10:30 AM"
   * - >= 365 days: "1y ago · 10:30 AM"
   */
  formatChatMessageTime(dateInput) {
    if (!dateInput || dateInput === 'Just now' || dateInput === 'Recently') {
      return dateInput || 'Recently';
    }

    let dateObj = null;

    if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
      dateObj = dateInput;
    } else if (typeof dateInput === 'number') {
      dateObj = new Date(dateInput);
    } else if (typeof dateInput === 'string') {
      const trimmed = dateInput.trim();
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        dateObj = parsed;
      } else {
        const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
        if (match) {
          return `${match[1]}:${match[2]} ${match[3].toUpperCase()}`;
        }
      }
    }

    if (!dateObj || isNaN(dateObj.getTime())) {
      return this.formatTimeAmPm(dateInput);
    }

    const now = Date.now();
    const diffMs = now - dateObj.getTime();

    if (diffMs < 60 * 1000 && diffMs >= -60 * 1000) {
      return 'Just now';
    }

    const diffSeconds = Math.floor(diffMs / 1000);
    const diffMinutes = Math.floor(diffSeconds / 60);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    const clockTime = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    // Within 24 hours: show 12-hour clock (e.g. "10:30 AM")
    if (diffHours < 24 && diffDays < 1) {
      return clockTime;
    }

    // Days: 1 to 6 days
    if (diffDays < 7) {
      return `${Math.max(1, diffDays)}d ago`;
    }

    // Weeks: 7 to 29 days
    const diffWeeks = Math.floor(diffDays / 7);
    if (diffDays < 30) {
      return `${Math.max(1, diffWeeks)}w ago`;
    }

    // Months: 30 to 364 days
    const diffMonths = Math.floor(diffDays / 30);
    if (diffDays < 365) {
      return `${Math.max(1, diffMonths)}mo ago`;
    }

    // Years: 365 days or more
    const diffYears = Math.floor(diffDays / 365);
    return `${Math.max(1, diffYears)}y ago`;
  },

  /**
   * Scoped localStorage cache helpers partitioned by user ID to prevent cross-account contamination
   */
  getConversationsStorageKey(userId) {
    return userId ? `srmart_conversations_${userId}` : 'srmart_conversations';
  },

  getStoredConversations(userId) {
    try {
      const key = this.getConversationsStorageKey(userId);
      let raw = localStorage.getItem(key);
      if (!raw && userId) {
        // Fallback: check legacy unpartitioned key, but strictly filter to only conversations owned by userId
        const legacy = localStorage.getItem('srmart_conversations');
        if (legacy) {
          const parsed = JSON.parse(legacy);
          if (Array.isArray(parsed)) {
            const uidStr = String(userId);
            const owned = parsed.filter(
              (c) => c && (String(c.buyerId || '') === uidStr || String(c.sellerId || '') === uidStr)
            );
            if (owned.length > 0) return owned;
          }
        }
      }
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          if (userId) {
            const uidStr = String(userId);
            return list.filter(
              (c) => !c || !c.id || String(c.buyerId || '') === uidStr || String(c.sellerId || '') === uidStr || String(c.id).startsWith('draft-')
            );
          }
          return list;
        }
      }
    } catch (e) { }
    return [];
  },

  setStoredConversations(userId, list) {
    try {
      const key = this.getConversationsStorageKey(userId);
      const safeList = (Array.isArray(list) ? list : []).slice(0, 35).map((conv) => ({
        ...conv,
        messages: Array.isArray(conv?.messages) ? conv.messages.slice(-35) : conv?.messages,
      }));
      const serialized = JSON.stringify(safeList);
      safeStorageSet(typeof localStorage !== 'undefined' ? localStorage : null, key, serialized);
      if (userId && typeof sessionStorage !== 'undefined') {
        safeStorageSet(sessionStorage, `srmart_cached_conversations_${userId}`, serialized);
      }
    } catch (e) { }
  },

  /**
   * Complete cache purge on user logout to prevent leakage on shared computers
   */
  clearUserCache(userId) {
    if (typeof window === 'undefined') return;
    try {
      if (userId) {
        localStorage.removeItem(`srmart_conversations_${userId}`);
        sessionStorage.removeItem(`srmart_cached_conversations_${userId}`);
      }
      localStorage.removeItem('srmart_conversations');
      localStorage.removeItem('srmart_cached_conversations');
      localStorage.removeItem('srmart_spam_conv_ids');
      localStorage.removeItem('srmart_synced_local_convs');
      localStorage.removeItem('srmart_synced_local_msgs');
      localStorage.removeItem('srmart_notifications');
      this._sessionUnsentIds = new Set();
    } catch (e) { }
  },

  /**
   * Persistent tracking for unsent messages across browser reloads
   */
  getUnsentMessageIds() {
    if (!this._sessionUnsentIds) {
      this._sessionUnsentIds = new Set();
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = localStorage.getItem('srmart_unsent_message_ids');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach((id) => {
              if (id) this._sessionUnsentIds.add(String(id));
            });
          }
        }
      }
    } catch (e) { }
    return this._sessionUnsentIds;
  },

  isMessageUnsent(messageId) {
    if (!messageId) return false;
    return this.getUnsentMessageIds().has(String(messageId));
  },

  rememberUnsentMessageId(messageId) {
    if (!messageId) return;
    const strId = String(messageId);
    const set = this.getUnsentMessageIds();
    set.add(strId);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const arr = Array.from(set);
        const trimmed = arr.slice(-2000); // Retain last 2000 unsent message IDs
        localStorage.setItem('srmart_unsent_message_ids', JSON.stringify(trimmed));
      }
    } catch (e) { }
  },

  forgetUnsentMessageIds(ids = []) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    const set = this.getUnsentMessageIds();
    ids.forEach((id) => {
      if (id) set.delete(String(id));
    });
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem('srmart_unsent_message_ids', JSON.stringify(Array.from(set).slice(-2000)));
      }
    } catch (e) { }
  },

  /**
   * Persistent tracking for unsent message content texts across browser reloads
   * Ensures that even if an unsent message ID varied between client and server,
   * reloading the page will NEVER resurrect the deleted message.
   */
  getUnsentMessageTexts() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.removeItem('srmart_unsent_message_texts');
      }
    } catch (e) { }
    return new Set();
  },

  rememberUnsentMessageText(text) {
    // No-op: message unsend is strictly tracked by unique UUIDs, never by generic text
  },

  /**
   * Instantly purges an unsent message from all localStorage and sessionStorage caches
   */
  purgeMessageFromAllCaches(messageId, userId = null, targetText = null) {
    if (!messageId && !targetText) return;
    const strId = messageId ? String(messageId) : null;
    if (strId) this.rememberUnsentMessageId(strId);
    if (targetText) this.rememberUnsentMessageText(targetText);

    if (typeof window === 'undefined') return;

    const unsentIds = this.getUnsentMessageIds();

    const isMatch = (m) => {
      if (!m) return false;
      const mId = m.id ? String(m.id) : null;
      const mClient = m.clientMsgId ? String(m.clientMsgId) : null;
      if (strId && (mId === strId || mClient === strId)) return true;
      if (mId && unsentIds.has(mId)) return true;
      if (mClient && unsentIds.has(mClient)) return true;

      const mRaw = m.text ? String(m.text).trim() : '';
      if (mRaw === '[UNSENT]' || mRaw.startsWith('[UNSENT]')) return true;
      return false;
    };

    try {
      if (window.localStorage) {
        // Also remove from synced message tracking
        if (strId) {
          try {
            const synced = JSON.parse(localStorage.getItem('srmart_synced_local_msgs') || '[]');
            if (Array.isArray(synced) && synced.includes(strId)) {
              localStorage.setItem('srmart_synced_local_msgs', JSON.stringify(synced.filter((id) => id !== strId)));
            }
          } catch (e) { }
        }

        const keysToClean = ['srmart_conversations'];
        if (userId) {
          keysToClean.push(`srmart_conversations_${userId}`);
        }
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && (k.startsWith('srmart_conversations_') || k.startsWith('srmart_cached_conversations_'))) {
            keysToClean.push(k);
          }
        }

        const uniqueKeys = [...new Set(keysToClean)];
        uniqueKeys.forEach((key) => {
          try {
            const raw = localStorage.getItem(key);
            if (!raw) return;
            const convs = JSON.parse(raw);
            if (!Array.isArray(convs)) return;
            let modified = false;
            const updated = convs
              .map((c) => {
                if (c && Array.isArray(c.messages) && c.messages.some(isMatch)) {
                  modified = true;
                  const remainingMsgs = c.messages.filter((m) => !isMatch(m));
                  if (remainingMsgs.length === 0 && !String(c.id).startsWith('draft-')) {
                    return null; // Totally delete empty conversation
                  }
                  let nextLastMsg = c.lastMessage || '';
                  let nextLastTime = c.lastTime || 'Recently';
                  if (remainingMsgs.length > 0) {
                    const last = remainingMsgs[remainingMsgs.length - 1];
                    const parsed = this.parseMessageContent(last.text);
                    nextLastMsg = parsed.imageUrl ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo') : (parsed.text || '');
                    nextLastTime = last.time || nextLastTime;
                  } else {
                    nextLastMsg = '';
                  }
                  return {
                    ...c,
                    messages: remainingMsgs,
                    lastMessage: nextLastMsg,
                    lastTime: nextLastTime,
                  };
                }
                return c;
              })
              .filter(Boolean);

            if (modified) {
              localStorage.setItem(key, JSON.stringify(updated));
              const sessKey = key.replace('srmart_conversations', 'srmart_cached_conversations');
              try { sessionStorage.setItem(sessKey, JSON.stringify(updated)); } catch (e) { }
            }
          } catch (e) { }
        });
      }

      // Also sanitize sessionStorage conv_meta and cached conversation objects
      if (window.sessionStorage) {
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && (k.startsWith('srmart_conv_meta_') || k.startsWith('srmart_cached_conversations'))) {
            try {
              const raw = sessionStorage.getItem(k);
              if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                  const filtered = parsed.map((c) => {
                    if (c && Array.isArray(c.messages)) {
                      c.messages = c.messages.filter((m) => !isMatch(m));
                    }
                    return c;
                  });
                  sessionStorage.setItem(k, JSON.stringify(filtered));
                } else if (parsed && Array.isArray(parsed.messages)) {
                  parsed.messages = parsed.messages.filter((m) => !isMatch(m));
                  sessionStorage.setItem(k, JSON.stringify(parsed));
                }
              }
            } catch (e) { }
          }
        }
      }
    } catch (e) { }
  },

  /**
   * Helpers to decode and encode unsent message IDs inside conversation last_message snippet
   */
  decodeConversationLastMessage(raw) {
    if (!raw || typeof raw !== 'string') {
      return { text: '', unsentIds: new Set() };
    }
    const unsentIds = new Set();
    const match = raw.match(/<!--unsent:([^>]+)-->/);
    let cleanText = raw;
    if (match) {
      cleanText = raw.replace(match[0], '').trim();
      const ids = match[1].split(',').map((s) => s.trim()).filter(Boolean);
      ids.forEach((id) => unsentIds.add(id));
    }
    return { text: cleanText, unsentIds };
  },

  encodeConversationLastMessage(cleanSnippet) {
    return cleanSnippet ? String(cleanSnippet).trim() : '';
  },

  /**
   * Helper: Validate that a chat image URL originates from trusted storage domains or valid image sources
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
   * Helper: Parse raw DB message text into text caption and image URL if present
   */
  parseMessageContent(rawText) {
    if (!rawText) return { text: '', imageUrl: null };
    const match = String(rawText).match(/^\[IMAGE:\s*([^\]]+)\](?:\s*([\s\S]*))?$/);
    if (match) {
      const rawUrl = match[1].trim();
      const isDangerous = /^(javascript|vbscript|data:(?!image\/))/i.test(rawUrl);
      const validUrl = !isDangerous && rawUrl && this.isTrustedImageUrl(rawUrl) ? rawUrl : null;
      return {
        imageUrl: validUrl,
        text: match[2] ? match[2].trim() : '',
      };
    }
    return { text: rawText, imageUrl: null };
  },

  /**
   * Client-side compress image and upload to Supabase Storage bucket 'listing-images' under user's isolated folder
   */
  async uploadChatImage(userId, file) {
    if (!isSupabaseConfigured || !file) return null;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error("You're offline. Connect to Wi-Fi or mobile data to send photos.");
    }

    if (file.size === 0) {
      throw new Error('Selected image file is empty (0 bytes). Please choose another photo.');
    }

    // Reject non-image files
    if (file.type && !file.type.startsWith('image/')) {
      console.warn('Rejected non-image file upload attempt in chat:', file.type);
      throw new Error('Unsupported file type. Please choose a JPG, PNG, or WebP photo.');
    }

    // Pre-compression size limit: 15MB ceiling
    const MAX_FILE_SIZE = 15 * 1024 * 1024;
    if (file.size > MAX_FILE_SIZE) {
      console.warn('Chat image file exceeds 15MB limit:', file.size);
      throw new Error('Photo is too large. Please select an image smaller than 15 MB.');
    }

    try {
      // 1. Resolve authentic user ID for storage RLS compliance
      let effectiveUserId = userId;
      if (!effectiveUserId && isSupabaseConfigured) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          effectiveUserId = sessionData?.session?.user?.id || null;
        } catch (e) { }
      }

      if (!effectiveUserId) {
        console.warn('Cannot upload chat image: unauthenticated user');
        throw new Error('Please sign in again to send photos.');
      }

      // 2. Ultra-aggressive compress image client-side (~30-45 KB WebP)
      const compressed = await compressImage(file, 1200, 0.80);

      // 3. Generate file path under top-level userId folder for Supabase Storage RLS compliance
      const rawExt = (compressed.name || 'photo.webp').split('.').pop() || 'webp';
      const fileExt = ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(rawExt.toLowerCase()) ? rawExt.toLowerCase() : 'webp';
      const fileName = `${effectiveUserId}/chat/${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${fileExt}`;

      // 4. Upload to storage bucket
      const { error: uploadError } = await supabase.storage
        .from('listing-images')
        .upload(fileName, compressed, {
          cacheControl: '31536000, immutable',
          upsert: false,
        });

      if (uploadError) {
        console.error('Chat image upload error:', uploadError);
        throw new Error(normalizeError(uploadError, 'upload').message);
      }

      const { data: publicUrlData } = supabase.storage
        .from('listing-images')
        .getPublicUrl(fileName);

      if (!publicUrlData?.publicUrl) {
        throw new Error("Couldn't upload photo. Please try again.");
      }
      return publicUrlData.publicUrl;
    } catch (err) {
      console.error('Failed to compress or upload chat image:', err);
      throw new Error(normalizeError(err, 'upload').message);
    }
  },

  /**
   * Fetch all conversations for user (both buying and selling roles)
   */
  async getConversations(userId, bypassCache = false) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];

    const userKey = String(userId);
    if (!bypassCache) {
      const cached = convsCache.get(userKey);
      if (cached && (Date.now() - cached.timestamp < CONVS_CACHE_TTL_MS)) {
        return cached.data;
      }
      try {
        const sessRaw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_convs_${userKey}`) : null;
        if (sessRaw) {
          const sessParsed = JSON.parse(sessRaw);
          if (sessParsed && Array.isArray(sessParsed.data) && (Date.now() - sessParsed.timestamp < CONVS_CACHE_TTL_MS)) {
            convsCache.set(userKey, sessParsed);
            return sessParsed.data;
          }
        }
      } catch (e) { }
    }

    if (inFlightConvsReq.has(userKey)) {
      return inFlightConvsReq.get(userKey);
    }

    // Push device-only chats in the BACKGROUND (never block the inbox fetch)
    const nowTs = Date.now();
    if (!this._lastLocalSyncAt || nowTs - this._lastLocalSyncAt > 15000) {
      this._lastLocalSyncAt = nowTs;
      this.syncLocalConversationsToServer(userId).catch(() => { });
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('conversations')
          .select(`
          id,
          listing_id,
          buyer_id,
          seller_id,
          last_message,
          last_message_at,
          created_at,
          listing:listings!listing_id!left (
            id,
            title,
            price,
            status,
            seller_id,
            category,
            pickup_location,
            cover_image_url,
            images:listing_images ( image_url, sort_order )
          ),
          buyer:profiles!buyer_id!left (
            id,
            full_name,
            year_of_study,
            department,
            avatar_url
          ),
          seller:profiles!seller_id!left (
            id,
            full_name,
            year_of_study,
            department,
            avatar_url
          )
        `)
          .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
          .order('last_message_at', { ascending: false })
          .limit(100);

        if (error) {
          console.warn('Supabase getConversations notice:', error);
          return this.getStoredConversations(userId);
        }

        const localUnsentIds = this.getUnsentMessageIds();

        // Fetch unread message counts for this user in one quick query directly from Postgres unread flags
        let unreadConvCounts = new Map();
        const userConvIds = (data || []).map((c) => c.id).filter(Boolean);
        if (userConvIds.length > 0) {
          try {
            const { data: unreadRows } = await supabase
              .from('messages')
              .select('id, conversation_id, created_at')
              .in('conversation_id', userConvIds)
              .eq('read', false)
              .neq('sender_id', userId)
              .neq('text', '[UNSENT]')
              .not('text', 'like', '[UNSENT]%')
              .not('text', 'like', '📍 Previous meetup proposal:%')
              .limit(200);
            if (Array.isArray(unreadRows)) {
              const now = Date.now();
              for (const row of unreadRows) {
                if (row.conversation_id && !localUnsentIds.has(String(row.id))) {
                  const cid = String(row.conversation_id);
                  const lastReadTs = this.getLastReadTimestamp(cid, userId);
                  // Only suppress if the conversation was viewed VERY recently (last 8 seconds) in this active session
                  if (lastReadTs > 0 && (now - lastReadTs) < 8000) {
                    const msgTime = new Date(row.created_at || 0).getTime();
                    if (msgTime > 0 && msgTime <= lastReadTs) {
                      continue;
                    }
                  }
                  unreadConvCounts.set(cid, (unreadConvCounts.get(cid) || 0) + 1);
                }
              }
            }
          } catch (uErr) { }
        }

        const mapped = (data || [])
          .filter((conv) => {
            const { text: cleanLastMsg, unsentIds: convUnsentIds } = this.decodeConversationLastMessage(conv.last_message);
            convUnsentIds.forEach((id) => {
              this.rememberUnsentMessageId(id);
              localUnsentIds.add(String(id));
            });

            const unreadCount = unreadConvCounts.get(String(conv.id)) || 0;
            // Filter out conversations that are explicitly marked unsent
            const cleanTrimmed = String(cleanLastMsg || '').trim();
            const isExplicitlyUnsent = cleanTrimmed === '[UNSENT]' || cleanTrimmed.startsWith('[UNSENT]');
            return !isExplicitlyUnsent;
          })
          .map((conv) => {
            const { text: cleanLastSnippet, unsentIds: convUnsentIds } = this.decodeConversationLastMessage(conv.last_message);
            convUnsentIds.forEach((id) => localUnsentIds.add(String(id)));

            const listingSellerId = conv.listing?.seller_id;
            const effectiveSellerId = conv.seller_id || listingSellerId;
            const isSeller = Boolean(
              userId && effectiveSellerId &&
              String(effectiveSellerId).trim().toLowerCase() === String(userId).trim().toLowerCase()
            );

            const { primaryPhoto, fallbackPhoto } = resolveListingThumb(conv.listing);

            let actualLastMessage = '';
            let actualLastTime = 'Recently';

            if (cleanLastSnippet) {
              const parsed = this.parseMessageContent(cleanLastSnippet);
              actualLastMessage = parsed.imageUrl
                ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
                : (parsed.text || '');
              const effectiveMsgDate = conv.last_message_at || conv.created_at;
              if (effectiveMsgDate) {
                actualLastTime = this.formatInboxTime(effectiveMsgDate);
              }
            }

            const unreadCount = unreadConvCounts.get(String(conv.id)) || 0;

            const isItemDeleted = !conv.listing || conv.listing.status === 'deleted' || conv.listing.status === 'hidden';

            return {
              id: conv.id,
              role: isSeller ? 'selling' : 'buying',
              productId: conv.listing_id || (conv.listing?.id ?? null),
              productTitle: conv.listing?.title || 'Campus Item',
              productPrice: isItemDeleted ? null : Number(conv.listing?.price || 0),
              productImage: primaryPhoto,
              productFallbackImage: fallbackPhoto,
              listingCategory: conv.listing?.category || null,
              listingPickupLocation: conv.listing?.pickup_location || null,
              isItemDeleted: isItemDeleted,
              itemDeleted: isItemDeleted,
              status: isItemDeleted ? 'deleted' : (conv.listing?.status || 'available'),
              // Always provide BOTH seller and buyer identities so avatar displays correctly
              sellerName: conv.seller?.full_name || 'Student Seller',
              sellerAvatar: sanitizeAvatar(conv.seller?.avatar_url),
              sellerDepartment: (conv.seller?.department && conv.seller.department !== 'Engineering') ? conv.seller.department : '—',
              sellerYear: (conv.seller?.year_of_study && conv.seller.year_of_study !== 'Student') ? conv.seller.year_of_study : '—',
              sellerId: effectiveSellerId || conv.seller_id,
              buyerId: conv.buyer_id,
              buyerName: conv.buyer?.full_name || 'Student Buyer',
              buyerAvatar: sanitizeAvatar(conv.buyer?.avatar_url),
              // Include full profile objects for downstream lookups
              seller: conv.seller ? { ...conv.seller, avatar_url: sanitizeAvatar(conv.seller.avatar_url) } : null,
              buyer: conv.buyer ? { ...conv.buyer, avatar_url: sanitizeAvatar(conv.buyer.avatar_url) } : null,
              lastMessage: actualLastMessage,
              lastTime: actualLastTime,
              lastMessageAt: conv.last_message_at || conv.created_at || null,
              messages: [],
              unread: unreadCount > 0,
              unreadCount: unreadCount,
              status: isItemDeleted ? 'deleted' : (conv.listing?.status || 'available'),
            };
          });

        // Merge ONLY unsynced local drafts that belong to THIS user.
        // Server (UUID) conversations are authoritative and identical on every device,
        // so stale/other-account cached UUID chats are never re-injected.
        try {
          const localList = this.getStoredConversations(userId);
          if (Array.isArray(localList)) {
            const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
            let syncedMap = {};
            try { syncedMap = JSON.parse(localStorage.getItem('srmart_synced_local_convs') || '{}'); } catch (e) { }
            const mappedIds = new Set((data || []).map((c) => String(c.id)));
            const mappedProducts = new Set((data || []).map((c) => String(c.listing_id)));
            (data || []).forEach((c) => {
              if (c.listing_id) mappedProducts.add(String(c.listing_id).toLowerCase());
              if (c.listing?.slug) mappedProducts.add(String(c.listing.slug).toLowerCase());
              if (c.listing?.id) mappedProducts.add(String(c.listing.id).toLowerCase());
            });

            const uid = String(userId);
            for (const lc of localList) {
              if (!lc || !lc.id) continue;
              const idStr = String(lc.id);
              if (mappedIds.has(idStr) || uuidRe.test(idStr) || syncedMap[idStr]) continue;
              const ownedByMe = String(lc.buyerId || '') === uid || String(lc.sellerId || '') === uid;
              if (!ownedByMe) continue;
              if (lc.productId && (mappedProducts.has(String(lc.productId)) || mappedProducts.has(String(lc.productId).toLowerCase()))) continue;
              mapped.push(lc);
            }
          }
        } catch (e) { }

        this.setStoredConversations(userId, mapped);
        mapped.__fromServer = true;
        mapped.__userId = String(userId);
        if (convsCache.size >= 50 && !convsCache.has(userKey)) {
          const oldestKey = convsCache.keys().next().value;
          convsCache.delete(oldestKey);
        }
        const cacheEntry = { timestamp: Date.now(), data: mapped };
        convsCache.set(userKey, cacheEntry);
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_convs_${userKey}`, JSON.stringify(cacheEntry));
          }
        } catch (e) { }
        return mapped;
      } catch (err) {
        console.warn('Error in getConversations:', err);
        try {
          const list = this.getStoredConversations(userId);
          if (Array.isArray(list)) return list;
        } catch (e) { }
        return [];
      } finally {
        inFlightConvsReq.delete(userKey);
      }
    })();

    inFlightConvsReq.set(userKey, fetchPromise);
    return fetchPromise;
  },

  _fetchingSingleConvMap: new Map(),

  /**
   * Fetch a single fully-populated conversation from Supabase by ID
   * Guarantees all joins (profiles, avatars, badges, listings) are complete with zero placeholder glitch.
   */
  async fetchSingleConversation(conversationId, userId) {
    if (!isSupabaseConfigured || !conversationId || !isUUID(String(conversationId))) return null;
    const cacheKey = `${conversationId}:${userId}`;
    if (this._fetchingSingleConvMap.has(cacheKey)) {
      return this._fetchingSingleConvMap.get(cacheKey);
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('conversations')
          .select(`
            id,
            listing_id,
            buyer_id,
            seller_id,
            last_message,
            last_message_at,
            created_at,
            listing:listings!listing_id!left (
              id,
              title,
              price,
              status,
              seller_id,
              category,
              pickup_location,
              cover_image_url,
              images:listing_images ( image_url, sort_order )
            ),
            buyer:profiles!buyer_id!left (
              id,
              full_name,
              year_of_study,
              department,
              avatar_url
            ),
            seller:profiles!seller_id!left (
              id,
              full_name,
              year_of_study,
              department,
              avatar_url
            )
          `)
          .eq('id', conversationId)
          .maybeSingle();

        if (error || !data) return null;

        const listingSellerId = data.listing?.seller_id;
        const effectiveSellerId = data.seller_id || listingSellerId;
        const isSeller = Boolean(
          userId && effectiveSellerId &&
          String(effectiveSellerId).trim().toLowerCase() === String(userId).trim().toLowerCase()
        );
        const { primaryPhoto, fallbackPhoto } = resolveListingThumb(data.listing);
        const isItemDeleted = !data.listing || data.listing.status === 'deleted' || data.listing.status === 'hidden';

        const { text: cleanLastSnippet, unsentIds: convUnsentIds } = this.decodeConversationLastMessage(data.last_message);
        convUnsentIds.forEach((id) => this.rememberUnsentMessageId(id));

        let actualLastMessage = '';
        let actualLastTime = 'Recently';
        if (cleanLastSnippet) {
          const parsed = this.parseMessageContent(cleanLastSnippet);
          actualLastMessage = parsed.imageUrl
            ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
            : (parsed.text || '');
          const effectiveMsgDate = data.last_message_at || data.created_at;
          if (effectiveMsgDate) {
            actualLastTime = this.formatInboxTime(effectiveMsgDate);
          }
        }

        return {
          id: data.id,
          role: isSeller ? 'selling' : 'buying',
          productId: data.listing_id || (data.listing?.id ?? null),
          productTitle: data.listing?.title || 'Campus Item',
          productPrice: isItemDeleted ? null : Number(data.listing?.price || 0),
          productImage: primaryPhoto,
          productFallbackImage: fallbackPhoto,
          listingCategory: data.listing?.category || null,
          listingPickupLocation: data.listing?.pickup_location || null,
          isItemDeleted,
          itemDeleted: isItemDeleted,
          status: isItemDeleted ? 'deleted' : (data.listing?.status || 'available'),
          sellerName: data.seller?.full_name || 'Student Seller',
          sellerAvatar: sanitizeAvatar(data.seller?.avatar_url),
          sellerDepartment: (data.seller?.department && data.seller.department !== 'Engineering') ? data.seller.department : '—',
          sellerYear: (data.seller?.year_of_study && data.seller.year_of_study !== 'Student') ? data.seller.year_of_study : '—',
          sellerId: effectiveSellerId || data.seller_id,
          buyerId: data.buyer_id,
          buyerName: data.buyer?.full_name || 'Student Buyer',
          buyerAvatar: sanitizeAvatar(data.buyer?.avatar_url),
          seller: data.seller ? { ...data.seller, avatar_url: sanitizeAvatar(data.seller.avatar_url) } : null,
          buyer: data.buyer ? { ...data.buyer, avatar_url: sanitizeAvatar(data.buyer.avatar_url) } : null,
          lastMessage: actualLastMessage,
          lastTime: actualLastTime,
          lastMessageAt: data.last_message_at || data.created_at || null,
          messages: [],
          unread: true,
          unreadCount: 1,
        };
      } catch (e) {
        return null;
      } finally {
        setTimeout(() => {
          this._fetchingSingleConvMap.delete(cacheKey);
        }, 3000);
      }
    })();

    this._fetchingSingleConvMap.set(cacheKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Fetch message history for a conversation
   */
  async getMessages(conversationId, currentUserId, bypassCache = false) {
    if (!conversationId) return [];

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(conversationId));

    // For local conversations or offline: load from persistent localStorage
    if (!isUuid || !isSupabaseConfigured) {
      try {
        const list = this.getStoredConversations(currentUserId);
        const found = list.find((c) => String(c.id) === String(conversationId));
        if (found && Array.isArray(found.messages)) {
          const unsentIds = this.getUnsentMessageIds();
          return found.messages.filter(
            (m) => m && !unsentIds.has(String(m.id)) && m.text !== '[UNSENT]' && !m.text?.startsWith?.('[UNSENT]')
          );
        }
      } catch (e) { }
      return [];
    }

    const reqKey = `${conversationId}_${currentUserId}`;
    if (!bypassCache) {
      const cached = messagesCache.get(reqKey);
      if (cached && (Date.now() - cached.timestamp < MESSAGES_CACHE_TTL_MS)) {
        return cached.data;
      }
      try {
        const sess = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_msgs_${conversationId}`) : null;
        if (sess) {
          const parsed = JSON.parse(sess);
          if (parsed && Array.isArray(parsed.data) && (Date.now() - parsed.timestamp < MESSAGES_CACHE_TTL_MS)) {
            setBoundedCache(messagesCache, reqKey, parsed);
            return parsed.data;
          }
        }
      } catch (e) { }
    }

    if (inFlightMessagesReq.has(reqKey)) {
      return inFlightMessagesReq.get(reqKey);
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('messages')
          .select('id, conversation_id, sender_id, text, created_at, read')
          .eq('conversation_id', conversationId)
          .neq('text', '[UNSENT]')
          .not('text', 'like', '[UNSENT]%')
          .order('created_at', { ascending: false })
          .limit(100);

        if (error) throw error;

        const unsentIds = this.getUnsentMessageIds();

        // Reverse so chronological order (oldest to newest) is restored for display
        const chronological = (data || []).slice().reverse();

        const formatted = chronological
          .filter((msg) => {
            if (!msg) return false;
            if (unsentIds.has(String(msg.id))) return false;
            const raw = (msg.text || '').trim();
            if (raw === '[UNSENT]' || raw.startsWith('[UNSENT]')) return false;
            return true;
          })
          .map((msg) => {
            const parsed = this.parseMessageContent(msg.text);
            const isSenderMe = currentUserId && msg.sender_id
              ? String(msg.sender_id).trim().toLowerCase() === String(currentUserId).trim().toLowerCase()
              : false;
            return {
              id: String(msg.id),
              sender: isSenderMe ? 'me' : 'seller',
              sender_id: msg.sender_id ? String(msg.sender_id) : null,
              text: parsed.text,
              imageUrl: parsed.imageUrl,
              read: Boolean(msg.read),
              createdAt: msg.created_at || new Date().toISOString(),
              time: this.formatTimeAmPm(msg.created_at),
            };
          });

        const cacheEntry = { timestamp: Date.now(), data: formatted };
        setBoundedCache(messagesCache, reqKey, cacheEntry, 30);
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(`srmart_msgs_${conversationId}`, JSON.stringify(cacheEntry));
          }
        } catch (e) { }
        return formatted;
      } catch (err) {
        console.warn('Error fetching Supabase messages, checking cache:', err);
        try {
          const list = this.getStoredConversations(currentUserId);
          const found = list.find((c) => String(c.id) === String(conversationId));
          if (found && Array.isArray(found.messages)) {
            const unsentIds = this.getUnsentMessageIds();
            return found.messages.filter((m) => {
              if (!m) return false;
              if (unsentIds.has(String(m.id))) return false;
              if (m.clientMsgId && unsentIds.has(String(m.clientMsgId))) return false;
              const raw = (m.text || '').trim();
              if (raw === '[UNSENT]' || raw.startsWith?.('[UNSENT]')) return false;
              return true;
            });
          }
        } catch (e) { }
        return [];
      } finally {
        inFlightMessagesReq.delete(reqKey);
      }
    })();

    inFlightMessagesReq.set(reqKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Create or fetch existing conversation thread for an item
   */
  async createOrGetConversation(listing, buyerId) {
    if (!isSupabaseConfigured || !listing || !buyerId) return null;

    let listingUuid = listing.id;
    let sellerUuid = listing.seller?.id || listing.seller_id;

    // Look up actual listing row from Supabase only if UUIDs are missing or need slug resolution
    const hasValidListingUuid = listingUuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(listingUuid));
    const hasValidSellerUuid = sellerUuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(sellerUuid));

    if (!hasValidListingUuid || !hasValidSellerUuid) {
      try {
        const queryTerm = listingUuid || listing.slug || listing.id;
        if (queryTerm) {
          const isQueryUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(queryTerm));
          let query = supabase.from('listings').select('id, seller_id');
          if (isQueryUuid) {
            query = query.or(`id.eq.${queryTerm},slug.eq.${queryTerm}`);
          } else {
            query = query.eq('slug', String(queryTerm));
          }
          const { data: dbItem } = await query.maybeSingle();

          if (dbItem?.id) {
            listingUuid = dbItem.id;
            if (dbItem.seller_id) sellerUuid = dbItem.seller_id;
          }
        }

        if (!sellerUuid && listingUuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(listingUuid))) {
          const { data: itemData } = await supabase.from('listings').select('seller_id').eq('id', listingUuid).maybeSingle();
          if (itemData?.seller_id) sellerUuid = itemData.seller_id;
        }
      } catch (e) {
        console.warn('Listing lookup notice:', e);
      }
    }

    let activeBuyerId = buyerId;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.user?.id) {
        activeBuyerId = sessionData.session.user.id;
      }
    } catch (e) { }

    if (sellerUuid && String(sellerUuid) === String(activeBuyerId)) {
      return `self-chat-${listingUuid || listing.id}`;
    }

    const canQuerySupabase =
      listingUuid &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(listingUuid)) &&
      activeBuyerId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(activeBuyerId));

    if (!canQuerySupabase) {
      return `local-conv-${listing.id}-${activeBuyerId}`;
    }

    try {
      // 1. Check if conversation already exists
      const { data: existing } = await supabase
        .from('conversations')
        .select('id')
        .eq('listing_id', listingUuid)
        .eq('buyer_id', activeBuyerId)
        .maybeSingle();

      if (existing?.id) {
        return existing.id;
      }

      // Self-heal: ensure buyer profile exists in public.profiles to satisfy FK constraint
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user) {
          await authService.ensureProfile(sessionData.session.user);
        }
      } catch (e) { }

      // 2. Create new conversation
      logger.debug('[CHAT] Creating conversation:', { listing_id: listingUuid, buyer_id: activeBuyerId, seller_id: sellerUuid });
      let { data, error } = await supabase
        .from('conversations')
        .insert({
          listing_id: listingUuid,
          buyer_id: activeBuyerId,
          seller_id: sellerUuid || null,
          last_message: null,
        })
        .select('id')
        .single();

      if (error) {
        // If error was 23503 (foreign key constraint - missing profile), self-heal profile and retry insert
        if (error.code === '23503' || error.message?.includes('foreign key') || error.message?.includes('profiles')) {
          try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (sessionData?.session?.user) {
              await authService.ensureProfile(sessionData.session.user);
              const retryConv = await supabase
                .from('conversations')
                .insert({
                  listing_id: listingUuid,
                  buyer_id: activeBuyerId,
                  seller_id: sellerUuid || null,
                  last_message: null,
                })
                .select('id')
                .single();
              if (retryConv.data?.id) {
                data = retryConv.data;
                error = null;
              }
            }
          } catch (retryFkErr) { }
        }
      }

      if (error) {
        // If conflict or concurrent insert:
        const { data: retryExisting } = await supabase
          .from('conversations')
          .select('id')
          .eq('listing_id', listingUuid)
          .eq('buyer_id', activeBuyerId)
          .maybeSingle();
        if (retryExisting?.id) return retryExisting.id;

        logger.error('[CHAT] Conversation INSERT FAILED:', error.code, error.message);
        return `local-conv-${listingUuid || listing.id}-${activeBuyerId}`;
      }

      logger.debug('[CHAT] Conversation created OK:', data.id);
      return data.id;
    } catch (err) {
      console.warn('Error in createOrGetConversation, using local ID:', err);
      return `local-conv-${listingUuid || listing.id}-${activeBuyerId}`;
    }
  },


  /**
   * Self-heal: push device-only (non-UUID) conversations to Supabase so they appear on every device.
   * Only conversations where the current user is the buyer can be created (RLS), and only the
   * current user's own messages can be replayed (RLS sender_id = auth.uid()).
   */
  async syncLocalConversationsToServer(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId)) || this._syncingLocal) return;
    this._syncingLocal = true;
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    try {
      let syncedMap = {};
      try { syncedMap = JSON.parse(localStorage.getItem('srmart_synced_local_convs') || '{}') || {}; } catch (e) { }

      let list = this.getStoredConversations(userId);
      if (!Array.isArray(list) || list.length === 0) return;

      const uid = String(userId);
      const candidates = list.filter((c) => {
        if (!c || !c.id || !c.productId) return false;
        const idStr = String(c.id);
        if (uuidRe.test(idStr) || idStr.startsWith('self-chat-') || syncedMap[idStr]) return false;
        if (String(c.buyerId || '') !== uid) return false;
        return Array.isArray(c.messages) && c.messages.some((m) => m && (m.sender === 'me' || String(m.sender_id) === uid));
      });
      if (candidates.length === 0) return;

      const unsentIds = this.getUnsentMessageIds();
      let sentMsgIds = new Set();
      try { sentMsgIds = new Set(JSON.parse(localStorage.getItem('srmart_synced_local_msgs') || '[]') || []); } catch (e) { }
      if (!this._localSyncFailures) this._localSyncFailures = new Map();
      let pushedAny = false;

      for (const conv of candidates) {
        const localId = String(conv.id);
        const lastFail = this._localSyncFailures.get(localId);
        if (lastFail && Date.now() - lastFail < 120000) continue; // back off 2 min on failure
        try {
          const newId = await this.createOrGetConversation(
            { id: conv.productId, seller_id: conv.sellerId, seller: { id: conv.sellerId } },
            uid
          );
          if (!newId || !uuidRe.test(String(newId))) {
            this._localSyncFailures.set(localId, Date.now());
            continue;
          }

          const myMsgs = (conv.messages || [])
            .filter((m) => m && (m.sender === 'me' || String(m.sender_id) === uid))
            .filter((m) => {
              if (!m) return false;
              const strId = String(m.id || '');
              const clientKey = String(m.clientMsgId || '');
              if (unsentIds.has(strId) || unsentIds.has(clientKey)) return false;
              const raw = (m.text || '').trim();
              if (raw === '[UNSENT]' || raw.startsWith('[UNSENT]')) return false;
              return true;
            })
            .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

          // Fetch already existing server messages to guarantee zero duplicate sends
          let serverMsgs = [];
          try {
            const { data: sm } = await supabase.from('messages').select('id, text, sender_id').eq('conversation_id', newId).limit(100);
            serverMsgs = sm || [];
          } catch (e) { }

          let ok = true;
          for (const m of myMsgs) {
            const key = String(m.clientMsgId || m.id);
            if (sentMsgIds.has(key)) continue;
            if (unsentIds.has(key)) continue;
            if (!m.text && !m.imageUrl) continue;

            const alreadyOnServer = serverMsgs.some((s) => {
              if (String(s.id) === key) return true;
              const parsed = this.parseMessageContent(s.text);
              return String(s.sender_id) === uid && (parsed.text === m.text || s.text === m.text);
            });

            if (alreadyOnServer) {
              sentMsgIds.add(key);
              continue;
            }

            const res = await this.sendMessage(newId, uid, m.text || '', m.imageUrl || null, null, key);
            if (!res) { ok = false; break; }
            sentMsgIds.add(key);
            pushedAny = true;
            try { localStorage.setItem('srmart_synced_local_msgs', JSON.stringify(Array.from(sentMsgIds))); } catch (e) { }
          }
          if (ok) {
            syncedMap[localId] = String(newId);
            this._localSyncFailures.delete(localId);
            try { localStorage.setItem('srmart_synced_local_convs', JSON.stringify(syncedMap)); } catch (e) { }
          } else {
            this._localSyncFailures.set(localId, Date.now());
          }
        } catch (convErr) {
          this._localSyncFailures.set(localId, Date.now());
          console.warn('[CHAT] Local conversation sync notice:', convErr);
        }
      }

      // Drop synced local copies from cache; the server copy replaces them
      try {
        const fresh = this.getStoredConversations(userId);
        const cleaned = fresh.filter((c) => !(c && c.id && syncedMap[String(c.id)]));
        this.setStoredConversations(userId, cleaned);
      } catch (e) { }

      // Instantly refresh inboxes in this browser once pushed chats exist on the server
      if (pushedAny) {
        this.broadcastSync({ type: 'SYNC_CONVERSATIONS' });
      }
    } finally {
      this._syncingLocal = false;
    }
  },

  /**
   * Send a text and/or image message in a conversation thread
   */
  async sendMessage(conversationId, senderId, text = '', imageUrl = null, convMeta = null, customMsgId = null) {
    if (!conversationId) return null;

    const trimmedText = text ? text.trim() : '';
    const visibleText = trimmedText.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim();
    let dbText = visibleText ? trimmedText : '';

    if (imageUrl) {
      dbText = `[IMAGE: ${imageUrl}]${visibleText ? ' ' + trimmedText : ''}`;
    }

    if (!dbText) return null;
    if (Array.from(dbText).length > 2000) {
      logger.warn('[CHAT] Rejected message exceeding 2000-char database limit:', Array.from(dbText).length);
      return null;
    }
    if (customMsgId && this.isMessageUnsent(customMsgId)) return null;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(conversationId));

    if (isSupabaseConfigured && (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      throw new Error("You're offline. Message saved as failed and can be retried when reconnected.");
    }

    if (!isSupabaseConfigured) {
      const parsed = this.parseMessageContent(dbText);
      const fallbackMsg = {
        id: customMsgId || ((typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`),
        clientMsgId: customMsgId,
        sender: 'me',
        sender_id: senderId,
        text: parsed.text,
        imageUrl: parsed.imageUrl,
        read: false,
        createdAt: new Date().toISOString(),
        time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
      };

      try {
        const list = this.getStoredConversations(senderId);
        const convIdx = list.findIndex((c) => String(c.id) === String(conversationId));
        if (convIdx >= 0) {
          const conv = list[convIdx];
          const msgs = conv.messages || [];
          if (!msgs.some((m) => String(m.id) === String(fallbackMsg.id) || (fallbackMsg.clientMsgId && m.clientMsgId === fallbackMsg.clientMsgId))) {
            conv.messages = [...msgs, fallbackMsg];
          }
          conv.lastMessage = fallbackMsg.imageUrl ? (fallbackMsg.text ? `📷 Photo: ${fallbackMsg.text}` : '📷 Photo') : (fallbackMsg.text || '');
          conv.lastTime = fallbackMsg.time;
          list[convIdx] = conv;
        }
        this.setStoredConversations(senderId, list);
      } catch (e) { }
      return fallbackMsg;
    }

    if (!isUuid) {
      throw new Error('Unable to reach this chat thread right now. Please check your connection and try again.');
    }

    try {
      // 1. Ensure sender_id matches active authenticated Supabase user session to satisfy RLS
      let activeSenderId = senderId;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user?.id) {
          activeSenderId = sessionData.session.user.id;
        }
      } catch (e) { }

      // Pre-verify conversation still exists (e.g. if empty conversation was deleted after only-message unsend)
      // so we resolve/recreate BEFORE inserting and never trigger a 403/42501 RLS error.
      if (isUuid) {
        try {
          const { data: preConvRow } = await supabase
            .from('conversations')
            .select('id')
            .eq('id', conversationId)
            .maybeSingle();

          if (!preConvRow) {
            const storedConvs = this.getStoredConversations(activeSenderId);
            const cachedConv = storedConvs.find((c) => c && String(c.id) === String(conversationId));
            let sessionMeta = null;
            try {
              if (typeof sessionStorage !== 'undefined') {
                const rawMeta = sessionStorage.getItem(`srmart_conv_meta_${conversationId}`);
                if (rawMeta) sessionMeta = JSON.parse(rawMeta);
              }
            } catch { }
            const listingId =
              convMeta?.productId ||
              convMeta?.listingId ||
              convMeta?.listing_id ||
              cachedConv?.productId ||
              cachedConv?.listing_id ||
              sessionMeta?.productId ||
              sessionMeta?.listing_id ||
              null;
            const sellerId =
              convMeta?.sellerId ||
              convMeta?.seller_id ||
              cachedConv?.sellerId ||
              cachedConv?.seller_id ||
              sessionMeta?.sellerId ||
              sessionMeta?.seller_id ||
              null;
            const buyerId =
              convMeta?.buyerId ||
              convMeta?.buyer_id ||
              cachedConv?.buyerId ||
              cachedConv?.buyer_id ||
              sessionMeta?.buyerId ||
              sessionMeta?.buyer_id ||
              activeSenderId;

            if (listingId && sellerId && buyerId && String(sellerId).toLowerCase() !== String(buyerId).toLowerCase()) {
              const recreatedId = await this.createOrGetConversation(
                { id: listingId, seller_id: sellerId, seller: { id: sellerId } },
                buyerId
              );
              if (recreatedId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(recreatedId))) {
                conversationId = recreatedId;
              }
            }
          }
        } catch (preErr) {
          logger.warn('[CHAT] Pre-check conversation notice:', preErr);
        }
      }

      // Insert message
      logger.debug('[CHAT] Sending message to conv:', conversationId, 'sender:', activeSenderId);
      const insertPayload = {
        conversation_id: conversationId,
        sender_id: activeSenderId,
        text: dbText,
      };
      if (customMsgId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(customMsgId))) {
        insertPayload.id = customMsgId;
      }

      let msgData = null;

      const { data: inserted, error: msgError } = await supabase
        .from('messages')
        .insert(insertPayload)
        .select('id, conversation_id, sender_id, text, created_at, read')
        .single();

      if (msgError) {
        // If conversation was deleted (e.g. after unsending its only message), recreate/resolve it cleanly before retrying
        const isRlsOrMissingConv =
          msgError.code === '42501' ||
          msgError.code === '23503' ||
          msgError.message?.toLowerCase?.().includes('permission') ||
          msgError.message?.toLowerCase?.().includes('row-level security') ||
          msgError.message?.toLowerCase?.().includes('conversations');

        if (isRlsOrMissingConv) {
          try {
            const { data: existingConvRow } = await supabase
              .from('conversations')
              .select('id')
              .eq('id', conversationId)
              .maybeSingle();

            if (!existingConvRow) {
              const storedConvs = this.getStoredConversations(activeSenderId);
              const cachedConv = storedConvs.find((c) => c && String(c.id) === String(conversationId));
              let sessionMeta = null;
              try {
                if (typeof sessionStorage !== 'undefined') {
                  const rawMeta = sessionStorage.getItem(`srmart_conv_meta_${conversationId}`);
                  if (rawMeta) sessionMeta = JSON.parse(rawMeta);
                }
              } catch { }
              const listingId =
                convMeta?.productId ||
                convMeta?.listingId ||
                convMeta?.listing_id ||
                cachedConv?.productId ||
                cachedConv?.listing_id ||
                sessionMeta?.productId ||
                sessionMeta?.listing_id ||
                null;
              const sellerId =
                convMeta?.sellerId ||
                convMeta?.seller_id ||
                cachedConv?.sellerId ||
                cachedConv?.seller_id ||
                sessionMeta?.sellerId ||
                sessionMeta?.seller_id ||
                null;
              const buyerId =
                convMeta?.buyerId ||
                convMeta?.buyer_id ||
                cachedConv?.buyerId ||
                cachedConv?.buyer_id ||
                sessionMeta?.buyerId ||
                sessionMeta?.buyer_id ||
                activeSenderId;

              if (listingId && sellerId && buyerId && String(sellerId).toLowerCase() !== String(buyerId).toLowerCase()) {
                const recreatedId = await this.createOrGetConversation(
                  { id: listingId, seller_id: sellerId, seller: { id: sellerId } },
                  buyerId
                );
                if (recreatedId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(recreatedId))) {
                  conversationId = recreatedId;
                  insertPayload.conversation_id = recreatedId;
                  const { data: recreatedMsg, error: recreatedErr } = await supabase
                    .from('messages')
                    .insert(insertPayload)
                    .select('id, conversation_id, sender_id, text, created_at, read')
                    .single();
                  if (!recreatedErr && recreatedMsg) {
                    msgData = recreatedMsg;
                  }
                }
              }
            }
          } catch (recreateErr) {
            logger.warn('[CHAT] Recreate deleted conversation notice:', recreateErr);
          }
        }

        // If error was foreign key constraint (sender_id not in profiles), self-heal profile and retry!
        if (!msgData && (msgError.code === '23503' || msgError.message?.includes('foreign key') || msgError.message?.includes('profiles'))) {
          try {
            const { data: sessionData } = await supabase.auth.getSession();
            if (sessionData?.session?.user) {
              await authService.ensureProfile(sessionData.session.user);
              const { data: fkRetryData, error: fkRetryErr } = await supabase
                .from('messages')
                .insert(insertPayload)
                .select('id, conversation_id, sender_id, text, created_at, read')
                .single();
              if (!fkRetryErr && fkRetryData) {
                msgData = fkRetryData;
              }
            }
          } catch (e) { }
        }

        // If error was primary key conflict, retrieve existing message or retry with server-generated ID
        if (!msgData && insertPayload.id) {
          if (msgError.code === '23505') {
            try {
              const { data: existingById } = await supabase
                .from('messages')
                .select('id, conversation_id, sender_id, text, created_at, read')
                .eq('id', insertPayload.id)
                .maybeSingle();
              if (existingById?.id) {
                msgData = existingById;
              }
            } catch (e) { }
          }

          if (!msgData) {
            delete insertPayload.id;
            const { data: retryInserted, error: retryError } = await supabase
              .from('messages')
              .insert(insertPayload)
              .select('id, conversation_id, sender_id, text, created_at, read')
              .single();
            if (retryError) {
              logger.warn('[CHAT] Message INSERT retry FAILED, falling back to local persistence:', retryError);
            } else {
              msgData = retryInserted;
            }
          }
        } else if (!msgData) {
          logger.warn('[CHAT] Message INSERT FAILED, falling back to local persistence:', msgError);
        }
      } else {
        msgData = inserted;
      }

      if (!msgData) {
        throw new Error(normalizeError(msgError || new Error("Couldn't send message"), 'chat').message);
      }

      // If the user unsent this message while the DB insert was in-flight, permanently delete it immediately
      if ((customMsgId && this.isMessageUnsent(customMsgId)) || (msgData?.id && this.isMessageUnsent(msgData.id))) {
        if (msgData?.id) {
          this.rememberUnsentMessageId(msgData.id);
          try {
            await supabase.from('messages').delete().eq('id', msgData.id);
          } catch (e) { }
          try {
            await supabase.rpc('unsend_message', {
              p_message_id: msgData.id,
              p_conversation_id: isUuid ? conversationId : null,
              p_text: dbText,
            });
          } catch (e) { }
        }
        return null;
      }

      const lastMsgSnippet = imageUrl
        ? (trimmedText ? `📷 Photo: ${trimmedText}` : '📷 Photo')
        : trimmedText;

      // Preserve existing unsent IDs in conversations.last_message and ensure convMeta has participants
      let existingUnsentIds = new Set();
      if (!convMeta?.sellerId || !convMeta?.buyerId || !convMeta?.recipientId) {
        try {
          const { data: convData } = await supabase
            .from('conversations')
            .select('buyer_id, seller_id, last_message')
            .eq('id', conversationId)
            .maybeSingle();
          if (convData) {
            if (convData.last_message) {
              const decoded = this.decodeConversationLastMessage(convData.last_message);
              existingUnsentIds = decoded.unsentIds;
            }
            const otherUser = String(activeSenderId) === String(convData.seller_id) ? convData.buyer_id : convData.seller_id;
            convMeta = {
              ...(convMeta || {}),
              sellerId: convData.seller_id,
              buyerId: convData.buyer_id,
              recipientId: convMeta?.recipientId || otherUser,
              participantIds: [convData.buyer_id, convData.seller_id].filter(Boolean),
            };
          }
        } catch (e) { }
      }

      const encodedLastMsg = this.encodeConversationLastMessage(lastMsgSnippet);
      const nowIso = msgData.created_at || new Date().toISOString();

      // Broadcast instant real-time new message over WebSocket channel IMMEDIATELY with guaranteed recipientId and latest metadata
      try {
        this.broadcastNewMessage(conversationId, msgData, {
          ...(convMeta || {}),
          clientMsgId: customMsgId,
          lastMessage: lastMsgSnippet,
          lastMessageAt: nowIso,
        });
      } catch (broadcastErr) {
        console.warn('[REALTIME] broadcast notice:', broadcastErr);
      }

      // Update conversation last message timestamp safely in background/concurrently
      supabase
        .from('conversations')
        .update({
          last_message: encodedLastMsg,
          last_message_at: nowIso,
        })
        .eq('id', conversationId)
        .then(() => { })
        .catch((updateErr) => {
          console.warn('Last message update notice:', updateErr);
        });

      const parsed = this.parseMessageContent(msgData.text);
      this.invalidateConversationsCache(activeSenderId);

      return {
        id: String(msgData.id),
        conversation_id: msgData.conversation_id || conversationId,
        clientMsgId: customMsgId || String(msgData.id),
        sender: 'me',
        sender_id: activeSenderId,
        text: parsed.text,
        imageUrl: parsed.imageUrl,
        read: Boolean(msgData.read),
        createdAt: msgData.created_at || new Date().toISOString(),
        time: this.formatTimeAmPm(msgData.created_at),
      };
    } catch (err) {
      console.error('[CHAT] sendMessage FAILED:', err?.code || err?.message || err);
      throw err;
    }
  },

  /**
   * Universal chat sync dispatcher:
   * 1. Delivers across tabs/windows via HTML5 BroadcastChannel
   * 2. Delivers synchronously within the current tab/window via CustomEvent
   */
  broadcastSync(payload) {
    if (!payload) return;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const bc = new BroadcastChannel('srmart_chat_sync_channel');
        bc.postMessage(payload);
        bc.close();
      }
    } catch (e) { }
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('srmart_chat_sync', { detail: payload }));
      }
    } catch (e) { }
  },

  /**
   * Channel management helpers for Realtime WebSocket messaging
   */
  async ensureRealtimeAuth() {
    if (!supabase || typeof supabase.realtime?.setAuth !== 'function') return;
    try {
      const now = Date.now();
      if (this._lastRealtimeAuthAt && (now - this._lastRealtimeAuthAt) < 30000) {
        return;
      }
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        if (this._lastRealtimeAuthToken !== data.session.access_token || !this._lastRealtimeAuthAt || (now - this._lastRealtimeAuthAt) >= 30000) {
          await supabase.realtime.setAuth(data.session.access_token);
          this._lastRealtimeAuthToken = data.session.access_token;
        }
        this._lastRealtimeAuthAt = Date.now();
      }
    } catch (e) { }
  },

  getOrCreateChannel(conversationId) {
    if (!isSupabaseConfigured || !conversationId) return null;
    this.ensureRealtimeAuth().catch(() => { });
    const channelName = `chat_${conversationId}`;
    const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
    const existing = all.find((c) => c.topic === `realtime:${channelName}` || c.topic === channelName);
    if (existing) return existing;
    return supabase.channel(channelName, {
      config: {
        private: true,
        broadcast: { self: false },
      },
    });
  },

  getOrCreateUserChannel(userId) {
    if (!isSupabaseConfigured || !userId) return null;
    this.ensureRealtimeAuth().catch(() => { });
    const channelName = `user_inbox_${userId}`;
    const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
    const existing = all.find((c) => c.topic === `realtime:${channelName}` || c.topic === channelName);
    if (existing) return existing;
    return supabase.channel(channelName, {
      config: {
        private: true,
        broadcast: { self: false },
      },
    });
  },

  sendBroadcast(channel, event, payload) {
    if (!channel) return;
    this.ensureRealtimeAuth().catch(() => { });

    const sendViaHttp = (attempts = 0) => {
      if (typeof channel.httpSend !== 'function') return false;
      Promise.resolve(this.ensureRealtimeAuth())
        .catch(() => {})
        .then(() => channel.httpSend(event, payload))
        .then((res) => {
          if ((res === 'timed out' || res === 'error') && attempts < 2) {
            setTimeout(() => sendViaHttp(attempts + 1), 200);
          }
        })
        .catch((err) => {
          if (attempts < 2) {
            setTimeout(() => sendViaHttp(attempts + 1), 200);
          } else {
            logger.warn('[REALTIME] httpSend failed:', err?.message || err);
          }
        });
      return true;
    };

    if (channel.state === 'joined' || channel.state === 'subscribed') {
      try {
        channel.send({
          type: 'broadcast',
          event,
          payload,
        }).then((res) => {
          if (res === 'timed out' || res === 'error') {
            sendViaHttp(0);
          }
        }).catch(() => {
          sendViaHttp(0);
        });
      } catch {
        sendViaHttp(0);
      }
      return;
    }

    // Use HTTP Broadcast directly when channel is not joined (especially private user_inbox_<otherId>
    // channels which the sender cannot subscribe to due to realtime_inbox_select_policy).
    if (sendViaHttp(0)) return;
  },

  /**
   * Broadcast real-time new message event across WebSocket channel and local tabs
   */
  broadcastNewMessage(conversationId, msgRow, convMeta = null) {
    if (!conversationId || !msgRow) return;

    // A new message has arrived; invalidate any temporary read suppression & cached messages
    try {
      this.recentlyReadConvMap.delete(String(conversationId));
      this.invalidateMessagesCache(conversationId);
    } catch (e) { }

    const payload = {
      newMsgRow: msgRow,
      conversationId: String(conversationId),
      ...(convMeta || {}),
    };

    // 1. Cross-tab and same-window instant local sync
    this.broadcastSync({
      type: 'NEW_CHAT_MESSAGE',
      conversationId: String(conversationId),
      message: msgRow,
      ...payload,
    });

    if (!isSupabaseConfigured) return;

    try {
      // 2. Broadcast on the conversation channel (active chat view)
      const convChannel = this.getOrCreateChannel(conversationId);
      this.sendBroadcast(convChannel, 'new_message', payload);

      // 3. Broadcast to recipient's private inbox channel (for instant badge, notifications, and inbox update)
      const targetUserIds = new Set();
      if (convMeta?.recipientId) targetUserIds.add(String(convMeta.recipientId));
      if (convMeta?.recipient_id) targetUserIds.add(String(convMeta.recipient_id));
      if (Array.isArray(convMeta?.participantIds)) {
        convMeta.participantIds.forEach((pid) => pid && targetUserIds.add(String(pid)));
      }
      if (Array.isArray(convMeta?.participant_ids)) {
        convMeta.participant_ids.forEach((pid) => pid && targetUserIds.add(String(pid)));
      }
      const sId = convMeta?.sellerId || convMeta?.seller_id;
      const bId = convMeta?.buyerId || convMeta?.buyer_id;
      if (sId && bId) {
        const otherId = String(msgRow.sender_id) === String(sId) ? bId : sId;
        if (otherId) targetUserIds.add(String(otherId));
      }
      // Also notify the SENDER's own inbox so their other devices update in realtime.
      // broadcast.self=false prevents the sending tab from receiving its own echo.
      if (msgRow.sender_id) targetUserIds.add(String(msgRow.sender_id));

      targetUserIds.forEach((uid) => {
        const userChannel = this.getOrCreateUserChannel(uid);
        this.sendBroadcast(userChannel, 'new_message', payload);
      });
    } catch (err) {
      logger.warn('[REALTIME] Broadcast new message notice:', err?.message || err);
    }
  },

  /**
   * Broadcast real-time message deletion event across WebSocket channel and local tabs
   */
  broadcastUnsend(conversationId, messageId, newLastMsg = '', hasRemaining = false, recipientId = null, participantIds = [], newLastTime = null, unreadCount = null, targetText = null) {
    if (!messageId && !targetText) return;

    const payload = {
      messageId: messageId ? String(messageId) : null,
      conversationId: conversationId ? String(conversationId) : null,
      lastMessage: newLastMsg,
      lastTime: newLastTime,
      hasRemaining: Boolean(hasRemaining),
      unreadCount: typeof unreadCount === 'number' ? unreadCount : null,
      targetText: targetText || null,
    };

    // Cross-tab and same-window broadcast
    this.broadcastSync({
      type: 'UNSEND_MESSAGE',
      ...payload,
    });

    if (!isSupabaseConfigured) return;

    try {
      // 1. Broadcast securely on the conversation-specific channel
      if (conversationId) {
        const convChannel = this.getOrCreateChannel(conversationId);
        this.sendBroadcast(convChannel, 'unsend_message', payload);
      }

      // 2. Broadcast securely to the specific recipient's and participants' private inbox channels
      const targetUserIds = new Set();
      if (recipientId) targetUserIds.add(String(recipientId));
      if (Array.isArray(participantIds)) {
        participantIds.forEach((pid) => pid && targetUserIds.add(String(pid)));
      }

      targetUserIds.forEach((uid) => {
        const userChannel = this.getOrCreateUserChannel(uid);
        this.sendBroadcast(userChannel, 'unsend_message', payload);
      });
    } catch (err) {
      console.warn('Realtime unsend broadcast notice:', err);
    }
  },

  /**
   * Unsend/delete a message sent by current user
   */
  async unsendMessage(messageId, currentUserId, fallbackConvId = null, initialRecipientId = null, initialParticipantIds = [], passedUniqueIds = [], passedMsg = null) {
    if (!messageId) return false;

    const isLocalFailedOnly = Boolean(passedMsg?.failed);
    if (isSupabaseConfigured && !isLocalFailedOnly && typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error("You're offline. Reconnect to unsend this message.");
    }

    const strId = String(messageId);
    const idList = [strId, ...(Array.isArray(passedUniqueIds) ? passedUniqueIds : [])];
    if (passedMsg) {
      if (passedMsg.id) idList.push(String(passedMsg.id));
      if (passedMsg.clientMsgId) idList.push(String(passedMsg.clientMsgId));
    }
    const idsToDelete = new Set(idList.filter(Boolean));

    let activeAuthId = currentUserId;
    if (isSupabaseConfigured) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user?.id) {
          activeAuthId = sessionData.session.user.id;
        }
      } catch (e) { }
    }

    let convId = fallbackConvId || passedMsg?.conversation_id || null;
    if (convId && (String(convId).startsWith('draft-') || String(convId).startsWith('local-'))) {
      try {
        const synced = JSON.parse(localStorage.getItem('srmart_synced_local_convs') || '{}');
        if (synced[convId]) {
          convId = synced[convId];
        }
      } catch (e) { }
    }
    if ((!convId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId))) && passedMsg?.productId) {
      try {
        const { data: cData } = await supabase
          .from('conversations')
          .select('id')
          .eq('listing_id', passedMsg.productId)
          .maybeSingle();
        if (cData?.id) {
          convId = cData.id;
        }
      } catch (e) { }
    }

    let recipientId = initialRecipientId;
    let participantIds = Array.isArray(initialParticipantIds) ? [...initialParticipantIds] : [];
    let targetMessageText = passedMsg?.text || null;
    if (passedMsg?.imageUrl) {
      targetMessageText = `[IMAGE: ${passedMsg.imageUrl}]${passedMsg.text ? ' ' + passedMsg.text : ''}`;
    }
    let targetSenderId = passedMsg?.sender_id || null;

    if (targetMessageText) {
      this.rememberUnsentMessageText(targetMessageText);
    }

    // 1. Immediately purge from persistent unsent cache & local/session storage so reload NEVER resurrects this message
    idsToDelete.forEach((id) => {
      this.rememberUnsentMessageId(id);
      this.purgeMessageFromAllCaches(id, activeAuthId || currentUserId, targetMessageText);
    });
    if (convId) {
      this.invalidateMessagesCache(convId);
    }

    if (isSupabaseConfigured) {
      // 2. Fetch message row BEFORE deleting only if metadata (convId / text / DB id) is incomplete
      let foundInDb = Boolean(
        convId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId)) &&
        targetMessageText &&
        passedMsg?.id &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(passedMsg.id))
      );
      try {
        const uuidCands = Array.from(idsToDelete).filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
        if (!foundInDb && uuidCands.length > 0) {
          const { data: targetMsgs } = await supabase
            .from('messages')
            .select('id, conversation_id, sender_id, text')
            .in('id', uuidCands)
            .limit(1);
          const targetMsg = Array.isArray(targetMsgs) ? targetMsgs[0] : null;
          if (targetMsg) {
            foundInDb = true;
            if (currentUserId && targetMsg.sender_id && String(targetMsg.sender_id) !== String(currentUserId)) {
              logger.warn('[SECURITY] Unauthorized unsend attempt: current user does not match sender');
              return false;
            }
            if (activeAuthId && targetMsg.sender_id && String(targetMsg.sender_id) !== String(activeAuthId)) {
              logger.warn('[SECURITY] Unauthorized unsend attempt: active session does not match sender');
              return false;
            }
            idsToDelete.clear();
            idsToDelete.add(String(targetMsg.id));
            if (!targetMessageText) targetMessageText = targetMsg.text;
            if (!targetSenderId) targetSenderId = targetMsg.sender_id;
            if (targetMsg.conversation_id && !convId) {
              convId = targetMsg.conversation_id;
            }
          }
        }

        // If not found by direct ID (e.g. clientMsgId passed), resolve by conversation & sender
        if (!foundInDb && convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId))) {
          try {
            const { data: convMsgs } = await supabase
              .from('messages')
              .select('id, conversation_id, sender_id, text, created_at')
              .eq('conversation_id', convId)
              .order('created_at', { ascending: false })
              .limit(50);

            if (Array.isArray(convMsgs) && convMsgs.length > 0) {
              let matched = convMsgs.find((m) => idsToDelete.has(String(m.id)));

              if (!matched && targetMessageText) {
                const tParsed = this.parseMessageContent(targetMessageText);
                const tTrimmed = (targetMessageText || '').trim();
                const tTextTrimmed = (tParsed.text || '').trim();
                matched = convMsgs.find((m) => {
                  const isSender = (!activeAuthId && !currentUserId)
                    ? true
                    : ((activeAuthId && String(m.sender_id) === String(activeAuthId)) || (currentUserId && String(m.sender_id) === String(currentUserId)));
                  if (!isSender) return false;
                  const mParsed = this.parseMessageContent(m.text);
                  const mTrimmed = (m.text || '').trim();
                  const mTextTrimmed = (mParsed.text || '').trim();
                  if (tParsed.imageUrl && mParsed.imageUrl) {
                    return tParsed.imageUrl === mParsed.imageUrl;
                  }
                  return (
                    (mTrimmed && tTrimmed && mTrimmed === tTrimmed) ||
                    (mTextTrimmed && tTextTrimmed && mTextTrimmed === tTextTrimmed)
                  );
                });
              }

              if (!matched && (passedMsg?.createdAt || passedMsg?.time)) {
                const pTime = new Date(passedMsg.createdAt || passedMsg.time).getTime();
                if (!isNaN(pTime)) {
                  matched = convMsgs.find((m) => {
                    const isSender = (activeAuthId && m.sender_id === activeAuthId) || (currentUserId && m.sender_id === currentUserId);
                    if (!isSender) return false;
                    const mTime = new Date(m.created_at).getTime();
                    return !isNaN(mTime) && Math.abs(pTime - mTime) <= 120000;
                  });
                }
              }

              if (matched) {
                idsToDelete.add(String(matched.id));
                if (!targetMessageText) targetMessageText = matched.text;
                if (!targetSenderId) targetSenderId = matched.sender_id;
              }
            }
          } catch (e) { }
        }

        // Conversation-scoped fallback content lookup if UUID ID wasn't matched yet
        if (targetMessageText && convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId)) && !Array.from(idsToDelete).some((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
          try {
            const tTrimmed = (targetMessageText || '').trim();
            if (tTrimmed) {
              let query = supabase
                .from('messages')
                .select('id, conversation_id, sender_id, text')
                .eq('conversation_id', convId)
                .eq('text', tTrimmed);
              if (activeAuthId || currentUserId) {
                query = query.eq('sender_id', activeAuthId || currentUserId);
              }
              const { data: textMatches } = await query
                .order('created_at', { ascending: false })
                .limit(1);
              if (Array.isArray(textMatches) && textMatches.length > 0) {
                textMatches.forEach((tm) => {
                  idsToDelete.add(String(tm.id));
                  if (!targetSenderId) targetSenderId = tm.sender_id;
                });
              }
            }
          } catch (e) { }
        }
      } catch (fetchErr) {
        logger.warn('[CHAT] Fetch target message notice:', fetchErr);
      }

      // Purge all resolved IDs and texts from caches as well
      idsToDelete.forEach((id) => this.purgeMessageFromAllCaches(id, activeAuthId || currentUserId, targetMessageText));

      // Authorization check: log warning if IDs mismatch, but proceed with server deletion
      // (Postgres RLS and the SECURITY DEFINER RPC enforce sender ownership directly)
      if (targetSenderId && (activeAuthId || currentUserId)) {
        const msgSender = String(targetSenderId).trim().toLowerCase();
        const sessionUser = String(activeAuthId || '').trim().toLowerCase();
        const fallbackUser = String(currentUserId || '').trim().toLowerCase();
        if (sessionUser && fallbackUser && msgSender !== sessionUser && msgSender !== fallbackUser) {
          logger.warn('[SECURITY] Potential sender ID mismatch, deferring authorization to Postgres RLS');
        }
      }

      // Resolve conversation and participants if not fully provided
      if (convId && (!recipientId || participantIds.length < 2)) {
        try {
          const { data: convData } = await supabase
            .from('conversations')
            .select('buyer_id, seller_id')
            .eq('id', convId)
            .maybeSingle();

          if (convData) {
            participantIds = [convData.buyer_id, convData.seller_id].filter(Boolean);
            const myIdStr = String(activeAuthId || currentUserId || '').trim().toLowerCase();
            const isSellerMe = myIdStr === String(convData.seller_id).trim().toLowerCase();
            recipientId = isSellerMe ? convData.buyer_id : convData.seller_id;
          }
        } catch (e) { }
      }
    }

    // 3. Extract image attachment path (delete from storage non-blocking after DB delete + broadcast so live unsend is instant)
    let imgUrlToDelete = null;
    if (targetMessageText) {
      try {
        const rawMatch = String(targetMessageText).match(/\[IMAGE:\s*([^\]]+)\]/);
        const parsed = this.parseMessageContent(targetMessageText);
        imgUrlToDelete = (parsed && parsed.imageUrl) ? parsed.imageUrl : (rawMatch ? rawMatch[1].trim() : null);
      } catch (storageErr) { }
    }

    // 4. Calculate remaining messages, snippet, unread count, and start primary DELETE in parallel
    let newLastMsg = '';
    let newLastTime = null;
    let hasRemaining = false;
    let recipientUnreadCount = 0;
    let parallelDeleteDone = false;
    let parallelDeleteErr = null;
    let parallelDeleteUuid = null;

    if (isSupabaseConfigured && convId) {
      try {
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const excludedIds = new Set(Array.from(idsToDelete).map((x) => String(x)));
        const firstUuidExclude = Array.from(excludedIds).find((x) => uuidRegex.test(x)) || (uuidRegex.test(strId) ? strId : null);
        parallelDeleteUuid = firstUuidExclude;

        let remQuery = supabase
          .from('messages')
          .select('id, text, created_at, read, sender_id')
          .eq('conversation_id', convId)
          .neq('text', '[UNSENT]')
          .not('text', 'like', '[UNSENT]%')
          .order('created_at', { ascending: false })
          .limit(10);
        if (firstUuidExclude) {
          remQuery = remQuery.neq('id', firstUuidExclude);
        }
        let cntQuery = null;
        if (recipientId) {
          cntQuery = supabase
            .from('messages')
            .select('id', { count: 'exact', head: true })
            .eq('conversation_id', convId)
            .eq('read', false)
            .neq('sender_id', recipientId)
            .neq('text', '[UNSENT]')
            .not('text', 'like', '[UNSENT]%');
          if (firstUuidExclude) {
            cntQuery = cntQuery.neq('id', firstUuidExclude);
          }
        }
        const delPromise = firstUuidExclude
          ? supabase.from('messages').delete().eq('id', firstUuidExclude)
          : Promise.resolve({ skipped: true });

        const [remSettled, cntSettled, delSettled] = await Promise.allSettled([
          remQuery,
          cntQuery || Promise.resolve({ count: null }),
          delPromise,
        ]);
        const remainingRows = remSettled.status === 'fulfilled' ? remSettled.value?.data : null;
        const cntRes = cntSettled.status === 'fulfilled' ? cntSettled.value : { count: null };
        if (delSettled.status === 'fulfilled') {
          const dVal = delSettled.value;
          if (!dVal?.skipped) {
            if (dVal?.error) {
              parallelDeleteErr = dVal.error;
            } else {
              parallelDeleteDone = true;
            }
          }
        } else {
          parallelDeleteErr = delSettled.reason;
        }

        const remaining = (remainingRows || []).filter((m) => !excludedIds.has(String(m.id)) && !this.getUnsentMessageIds().has(String(m.id)));
        if (remaining.length > 0) {
          hasRemaining = true;
          const parsed = this.parseMessageContent(remaining[0].text);
          newLastMsg = parsed.imageUrl
            ? (parsed.text ? `📷 Photo: ${parsed.text}` : '📷 Photo')
            : (parsed.text || '');
          newLastTime = remaining[0].created_at;

          if (recipientId) {
            const count = cntRes?.count;
            if (typeof count === 'number' && excludedIds.size <= 1) {
              recipientUnreadCount = count;
            } else {
              recipientUnreadCount = remaining.filter((m) => !m.read && String(m.sender_id) !== String(recipientId)).length;
            }
          }
        }
      } catch (e) { }
    }

    // 5. Invalidate caches immediately (DB delete runs before remote broadcast so other devices never re-fetch a deleted row)
    if (activeAuthId) this.invalidateConversationsCache(activeAuthId);
    if (currentUserId) this.invalidateConversationsCache(currentUserId);
    if (Array.isArray(participantIds)) {
      participantIds.forEach((pid) => {
        if (pid) this.invalidateConversationsCache(pid);
      });
    }

    if (!isSupabaseConfigured) {
      this.broadcastUnsend(convId, strId, newLastMsg, hasRemaining, recipientId, participantIds, newLastTime, recipientUnreadCount, targetMessageText);
      return true;
    }

    try {
      // 6. PERMANENT DATABASE DELETION (Hard delete only, NO soft-delete)
      let deletedPrimary = parallelDeleteDone;
      let lastDeleteErr = parallelDeleteErr;
      let hasUuidCandidate = Boolean(parallelDeleteUuid);
      if (!deletedPrimary) {
        for (const delId of idsToDelete) {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(delId)) {
          hasUuidCandidate = true;
          // Direct DELETE on public.messages
          try {
            const { error: delErr } = await supabase
              .from('messages')
              .delete()
              .eq('id', delId);
            if (delErr) {
              lastDeleteErr = delErr;
              logger.warn('[CHAT] Supabase direct delete notice:', delErr.message);
            } else {
              deletedPrimary = true;
              logger.debug('[CHAT] Message deleted permanently from Supabase messages table:', delId);
              break;
            }
          } catch (delEx) {
            lastDeleteErr = delEx;
            logger.warn('[CHAT] Direct delete exception:', delEx);
          }

          // Server-side RPC unsend_message as secondary enforcement (SECURITY DEFINER)
          if (!deletedPrimary) {
            try {
              const { error: rpcErr } = await supabase.rpc('unsend_message', {
                p_message_id: delId,
                p_conversation_id: convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId)) ? convId : null,
                p_text: targetMessageText || null,
              });
              if (rpcErr) {
                lastDeleteErr = rpcErr;
                logger.warn('[CHAT] RPC unsend_message notice:', rpcErr);
              } else {
                deletedPrimary = true;
                break;
              }
            } catch (rpcEx) {
              lastDeleteErr = rpcEx;
            }
          }
        }
        }
      }

      if (hasUuidCandidate && !deletedPrimary && lastDeleteErr && !isLocalFailedOnly) {
        throw lastDeleteErr;
      }

      // Direct content deletion ONLY as backup if primary UUID deletion did not succeed
      if (!deletedPrimary && convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId))) {
        const textCandidates = new Set();
        if (targetMessageText) {
          textCandidates.add(targetMessageText);
          textCandidates.add(targetMessageText.trim());
          const parsed = this.parseMessageContent(targetMessageText);
          if (parsed.text) textCandidates.add(parsed.text.trim());
          if (parsed.imageUrl) textCandidates.add(parsed.imageUrl);
        }
        if (passedMsg?.text) {
          textCandidates.add(passedMsg.text);
          textCandidates.add(passedMsg.text.trim());
        }

        for (const candText of textCandidates) {
          if (!candText) continue;
          try {
            let delQuery = supabase
              .from('messages')
              .delete()
              .eq('conversation_id', convId)
              .eq('text', candText);
            if (activeAuthId || currentUserId) {
              delQuery = delQuery.eq('sender_id', activeAuthId || currentUserId);
            }
            await delQuery;
          } catch (delTxtErr) { }

          try {
            await supabase.rpc('unsend_message', {
              p_message_id: null,
              p_conversation_id: convId,
              p_text: candText,
            });
          } catch (rpcTxtErr) { }
        }
      }

      // 7. Update conversation last_message snippet (or delete empty conversation) BEFORE broadcasting
      // so recipient's getConversations() refresh never fetches stale last_message
      if (convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId))) {
        if (hasRemaining && newLastMsg) {
          await supabase
            .from('conversations')
            .update({
              last_message: newLastMsg,
              last_message_at: newLastTime,
            })
            .eq('id', convId)
            .then(() => { }, () => { });
        } else {
          // If no messages remain, delete the empty conversation completely or blank out last_message
          let deletedOk = false;
          try {
            const { error: delErr } = await supabase
              .from('conversations')
              .delete()
              .eq('id', convId);
            if (!delErr) deletedOk = true;
          } catch (delErr) {
            deletedOk = false;
          }
          if (!deletedOk) {
            await supabase
              .from('conversations')
              .update({
                last_message: '',
                last_message_at: null,
              })
              .eq('id', convId)
              .then(() => { }, () => { });
          }

          // Clean up stored conversations for all participants so local cache doesn't retain empty conversation
          if (Array.isArray(participantIds)) {
            participantIds.forEach((pid) => {
              if (pid) {
                try {
                  const stored = this.getStoredConversations(pid);
                  const filtered = stored.filter((c) => String(c.id) !== String(convId));
                  this.setStoredConversations(pid, filtered);
                } catch (e) { }
              }
            });
          }
        }
      }

      // Broadcast updated state after DB is consistent
      this.broadcastUnsend(convId, strId, newLastMsg, hasRemaining, recipientId, participantIds, newLastTime, recipientUnreadCount, targetMessageText);

      if (imgUrlToDelete) {
        deleteStorageFile(imgUrlToDelete, 'listing-images').catch((storageErr) => {
          logger.warn('[CHAT] Notice deleting unsent chat image from storage:', storageErr);
        });
      }

      if (convId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(convId))) {

        // Clean up unread notifications associated with this conversation
        if (!hasRemaining) {
          supabase
            .from('notifications')
            .delete()
            .eq('conversation_id', convId)
            .then(() => { })
            .catch(() => { });
        } else {
          supabase
            .from('notifications')
            .update({ read: true })
            .eq('conversation_id', convId)
            .then(() => { })
            .catch(() => { });
        }

        // Broadcast confirmation snippet to conversation channel and BOTH participants
        this.broadcastUnsend(convId, strId, newLastMsg, hasRemaining, recipientId, participantIds, newLastTime, recipientUnreadCount);
        if (activeAuthId) this.invalidateConversationsCache(activeAuthId);
        if (currentUserId) this.invalidateConversationsCache(currentUserId);
        if (Array.isArray(participantIds)) {
          participantIds.forEach((pid) => {
            if (pid) this.invalidateConversationsCache(pid);
          });
        }
      }
    } catch (err) {
      this.forgetUnsentMessageIds(Array.from(idsToDelete));
      console.warn('Unsend chat operation notice:', err);
      throw new Error(normalizeError(err, 'chat').message);
    }

    return true;
  },

  /**
   * Broadcast real-time message read event across WebSocket channel
   */
  broadcastMessagesRead(conversationId, readerId, otherUserId = null, upToMessageId = null, upToTimestamp = null) {
    if (!conversationId || !readerId) return;

    const payload = {
      readerId: String(readerId),
      conversationId: String(conversationId),
      upToMessageId: upToMessageId ? String(upToMessageId) : null,
      upToTimestamp: upToTimestamp || null,
    };

    this.broadcastSync({ type: 'MESSAGES_READ', ...payload });

    if (!isSupabaseConfigured) return;

    try {
      // 1. Broadcast on the conversation channel (for participants actively viewing this chat)
      const convChannel = this.getOrCreateChannel(conversationId);
      this.sendBroadcast(convChannel, 'messages_read', payload);

      // 2. Broadcast on the recipient's private user channel AND reader's own user channel (for multi-device sync across PC & mobile)
      const targetUserIds = new Set();
      if (otherUserId) targetUserIds.add(String(otherUserId));
      if (readerId) targetUserIds.add(String(readerId));

      targetUserIds.forEach((uid) => {
        const userChannel = this.getOrCreateUserChannel(uid);
        this.sendBroadcast(userChannel, 'messages_read', payload);
      });
    } catch (err) {
      console.warn('Realtime messages_read broadcast notice:', err);
    }
  },

  /**
   * Mark unread messages in conversation as read for current user
   */
  async markMessagesRead(conversationId, currentUserId, otherUserId = null, upToMessageId = null, upToTimestamp = null) {
    if (!conversationId || !currentUserId || !isUUID(String(conversationId)) || !isUUID(String(currentUserId))) return;

    // Resolve otherUserId immediately from local cached conversations if not provided
    let resolvedOtherUserId = otherUserId;
    if (!resolvedOtherUserId) {
      try {
        const list = this.getStoredConversations(currentUserId);
        const found = list.find((c) => String(c.id) === String(conversationId));
        if (found) {
          resolvedOtherUserId =
            String(currentUserId).trim().toLowerCase() === String(found.sellerId || found.seller_id).trim().toLowerCase()
              ? (found.buyerId || found.buyer_id)
              : (found.sellerId || found.seller_id);
        }
      } catch (e) { }
    }

    const strConvId = String(conversationId);
    this.setLastReadTimestamp(strConvId, Date.now(), currentUserId);

    const parsedUpToMs = upToTimestamp ? new Date(upToTimestamp).getTime() : NaN;
    // Add +1ms when converting to ISO so Postgres microsecond precision (e.g. .123789)
    // is never excluded by JS millisecond truncation (.123Z) in `.lte('created_at', ...)`.
    const safeUpToTs = Number.isFinite(parsedUpToMs)
      ? (typeof upToTimestamp === 'string' && /\.\d{4,}/.test(upToTimestamp) ? upToTimestamp : new Date(parsedUpToMs + 1).toISOString())
      : new Date().toISOString();

    // Instantly zero out unread in local cache up to specified timestamp
    try {
      const list = this.getStoredConversations(currentUserId);
      if (list && list.length > 0) {
        const upToTsNum = new Date(safeUpToTs).getTime();
        const updated = list.map((c) =>
          String(c.id) === strConvId
            ? {
              ...c,
              unread: false,
              unreadCount: 0,
              messages: (c.messages || []).map((m) => {
                if (String(m.sender_id) === String(currentUserId) || m.sender === 'me') {
                  return m;
                }
                const mTime = new Date(m.createdAt || m.created_at || m.time || 0).getTime();
                if (mTime <= upToTsNum) {
                  return { ...m, read: true };
                }
                return m;
              }),
            }
            : c
        );
        this.setStoredConversations(currentUserId, updated);
      }
    } catch (e) { }

    // 1. ⚡ INSTANT 0ms BROADCAST: Notify other participant immediately over WebSockets & local tabs!
    this.broadcastMessagesRead(conversationId, currentUserId, resolvedOtherUserId, upToMessageId, safeUpToTs);
    const memCached = convsCache.get(String(currentUserId));
    if (memCached?.data && Array.isArray(memCached.data)) {
      memCached.data.forEach((c) => {
        if (String(c.id) === strConvId) {
          c.unread = false;
          c.unreadCount = 0;
        }
      });
    }

    if (!isSupabaseConfigured) return;
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(strConvId);
    if (!isUuid) return;

    // 2. Run DB updates asynchronously in background without blocking caller
    (async () => {
      try {
        const safeUserId = String(currentUserId).trim();
        let query = supabase
          .from('messages')
          .update({ read: true })
          .eq('conversation_id', strConvId)
          .neq('sender_id', safeUserId)
          .eq('read', false);

        if (Number.isFinite(parsedUpToMs)) {
          query = query.lte('created_at', safeUpToTs);
        }

        const { error } = await query;

        if (error) {
          logger.warn('Notice marking messages read:', error.message);
        }

        let recipientId = resolvedOtherUserId;
        if (!recipientId) {
          const { data: convData } = await supabase
            .from('conversations')
            .select('buyer_id, seller_id')
            .eq('id', conversationId)
            .maybeSingle();
          if (convData) {
            recipientId = String(currentUserId).trim().toLowerCase() === String(convData.seller_id).trim().toLowerCase()
              ? convData.buyer_id
              : convData.seller_id;
            this.broadcastMessagesRead(conversationId, currentUserId, recipientId, upToMessageId, safeUpToTs);
          }
        }

        await notificationService.markConversationNotificationsRead(conversationId, currentUserId);
      } catch (err) {
        logger.warn('Background markMessagesRead notice:', err);
      }
    })();
  },

  /**
   * Subscribe to Supabase Realtime changes (INSERT, DELETE, UPDATE, BROADCAST) on messages for active conversation
   */
  subscribeToMessages(conversationId, onNewMessage, onDeleteMessage, onUpdateMessage, onSubscriptionStatus) {
    if (!isSupabaseConfigured || !conversationId) return () => { };

    this.ensureRealtimeAuth();

    const channelName = `chat_${conversationId}`;
    const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
    const existing = all.find((c) => c.topic === `realtime:${channelName}` || c.topic === channelName);
    if (existing) {
      try {
        supabase.removeChannel(existing);
      } catch (e) { }
    }

    const createConvChannel = () => {
      const allNow = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
      const dup = allNow.find((c) => c.topic === `realtime:${channelName}` || c.topic === channelName);
      if (dup) {
        try { supabase.removeChannel(dup); } catch (e) { }
      }
      const ch = supabase.channel(channelName, {
        config: {
          private: true,
          broadcast: { self: false },
        },
      });
      ch
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            if (onNewMessage && payload.new) {
              onNewMessage(payload.new);
            }
          }
        )
        .on(
          'broadcast',
          { event: 'new_message' },
          (payload) => {
            const newRow = payload?.payload?.newMsgRow || payload?.newMsgRow;
            if (onNewMessage && newRow) {
              onNewMessage(newRow);
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            if (onUpdateMessage && payload.new) {
              onUpdateMessage(payload.new);
            }
          }
        )
        .on(
          'broadcast',
          { event: 'messages_read' },
          (payload) => {
            const p = payload?.payload || payload;
            const readerId = p?.readerId;
            const upToMessageId = p?.upToMessageId;
            const upToTimestamp = p?.upToTimestamp;
            if (onUpdateMessage) {
              onUpdateMessage({ allSent: true, readerId: readerId || null, upToMessageId, upToTimestamp });
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'DELETE',
            schema: 'public',
            table: 'messages',
          },
          (payload) => {
            const targetId = payload?.old?.id || payload?.old?.messageId;
            if (onDeleteMessage && targetId) {
              onDeleteMessage({ id: String(targetId) });
            }
          }
        )
        .on(
          'broadcast',
          { event: 'unsend_message' },
          (payload) => {
            const p = payload?.payload || payload;
            const targetId = p?.messageId || p?.id;
            const targetText = p?.targetText || null;
            if (onDeleteMessage && (targetId || targetText)) {
              onDeleteMessage({ id: targetId ? String(targetId) : '', targetText });
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'conversations',
            filter: `id=eq.${conversationId}`,
          },
          (payload) => {
            const rawLast = payload?.new?.last_message;
            if (rawLast) {
              const { unsentIds } = this.decodeConversationLastMessage(rawLast);
              unsentIds.forEach((id) => {
                this.rememberUnsentMessageId(id);
                if (onDeleteMessage) {
                  onDeleteMessage({ id: String(id) });
                }
              });
            }
          }
        );
      return ch;
    };

    let channel = createConvChannel();
    let isClosed = false;
    let isHiddenPause = false;
    let isRealtimeSubscribed = false;
    let pollTimeout = null;
    let isPollingActive = false;
    let reconnectTimeout = null;
    let lastPolledTimestamp = null;
    let idleCycles = 0;

    const stopAdaptivePolling = () => {
      isPollingActive = false;
      if (pollTimeout) {
        clearTimeout(pollTimeout);
        pollTimeout = null;
      }
      if (reconnectTimeout) {
        clearTimeout(reconnectTimeout);
        reconnectTimeout = null;
      }
    };

    const startAdaptivePolling = () => {
      if (isPollingActive || pollTimeout || isClosed || isHiddenPause) return;
      isPollingActive = true;
      const seenReadIds = new Set();

      const runPoll = async () => {
        if (
          isClosed ||
          (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
          (typeof navigator !== 'undefined' && navigator.onLine === false)
        ) return;
        try {
          // 1. Fetch new messages with minimal field projection (never compare server created_at against client Date.now())
          let msgQuery = supabase
            .from('messages')
            .select('id, conversation_id, sender_id, text, created_at, read')
            .eq('conversation_id', conversationId);
          if (lastPolledTimestamp) {
            msgQuery = msgQuery.gt('created_at', lastPolledTimestamp).order('created_at', { ascending: true }).limit(20);
          } else {
            msgQuery = msgQuery.order('created_at', { ascending: false }).limit(20);
          }
          const { data: rawNewMsgs } = await msgQuery;
          const newMsgs = Array.isArray(rawNewMsgs)
            ? (lastPolledTimestamp ? rawNewMsgs : [...rawNewMsgs].reverse())
            : [];

          if (newMsgs.length > 0) {
            idleCycles = 0;
            newMsgs.forEach((msg) => {
              if (msg?.created_at && (!lastPolledTimestamp || msg.created_at > lastPolledTimestamp)) {
                lastPolledTimestamp = msg.created_at;
              }
              if (onNewMessage) onNewMessage(msg);
            });
          } else {
            idleCycles++;
          }

          // 1b. Sync read receipts when WebSocket messages_read broadcast is unavailable
          if (onUpdateMessage) {
            const { data: readRows } = await supabase
              .from('messages')
              .select('id, conversation_id, sender_id, read, created_at')
              .eq('conversation_id', conversationId)
              .eq('read', true)
              .order('created_at', { ascending: false })
              .limit(5);
            if (Array.isArray(readRows)) {
              readRows.forEach((row) => {
                const rid = row?.id ? String(row.id) : '';
                if (!rid || seenReadIds.has(rid)) return;
                seenReadIds.add(rid);
                onUpdateMessage(row);
              });
            }
          }

          // 2. Periodically check for unsent messages (every 4th cycle = ~10s)
          if (idleCycles % 4 === 0) {
            const { data: convRow } = await supabase
              .from('conversations')
              .select('last_message')
              .eq('id', conversationId)
              .maybeSingle();

            if (convRow?.last_message) {
              const { unsentIds } = chatService.decodeConversationLastMessage(convRow.last_message);
              const hasUnsent = unsentIds instanceof Set
                ? unsentIds.size > 0
                : Array.isArray(unsentIds) && unsentIds.length > 0;
              if (hasUnsent) {
                unsentIds.forEach((id) => {
                  chatService.rememberUnsentMessageId(id);
                  if (onDeleteMessage) onDeleteMessage({ id: String(id) });
                });
              }
            }
          }
        } catch (e) { }
      };

      const scheduleNext = () => {
        if (isClosed || isHiddenPause || !isPollingActive) return;
        // Near real-time responsiveness for active chat:
        // - If Realtime WebSocket is subscribed, keep a lightweight 60s delta safety-net poll
        // - If Realtime is down/connecting, poll every 2s -> 4s -> 8s
        const delay = isRealtimeSubscribed
          ? 60000
          : (idleCycles < 20 ? 2000 : (idleCycles < 60 ? 4000 : 8000));
        pollTimeout = setTimeout(async () => {
          pollTimeout = null;
          if (isClosed || isHiddenPause || !isPollingActive) return;
          await runPoll();
          scheduleNext();
        }, delay);
      };

      runPoll().then(() => scheduleNext());
    };

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        isHiddenPause = true;
        isRealtimeSubscribed = false;
        onSubscriptionStatus?.(false);
        if (reconnectTimeout) {
          clearTimeout(reconnectTimeout);
          reconnectTimeout = null;
        }
        stopAdaptivePolling();
        // Immediately release WebSocket slot to return socket to pool for active users
        if (channel) {
          try { supabase.removeChannel(channel); } catch (e) { }
          channel = null;
        }
      } else if (document.visibilityState === 'visible' && !isClosed) {
        isHiddenPause = false;
        lastPolledTimestamp = null;
        idleCycles = 0;
        initSubscription();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const initSubscription = async () => {
      try {
        await this.ensureRealtimeAuth();
        if (isClosed || isHiddenPause) return;
        if (!channel) {
          channel = createConvChannel();
        }
        const activeCh = channel;
        startAdaptivePolling();
        activeCh.subscribe((status, err) => {
          if (isClosed || isHiddenPause || activeCh !== channel) return;
          if (status === 'SUBSCRIBED') {
            isRealtimeSubscribed = true;
            onSubscriptionStatus?.(true);
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            isRealtimeSubscribed = false;
            onSubscriptionStatus?.(false);
            // Do not leave an offline chat waiting on the healthy 60-second timer.
            if (pollTimeout) {
              clearTimeout(pollTimeout);
              pollTimeout = null;
              isPollingActive = false;
            }
            idleCycles = 0;
            if (import.meta.env.DEV) {
              console.debug(`Realtime message channel [${conversationId}] status notice:`, status, err || '');
            }
            startAdaptivePolling();
            if (!isClosed && !isHiddenPause && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
              if (reconnectTimeout) clearTimeout(reconnectTimeout);
              reconnectTimeout = setTimeout(async () => {
                reconnectTimeout = null;
                if (isClosed || isHiddenPause || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
                await this.ensureRealtimeAuth();
                if (!isClosed && !isHiddenPause) {
                  if (channel) {
                    try { supabase.removeChannel(channel); } catch (e) { }
                    channel = null;
                  }
                  initSubscription();
                }
              }, 4000);
            }
          }
        });
      } catch (e) {
        if (!isClosed && !isHiddenPause) startAdaptivePolling();
      }
    };
    initSubscription();

    return () => {
      isClosed = true;
      isHiddenPause = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      stopAdaptivePolling();
      document.removeEventListener('visibilitychange', handleVisibility);
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch (e) { }
        channel = null;
      }
    };
  },

  /**
   * Cross-device sync: Get conversation IDs marked as spam by this user
   */
  async getSpamConversationIds(userId) {
    if (!userId || !isUUID(String(userId))) return [];
    const strUserId = String(userId);
    let results = [];

    // 1. Try querying dedicated user_spam_conversations table if available
    if (isSupabaseConfigured) {
      try {
        const { data, error } = await supabase
          .from('user_spam_conversations')
          .select('conversation_id')
          .eq('user_id', strUserId)
          .limit(200);

        if (!error && Array.isArray(data) && data.length > 0) {
          results = data.map((row) => String(row.conversation_id));
        }
      } catch (err) { }
    }

    // 2. Cross-device cloud sync: Read from Supabase Auth user_metadata (works on every device)
    if (results.length === 0 && isSupabaseConfigured) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const user = sessionData?.session?.user;
        if (user?.user_metadata?.spam_conv_ids && Array.isArray(user.user_metadata.spam_conv_ids)) {
          results = user.user_metadata.spam_conv_ids.map(String);
        }
      } catch (e) { }
    }

    // 3. Fallback to local storage
    if (results.length === 0) {
      try {
        const raw = localStorage.getItem('srmart_spam_conv_ids');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) results = parsed.map(String);
        }
      } catch (e) { }
    }

    return results;
  },

  /**
   * Cross-device sync: Mark conversation as spam in Supabase
   */
  async markConversationSpam(userId, conversationId) {
    if (!userId || !conversationId || !isUUID(String(userId)) || !isUUID(String(conversationId))) return false;
    const strUserId = String(userId);
    const strConvId = String(conversationId);

    // 1. Update local storage
    try {
      const raw = localStorage.getItem('srmart_spam_conv_ids');
      const current = raw ? JSON.parse(raw) : [];
      if (!current.map(String).includes(strConvId)) {
        const next = [...current.map(String), strConvId];
        localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next));
      }
    } catch (e) { }

    // 2. Broadcast across local browser tabs & windows
    this.broadcastSync({
      type: 'SPAM_CONVERSATION_UPDATED',
      action: 'mark',
      conversationId: strConvId,
      userId: strUserId,
    });

    if (!isSupabaseConfigured) return true;

    // 3. Try saving to user_spam_conversations table (fails gracefully if table pending)
    try {
      await supabase
        .from('user_spam_conversations')
        .upsert(
          { user_id: strUserId, conversation_id: strConvId },
          { onConflict: 'user_id,conversation_id' }
        );
    } catch (err) { }

    // 4. Guaranteed Cloud Sync: Save to Supabase Auth user_metadata (syncs across PC and phone immediately)
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (user) {
        const prev = Array.isArray(user.user_metadata?.spam_conv_ids)
          ? user.user_metadata.spam_conv_ids.map(String)
          : [];
        if (!prev.includes(strConvId)) {
          const next = [...prev, strConvId];
          await supabase.auth.updateUser({ data: { spam_conv_ids: next } });
        }
      }
    } catch (e) { }

    // 5. Broadcast in real time over user private channel (user_inbox_{userId})
    try {
      const userChan = this.getOrCreateUserChannel(strUserId);
      this.sendBroadcast(userChan, 'spam_updated', {
        action: 'mark',
        conversationId: strConvId,
        userId: strUserId,
      });
    } catch (e) { }

    return true;
  },

  /**
   * Cross-device sync: Unmark conversation as spam in Supabase
   */
  async unmarkConversationSpam(userId, conversationId) {
    if (!userId || !conversationId || !isUUID(String(userId)) || !isUUID(String(conversationId))) return false;
    const strUserId = String(userId);
    const strConvId = String(conversationId);

    // 1. Update local storage
    try {
      const raw = localStorage.getItem('srmart_spam_conv_ids');
      if (raw) {
        const current = JSON.parse(raw);
        const next = (current || []).map(String).filter((id) => id !== strConvId);
        localStorage.setItem('srmart_spam_conv_ids', JSON.stringify(next));
      }
    } catch (e) { }

    // 2. Broadcast across local browser tabs & windows
    this.broadcastSync({
      type: 'SPAM_CONVERSATION_UPDATED',
      action: 'unmark',
      conversationId: strConvId,
      userId: strUserId,
    });

    if (!isSupabaseConfigured) return true;

    // 3. Try removing from user_spam_conversations table
    try {
      await supabase
        .from('user_spam_conversations')
        .delete()
        .eq('user_id', strUserId)
        .eq('conversation_id', strConvId);
    } catch (err) { }

    // 4. Guaranteed Cloud Sync: Remove from Supabase Auth user_metadata
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (user?.user_metadata?.spam_conv_ids) {
        const prev = user.user_metadata.spam_conv_ids.map(String);
        const next = prev.filter((id) => id !== strConvId);
        await supabase.auth.updateUser({ data: { spam_conv_ids: next } });
      }
    } catch (e) { }

    // 5. Broadcast in real time over user private channel
    try {
      const userChan = this.getOrCreateUserChannel(strUserId);
      this.sendBroadcast(userChan, 'spam_updated', {
        action: 'unmark',
        conversationId: strConvId,
        userId: strUserId,
      });
    } catch (e) { }

    return true;
  },
};
