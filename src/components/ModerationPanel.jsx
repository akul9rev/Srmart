import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, X } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { notifyModeration } from '../services/moderationAlert';
import { getOptimizedImageUrl } from '../utils/cdnUtils';

const reasons = ['Spam or misleading information', 'Scam or fraud', 'Offensive content', 'Prohibited item', 'Duplicate listing', 'Other'];
const button = 'min-h-9 px-3 rounded-xl border border-white/20 hover:bg-white/10 text-xs sm:text-sm font-medium transition-colors cursor-pointer disabled:opacity-50';
const card = 'rounded-2xl bg-[#10120e] border border-white/10 p-4 text-white text-sm space-y-3 break-words';
const date = value => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function Pages({ offset, hasMore, onChange }) {
  if (!offset && !hasMore) return null;
  return (
    <div className="flex gap-2 pt-1">
      {offset > 0 && <button type="button" className={button} onClick={() => onChange(Math.max(0, offset - 20))}>Previous</button>}
      {hasMore && <button type="button" className={button} onClick={() => onChange(offset + 20)}>Next</button>}
    </div>
  );
}

function getDismissedRemovalsKey(userId) {
  return `srmart_dismissed_removals_${userId || 'anon'}`;
}

function loadDismissedRemovals(userId) {
  try {
    const raw = localStorage.getItem(getDismissedRemovalsKey(userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export default function ModerationPanel({ userId }) {
  const [inbox, setInbox] = useState(null);
  const [inboxError, setInboxError] = useState(false);
  const [noticeOffset, setNoticeOffset] = useState(0);
  const [dismissedRemovalIds, setDismissedRemovalIds] = useState(() => loadDismissedRemovals(userId));
  const [showDismissWarning, setShowDismissWarning] = useState(false);
  const [selectedRemovalReason, setSelectedRemovalReason] = useState('');
  const [noticeError, setNoticeError] = useState('');
  const [recentlyRemovedSeller, setRecentlyRemovedSeller] = useState(null);
  const [tab, setTab] = useState(() => new URLSearchParams(location.search).get('moderation') === 'reports' ? 'reports' : '');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState([]);
  const [expandedListingId, setExpandedListingId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setInboxError(false);
    supabase.rpc('my_moderation', { p_action: 'inbox', p_offset: noticeOffset }).then(({ data, error }) => {
      if (!active) return;
      if (error || !data) {
        setInboxError(true);
      } else {
        setInbox(data);
        setInboxError(false);
      }
    });
    return () => { active = false; };
  }, [userId, noticeOffset, revision]);

  useEffect(() => {
    if (!tab || !inbox?.admin) return;
    let active = true;
    setLoading(true);
    setRows([]);
    setError('');
    supabase.rpc('my_moderation', { p_action: tab, p_offset: offset }).then(({ data, error }) => {
      if (!active) return;
      if (error) setError('Couldn’t load this list. Refresh to retry.');
      else setRows(Array.isArray(data) ? data : []);
      setLoading(false);
    });
    return () => { active = false; };
  }, [inbox?.admin, tab, offset, revision]);

  const groupedListings = useMemo(() => {
    if (tab !== 'reports') return [];
    const map = new Map();
    for (const row of rows) {
      const key = row.id;
      if (!map.has(key)) {
        map.set(key, {
          id: row.id,
          title: row.title,
          slug: row.slug,
          cover_image_url: row.cover_image_url,
          seller_id: row.seller_id,
          full_name: row.full_name,
          status: row.status,
          is_suspended: row.is_suspended,
          total: Number(row.total) || 1,
          latestAt: row.created_at,
          reports: [],
        });
      }
      const group = map.get(key);
      group.reports.push(row);
      if (Number(row.total) > group.total) group.total = Number(row.total);
      if (row.created_at && new Date(row.created_at) > new Date(group.latestAt || 0)) {
        group.latestAt = row.created_at;
      }
    }
    return Array.from(map.values());
  }, [rows, tab]);

  async function confirm(event) {
    event.preventDefault();
    if (saving || !pending) return;
    const { action, targetId, listingId, slug } = pending;
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      const { error } = await supabase.rpc('my_moderation', {
        p_action: action,
        p_target: targetId,
        p_reason: form.get('reason') || '',
        p_remarks: String(form.get('remarks') || '').trim(),
      });
      if (error) throw error;
      if (action === 'remove') {
        void notifyModeration('removal', listingId);
        for (const key of [listingId, slug].filter(Boolean)) {
          fetch(`/api/listing/${encodeURIComponent(String(key).toLowerCase())}`, {
            method: 'HEAD',
            headers: { 'Cache-Control': 'no-cache' },
          }).catch(() => {});
        }
        if (pending.sellerId && pending.sellerId !== userId && !pending.sellerSuspended) {
          setRecentlyRemovedSeller({
            id: pending.sellerId,
            name: pending.sellerName || 'Seller',
            listingTitle: pending.listingTitle || 'listing',
          });
        }
        setExpandedListingId(null);
      }
      if (action === 'block' && recentlyRemovedSeller?.id === targetId) {
        setRecentlyRemovedSeller(null);
      }
      setPending(null);
      setSelectedRemovalReason('');
      setRevision(value => value + 1);
    } catch (err) {
      const msg = typeof err?.message === 'string' && err.message.trim()
        ? err.message.trim()
        : 'Couldn’t confirm the change. Check your remarks or refresh and try again.';
      setError(msg);
    } finally {
      setSaving(false);
    }
  }

  function renderConfirmForm() {
    if (!pending) return null;
    const labelMap = {
      remove: 'Remove this listing? The seller will see your reason and remarks.',
      block: 'Block this account until you unblock it?',
      unblock: 'Restore access for this account?',
      dismiss: 'Dismiss this report and keep the listing as it is?',
    };
    return (
      <form onSubmit={confirm} className="rounded-xl bg-white/5 border border-white/15 p-3 space-y-2.5">
        <p className="text-xs sm:text-sm font-semibold text-white">{labelMap[pending.action]}</p>
        {pending.action === 'remove' && (
          <>
            <select
              className="w-full rounded-lg bg-neutral-900 border border-white/15 p-2.5 text-sm text-white"
              name="reason"
              aria-label="Removal reason"
              required
              value={selectedRemovalReason}
              onChange={(e) => setSelectedRemovalReason(e.target.value)}
            >
              <option disabled value="">Select a reason</option>
              {reasons.map(reason => <option key={reason}>{reason}</option>)}
            </select>
            <textarea
              name="remarks"
              aria-label="Remarks for seller"
              maxLength={500}
              required={selectedRemovalReason === 'Other'}
              placeholder="Remarks for seller (required for Other)"
              className="w-full rounded-lg bg-neutral-900 border border-white/15 p-2.5 text-sm text-white"
            />
          </>
        )}
        {error && <p role="alert" className="text-red-300 text-xs">{error}</p>}
        <div className="flex gap-2">
          <button disabled={saving} className={`${button} bg-[#70D100] text-black border-[#70D100] hover:bg-[#82e316]`}>
            {saving ? 'Saving…' : `Confirm ${pending.action}`}
          </button>
          <button
            type="button"
            className={button}
            disabled={saving}
            onClick={() => { setPending(null); setSelectedRemovalReason(''); setError(''); }}
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }

  useEffect(() => {
    setDismissedRemovalIds(loadDismissedRemovals(userId));
  }, [userId]);

  const visibleNotices = useMemo(() => {
    const dismissedSet = new Set(dismissedRemovalIds);
    return (inbox?.notices || []).filter(item => {
      const id = String(item.listing_id || `${item.title}-${item.created_at}`);
      return !dismissedSet.has(id);
    });
  }, [inbox?.notices, dismissedRemovalIds]);

  useEffect(() => {
    if (!showDismissWarning) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowDismissWarning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showDismissWarning]);

  const handleConfirmDismissNotices = () => {
    const newIds = (inbox?.notices || []).map(item => String(item.listing_id || `${item.title}-${item.created_at}`));
    const merged = Array.from(new Set([...dismissedRemovalIds, ...newIds])).slice(-200);
    setDismissedRemovalIds(merged);
    try {
      localStorage.setItem(getDismissedRemovalsKey(userId), JSON.stringify(merged));
      setNoticeError('');
    } catch {
      setNoticeError('Could not save dismissed notice on this device (storage full or blocked).');
    }
    setShowDismissWarning(false);
  };

  if (!inbox) {
    if (!inboxError) return null;
    return (
      <section className={card} aria-label="Moderation status">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-red-300">Couldn’t load moderation notices right now.</p>
          <button type="button" className={button} onClick={() => setRevision(value => value + 1)}>
            Retry
          </button>
        </div>
      </section>
    );
  }
  const hasMoreNotices = Boolean(inbox.notices_has_more);
  const totalListRows = Number(rows[0]?.total_rows);
  const listHasMore = Number.isFinite(totalListRows) && totalListRows > 0
    ? offset + rows.length < totalListRows
    : rows.length === 20;
  return (
    <>
      {(visibleNotices.length > 0 || hasMoreNotices || noticeOffset > 0 || noticeError) && (
        <section className="rounded-2xl bg-[#10120e] border border-amber-400/25 p-4 text-white text-sm space-y-3 break-words shadow-lg">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="size-8 rounded-full bg-amber-400/15 border border-amber-400/30 text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle size={15} aria-hidden="true" />
              </div>
              <h2 className="font-bold text-base text-white truncate">Removed listings</h2>
            </div>
            <button
              type="button"
              aria-label="Close removed listings notice"
              title="Close notice"
              onClick={() => setShowDismissWarning(true)}
              className="size-8 rounded-full bg-white/5 hover:bg-white/15 text-white/60 hover:text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-2">
            {visibleNotices.map(item => {
              const noticeKey = String(item.listing_id || `${item.title}-${item.created_at}`);
              return (
                <div
                  key={noticeKey}
                  className="rounded-xl bg-black/40 border border-white/10 p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-white truncate">{item.title}</p>
                    <p className="text-[11px] text-white/50">{date(item.created_at)}</p>
                    {item.remarks && (
                      <p className="text-xs text-white/75 whitespace-pre-wrap pt-1">{item.remarks}</p>
                    )}
                  </div>
                  <span className="inline-flex self-start sm:self-center items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-400/15 text-amber-300 border border-amber-400/30 shrink-0 sm:max-w-[55%] sm:text-right">
                    {item.reason}
                  </span>
                </div>
              );
            })}
          </div>

          {noticeError && <p role="alert" className="text-red-300 text-xs">{noticeError}</p>}
          <Pages offset={noticeOffset} hasMore={hasMoreNotices} onChange={setNoticeOffset} />
        </section>
      )}

      {showDismissWarning && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-5"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="removal-warning-title"
          onClick={() => setShowDismissWarning(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-[#171914] border border-white/15 p-5 shadow-2xl space-y-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="size-11 rounded-full bg-amber-400/15 border border-amber-400/35 text-amber-400 flex items-center justify-center mx-auto">
              <AlertTriangle size={20} aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h3 id="removal-warning-title" className="text-sm sm:text-base font-bold text-white">
                Before you close this notice
              </h3>
              <p className="text-xs sm:text-sm text-white/70 leading-relaxed">
                Please do not post listings that violate SRMART guidelines. Posting similar listings again could result in your account being blocked.
              </p>
            </div>
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowDismissWarning(false)}
                className="flex-1 py-2.5 rounded-full bg-white/10 hover:bg-white/15 text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDismissNotices}
                className="flex-1 py-2.5 rounded-full bg-[#70D100] hover:bg-[#82e316] text-black text-xs font-bold transition-colors cursor-pointer"
              >
                I Understand
              </button>
            </div>
          </div>
        </div>
      )}

      {inbox.admin && (
        <section className={card} aria-label="Moderation">
          <div className="flex items-center flex-wrap gap-2">
            {['reports', 'blocked'].map(key => (
              <button
                key={key}
                type="button"
                disabled={saving}
                aria-expanded={tab === key}
                className={button + (tab === key ? ' bg-[#70D100] text-black font-bold border-[#70D100] hover:bg-[#70D100]' : ' text-white/80')}
                onClick={() => {
                  setTab(tab === key ? '' : key);
                  setOffset(0);
                  setPending(null);
                  setExpandedListingId(null);
                }}
              >
                {key === 'reports' ? 'Reports' : 'Blocked accounts'}
              </button>
            ))}
            {tab && (
              <button
                type="button"
                className="ml-auto text-xs font-semibold text-[#91dc47] hover:underline cursor-pointer disabled:opacity-50"
                disabled={saving}
                onClick={() => { setPending(null); setRevision(value => value + 1); }}
              >
                Refresh
              </button>
            )}
          </div>

          {tab === 'reports' && (
            <div className="space-y-2.5">
              {recentlyRemovedSeller && (
                <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 flex flex-wrap items-center justify-between gap-2.5">
                  <p className="text-xs text-amber-100">
                    Removed <strong>{recentlyRemovedSeller.listingTitle}</strong>. Want to block <strong>{recentlyRemovedSeller.name}</strong> too?
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={saving}
                      className={`${button} text-red-300 border-red-400/40 hover:bg-red-500/20`}
                      onClick={() => {
                        setError('');
                        setPending({ action: 'block', targetId: recentlyRemovedSeller.id, listingId: null });
                      }}
                    >
                      Block seller
                    </button>
                    <button
                      type="button"
                      className="text-xs text-white/60 hover:text-white cursor-pointer"
                      onClick={() => setRecentlyRemovedSeller(null)}
                    >
                      Dismiss
                    </button>
                  </div>
                  {pending?.action === 'block' && pending.targetId === recentlyRemovedSeller.id && !pending.listingId && (
                    <div className="w-full pt-1">{renderConfirmForm()}</div>
                  )}
                </div>
              )}
              {loading && <p role="status" className="text-white/60 text-xs py-2">Loading…</p>}
              {!loading && groupedListings.length === 0 && !error && (
                <p className="text-white/60 text-xs py-2">{offset ? 'End of list.' : 'No open reports.'}</p>
              )}

              {groupedListings.map(group => {
                const isOpen = expandedListingId === group.id;
                const complaintLabel = group.total === 1 ? '1 complaint' : `${group.total} complaints`;
                const pendingOnGroup = pending && pending.listingId === group.id;
                return (
                  <article key={group.id} className="rounded-xl border border-white/15 bg-black/40 overflow-hidden">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => {
                        setError('');
                        setPending(null);
                        setExpandedListingId(isOpen ? null : group.id);
                      }}
                      className="w-full p-3 flex items-center gap-3 text-left hover:bg-white/5 transition-colors cursor-pointer"
                    >
                      {group.cover_image_url ? (
                        <img
                          className="size-12 object-cover rounded-lg shrink-0 bg-white/5"
                          alt=""
                          src={getOptimizedImageUrl(group.cover_image_url)}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="size-12 rounded-lg shrink-0 bg-white/5 border border-white/10" />
                      )}

                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-white truncate">{group.title}</p>
                        <p className="text-xs text-white/60 truncate">
                          {group.full_name} · {date(group.latestAt)}
                          {group.status === 'deleted' ? ' · Removed' : ''}
                          {group.is_suspended ? ' · Blocked' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold whitespace-nowrap ${
                          group.total >= 5
                            ? 'bg-red-500/20 text-red-300 border border-red-400/35'
                            : 'bg-amber-400/15 text-amber-300 border border-amber-400/30'
                        }`}>
                          {complaintLabel}
                        </span>
                        {isOpen
                          ? <ChevronDown size={16} className="text-white/60" aria-hidden="true" />
                          : <ChevronRight size={16} className="text-white/60" aria-hidden="true" />}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="px-3 pb-3 pt-2 border-t border-white/10 space-y-3 bg-[#141711]">
                        <div className="flex flex-wrap gap-2">
                          {group.status !== 'deleted' && (
                            <a
                              className={`${button} inline-flex items-center text-white/90`}
                              href={`/product/${encodeURIComponent(group.slug || group.id)}`}
                            >
                              View listing
                            </a>
                          )}
                          {group.status !== 'deleted' && (
                            <button
                              type="button"
                              disabled={saving}
                              className={`${button} text-red-300 border-red-400/35 hover:bg-red-500/15`}
                              onClick={() => {
                                setError('');
                                setPending({
                                  action: 'remove',
                                  targetId: group.reports[0].report_id,
                                  listingId: group.id,
                                  slug: group.slug,
                                  sellerId: group.seller_id,
                                  sellerName: group.full_name,
                                  sellerSuspended: group.is_suspended,
                                  listingTitle: group.title,
                                });
                              }}
                            >
                              Remove listing
                            </button>
                          )}
                          {group.seller_id !== userId && !group.is_suspended && (
                            <button
                              type="button"
                              disabled={saving}
                              className={`${button} text-red-300 border-red-400/35 hover:bg-red-500/15`}
                              onClick={() => {
                                setError('');
                                setPending({
                                  action: 'block',
                                  targetId: group.seller_id,
                                  listingId: group.id,
                                });
                              }}
                            >
                              Block seller
                            </button>
                          )}
                        </div>

                        {pendingOnGroup && (pending.action === 'remove' || pending.action === 'block') && renderConfirmForm()}

                        <div className="space-y-2">
                          <p className="text-[11px] uppercase tracking-wider font-semibold text-white/50">
                            Individual complaints ({group.reports.length}{group.total > group.reports.length ? ` of ${group.total} on this page` : ''})
                          </p>
                          {group.reports.map((report, idx) => (
                            <div key={report.report_id} className="rounded-xl bg-black/40 border border-white/10 p-3 space-y-2">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="font-semibold text-white text-xs sm:text-sm">
                                    #{idx + 1} · {report.reason}
                                  </p>
                                  <p className="text-[11px] text-white/50">{date(report.created_at)}</p>
                                </div>
                                <button
                                  type="button"
                                  disabled={saving}
                                  className="px-2.5 py-1 rounded-lg border border-white/15 text-[11px] font-medium text-white/75 hover:bg-white/10 cursor-pointer shrink-0 disabled:opacity-50"
                                  onClick={() => {
                                    setError('');
                                    setPending({
                                      action: 'dismiss',
                                      targetId: report.report_id,
                                      listingId: group.id,
                                    });
                                  }}
                                >
                                  Dismiss
                                </button>
                              </div>
                              {report.description && (
                                <p className="text-xs text-white/75 whitespace-pre-wrap">{report.description}</p>
                              )}
                              {pending?.action === 'dismiss' && pending.targetId === report.report_id && renderConfirmForm()}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}

              {error && <p role="alert" className="text-red-300 text-xs">{error}</p>}
              {!saving && (
                <Pages
                  offset={offset}
                  hasMore={listHasMore}
                  onChange={next => { setPending(null); setExpandedListingId(null); setOffset(next); }}
                />
              )}
            </div>
          )}

          {tab === 'blocked' && (
            <div className="space-y-2.5">
              {loading && <p role="status" className="text-white/60 text-xs py-2">Loading…</p>}
              {!loading && !rows.length && !error && (
                <p className="text-white/60 text-xs py-2">{offset ? 'End of list.' : 'No blocked accounts.'}</p>
              )}

              {rows.map(row => (
                <article key={row.id} className="rounded-xl border border-white/15 bg-black/40 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold text-white truncate">
                        {row.full_name} <span className="font-mono text-xs text-white/50">· {row.id.slice(0, 8)}</span>
                      </p>
                      <p className="text-xs text-white/60">
                        {row.suspended_at ? `Blocked ${date(row.suspended_at)}` : 'Blocked'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      className={button}
                      onClick={() => {
                        setError('');
                        setPending({ action: 'unblock', targetId: row.id });
                      }}
                    >
                      Unblock
                    </button>
                  </div>
                  {pending?.action === 'unblock' && pending.targetId === row.id && renderConfirmForm()}
                </article>
              ))}

              {error && <p role="alert" className="text-red-300 text-xs">{error}</p>}
              {!saving && (
                <Pages
                  offset={offset}
                  hasMore={listHasMore}
                  onChange={next => { setPending(null); setOffset(next); }}
                />
              )}
            </div>
          )}
        </section>
      )}
    </>
  );
}
