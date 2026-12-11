import React, { useState, useEffect, useCallback } from 'react';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { featureService } from '../services/featureService';
import { sendChatPushAlert } from '../services/pushService';
import { isUUID } from '../services/authService';

const CAMPUS_SPOTS = [
  'Arch Gate',
  'Tech Park',
  'Java Canteen',
  'Library',
  'Clock Tower',
  'Abode Valley',
  'Estancia',
];

/**
 * Pinned Meetup Card + Seller 1-tap Availability Reply Bar inside active ChatDrawer threads.
 */
export default function ChatMeetupCard({
  conversationId,
  conversation,
  product,
  currentUser,
  onSellerStatusReply,
  showToast,
}) {
  const validConvId = isUUID(String(conversationId || '')) ? String(conversationId) : null;
  const resolvedSellerId = product?.seller?.id || product?.seller_id || conversation?.sellerId || null;
  const isSeller = Boolean(currentUser?.id && resolvedSellerId && String(currentUser.id) === String(resolvedSellerId));
  const isSold = Boolean(
    product?.status === 'sold' ||
    product?.status === 'archived' ||
    conversation?.status === 'sold' ||
    conversation?.status === 'archived'
  );
  const isReserved = !isSold && Boolean(product?.specifications?.reserved);
  const resolvedListingId = isUUID(String(product?.id || ''))
    ? String(product.id)
    : (isUUID(String(conversation?.productId || '')) ? String(conversation.productId) : null);

  const defaultItemTitle = product?.title || conversation?.productTitle || 'Campus Item';
  const defaultPrice = product?.price ?? conversation?.productPrice ?? 0;
  const defaultPickup = product?.pickupLocation || product?.pickup_location || 'Arch Gate';

  const [meetup, setMeetup] = useState(null);
  const [loadingMeetup, setLoadingMeetup] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [replyingStatus, setReplyingStatus] = useState('');

  // Form fields when creating or proposing a change
  const [priceInput, setPriceInput] = useState(String(defaultPrice));
  const [timeInput, setTimeInput] = useState('Today 5:30 PM');
  const [spotInput, setSpotInput] = useState(defaultPickup);

  const loadMeetup = useCallback(async () => {
    if (!isSupabaseConfigured || !validConvId || !currentUser?.id) {
      setMeetup(null);
      return;
    }
    setLoadingMeetup(true);
    try {
      const row = await featureService.getMeetupForConversation(validConvId);
      setMeetup(row);
    } finally {
      setLoadingMeetup(false);
    }
  }, [validConvId, currentUser?.id]);

  useEffect(() => {
    setIsEditing(false);
    loadMeetup();
  }, [loadMeetup]);

  // Event-driven Realtime sync for meetup changes between buyer and seller
  useEffect(() => {
    if (!isSupabaseConfigured || !validConvId || !currentUser?.id) return undefined;

    const channel = supabase
      .channel(`meetup_${validConvId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'chat_meetups',
          filter: `conversation_id=eq.${validConvId}`,
        },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            setMeetup(null);
          } else if (payload.new) {
            setMeetup(payload.new);
          }
        }
      )
      .subscribe();

    return () => {
      try {
        supabase.removeChannel(channel);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [validConvId, currentUser?.id]);

  const openEditor = () => {
    if (meetup) {
      setPriceInput(String(meetup.agreed_price ?? defaultPrice));
      setTimeInput(meetup.meetup_time || 'Today 5:30 PM');
      setSpotInput(meetup.pickup_point || defaultPickup);
    } else {
      setPriceInput(String(defaultPrice));
      setTimeInput('Today 5:30 PM');
      setSpotInput(defaultPickup);
    }
    setIsEditing(true);
  };

  const handleSaveProposal = async (e) => {
    e?.preventDefault?.();
    if (!validConvId) {
      showToast?.('Send your first message first before pinning a meetup.');
      return;
    }
    if (!timeInput.trim() || !spotInput.trim()) {
      showToast?.('Please enter both meetup time and campus pickup point.');
      return;
    }
    const parsedPrice = Math.max(0, Math.round(Number(priceInput) || 0));
    setSaving(true);
    try {
      const res = await featureService.proposeMeetup({
        conversationId: validConvId,
        listingId: resolvedListingId,
        itemTitle: defaultItemTitle,
        agreedPrice: parsedPrice,
        meetupTime: timeInput.trim(),
        pickupPoint: spotInput.trim(),
        proposerId: currentUser.id,
        isSeller,
      });
      if (!res.success) {
        showToast?.(res.error || 'Could not save meetup proposal.');
        return;
      }
      setMeetup(res.data);
      setIsEditing(false);
      showToast?.(meetup ? 'Meetup update proposed!' : 'Meetup card pinned! Waiting for other side to confirm.');
      sendChatPushAlert({
        conversationId: validConvId,
        fallbackSnippet: `📍 Meetup proposed: ₹${parsedPrice.toLocaleString('en-IN')} • ${timeInput.trim()} @ ${spotInput.trim()}`,
      }).catch(() => {});
    } finally {
      setSaving(false);
    }
  };

  const handleConfirm = async () => {
    if (!validConvId || !meetup || saving) return;
    setSaving(true);
    try {
      const res = await featureService.confirmMeetup(validConvId, isSeller);
      if (!res.success) {
        showToast?.(res.error || 'Could not confirm meetup.');
        return;
      }
      setMeetup(res.data);
      showToast?.(res.data?.status === 'confirmed' ? 'Meetup confirmed by both sides!' : 'Confirmation saved!');
      sendChatPushAlert({
        conversationId: validConvId,
        fallbackSnippet: `✅ Meetup confirmed: ₹${Number(meetup.agreed_price).toLocaleString('en-IN')} • ${meetup.meetup_time} @ ${meetup.pickup_point}`,
      }).catch(() => {});
    } finally {
      setSaving(false);
    }
  };

  const handleQuickSellerStatus = async (statusKey) => {
    if (!onSellerStatusReply || replyingStatus) return;
    setReplyingStatus(statusKey);
    try {
      await onSellerStatusReply(statusKey);
    } finally {
      setReplyingStatus('');
    }
  };

  // Show minimal strip if conversation isn't persisted yet unless seller wants quick status
  const isConfirmed = meetup?.status === 'confirmed';
  const myConfirmed = meetup ? (isSeller ? meetup.accepted_by_seller : meetup.accepted_by_buyer) : false;

  if (!isSupabaseConfigured && !isSeller) return null;

  return (
    <div className="bg-[#12150f] border-b border-white/10 px-3 sm:px-4 py-2 space-y-2 flex-shrink-0">
      {/* Compact Top Strip: Seller Quick Status + Meetup Toggle */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        {isSeller && product && !product.isDeleted ? (
          <div className="flex items-center gap-1 flex-wrap">
            <span className="text-[10px] uppercase tracking-wider text-white/45 font-mono mr-1">
              Quick Reply:
            </span>
            <button
              type="button"
              disabled={Boolean(replyingStatus)}
              onClick={() => handleQuickSellerStatus('available')}
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                !isSold && !isReserved
                  ? 'bg-[#70D100] text-black border-[#70D100]'
                  : 'bg-[#70D100]/10 text-[#70D100] border-[#70D100]/35 hover:bg-[#70D100]/20'
              } disabled:opacity-50`}
            >
              {replyingStatus === 'available' ? '…' : 'Available'}
            </button>
            <button
              type="button"
              disabled={Boolean(replyingStatus) || isSold}
              onClick={() => handleQuickSellerStatus('reserved')}
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                isReserved
                  ? 'bg-amber-400 text-black border-amber-300'
                  : 'bg-amber-400/10 text-amber-300 border-amber-400/35 hover:bg-amber-400/20'
              } disabled:opacity-40`}
            >
              {replyingStatus === 'reserved' ? '…' : 'Reserved'}
            </button>
            <button
              type="button"
              disabled={Boolean(replyingStatus)}
              onClick={() => handleQuickSellerStatus('sold')}
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border transition-all cursor-pointer ${
                isSold
                  ? 'bg-red-500 text-white border-red-400'
                  : 'bg-red-500/10 text-red-300 border-red-500/35 hover:bg-red-500/20'
              } disabled:opacity-50`}
            >
              {replyingStatus === 'sold' ? '…' : 'Sold'}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[11px] text-white/60">
            <span>📍</span>
            <span>{meetup ? (isConfirmed ? 'Campus Meetup Confirmed' : 'Meetup Proposal') : 'Agree on price & pickup?'}</span>
          </div>
        )}

        {isSupabaseConfigured && validConvId && !isEditing && (
          <button
            type="button"
            disabled={loadingMeetup}
            onClick={openEditor}
            className="px-2.5 py-1 rounded-full text-[10px] sm:text-[11px] font-semibold bg-white/10 hover:bg-[#70D100]/20 text-white hover:text-[#70D100] border border-white/15 hover:border-[#70D100]/45 transition-all cursor-pointer shrink-0"
          >
            {meetup ? 'Change Meetup' : '+ Pin Meetup'}
          </button>
        )}
      </div>

      {/* Pinned Meetup Summary Card */}
      {meetup && !isEditing && (
        <div
          className={`rounded-xl p-2.5 sm:p-3 border text-xs transition-colors ${
            isConfirmed
              ? 'bg-[#70D100]/10 border-[#70D100]/45'
              : 'bg-amber-400/10 border-amber-400/40'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                    isConfirmed
                      ? 'bg-[#70D100] text-black'
                      : 'bg-amber-400 text-black'
                  }`}
                >
                  {isConfirmed ? '✓ Meetup Confirmed' : 'Meetup Proposed'}
                </span>
                <span className="font-semibold text-white truncate max-w-[180px]">
                  {meetup.item_title || defaultItemTitle}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/85">
                <span className="font-bold text-[#70D100]">
                  ₹{Number(meetup.agreed_price || 0).toLocaleString('en-IN')}
                </span>
                <span>🕒 {meetup.meetup_time}</span>
                <span>📍 {meetup.pickup_point}</span>
              </div>
            </div>

            {!isConfirmed && !myConfirmed && (
              <button
                type="button"
                disabled={saving}
                onClick={handleConfirm}
                className="px-3 py-1.5 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-[10px] uppercase tracking-wider cursor-pointer shrink-0 shadow-sm disabled:opacity-50"
              >
                {saving ? '…' : 'Confirm'}
              </button>
            )}
          </div>

          {!isConfirmed && myConfirmed && (
            <div className="text-[10px] text-amber-200/80 mt-1">
              Waiting for {isSeller ? 'buyer' : 'seller'} to confirm this meetup.
            </div>
          )}
        </div>
      )}

      {/* Propose / Edit Meetup Form */}
      {isEditing && (
        <form
          onSubmit={handleSaveProposal}
          className="rounded-xl p-3 bg-black/80 border border-[#70D100]/35 space-y-2.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-white">
              📍 {meetup ? 'Propose Meetup Change' : 'Pin Campus Meetup'}
            </span>
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              className="text-white/50 hover:text-white text-xs px-1.5 py-0.5 cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] text-white/50 uppercase mb-1">Agreed Price (₹)</label>
              <input
                type="number"
                min="0"
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
                required
                className="w-full bg-[#171914] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#70D100]"
              />
            </div>
            <div>
              <label className="block text-[10px] text-white/50 uppercase mb-1">Time</label>
              <input
                type="text"
                maxLength={50}
                value={timeInput}
                onChange={(e) => setTimeInput(e.target.value)}
                placeholder="e.g. Today 5:30 PM"
                required
                className="w-full bg-[#171914] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#70D100]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[10px] text-white/50 uppercase mb-1">Campus Pickup Point</label>
            <input
              type="text"
              maxLength={60}
              value={spotInput}
              onChange={(e) => setSpotInput(e.target.value)}
              placeholder="e.g. Arch Gate / Tech Park"
              required
              className="w-full bg-[#171914] border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#70D100] mb-1.5"
            />
            <div className="flex flex-wrap gap-1">
              {CAMPUS_SPOTS.map((spot) => (
                <button
                  key={spot}
                  type="button"
                  onClick={() => setSpotInput(spot)}
                  className={`text-[10px] px-2 py-0.5 rounded-full border cursor-pointer transition-colors ${
                    spotInput === spot
                      ? 'bg-[#70D100]/20 text-[#70D100] border-[#70D100]/50'
                      : 'bg-white/5 text-white/65 border-white/10 hover:text-white'
                  }`}
                >
                  {spot}
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-1.5 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-[11px] uppercase tracking-wider cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving…' : meetup ? 'Send Updated Meetup' : 'Pin Meetup Card'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
