export function createRealtimeTransport({ client: supabase, url: supabaseUrl, anonKey: supabaseAnonKey, fetchFn = fetch, isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false }) {
const disposing = new WeakMap();
// Wait for removal before recreating the same topic. SDK removal is keyed by
// topic, so removing a stale object after rejoining can remove the new one.
async function releaseRealtimeChannel(channel) {
  if (!channel || !supabase) return;
  if (disposing.has(channel)) return disposing.get(channel);
  const task = (async () => {
    try { await supabase.removeChannel(channel); } catch {}
    // Some failed joins time out on unsubscribe. Tear down that exact object
    // only if it is still registered; never tear down a replacement topic.
    if (supabase.getChannels().includes(channel)) {
      try { await supabase.removeChannel(channel); } catch {}
      // If the SDK still holds only this failed receive channel, disconnect the
      // transport and retry cleanup. Never disconnect other live subscriptions.
      if (supabase.getChannels().length === 1 && supabase.getChannels()[0] === channel) {
        try { await supabase.realtime.disconnect(); await supabase.removeChannel(channel); } catch {}
      }
    }
  })();
  disposing.set(channel, task);
  try { await task; } finally { if (disposing.get(channel) === task) disposing.delete(channel); }
}

// Sending uses the authenticated private Broadcast HTTP endpoint. It creates
// no temporary channel registrations or WebSockets, even during slot exhaustion.
async function sendPrivateRealtimeBroadcast(topic, event, payload) {
  if (!supabase || !topic || !event || payload == null || !isOnline()) return false;
  const cleanTopic = String(topic).replace(/^realtime:/, '');
  try {
    const existing = supabase.getChannels().find(c => c.topic === `realtime:${cleanTopic}` && (c.state === 'joined' || c.state === 'subscribed'));
    if (existing) {
      try {
        const result = await existing.send({ type: 'broadcast', event, payload });
        if (result === 'ok') return true;
      } catch {}
    }
    const { data } = await supabase.auth.getSession();
    if (!data?.session?.access_token) return false;
    const url = `${supabaseUrl}/realtime/v1/api/broadcast`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetchFn(url, {
        method: 'POST', signal: controller.signal,
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ topic: cleanTopic, event, payload, private: true }] }),
      });
      return response.ok;
    } finally { clearTimeout(timer); }
  } catch { return false; } // Postgres changes and bounded polling remain the source of truth.
}

return { releaseRealtimeChannel, sendPrivateRealtimeBroadcast };
}
