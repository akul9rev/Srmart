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
  // 3. Pinned Chat Meetup Card (chat_meetups)
  // ---------------------------------------------------------------------------
  async getMeetupForConversation(conversationId) {
    if (!isSupabaseConfigured || !conversationId || !isUUID(String(conversationId))) return null;
    const { data, error } = await supabase
      .from('chat_meetups')
      .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, updated_at')
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (error) {
      console.warn('[FEATURES] getMeetupForConversation error:', error.message || error);
      return null;
    }
    return data || null;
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
      return { success: false, error: 'Please sign in again to propose a meetup.' };
    }
    const safePrice = Math.max(0, Math.round(Number(agreedPrice) || 0));
    const cleanTitle = String(itemTitle || 'Campus Item').trim().slice(0, 160);
    const cleanTime = String(meetupTime || '').trim().slice(0, 80);
    const cleanPickup = String(pickupPoint || '').trim().slice(0, 120);
    if (!cleanTime || !cleanPickup) {
      return { success: false, error: 'Please enter both a meetup time and pickup point.' };
    }

    try {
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
            status: 'proposed',
          },
          { onConflict: 'conversation_id' }
        )
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, updated_at')
        .single();

      if (error) return { success: false, error: error.message || 'Could not save meetup.' };
      this.broadcastMeetupSync(conversationId, data);
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not save meetup.' };
    }
  },

  async confirmMeetup(conversationId, isSeller) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not confirm meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.user?.id) {
        return { success: false, error: 'Please sign in again to confirm meetup.' };
      }
      const current = await this.getMeetupForConversation(conversationId);
      if (!current) return { success: false, error: 'Meetup card not found.' };

      const nextBuyer = isSeller ? Boolean(current.accepted_by_buyer) : true;
      const nextSeller = isSeller ? true : Boolean(current.accepted_by_seller);
      const nextStatus = nextBuyer && nextSeller ? 'confirmed' : 'proposed';

      let updateQuery = supabase
        .from('chat_meetups')
        .update({
          accepted_by_buyer: nextBuyer,
          accepted_by_seller: nextSeller,
          status: nextStatus,
        })
        .eq('conversation_id', conversationId);
      if (current.updated_at) {
        updateQuery = updateQuery.eq('updated_at', current.updated_at);
      }
      const { data, error } = await updateQuery
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, updated_at')
        .maybeSingle();

      if (!error && !data) {
        return { success: false, error: 'Meetup details just changed. Please review the updated proposal before confirming.' };
      }
      if (error) return { success: false, error: error.message || 'Could not confirm meetup.' };
      this.broadcastMeetupSync(conversationId, data);
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not confirm meetup.' };
    }
  },

  async declineMeetup(conversationId) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not decline meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData?.session?.user?.id) {
        return { success: false, error: 'Please sign in again to decline meetup.' };
      }
      const { data, error } = await supabase
        .from('chat_meetups')
        .update({ status: 'cancelled' })
        .eq('conversation_id', conversationId)
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, updated_at')
        .maybeSingle();

      if (error) return { success: false, error: error.message || 'Could not decline meetup.' };
      if (!data) return { success: false, error: 'Meetup card not found.' };
      this.broadcastMeetupSync(conversationId, data);
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not decline meetup.' };
    }
  },

  async deleteMeetup(conversationId) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not unsend meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const verifiedUserId = sessionData?.session?.user?.id || null;
      if (!verifiedUserId) {
        return { success: false, error: 'Please sign in again to unsend meetup.' };
      }
      const { data, error } = await supabase
        .from('chat_meetups')
        .delete()
        .eq('conversation_id', conversationId)
        .eq('proposed_by', verifiedUserId)
        .select('id')
        .maybeSingle();

      if (error) return { success: false, error: error.message || 'Could not unsend meetup.' };
      if (!data) return { success: false, error: 'Only the sender can unsend this meetup proposal.' };
      this.broadcastMeetupSync(conversationId, null);
      return { success: true };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not unsend meetup.' };
    }
  },

  async restoreMeetupRevision(conversationId, revision = null) {
    if (!isSupabaseConfigured || !isUUID(String(conversationId))) {
      return { success: false, error: 'Could not restore meetup.' };
    }
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const verifiedUserId = sessionData?.session?.user?.id || null;
      if (!verifiedUserId) {
        return { success: false, error: 'Please sign in again to restore meetup.' };
      }

      // Prefer server-validated revision rollback RPC so genuine mutual confirmation is preserved
      let rpcMissing = false;
      try {
        const { data: rpcData, error: rpcError } = await supabase.rpc('restore_previous_meetup', {
          p_conversation_id: conversationId,
        });
        if (!rpcError && rpcData?.restored) {
          const restoredMeetup = rpcData.deleted ? null : (rpcData.meetup || null);
          this.broadcastMeetupSync(conversationId, restoredMeetup);
          return { success: true, data: restoredMeetup };
        }
        if (rpcError && (rpcError.code === 'PGRST202' || rpcError.code === '42883' || rpcError.status === 404 || rpcError.message?.includes('does not exist'))) {
          rpcMissing = true;
        } else if (rpcError) {
          return { success: false, error: rpcError.message || 'Could not restore meetup.' };
        }
      } catch {
        rpcMissing = true;
      }

      if (!rpcMissing || !revision) {
        return { success: false, error: 'RPC_UNAVAILABLE_NO_REVISION' };
      }

      const payload = {
        conversation_id: conversationId,
        listing_id: isUUID(String(revision.listing_id)) ? revision.listing_id : null,
        item_title: String(revision.item_title || 'Campus Item').trim().slice(0, 160),
        agreed_price: Math.max(0, Math.round(Number(revision.agreed_price) || 0)),
        meetup_time: String(revision.meetup_time || '').trim().slice(0, 80),
        pickup_point: String(revision.pickup_point || '').trim().slice(0, 120),
        proposed_by: isUUID(String(revision.proposed_by)) ? revision.proposed_by : verifiedUserId,
        accepted_by_buyer: Boolean(revision.accepted_by_buyer),
        accepted_by_seller: Boolean(revision.accepted_by_seller),
        status: revision.status === 'confirmed' || revision.status === 'cancelled' ? revision.status : 'proposed',
      };
      const { data, error } = await supabase
        .from('chat_meetups')
        .upsert(payload, { onConflict: 'conversation_id' })
        .select('id, conversation_id, listing_id, item_title, agreed_price, meetup_time, pickup_point, proposed_by, accepted_by_buyer, accepted_by_seller, status, updated_at')
        .single();
      if (error) return { success: false, error: error.message || 'Could not restore meetup.' };
      this.broadcastMeetupSync(conversationId, data);
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err?.message || 'Could not restore meetup.' };
    }
  },

  broadcastMeetupSync(conversationId, meetup) {
    if (!conversationId) return;
    const payload = { type: 'MEETUP_UPDATED', conversationId: String(conversationId), meetup: meetup || null };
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
      }
    } catch { }
  },
};
