import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { notifyModeration } from '../services/moderationAlert';

const reasons = ['Spam or misleading information', 'Scam or fraud', 'Offensive content', 'Prohibited item', 'Duplicate listing', 'Other'];
const button = 'min-h-10 px-3 rounded-xl border border-white/20 hover:bg-white/10 text-sm';
const card = 'rounded-2xl bg-[#10120e] p-4 text-white text-sm space-y-3 break-words';
const date = value => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

function Pages({ offset, count, onChange }) {
  if (!offset && count < 20) return null;
  return <div className="flex gap-2">
    {offset > 0 && <button className={button} onClick={() => onChange(offset - 20)}>Previous</button>}
    {count === 20 && <button className={button} onClick={() => onChange(offset + 20)}>Next</button>}
  </div>;
}

export default function ModerationPanel({ userId }) {
  const [inbox, setInbox] = useState(null);
  const [noticeOffset, setNoticeOffset] = useState(0);
  const [tab, setTab] = useState(() => new URLSearchParams(location.search).get('moderation') === 'reports' ? 'reports' : '');
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    supabase.rpc('my_moderation', { p_action: 'inbox', p_offset: noticeOffset }).then(({ data, error }) => {
      if (active && !error) setInbox(data);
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
      else setRows(data);
      setLoading(false);
    });
    return () => { active = false; };
  }, [inbox?.admin, tab, offset, revision]);

  async function confirm(event) {
    event.preventDefault();
    if (saving || !pending) return;
    const { action, row } = pending;
    const form = new FormData(event.currentTarget);
    const account = action === 'block' || action === 'unblock';
    setSaving(true);
    setError('');
    try {
      const { error } = await supabase.rpc('my_moderation', {
        p_action: action, p_target: account ? row.seller_id || row.id : row.report_id,
        p_reason: form.get('reason') || '', p_remarks: String(form.get('remarks') || '').trim(),
      });
      if (error) throw error;
      if (action === 'remove') {
        void notifyModeration('removal', row.id);
        for (const key of [row.id, row.slug].filter(Boolean)) {
          fetch(`/api/listing/${encodeURIComponent(String(key).toLowerCase())}`, {
            method: 'HEAD',
            headers: { 'Cache-Control': 'no-cache' },
          }).catch(() => {});
        }
      }
      setPending(null);
      setRevision(value => value + 1);
    } catch {
      setError('Couldn’t confirm the change. Check your remarks or refresh and try again.');
    } finally {
      setSaving(false);
    }
  }

  if (!inbox) return null;
  return <>
    {(inbox.notices.length > 0 || noticeOffset > 0) && <section className={card}>
      <h2 className="font-bold">Removed listings</h2>
      {inbox.notices.map(item => <div key={item.listing_id || item.created_at} className="border-t border-white/10 pt-2">
        <strong>{item.title}</strong> · {date(item.created_at)}
        <p>{item.reason}</p>
        {item.remarks && <p className="text-white/75 whitespace-pre-wrap">{item.remarks}</p>}
      </div>)}
      <Pages offset={noticeOffset} count={inbox.notices.length} onChange={setNoticeOffset} />
    </section>}
    {inbox.admin && <section className={card} aria-label="Moderation">
      <div className="flex flex-wrap gap-2">
        {['reports', 'blocked'].map(key => <button key={key} disabled={saving} aria-expanded={tab === key}
          className={button + (tab === key ? ' bg-[#70D100] text-black font-bold hover:bg-[#70D100]' : '')}
          onClick={() => { setTab(tab === key ? '' : key); setOffset(0); setPending(null); }}>
          {key === 'reports' ? 'Reports' : 'Blocked accounts'}
        </button>)}
        {tab && <button className="ml-auto text-[#91dc47]" disabled={saving}
          onClick={() => { setPending(null); setRevision(value => value + 1); }}>Refresh</button>}
      </div>
      {tab && <>
        {loading && <p role="status">Loading…</p>}
        {!loading && !rows.length && !error && <p className="text-white/65">{offset ? 'End of list.' : tab === 'reports' ? 'No open reports.' : 'No blocked accounts.'}</p>}
        {rows.map(row => {
          const reported = tab === 'reports';
          const id = row.seller_id || row.id;
          const ask = action => { setError(''); setPending({ action, row }); };
          return <article key={row.report_id || row.id} className="border-t border-white/15 pt-3 space-y-2">
            <div className="flex items-center gap-3">
              {reported && row.cover_image_url && <img className="size-14 object-cover rounded-lg" alt="" src={row.cover_image_url} loading="lazy" referrerPolicy="no-referrer" />}
              <div className="min-w-0">
                {reported && <p className="font-semibold">{row.title} · {row.total} open</p>}
                <p>{row.full_name} · <span className="font-mono text-white/65">{id.slice(0,8)}</span></p>
                <p className="text-xs text-white/65">{reported ? date(row.created_at) : row.suspended_at && 'Blocked ' + date(row.suspended_at)}</p>
              </div>
            </div>
            {reported && <div><strong>{row.reason}</strong><p className="text-white/75">{row.description}</p></div>}
            {pending?.row === row ? <form onSubmit={confirm} className="space-y-2">
              <p className="font-semibold">{{
                remove: 'Remove this listing? The seller will see your reason and remarks.',
                block: 'Block this account until you unblock it?',
                unblock: 'Restore access for this account?',
                dismiss: 'Dismiss this report and keep the listing as it is?',
              }[pending.action]}</p>
              {pending.action === 'remove' && <>
                <select className="w-full rounded-lg bg-neutral-800 p-3" name="reason" aria-label="Removal reason" required defaultValue="">
                  <option disabled value="">Select a reason</option>
                  {reasons.map(reason => <option key={reason}>{reason}</option>)}
                </select>
                <textarea name="remarks" aria-label="Remarks for seller" maxLength={500} placeholder="Remarks for seller (required for Other)"
                  className="w-full bg-neutral-800 rounded-lg p-3" />
              </>}
              <div className="flex gap-2">
                <button disabled={saving} className={button + ' text-[#91dc47]'}>{saving ? 'Saving…' : 'Confirm ' + pending.action}</button>
                <button type="button" className={button} disabled={saving} onClick={() => { setPending(null); setError(''); }}>Cancel</button>
              </div>
            </form> : <div className="flex gap-2 flex-wrap">
              {reported ? <>
                {row.status !== 'deleted' && <a className={button + ' inline-flex items-center'} href={'/product/' + encodeURIComponent(row.slug || row.id)}>View listing</a>}
                <button disabled={saving} className={button} onClick={() => ask('dismiss')}>Dismiss</button>
                {row.status !== 'deleted' && <button disabled={saving} className={button + ' text-red-300'} onClick={() => ask('remove')}>Remove</button>}
                {id !== userId && !row.is_suspended && <button disabled={saving} className={button + ' text-red-300'} onClick={() => ask('block')}>Block account</button>}
              </> : <button disabled={saving} className={button} onClick={() => ask('unblock')}>Unblock</button>}
            </div>}
          </article>;
        })}
        {error && <p role="alert" className="text-red-300">{error}</p>}
        {!saving && <Pages offset={offset} count={rows.length} onChange={next => { setPending(null); setOffset(next); }} />}
      </>}
    </section>}
  </>;
}
