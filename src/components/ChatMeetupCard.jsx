import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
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

const QUICK_DATES = ['Today', 'Tomorrow'];

function formatTime12h(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return String(hhmm || '').trim();
  let h = Number(m[1]);
  const mins = m[2];
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${mins} ${ampm}`;
}

function to24hTime(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return '17:30';
  let h = Number(m[1]);
  const mins = m[2];
  const ampm = (m[3] || '').toUpperCase();
  if (ampm === 'PM' && h < 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${mins}`;
}

function getLocalIsoDate(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateLabel(isoOrText) {
  const clean = String(isoOrText || '').trim();
  if (!clean) return 'Tomorrow';
  if (clean === getLocalIsoDate(0)) return 'Today';
  if (clean === getLocalIsoDate(1)) return 'Tomorrow';
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }
  return clean;
}

function splitMeetupDateTime(raw) {
  const str = String(raw || '').trim();
  if (!str) return { date: getLocalIsoDate(1), time: '17:30' };
  const parts = str.split(/\s*[·•]\s*/);
  const rawDate = parts[0]?.trim() || 'Tomorrow';
  const rawTime = parts.slice(1).join(' ').trim() || '5:30 PM';
  let isoDate = getLocalIsoDate(1);
  if (/^today$/i.test(rawDate)) isoDate = getLocalIsoDate(0);
  else if (/^tomorrow$/i.test(rawDate)) isoDate = getLocalIsoDate(1);
  else if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) isoDate = rawDate;
  else {
    const monMatch = rawDate.match(/^(\d{1,2})\s+([A-Za-z]{3,})$/);
    if (monMatch) {
      const monthNames = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
      const mIdx = monthNames.indexOf(monMatch[2].slice(0, 3).toLowerCase());
      const dayNum = Number(monMatch[1]);
      if (mIdx >= 0 && dayNum >= 1 && dayNum <= 31) {
        const now = new Date();
        let yr = now.getFullYear();
        const candidate = new Date(yr, mIdx, dayNum);
        if (candidate.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 86400000) {
          yr += 1;
        }
        isoDate = `${yr}-${String(mIdx + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
      }
    }
  }
  return { date: isoDate, time: to24hTime(rawTime) };
}

/**
 * Interactive Meetup Proposal Card rendered inline inside the chat conversation.
 */
export function ChatMeetupBubble({
  meetup,
  isSeller,
  currentUserId,
  canEdit,
  onSuggestChanges,
  onMeetupUpdated,
  onUnsendMeetup,
  onSendMeetupMessage,
  showToast,
}) {
  const [saving, setSaving] = useState(false);

  if (!meetup) return null;

  const status = String(meetup.status || 'proposed').toLowerCase();
  const isConfirmed = status === 'confirmed';
  const isDeclined = status === 'cancelled';
  const isMyProposal = Boolean(
    currentUserId &&
    meetup.proposed_by &&
    String(meetup.proposed_by).toLowerCase() === String(currentUserId).toLowerCase()
  );
  const myConfirmed = isSeller ? Boolean(meetup.accepted_by_seller) : Boolean(meetup.accepted_by_buyer);
  const otherRole = isSeller ? 'buyer' : 'seller';
  const canRespond = !isConfirmed && !isDeclined && !myConfirmed && canEdit;

  const handleConfirm = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await featureService.confirmMeetup(meetup.conversation_id, isSeller);
      if (res.success) {
        onMeetupUpdated?.(res.data);
        showToast?.('Meetup confirmed!');
      } else {
        showToast?.(res.error || 'Could not confirm meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not confirm meetup.');
    } finally {
      setSaving(false);
    }
  };

  const handleDecline = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await featureService.declineMeetup(meetup.conversation_id);
      if (res.success) {
        onMeetupUpdated?.(res.data);
        showToast?.('Meetup declined.');
      } else {
        showToast?.(res.error || 'Could not decline meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not decline meetup.');
    } finally {
      setSaving(false);
    }
  };

  const handleUnsend = async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (typeof onUnsendMeetup === 'function') {
        await onUnsendMeetup();
        return;
      }
      const res = await featureService.deleteMeetup(meetup.conversation_id);
      if (res.success) {
        onMeetupUpdated?.(null);
        showToast?.('Meetup proposal unsent.');
      } else {
        showToast?.(res.error || 'Could not unsend meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not unsend meetup.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={`w-full max-w-[290px] sm:max-w-[320px] rounded-2xl p-3.5 border text-xs shadow-lg transition-colors ${
        isConfirmed
          ? 'bg-[#141a10] border-[#70D100]/55'
          : isDeclined
            ? 'bg-[#181414] border-red-500/30 opacity-90'
            : isMyProposal
              ? 'bg-[#16210d] border-[#70D100]/45'
              : 'bg-[#171913] border-white/15'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <span className={`font-semibold text-[13px] ${isMyProposal && !isDeclined ? 'text-[#8CE626]' : 'text-white'}`}>
          {isConfirmed ? '✓ Meetup confirmed' : isDeclined ? 'Meetup declined' : 'Meetup proposed'}
        </span>
        {isConfirmed && (
          <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-[#70D100] text-black">
            Confirmed
          </span>
        )}
      </div>

      <div className="space-y-1.5 text-[12px] text-white/85">
        <div className="flex items-center gap-2">
          <span className="text-white/45 w-4 text-center">₹</span>
          <span className="font-semibold text-white">₹{Number(meetup.agreed_price || 0).toLocaleString('en-IN')}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-white/45 w-4 text-center">🕒</span>
          <span>{meetup.meetup_time}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-white/45 w-4 text-center">📍</span>
          <span>{meetup.pickup_point}</span>
        </div>
      </div>

      <div className="mt-3 pt-2.5 border-t border-white/10 space-y-2">
        <div className={`text-[11px] flex items-center gap-1.5 ${
          isConfirmed ? 'text-[#70D100]' : isDeclined ? 'text-red-300/85' : 'text-amber-300/90'
        }`}>
          <span>•</span>
          <span>
            {isConfirmed
              ? 'Confirmed by both buyer and seller'
              : isDeclined
                ? 'Proposal declined'
                : myConfirmed
                  ? `Waiting for ${otherRole} to confirm`
                  : 'Waiting for your response'}
          </span>
        </div>

        {canRespond && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={saving}
              onClick={handleConfirm}
              className="px-3 py-1.5 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-[11px] cursor-pointer disabled:opacity-50"
            >
              {saving ? '…' : 'Confirm'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onSuggestChanges}
              className="px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/15 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              Suggest Changes
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleDecline}
              className="px-2.5 py-1.5 rounded-full bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              Decline
            </button>
          </div>
        )}

        {!canRespond && canEdit && (
          <div className="flex items-center justify-between gap-3 pt-0.5">
            <button
              type="button"
              disabled={saving}
              onClick={onSuggestChanges}
              className="text-[11px] font-medium text-white/65 hover:text-[#70D100] transition-colors cursor-pointer disabled:opacity-50"
            >
              {isDeclined ? 'Propose new meetup →' : 'Suggest changes →'}
            </button>
            {isMyProposal && (
              <button
                type="button"
                disabled={saving}
                onClick={handleUnsend}
                className="text-[11px] font-medium text-red-400/85 hover:text-red-300 transition-colors cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Unsending…' : 'Unsend'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Compact Popup Modal for arranging or updating a campus meetup.
 */
export function ChatMeetupModal({
  isOpen,
  onClose,
  conversationId,
  conversation,
  product,
  currentUser,
  existingMeetup,
  onMeetupSaved,
  onSendMeetupMessage,
  showToast,
}) {
  const validConvId = isUUID(String(conversationId || '')) ? String(conversationId) : null;
  const resolvedSellerId = product?.seller?.id || product?.seller_id || conversation?.sellerId || conversation?.seller?.id || null;
  const isSeller = Boolean(
    (currentUser?.id && resolvedSellerId && String(currentUser.id).toLowerCase() === String(resolvedSellerId).toLowerCase()) ||
    conversation?.role === 'selling'
  );
  const resolvedListingId = isUUID(String(product?.id || ''))
    ? String(product.id)
    : (isUUID(String(conversation?.productId || '')) ? String(conversation.productId) : null);

  const defaultItemTitle = product?.title || conversation?.productTitle || 'Campus Item';
  const defaultPrice = product?.price ?? conversation?.productPrice ?? 0;
  const defaultPickup = product?.pickupLocation || product?.pickup_location || 'Arch Gate';

  const [priceInput, setPriceInput] = useState(String(defaultPrice));
  const [dateInput, setDateInput] = useState(() => getLocalIsoDate(1));
  const [timeInput, setTimeInput] = useState('17:30');
  const [spotInput, setSpotInput] = useState(defaultPickup);
  const [saving, setSaving] = useState(false);
  const modalRef = useRef(null);
  const wasOpenRef = useRef(false);
  useModalFocusTrap(isOpen, modalRef, onClose);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    if (existingMeetup) {
      setPriceInput(String(existingMeetup.agreed_price ?? defaultPrice));
      const { date, time } = splitMeetupDateTime(existingMeetup.meetup_time);
      setDateInput(date);
      setTimeInput(time);
      setSpotInput(existingMeetup.pickup_point || defaultPickup);
    } else {
      setPriceInput(String(defaultPrice));
      setDateInput(getLocalIsoDate(1));
      setTimeInput('17:30');
      setSpotInput(defaultPickup);
    }
  }, [isOpen, existingMeetup, defaultPrice, defaultPickup]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!currentUser?.id) {
      showToast?.('Please sign in to propose a meetup.');
      return;
    }
    if (!validConvId) {
      showToast?.('Send your first message first before arranging a meetup.');
      return;
    }
    const cleanDate = formatDateLabel(dateInput);
    const cleanTime = formatTime12h(timeInput);
    const cleanSpot = spotInput.trim();
    if (!cleanDate || !cleanTime || !cleanSpot) {
      showToast?.('Please fill in date, time, and location.');
      return;
    }

    const combinedTime = `${cleanDate} · ${cleanTime}`;
    const nextPrice = Number(priceInput.replace(/[^\d]/g, '') || 0);
    const prevMeetup = existingMeetup ? { ...existingMeetup } : null;
    const hasSameTerms = Boolean(
      prevMeetup &&
      Number(prevMeetup.agreed_price || 0) === nextPrice &&
      String(prevMeetup.meetup_time || '').trim() === combinedTime &&
      String(prevMeetup.pickup_point || '').trim() === cleanSpot
    );
    if (prevMeetup?.status === 'confirmed' && hasSameTerms) {
      onMeetupSaved?.(prevMeetup);
      showToast?.('Meetup is already confirmed!');
      onClose?.();
      return;
    }
    const isOtherPartyProposal = Boolean(
      prevMeetup?.proposed_by &&
      String(prevMeetup.proposed_by).toLowerCase() !== String(currentUser.id).toLowerCase()
    );
    const hasProposalChanged = Boolean(
      prevMeetup &&
      isOtherPartyProposal && (
        Number(prevMeetup.agreed_price || 0) !== nextPrice ||
        String(prevMeetup.meetup_time || '').trim() !== combinedTime ||
        String(prevMeetup.pickup_point || '').trim() !== cleanSpot
      )
    );
    setSaving(true);
    try {
      const res = await featureService.proposeMeetup({
        conversationId: validConvId,
        listingId: resolvedListingId,
        itemTitle: defaultItemTitle,
        agreedPrice: nextPrice,
        meetupTime: combinedTime,
        pickupPoint: cleanSpot,
        proposerId: currentUser.id,
        isSeller,
      });

      if (res.success) {
        if (prevMeetup && validConvId) {
          try {
            const histKey = `srmart_meetup_history_${validConvId}`;
            const existingHist = JSON.parse(sessionStorage.getItem(histKey) || '[]');
            const nextHist = [...(Array.isArray(existingHist) ? existingHist : []), {
              listing_id: prevMeetup.listing_id,
              item_title: prevMeetup.item_title,
              agreed_price: prevMeetup.agreed_price,
              meetup_time: prevMeetup.meetup_time,
              pickup_point: prevMeetup.pickup_point,
              proposed_by: prevMeetup.proposed_by,
              accepted_by_buyer: prevMeetup.accepted_by_buyer,
              accepted_by_seller: prevMeetup.accepted_by_seller,
              status: prevMeetup.status,
            }].slice(-10);
            sessionStorage.setItem(histKey, JSON.stringify(nextHist));
          } catch { }
        }
        if (hasProposalChanged && prevMeetup) {
          const prevSummary = `📍 Previous meetup proposal: ₹${Number(prevMeetup.agreed_price || 0).toLocaleString('en-IN')} • ${prevMeetup.meetup_time} @ ${prevMeetup.pickup_point}`;
          onSendMeetupMessage?.(prevSummary);
        }
        onMeetupSaved?.(res.data);
        const msgText = `📍 Meetup proposed: ₹${Number(res.data.agreed_price || 0).toLocaleString('en-IN')} • ${combinedTime} @ ${cleanSpot}`;
        sendChatPushAlert({
          conversationId: validConvId,
          fallbackSnippet: msgText,
        });
        showToast?.(existingMeetup ? 'Meetup proposal updated!' : 'Meetup proposal sent!');
        onClose?.();
      } else {
        showToast?.(res.error || 'Could not save meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not save meetup.');
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="Arrange meetup"
      className="fixed inset-0 z-[85] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl bg-[#131610] border border-white/15 p-4 sm:p-5 space-y-3.5 text-xs text-white shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm sm:text-base font-semibold text-white">
            📍 {existingMeetup ? 'Suggest Meetup Changes' : 'Arrange Meetup'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-full flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 cursor-pointer"
            aria-label="Close meetup popup"
          >
            ✕
          </button>
        </div>

        <div>
          <label className="block text-[10px] text-white/55 uppercase mb-1">Agreed Price (₹)</label>
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            value={priceInput}
            onChange={(e) => setPriceInput(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="450"
            required
            className="w-full bg-[#171914] border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[10px] text-white/55 uppercase mb-1">Date</label>
            <input
              type="date"
              min={getLocalIsoDate(0)}
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
              style={{ colorScheme: 'dark' }}
              required
              className="w-full bg-[#171914] border border-white/15 rounded-xl px-2.5 py-2 text-xs text-white outline-none focus:border-[#70D100] mb-1.5"
            />
            <div className="flex gap-1">
              {QUICK_DATES.map((d, idx) => {
                const iso = getLocalIsoDate(idx);
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDateInput(iso)}
                    className={`text-[10px] px-2 py-0.5 rounded-full border cursor-pointer ${
                      dateInput === iso
                        ? 'bg-[#70D100]/20 text-[#70D100] border-[#70D100]/50'
                        : 'bg-white/5 text-white/65 border-white/10 hover:text-white'
                    }`}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-[10px] text-white/55 uppercase mb-1">Time</label>
            <input
              type="time"
              value={timeInput}
              onChange={(e) => setTimeInput(e.target.value)}
              style={{ colorScheme: 'dark' }}
              required
              className="w-full bg-[#171914] border border-white/15 rounded-xl px-2.5 py-2 text-xs text-white outline-none focus:border-[#70D100]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[10px] text-white/55 uppercase mb-1">Location</label>
          <input
            type="text"
            maxLength={60}
            value={spotInput}
            onChange={(e) => setSpotInput(e.target.value)}
            placeholder="e.g. Arch Gate"
            required
            className="w-full bg-[#171914] border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100] mb-1.5"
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

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-full text-xs text-white/70 hover:text-white bg-white/5 hover:bg-white/10 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-xs cursor-pointer disabled:opacity-50"
          >
            {saving ? 'Sending…' : existingMeetup ? 'Send Changes' : 'Send Proposal'}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
}

export default ChatMeetupBubble;
