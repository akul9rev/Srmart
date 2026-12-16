import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';

export default function PrivateChatPhoto({ messageId, previewUrl, onOpen, eager }) {
  const containerRef = useRef(null);
  const [visible, setVisible] = useState(eager);
  const [photo, setPhoto] = useState(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const src = previewUrl?.startsWith('blob:') ? previewUrl : photo;

  useEffect(() => {
    if (visible || !containerRef.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true);
    }, { rootMargin: '120px' });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (previewUrl?.startsWith('blob:') || !visible || !supabase) return;
    let cancelled = false;
    const controller = new AbortController();
    setUnavailable(false);
    setPhoto(null);
    const load = async () => {
      try {
        const { data } = await supabase.auth.getSession();
        if (cancelled) return;
        if (!data?.session?.access_token) throw new Error('Photo unavailable');
        const response = await fetch('/api/chat-photo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
          body: JSON.stringify({ messageId }),
          signal: controller.signal,
          cache: 'no-store',
        });
        const result = response.ok ? await response.json() : null;
        // Keep the rendered image usable after the signed link expires, without
        // persisting it to localStorage or exposing that link in chat state.
        if (!result?.url) throw new Error('Photo unavailable');
        const image = await fetch(result.url, { signal: controller.signal, cache: 'no-store' });
        if (!image.ok) throw new Error('Photo unavailable');
        const blob = await image.blob();
        if (cancelled) return;
        setPhoto(URL.createObjectURL(blob));
      } catch {
        if (!cancelled) setUnavailable(true);
      }
    };
    load();
    return () => { cancelled = true; controller.abort(); };
  }, [messageId, previewUrl, visible, attempt]);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo);
  }, [photo]);

  return (
    <div ref={containerRef} className="max-w-[240px] sm:max-w-[280px]">
      {src ? (
        <button type="button" aria-label="Open attached photo"
          className="block w-full overflow-hidden rounded-xl cursor-zoom-in"
          onClick={event => { event.stopPropagation(); onOpen(src, event.currentTarget); }}>
          <img src={src} alt="Attached photo"
            className="w-full h-auto max-h-[220px] object-cover block"
            onError={() => { if (photo) setPhoto(null); setUnavailable(true); }} />
        </button>
      ) : unavailable ? (
        <button type="button" onClick={() => setAttempt(n => n + 1)}
          className="rounded-xl px-3 py-2 text-xs underline">Photo unavailable · Retry</button>
      ) : <span className="block rounded-xl px-3 py-2 text-xs" role="status">Loading photo…</span>}
    </div>
  );
}
