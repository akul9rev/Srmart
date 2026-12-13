import React, { useState, useEffect, useRef, useMemo } from 'react';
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

function getDateOptions() {
  const options = [];
  const now = Date.now();
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(now + i * 86400000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const iso = `${y}-${m}-${day}`;
    const label =
      i === 0
        ? 'Today'
        : i === 1
          ? 'Tomorrow'
          : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
    const shortLabel =
      i === 0
        ? 'Today'
        : i === 1
          ? 'Tomorrow'
          : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    options.push({ value: iso, label, shortLabel });
  }
  return options;
}

function getTimeOptions() {
  const options = [];
  for (let mins = 8 * 60; mins <= 22 * 60; mins += 30) {
    const h24 = Math.floor(mins / 60);
    const m = mins % 60;
    const value = `${String(h24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    const label = `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
    options.push({ value, label });
  }
  return options;
}

/**
 * Compact Meetup Invite Card rendered inline inside the chat conversation.
 * States: pending, confirmed, declined, cancelled.
 */
export function ChatMeetupBubble({
  meetup,
  isSeller,
  currentUserId,
  canEdit,
  onMeetupUpdated,
  showToast,
}) {
  const [saving, setSaving] = useState(false);

  if (!meetup) return null;

  const rawStatus = String(meetup.status || 'pending').toLowerCase();
  const status = rawStatus === 'proposed' ? 'pending' : rawStatus;
  const isConfirmed = status === 'confirmed';
  const isDeclined = status === 'declined';
  const isCancelled = status === 'cancelled';
  const isPending = status === 'pending';

  const isMyInvite = Boolean(
    currentUserId &&
    meetup.proposed_by &&
    String(meetup.proposed_by).toLowerCase() === String(currentUserId).toLowerCase()
  );

  const canRespond = isPending && !isMyInvite && canEdit;
  const canCancelPending = isPending && isMyInvite && canEdit;
  const canCancelConfirmed = isConfirmed && canEdit;

  const [datePart, timePart] = String(meetup.meetup_time || '')
    .split(/\s*[·•]\s*/)
    .map((s) => s.trim());

  const handleAccept = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await featureService.confirmMeetup(meetup.conversation_id, isSeller);
      if (res.success) {
        onMeetupUpdated?.(res.data);
        showToast?.('Meetup confirmed.');
      } else {
        showToast?.(res.error || 'Could not accept meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not accept meetup.');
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

  const handleCancel = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await featureService.cancelMeetup(meetup.conversation_id);
      if (res.success) {
        onMeetupUpdated?.(res.data);
        showToast?.('Meetup cancelled.');
      } else {
        showToast?.(res.error || 'Could not cancel meetup.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not cancel meetup.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={`w-full max-w-[270px] sm:max-w-[300px] rounded-2xl p-3.5 border text-xs ${
        isConfirmed
          ? 'bg-[#141a10] border-[#70D100]/45'
          : isDeclined || isCancelled
            ? 'bg-[#171616] border-white/10 opacity-85'
            : isMyInvite
              ? 'bg-[#16210d] border-[#70D100]/40'
              : 'bg-[#171913] border-white/15'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        {isConfirmed ? (
          <span className="font-semibold text-[13px] text-[#8CE626] flex items-center gap-1.5">
            <span className="text-[#70D100]" aria-hidden="true">✓</span>
            <span>Meetup confirmed</span>
          </span>
        ) : isDeclined ? (
          <span className="font-semibold text-[13px] text-white/65">Meetup declined</span>
        ) : isCancelled ? (
          <span className="font-semibold text-[13px] text-white/65">Meetup cancelled</span>
        ) : (
          <span className={`font-semibold text-[13px] ${isMyInvite ? 'text-[#8CE626]' : 'text-white'}`}>
            Meetup invite
          </span>
        )}
      </div>

      <div className="space-y-1 text-[12px] text-white/85">
        <div className="flex items-center justify-between gap-3">
          <span className="text-white/50">Price</span>
          <span className="font-semibold text-white">₹{Number(meetup.agreed_price || 0).toLocaleString('en-IN')}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-white/50">Date</span>
          <span>{datePart || meetup.meetup_time}</span>
        </div>
        {timePart && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-white/50">Time</span>
            <span>{timePart}</span>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <span className="text-white/50">Location</span>
          <span className="truncate text-right">{meetup.pickup_point}</span>
        </div>
      </div>

      {(canRespond || canCancelPending || canCancelConfirmed) && (
        <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between gap-2">
          {canRespond && (
            <>
              <button
                type="button"
                disabled={saving}
                onClick={handleAccept}
                className="flex-1 px-3 py-1.5 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-[11px] cursor-pointer disabled:opacity-50"
              >
                {saving ? '…' : 'Accept'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleDecline}
                className="flex-1 px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/15 text-white/85 text-[11px] font-medium cursor-pointer disabled:opacity-50"
              >
                Decline
              </button>
            </>
          )}

          {canCancelPending && (
            <>
              <span className="text-[11px] text-white/55">Awaiting response</span>
              <button
                type="button"
                disabled={saving}
                onClick={handleCancel}
                className="text-[11px] font-medium text-red-400/85 hover:text-red-300 cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Cancelling…' : 'Cancel'}
              </button>
            </>
          )}

          {canCancelConfirmed && (
            <button
              type="button"
              disabled={saving}
              onClick={handleCancel}
              className="text-[11px] font-medium text-white/60 hover:text-red-300 cursor-pointer disabled:opacity-50 ml-auto"
            >
              {saving ? 'Cancelling…' : 'Cancel meetup'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Compact Popup Modal for sending a campus meetup invite.
 */
export function ChatMeetupModal({
  isOpen,
  onClose,
  conversationId,
  conversation,
  product,
  currentUser,
  onMeetupSaved,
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
  const rawPickup = product?.pickupLocation || product?.pickup_location || '';
  const defaultPickup = rawPickup || CAMPUS_SPOTS[0];

  const dateOptions = useMemo(() => getDateOptions(), [isOpen]);
  const timeOptions = useMemo(() => getTimeOptions(), []);

  const [priceInput, setPriceInput] = useState(String(defaultPrice));
  const [dateInput, setDateInput] = useState(() => dateOptions[1]?.value || dateOptions[0]?.value || '');
  const [timeInput, setTimeInput] = useState('17:30');
  const [spotInput, setSpotInput] = useState(defaultPickup);
  const [openDropdown, setOpenDropdown] = useState(null); // 'date' | 'time' | 'location' | null
  const [saving, setSaving] = useState(false);

  const modalRef = useRef(null);
  const dateWrapRef = useRef(null);
  const timeWrapRef = useRef(null);
  const locationWrapRef = useRef(null);
  const wasOpenRef = useRef(false);
  useModalFocusTrap(isOpen, modalRef, () => {
    if (openDropdown) {
      setOpenDropdown(null);
    } else {
      onClose?.();
    }
  });

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      setOpenDropdown(null);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setPriceInput(String(defaultPrice));
    setDateInput(dateOptions[1]?.value || dateOptions[0]?.value || '');
    setTimeInput('17:30');
    setSpotInput(defaultPickup);
    setOpenDropdown(null);
  }, [isOpen, defaultPrice, defaultPickup, dateOptions]);

  useEffect(() => {
    if (!openDropdown) return undefined;
    const handlePointerDown = (e) => {
      const target = e.target;
      if (
        (dateWrapRef.current && dateWrapRef.current.contains(target)) ||
        (timeWrapRef.current && timeWrapRef.current.contains(target)) ||
        (locationWrapRef.current && locationWrapRef.current.contains(target))
      ) {
        return;
      }
      setOpenDropdown(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [openDropdown]);

  if (!isOpen || typeof document === 'undefined') return null;

  const selectedDateOption = dateOptions.find((o) => o.value === dateInput) || dateOptions[0];
  const selectedTimeOption = timeOptions.find((o) => o.value === timeInput) || { value: timeInput, label: timeInput };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!currentUser?.id) {
      showToast?.('Please sign in to send a meetup invite.');
      return;
    }
    if (!validConvId) {
      showToast?.('Send your first message before arranging a meetup.');
      return;
    }
    const cleanDate = selectedDateOption?.shortLabel || '';
    const cleanTime = selectedTimeOption?.label || '';
    const cleanSpot = spotInput.trim();
    if (!cleanDate || !cleanTime || !cleanSpot) {
      showToast?.('Please fill in date, time, and location.');
      return;
    }

    const combinedTime = `${cleanDate} · ${cleanTime}`;
    const nextPrice = Number(priceInput.replace(/[^\d]/g, '') || 0);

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
        onMeetupSaved?.(res.data);
        const msgText = `Meetup invite: ₹${Number(res.data.agreed_price || 0).toLocaleString('en-IN')} · ${combinedTime} · ${cleanSpot}`;
        sendChatPushAlert({
          conversationId: validConvId,
          fallbackSnippet: msgText,
        });
        showToast?.('Meetup invite sent.');
        onClose?.();
      } else {
        showToast?.(res.error || 'Could not send meetup invite.');
      }
    } catch (err) {
      showToast?.(err?.message || 'Could not send meetup invite.');
    } finally {
      setSaving(false);
    }
  };

  const renderChevron = (isOpenMenu) => (
    <svg
      width="10"
      height="6"
      viewBox="0 0 12 8"
      fill="none"
      className={`flex-shrink-0 transition-transform duration-200 ${
        isOpenMenu ? 'rotate-180 text-[#70D100]' : 'text-white/50'
      }`}
    >
      <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="Arrange meetup"
      className="fixed inset-0 z-[85] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl bg-[#131610] border border-white/15 p-4 sm:p-5 space-y-3.5 text-xs text-white shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm sm:text-base font-semibold text-white">Arrange Meetup</h3>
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
            onFocus={() => setOpenDropdown(null)}
            onChange={(e) => setPriceInput(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="450"
            required
            className="w-full bg-[#171914] border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {/* Date Dropdown (SRMART Sort Filter style) */}
          <div ref={dateWrapRef} className="relative">
            <label className="block text-[10px] text-white/55 uppercase mb-1">Date</label>
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={openDropdown === 'date'}
              onClick={() => setOpenDropdown((v) => (v === 'date' ? null : 'date'))}
              className={`w-full flex items-center justify-between gap-2 bg-[#171914] border ${
                openDropdown === 'date' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
              } rounded-xl px-3 py-2 text-xs text-white transition-all cursor-pointer`}
            >
              <span className="truncate">{selectedDateOption?.label}</span>
              {renderChevron(openDropdown === 'date')}
            </button>

            {openDropdown === 'date' && (
              <div className="absolute left-0 top-full mt-1.5 w-full max-h-48 overflow-y-auto no-scrollbar z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl">
                {dateOptions.map((opt) => {
                  const isSelected = dateInput === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setDateInput(opt.value);
                        setOpenDropdown(null);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-all flex items-center justify-between cursor-pointer ${
                        isSelected
                          ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                          : 'text-white/80 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && <span className="text-[#70D100] font-bold text-xs">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Time Dropdown (SRMART Sort Filter style) */}
          <div ref={timeWrapRef} className="relative">
            <label className="block text-[10px] text-white/55 uppercase mb-1">Time</label>
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={openDropdown === 'time'}
              onClick={() => setOpenDropdown((v) => (v === 'time' ? null : 'time'))}
              className={`w-full flex items-center justify-between gap-2 bg-[#171914] border ${
                openDropdown === 'time' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
              } rounded-xl px-3 py-2 text-xs text-white transition-all cursor-pointer`}
            >
              <span className="truncate">{selectedTimeOption?.label}</span>
              {renderChevron(openDropdown === 'time')}
            </button>

            {openDropdown === 'time' && (
              <div className="absolute right-0 top-full mt-1.5 w-full max-h-48 overflow-y-auto no-scrollbar z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl">
                {timeOptions.map((opt) => {
                  const isSelected = timeInput === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setTimeInput(opt.value);
                        setOpenDropdown(null);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-all flex items-center justify-between cursor-pointer ${
                        isSelected
                          ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                          : 'text-white/80 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {isSelected && <span className="text-[#70D100] font-bold text-xs">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Location Combobox: Type custom location OR pick from SRMART dropdown */}
        <div ref={locationWrapRef} className="relative">
          <label className="block text-[10px] text-white/55 uppercase mb-1">Location</label>
          <div
            className={`flex items-center bg-[#171914] border ${
              openDropdown === 'location' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 focus-within:border-[#70D100]'
            } rounded-xl transition-all`}
          >
            <input
              type="text"
              maxLength={60}
              value={spotInput}
              onFocus={() => setOpenDropdown('location')}
              onChange={(e) => {
                setSpotInput(e.target.value);
                if (openDropdown === 'location') setOpenDropdown(null);
              }}
              placeholder="Select or type location"
              required
              className="flex-1 min-w-0 bg-transparent px-3 py-2 text-xs text-white placeholder:text-white/40 outline-none"
            />
            <button
              type="button"
              onClick={() => setOpenDropdown((v) => (v === 'location' ? null : 'location'))}
              aria-label="Toggle location options"
              aria-expanded={openDropdown === 'location'}
              className="px-3 py-2 text-white/60 hover:text-white cursor-pointer flex items-center"
            >
              {renderChevron(openDropdown === 'location')}
            </button>
          </div>

          {openDropdown === 'location' && (
            <div className="absolute left-0 top-full mt-1.5 w-full max-h-48 overflow-y-auto no-scrollbar z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl">
              {CAMPUS_SPOTS.map((spot) => {
                const isSelected = spotInput.trim().toLowerCase() === spot.toLowerCase();
                return (
                  <button
                    key={spot}
                    type="button"
                    onClick={() => {
                      setSpotInput(spot);
                      setOpenDropdown(null);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl text-xs transition-all flex items-center justify-between cursor-pointer ${
                      isSelected
                        ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                        : 'text-white/80 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span>{spot}</span>
                    {isSelected && <span className="text-[#70D100] font-bold text-xs">✓</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full py-2.5 rounded-full bg-[#70D100] hover:bg-[#5fb300] text-black font-bold text-xs cursor-pointer disabled:opacity-50"
        >
          {saving ? 'Sending…' : 'Send Invite'}
        </button>
      </form>
    </div>,
    document.body
  );
}

export default ChatMeetupBubble;
