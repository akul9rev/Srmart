import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUUID } from './authService';

function setBoundedCache(map, key, value, maxSize = 50) {
  if (map.size >= maxSize && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    map.delete(oldestKey);
  }
  map.set(key, value);
}

const notificationsCache = new Map();
const inFlightNotificationsReq = new Map();
const NOTIFICATIONS_CACHE_TTL_MS = 60000;

export const notificationService = {
  /**
   * Invalidate local notifications cache for a user
   */
  invalidateNotificationCache(userId = null) {
    if (!userId) {
      notificationsCache.clear();
      return;
    }
    const clean = String(userId);
    for (const key of notificationsCache.keys()) {
      if (key.startsWith(clean)) {
        notificationsCache.delete(key);
      }
    }
  },

  /**
   * Fetch recent notifications for authenticated user
   */
  async getNotifications(userId, limit = 20) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];

    const cacheKey = `${userId}_${limit}`;
    const cached = notificationsCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < NOTIFICATIONS_CACHE_TTL_MS)) {
      return cached.data;
    }
    try {
      const sess = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(`srmart_notifs_${cacheKey}`) : null;
      if (sess) {
        const parsed = JSON.parse(sess);
        if (parsed && Array.isArray(parsed.data) && Date.now() - parsed.timestamp < NOTIFICATIONS_CACHE_TTL_MS) {
          setBoundedCache(notificationsCache, cacheKey, parsed);
          return parsed.data;
        }
      }
    } catch (e) {}

    if (inFlightNotificationsReq.has(cacheKey)) {
      return inFlightNotificationsReq.get(cacheKey);
    }

    const fetchPromise = (async () => {
      try {
        const { data, error } = await supabase
          .from('notifications')
          .select('id, user_id, type, title, body, conversation_id, listing_id, message_id, read, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (error) {
          const msg = error?.message || String(error);
          if (error?.name !== 'AbortError' && !msg.includes('AbortError')) {
            console.warn('Notifications fetch notice:', msg);
          }
          return null;
        }

        const mapped = (data || []).map((n) => ({
          id: n.id,
          userId: n.user_id,
          type: n.type,
          title: n.title,
          body: n.body,
          conversationId: n.conversation_id,
          listingId: n.listing_id,
          messageId: n.message_id || null,
          read: n.read,
          createdAt: n.created_at,
        }));

        setBoundedCache(notificationsCache, cacheKey, { timestamp: Date.now(), data: mapped }, 50);
        return mapped;
      } catch (err) {
        const msg = err?.message || String(err);
        if (err?.name !== 'AbortError' && !msg.includes('AbortError')) {
          console.warn('Notifications fetch notice:', msg);
        }
        return null;
      } finally {
        inFlightNotificationsReq.delete(cacheKey);
      }
    })();

    inFlightNotificationsReq.set(cacheKey, fetchPromise);
    return fetchPromise;
  },

  /**
   * Get unread notification count
   */
  async getUnreadCount(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return 0;

    try {
      const { count, error } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('read', false);

      if (error) {
        console.error('Error fetching unread count:', error);
        return 0;
      }

      return count || 0;
    } catch (err) {
      console.error('Failed to fetch unread count:', err);
      return 0;
    }
  },

  /**
   * Mark a single notification as read
   */
  async markNotificationRead(notificationId, userId) {
    if (!isSupabaseConfigured || !notificationId || !userId || !isUUID(String(userId))) return false;
    this.invalidateNotificationCache(userId);

    try {
      const { error } = await supabase
        .from('notifications')
        .update({ read: true })
        .eq('id', notificationId)
        .eq('user_id', userId);

      if (error) throw error;
      return true;
    } catch (err) {
      console.error('Error marking notification read:', err);
      return false;
    }
  },

  /**
   * Mark all notifications as read for a user
   */
  async markAllNotificationsRead(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return false;
    this.invalidateNotificationCache(userId);

    try {
      const { error } = await supabase
        .from('notifications')
        .update({ read: true })
        .eq('user_id', userId)
        .eq('read', false);

      if (error) throw error;
      return true;
    } catch (err) {
      console.error('Error marking all notifications read:', err);
      return false;
    }
  },

  /**
   * Mark notifications related to a specific conversation as read
   */
  async markConversationNotificationsRead(conversationId, userId) {
    if (!isSupabaseConfigured || !conversationId || !userId || !isUUID(String(userId))) return false;
    this.invalidateNotificationCache(userId);

    try {
      const { error } = await supabase
        .from('notifications')
        .update({ read: true })
        .eq('conversation_id', conversationId)
        .eq('user_id', userId)
        .eq('read', false);

      if (error) throw error;
      return true;
    } catch (err) {
      console.error('Error marking conversation notifications read:', err);
      return false;
    }
  },

  /**
   * Delete notification related to an unsent message
   */
  async deleteNotificationByMessageId(messageId, userId) {
    if (!isSupabaseConfigured || !messageId || !userId || !isUUID(String(userId))) return false;
    this.invalidateNotificationCache(userId);

    try {
      const { error } = await supabase
        .from('notifications')
        .delete()
        .eq('message_id', messageId)
        .eq('user_id', userId);

      if (error) throw error;
      return true;
    } catch (err) {
      console.error('Error deleting notification by message ID:', err);
      return false;
    }
  },

  /**
   * Delete notifications for a specific conversation
   */
  async deleteConversationNotifications(conversationId, userId) {
    if (!isSupabaseConfigured || !conversationId || !userId || !isUUID(String(userId))) return false;
    this.invalidateNotificationCache(userId);

    try {
      const { error } = await supabase
        .from('notifications')
        .delete()
        .eq('conversation_id', conversationId)
        .eq('user_id', userId);

      if (error) throw error;
      return true;
    } catch (err) {
      console.error('Error deleting conversation notifications:', err);
      return false;
    }
  },

  /**
   * Ensure Realtime auth token is synchronized before channel subscription
   */
  async ensureRealtimeAuth() {
    if (!supabase || typeof supabase.realtime?.setAuth !== 'function') return;
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        await supabase.realtime.setAuth(data.session.access_token);
      }
    } catch (e) {}
  },

  /**
   * Subscribe to realtime notifications for the current authenticated user
   */
  subscribeToNotifications(userId, onNotificationReceived) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) {
      return () => {};
    }

    this.ensureRealtimeAuth();

    const channelName = `inbox_${userId}`;
    const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
    const existing = all.find((c) => c.topic === `realtime:${channelName}` || c.topic === channelName);
    if (existing) {
      try {
        supabase.removeChannel(existing);
      } catch (e) {}
    }

    const channel = supabase
      .channel(channelName, {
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
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          if (payload.eventType === 'DELETE' && payload.old) {
            if (typeof onNotificationReceived === 'function') {
              onNotificationReceived({
                id: payload.old.id,
                messageId: payload.old.message_id || null,
                conversationId: payload.old.conversation_id || null,
              }, 'DELETE');
            }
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
            if (typeof onNotificationReceived === 'function') {
              onNotificationReceived(notifData, payload.eventType);
            }
          }
        }
      )
      .subscribe((status, err) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          if (import.meta.env.DEV) {
            console.debug('Realtime notifications channel status notice:', status, err || '');
          }
        }
      });

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch (e) {}
    };
  },
};
