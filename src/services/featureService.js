import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUUID } from './authService';

export const featureService = {
  // ---------------------------------------------------------------------------
  // 1. Price-Drop Budget Alerts (saved_price_alerts)
  // ---------------------------------------------------------------------------
  async getMyPriceAlerts(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];
    const { data, error } = await supabase
      .from('saved_price_alerts')
      .select('id, listing_id, target_price, last_notified_price, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) {
      console.warn('[FEATURES] getMyPriceAlerts error:', error.message || error);
      return [];
    }
    return Array.isArray(data) ? data : [];
  },

  async upsertPriceAlert(userId, listingId, targetPrice) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId)) || !isUUID(String(listingId))) {
      return { success: false, error: 'Please sign in to set a price alert.' };
    }
    const cleanPrice = Math.round(Number(targetPrice));
    if (!Number.isFinite(cleanPrice) || cleanPrice <= 0) {
      return { success: false, error: 'Please enter a valid target budget above ₹0.' };
    }

    try {
      const { data, error } = await supabase
        .from('saved_price_alerts')
        .upsert(
          {
            user_id: userId,
            listing_id: listingId,
            target_price: cleanPrice,
          },
          { onConflict: 'user_id,listing_id' }
        )
        .select('id, listing_id, target_price, last_notified_price, created_at')
        .single();

      if (error) return { success: false, error: error.message || 'Could not save price alert.' };
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not save price alert.' };
    }
  },

  async removePriceAlert(userId, listingId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId)) || !isUUID(String(listingId))) {
      return { success: false, error: 'Invalid alert request.' };
    }
    try {
      const { error } = await supabase
        .from('saved_price_alerts')
        .delete()
        .eq('user_id', userId)
        .eq('listing_id', listingId);
      if (error) return { success: false, error: error.message || 'Could not remove alert.' };
      return { success: true };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not remove alert.' };
    }
  },

  async triggerPriceDropPush(listingId) {
    if (!isSupabaseConfigured || !listingId || !isUUID(String(listingId))) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (!token) return;
      let offset = 0;
      for (let batch = 0; batch < 10; batch += 1) {
        const res = await fetch('/api/push/price-drop', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ listingId, offset }),
          keepalive: batch === 0,
        });
        if (!res.ok) break;
        const json = await res.json().catch(() => null);
        if (!json?.hasMore || !Number.isFinite(json?.nextOffset) || json.nextOffset <= offset) {
          break;
        }
        offset = json.nextOffset;
      }
    } catch {
      // Best-effort non-blocking
    }
  },

  // ---------------------------------------------------------------------------
  // 2. Saved Searches ("Find another like this") (saved_searches)
  // ---------------------------------------------------------------------------
  async getMySavedSearches(userId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) return [];
    const { data, error } = await supabase
      .from('saved_searches')
      .select('id, query, category, max_price, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) {
      console.warn('[FEATURES] getMySavedSearches error:', error.message || error);
      return [];
    }
    return Array.isArray(data) ? data : [];
  },

  async saveSearchAlert(userId, { query = '', category = 'All', maxPrice = null } = {}) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId))) {
      return { success: false, error: 'Please sign in to save searches.' };
    }
    const cleanQuery = String(query || '').trim().slice(0, 80);
    const cleanCategory = String(category || 'All').trim() || 'All';
    const cleanMaxPrice =
      maxPrice !== null && maxPrice !== undefined && maxPrice !== '' && Number.isFinite(Number(maxPrice)) && Number(maxPrice) > 0
        ? Math.round(Number(maxPrice))
        : null;

    try {
      const { data, error } = await supabase
        .from('saved_searches')
        .upsert(
          {
            user_id: userId,
            query: cleanQuery,
            category: cleanCategory,
            max_price: cleanMaxPrice,
          },
          { onConflict: 'user_id,query,category' }
        )
        .select('id, query, category, max_price, created_at')
        .single();

      if (error) return { success: false, error: error.message || 'Could not save search.' };
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not save search.' };
    }
  },

  async deleteSavedSearch(userId, searchId) {
    if (!isSupabaseConfigured || !userId || !isUUID(String(userId)) || !isUUID(String(searchId))) {
      return { success: false, error: 'Invalid search ID.' };
    }
    try {
      const { error } = await supabase
        .from('saved_searches')
        .delete()
        .eq('user_id', userId)
        .eq('id', searchId);
      if (error) return { success: false, error: error.message || 'Could not delete search.' };
      return { success: true };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not delete search.' };
    }
  },

  async triggerSavedSearchMatchPush(listingId) {
    if (!isSupabaseConfigured || !listingId || !isUUID(String(listingId))) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (!token) return;
      let offset = 0;
      for (let batch = 0; batch < 10; batch += 1) {
        const res = await fetch('/api/push/saved-search-match', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ listingId, offset }),
          keepalive: batch === 0,
        });
        if (!res.ok) break;
        const json = await res.json().catch(() => null);
        if (!json?.hasMore || !Number.isFinite(json?.nextOffset) || json.nextOffset <= offset) {
          break;
        }
        offset = json.nextOffset;
      }
    } catch {
      // Best-effort non-blocking
    }
  },

  // ---------------------------------------------------------------------------
  // 3. Lightweight Chat Meetup Scheduling (chat_meetups)
  // States: pending, confirmed, declined, cancelled
  // ---------------------------------------------------------------------------
  normalizeMeetupRow(row) {
    if (!row) return null;
    const rawStatus = String(row.status || 'pending').toLowerCase();
    return {
      ...row,
      status: rawStatus === 'proposed' ? 'pending' : rawStatus,
    };
  },

  async getMeetupForConversation(conversationId) {
    if (!isSupabaseConfigured || !conversationId || !isUUID(String(conversationId))) return null;
    const { data, error } = await supabase
      .from('chat_meetups')
      .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, created_at, updated_at')
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (error) {
      console.warn('[FEATURES] getMeetupForConversation error:', error.message || error);
      return null;
    }
    return this.normalizeMeetupRow(data);
  },

  async proposeMeetup({
    conversationId,
    listingId = null,
    itemTitle,
    agreedPrice,
    meetupTime,
    pickupPoint,
    proposerId,
    isSeller,
  }) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not save meetup right now.' };
    }
    const { data: sessionData } = await supabase.auth.getSession();
    const verifiedUserId = sessionData?.session?.user?.id || null;
    if (!verifiedUserId || (proposerId && String(proposerId).toLowerCase() !== String(verifiedUserId).toLowerCase())) {
      return { success: false, error: 'Please sign in again to send a meetup invite.' };
    }
    const safePrice = Math.max(0, Math.round(Number(agreedPrice) || 0));
    const cleanTitle = String(itemTitle || 'Campus Item').trim().slice(0, 160);
    const cleanTime = String(meetupTime || '').trim().slice(0, 80);
    const cleanPickup = String(pickupPoint || '').trim().slice(0, 120);
    if (!cleanTime || !cleanPickup) {
      return { success: false, error: 'Please enter date, time, and location.' };
    }

    try {
      const existing = await this.getMeetupForConversation(conversationId);
      if (existing && (existing.status === 'pending' || existing.status === 'confirmed')) {
        return { success: false, error: 'Cancel or decline the current meetup before sending a new invite.' };
      }

      const { data, error } = await supabase
        .from('chat_meetups')
        .upsert(
          {
            conversation_id: conversationId,
            listing_id: isUUID(String(listingId)) ? listingId : null,
            item_title: cleanTitle,
            agreed_price: safePrice,
            meetup_time: cleanTime,
            pickup_point: cleanPickup,
            proposed_by: verifiedUserId,
            accepted_by_buyer: !isSeller,
            accepted_by_seller: Boolean(isSeller),
            status: 'pending',
          },
          { onConflict: 'conversation_id' }
        )
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, created_at, updated_at')
        .single();

      if (error) return { success: false, error: error.message || 'Could not send meetup invite.' };
      const normalized = this.normalizeMeetupRow(data);
      this.broadcastMeetupSync(conversationId, normalized, verifiedUserId);
      return { success: true, data: normalized };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not send meetup invite.' };
    }
  },

  async confirmMeetup(conversationId, isSeller) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not accept meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const verifiedUserId = sessionData?.session?.user?.id || null;
      if (!verifiedUserId) {
        return { success: false, error: 'Please sign in again to accept meetup.' };
      }
      const current = await this.getMeetupForConversation(conversationId);
      if (!current) return { success: false, error: 'Meetup invite not found.' };
      if (current.status !== 'pending') {
        return { success: false, error: 'This meetup invite is no longer pending.' };
      }
      if (current.proposed_by && String(current.proposed_by).toLowerCase() === String(verifiedUserId).toLowerCase()) {
        return { success: false, error: 'Only the recipient can accept this meetup invite.' };
      }

      let updateQuery = supabase
        .from('chat_meetups')
        .update({
          accepted_by_buyer: true,
          accepted_by_seller: true,
          status: 'confirmed',
        })
        .eq('conversation_id', conversationId);
      if (current.updated_at) {
        updateQuery = updateQuery.eq('updated_at', current.updated_at);
      }
      const { data, error } = await updateQuery
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, created_at, updated_at')
        .maybeSingle();

      if (!error && !data) {
        return { success: false, error: 'Meetup invite just changed. Please refresh and try again.' };
      }
      if (error) return { success: false, error: error.message || 'Could not accept meetup.' };
      const normalized = this.normalizeMeetupRow(data);
      this.broadcastMeetupSync(conversationId, normalized, verifiedUserId);
      return { success: true, data: normalized };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not accept meetup.' };
    }
  },

  async declineMeetup(conversationId) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not decline meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const verifiedUserId = sessionData?.session?.user?.id || null;
      if (!verifiedUserId) {
        return { success: false, error: 'Please sign in again to decline meetup.' };
      }
      const { data, error } = await supabase
        .from('chat_meetups')
        .update({ status: 'declined' })
        .eq('conversation_id', conversationId)
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, created_at, updated_at')
        .maybeSingle();

      if (error) return { success: false, error: error.message || 'Could not decline meetup.' };
      if (!data) return { success: false, error: 'Meetup invite not found.' };
      const normalized = this.normalizeMeetupRow(data);
      this.broadcastMeetupSync(conversationId, normalized, verifiedUserId);
      return { success: true, data: normalized };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not decline meetup.' };
    }
  },

  async cancelMeetup(conversationId) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not cancel meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const verifiedUserId = sessionData?.session?.user?.id || null;
      if (!verifiedUserId) {
        return { success: false, error: 'Please sign in again to cancel meetup.' };
      }
      const { data, error } = await supabase
        .from('chat_meetups')
        .update({ status: 'cancelled' })
        .eq('conversation_id', conversationId)
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, created_at, updated_at')
        .maybeSingle();

      if (error) return { success: false, error: error.message || 'Could not cancel meetup.' };
      if (!data) return { success: false, error: 'Meetup not found.' };
      const normalized = this.normalizeMeetupRow(data);
      this.broadcastMeetupSync(conversationId, normalized, verifiedUserId);
      return { success: true, data: normalized };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not cancel meetup.' };
    }
  },

  broadcastMeetupSync(conversationId, meetup, actorId = null) {
    if (!conversationId) return;
    const payload = {
      type: 'MEETUP_UPDATED',
      conversationId: String(conversationId),
      meetup: meetup || null,
      actorId: actorId ? String(actorId) : null,
    };
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('srmart_chat_sync', { detail: payload }));
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('srmart_chat_sync_channel');
          bc.postMessage(payload);
          bc.close();
        }
      }
    } catch { }
    try {
      if (isSupabaseConfigured) {
        const chName = `chat_${conversationId}`;
        const all = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
        const ch = all.find((c) => c.topic === `realtime:${chName}` || c.topic === chName) || supabase.channel(chName, { config: { private: true, broadcast: { self: false } } });
        if (ch?.state === 'joined' || ch?.state === 'subscribed') {
          ch.send({ type: 'broadcast', event: 'meetup_updated', payload }).catch(() => { });
        } else if (typeof ch?.httpSend === 'function') {
          ch.httpSend('meetup_updated', payload).catch(() => { });
        }

        // Notify recipient's private inbox channel so unread badge & inbox card update live
        if (actorId && isUUID(String(conversationId))) {
          supabase
            .from('conversations')
            .select('buyer_id, seller_id')
            .eq('id', conversationId)
            .maybeSingle()
            .then(({ data: convRow }) => {
              if (!convRow) return;
              const actorLower = String(actorId).toLowerCase();
              const targets = [convRow.buyer_id, convRow.seller_id]
                .filter((id) => id && String(id).toLowerCase() !== actorLower);
              targets.forEach((uid) => {
                const inboxName = `user_inbox_${uid}`;
                const curAll = typeof supabase.getChannels === 'function' ? supabase.getChannels() : [];
                const inboxCh = curAll.find((c) => c.topic === `realtime:${inboxName}` || c.topic === inboxName)
                  || supabase.channel(inboxName, { config: { private: true, broadcast: { self: false } } });
                if (inboxCh?.state === 'joined' || inboxCh?.state === 'subscribed') {
                  inboxCh.send({ type: 'broadcast', event: 'meetup_updated', payload }).catch(() => { });
                } else if (typeof inboxCh?.httpSend === 'function') {
                  inboxCh.httpSend('meetup_updated', payload).catch(() => { });
                }
              });
            })
            .catch(() => { });
        }
      }
    } catch { }
  },
};
