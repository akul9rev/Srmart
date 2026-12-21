import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { featureService } from '../services/featureService';
import { sendChatPushAlert } from '../services/pushService';
import { isUUID } from '../services/authService';
import { BUYERS_CHOICE_PICKUP } from '../data/products';

const CAMPUS_SPOTS = [
  'Arch Gate',
  'Tech Park',
  'Java Canteen',
  'Library',
  'Clock Tower',
  'Abode Valley',
  'Estancia',
];

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const HOURS_12 = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function formatTime12h(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return String(hhmm || '').trim();
  let h = Number(m[1]);
  const mins = m[2];
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${mins} ${ampm}`;
}

function parse24hParts(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  const h24 = m ? Number(m[1]) : 17;
  const min = m ? m[2] : '30';
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const hour12 = h24 % 12 || 12;
  return { hour12, min, ampm };
}

function to24hString(hour12, min, ampm) {
  let h24 = Number(hour12) % 12;
  if (ampm === 'PM') h24 += 12;
  return `${String(h24).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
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
  if (!clean) return 'Choose date';
  if (clean === getLocalIsoDate(0)) return 'Today';
  if (clean === getLocalIsoDate(1)) return 'Tomorrow';
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  return clean;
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
        sendChatPushAlert({
          conversationId: meetup.conversation_id,
          fallbackSnippet: 'Meetup confirmed',
        }).catch(() => {});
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
          <span>{/^\d{4}-\d{2}-\d{2}$/.test(datePart || '')
            ? new Date(`${datePart}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
            : /^(today|tomorrow|yesterday)$/i.test(datePart || '')
              ? `${datePart} (original invite; verify date)`
              : datePart || 'Date unavailable'}</span>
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
                className="min-h-[40px] px-3 text-xs font-medium text-red-400/85 hover:text-red-300 cursor-pointer disabled:opacity-50"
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
              className="min-h-[40px] px-3 text-xs font-medium text-white/60 hover:text-red-300 cursor-pointer disabled:opacity-50 ml-auto"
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
  const defaultPickup = rawPickup === BUYERS_CHOICE_PICKUP ? '' : (rawPickup || CAMPUS_SPOTS[0]);

  const [priceInput, setPriceInput] = useState(String(defaultPrice));
  const [dateInput, setDateInput] = useState(() => getLocalIsoDate(1));
  const [calMonth, setCalMonth] = useState(() => {
    const d = new Date(Date.now() + 86400000);
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [timeInput, setTimeInput] = useState('17:30');
  const [spotInput, setSpotInput] = useState(defaultPickup);
  const [openPopover, setOpenPopover] = useState(null); // 'date' | 'time' | 'location' | null
  const [saving, setSaving] = useState(false);

  const modalRef = useRef(null);
  const dateWrapRef = useRef(null);
  const timeWrapRef = useRef(null);
  const locationWrapRef = useRef(null);
  const wasOpenRef = useRef(false);
  useModalFocusTrap(isOpen, modalRef, () => {
    if (openPopover) {
      setOpenPopover(null);
    } else {
      onClose?.();
    }
  });

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      setOpenPopover(null);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const tomorrow = getLocalIsoDate(1);
    const d = new Date(Date.now() + 86400000);
    setPriceInput(String(defaultPrice));
    setDateInput(tomorrow);
    setCalMonth({ year: d.getFullYear(), month: d.getMonth() });
    setTimeInput('17:30');
    setSpotInput(defaultPickup);
    setOpenPopover(null);
  }, [isOpen, defaultPrice, defaultPickup]);

  useEffect(() => {
    if (!openPopover) return undefined;
    const handlePointerDown = (e) => {
      const target = e.target;
      if (
        (dateWrapRef.current && dateWrapRef.current.contains(target)) ||
        (timeWrapRef.current && timeWrapRef.current.contains(target)) ||
        (locationWrapRef.current && locationWrapRef.current.contains(target))
      ) {
        return;
      }
      setOpenPopover(null);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [openPopover]);

  if (!isOpen || typeof document === 'undefined') return null;

  const todayIso = getLocalIsoDate(0);
  const { hour12, min, ampm } = parse24hParts(timeInput);

  const firstOfMonth = new Date(calMonth.year, calMonth.month, 1);
  const startWeekday = firstOfMonth.getDay();
  const daysInMonth = new Date(calMonth.year, calMonth.month + 1, 0).getDate();
  const monthLabel = firstOfMonth.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const nowDate = new Date();
  const isCurrentMonth = calMonth.year === nowDate.getFullYear() && calMonth.month === nowDate.getMonth();

  const shiftMonth = (delta) => {
    setCalMonth((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  };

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
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(dateInput) ? dateInput : '';
    const cleanTime = formatTime12h(timeInput);
    const cleanSpot = spotInput.trim();
    if (!cleanDate || cleanDate < getLocalIsoDate(0) || !cleanTime || !cleanSpot) {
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
            onFocus={() => setOpenPopover(null)}
            onChange={(e) => setPriceInput(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="450"
            required
            className="w-full bg-[#171914] border border-white/15 rounded-xl px-3 py-2 text-xs text-white outline-none focus:border-[#70D100] focus:ring-2 focus:ring-[#70D100]/20 transition-all"
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {/* Custom SRMART-Themed Calendar Date Picker */}
          <div ref={dateWrapRef} className="relative">
            <label className="block text-[10px] text-white/55 uppercase mb-1">Date</label>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openPopover === 'date'}
              onClick={() => setOpenPopover((v) => (v === 'date' ? null : 'date'))}
              className={`w-full flex items-center justify-between gap-2 bg-[#171914] border ${
                openPopover === 'date' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
              } rounded-xl px-3 py-2 text-xs text-white transition-all cursor-pointer`}
            >
              <span className="truncate">{formatDateLabel(dateInput)}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={openPopover === 'date' ? 'text-[#70D100]' : 'text-white/55'}>
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
            </button>

            {openPopover === 'date' && (
              <div className="absolute left-0 top-full mt-1.5 w-64 z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.9)] p-3 backdrop-blur-xl">
                <div className="flex items-center justify-between mb-2.5">
                  <button
                    type="button"
                    disabled={isCurrentMonth}
                    onClick={() => shiftMonth(-1)}
                    className="w-6 h-6 rounded-lg flex items-center justify-center text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-25 cursor-pointer"
                    aria-label="Previous month"
                  >
                    ‹
                  </button>
                  <span className="text-xs font-semibold text-white">{monthLabel}</span>
                  <button
                    type="button"
                    onClick={() => shiftMonth(1)}
                    className="w-6 h-6 rounded-lg flex items-center justify-center text-white/70 hover:bg-white/10 hover:text-white cursor-pointer"
                    aria-label="Next month"
                  >
                    ›
                  </button>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center mb-1">
                  {WEEKDAYS.map((w) => (
                    <span key={w} className="text-[10px] font-medium text-white/40 py-0.5">
                      {w}
                    </span>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1 text-center">
                  {Array.from({ length: startWeekday }).map((_, i) => (
                    <span key={`empty-${i}`} />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, i) => {
                    const dayNum = i + 1;
                    const iso = `${calMonth.year}-${String(calMonth.month + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                    const isPast = iso < todayIso;
                    const isSelected = dateInput === iso;
                    const isToday = iso === todayIso;
                    return (
                      <button
                        key={iso}
                        type="button"
                        disabled={isPast}
                        onClick={() => {
                          setDateInput(iso);
                          setOpenPopover(null);
                        }}
                        className={`h-7 rounded-lg text-[11px] transition-all cursor-pointer disabled:opacity-25 disabled:cursor-not-allowed ${
                          isSelected
                            ? 'bg-[#70D100] text-black font-bold'
                            : isToday
                              ? 'border border-[#70D100]/50 text-[#70D100] hover:bg-[#70D100]/15'
                              : 'text-white/85 hover:bg-white/10'
                        }`}
                      >
                        {dayNum}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Custom SRMART-Themed Time Picker */}
          <div ref={timeWrapRef} className="relative">
            <label className="block text-[10px] text-white/55 uppercase mb-1">Time</label>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openPopover === 'time'}
              onClick={() => setOpenPopover((v) => (v === 'time' ? null : 'time'))}
              className={`w-full flex items-center justify-between gap-2 bg-[#171914] border ${
                openPopover === 'time' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 hover:border-white/30'
              } rounded-xl px-3 py-2 text-xs text-white transition-all cursor-pointer`}
            >
              <span className="truncate">{formatTime12h(timeInput)}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={openPopover === 'time' ? 'text-[#70D100]' : 'text-white/55'}>
                <circle cx="12" cy="12" r="10" />
                <polyline points="12 6 12 12 16 14" />
              </svg>
            </button>

            {openPopover === 'time' && (
              <div className="absolute right-0 top-full mt-1.5 w-52 z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.9)] p-2 backdrop-blur-xl">
                <div className="grid grid-cols-3 gap-1.5 h-44">
                  {/* Hours */}
                  <div className="overflow-y-auto no-scrollbar space-y-0.5 pr-0.5">
                    {HOURS_12.map((h) => {
                      const active = hour12 === h;
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() => setTimeInput(to24hString(h, min, ampm))}
                          className={`w-full py-1.5 rounded-lg text-[11px] cursor-pointer transition-all ${
                            active
                              ? 'bg-[#70D100]/20 text-[#70D100] font-bold'
                              : 'text-white/75 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          {h}
                        </button>
                      );
                    })}
                  </div>

                  {/* Minutes */}
                  <div className="overflow-y-auto no-scrollbar space-y-0.5 border-x border-white/10 px-1">
                    {MINUTES_60.map((m) => {
                      const active = min === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setTimeInput(to24hString(hour12, m, ampm))}
                          className={`w-full py-1.5 rounded-lg text-[11px] cursor-pointer transition-all ${
                            active
                              ? 'bg-[#70D100]/20 text-[#70D100] font-bold'
                              : 'text-white/75 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          {m}
                        </button>
                      );
                    })}
                  </div>

                  {/* AM / PM */}
                  <div className="flex flex-col gap-1 justify-start">
                    {['AM', 'PM'].map((period) => {
                      const active = ampm === period;
                      return (
                        <button
                          key={period}
                          type="button"
                          onClick={() => {
                            setTimeInput(to24hString(hour12, min, period));
                            setOpenPopover(null);
                          }}
                          className={`w-full py-2 rounded-lg text-[11px] cursor-pointer transition-all ${
                            active
                              ? 'bg-[#70D100] text-black font-bold'
                              : 'bg-white/5 text-white/75 hover:bg-white/10 hover:text-white'
                          }`}
                        >
                          {period}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Location Combobox: Type custom location OR pick from SRMART dropdown */}
        <div ref={locationWrapRef} className="relative">
          <label className="block text-[10px] text-white/55 uppercase mb-1">Location</label>
          <div
            className={`flex items-center bg-[#171914] border ${
              openPopover === 'location' ? 'border-[#70D100] ring-2 ring-[#70D100]/25' : 'border-white/15 focus-within:border-[#70D100]'
            } rounded-xl transition-all`}
          >
            <input
              type="text"
              maxLength={60}
              value={spotInput}
              onFocus={() => setOpenPopover('location')}
              onChange={(e) => {
                setSpotInput(e.target.value);
                if (openPopover === 'location') setOpenPopover(null);
              }}
              placeholder="Select or type location"
              required
              className="flex-1 min-w-0 bg-transparent px-3 py-2 text-xs text-white placeholder:text-white/40 outline-none"
            />
            <button
              type="button"
              onClick={() => setOpenPopover((v) => (v === 'location' ? null : 'location'))}
              aria-label="Toggle location options"
              aria-expanded={openPopover === 'location'}
              className="px-3 py-2 text-white/60 hover:text-white cursor-pointer flex items-center"
            >
              <svg
                width="10"
                height="6"
                viewBox="0 0 12 8"
                fill="none"
                className={`flex-shrink-0 transition-transform duration-200 ${
                  openPopover === 'location' ? 'rotate-180 text-[#70D100]' : 'text-white/50'
                }`}
              >
                <path d="M1.5 2L6 6.5L10.5 2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>

          {openPopover === 'location' && (
            <div className="absolute left-0 top-full mt-1.5 w-full max-h-48 overflow-y-auto no-scrollbar z-50 bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl">
              {CAMPUS_SPOTS.map((spot) => {
                const isSelected = spotInput.trim().toLowerCase() === spot.toLowerCase();
                return (
                  <button
                    key={spot}
                    type="button"
                    onClick={() => {
                      setSpotInput(spot);
                      setOpenPopover(null);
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
