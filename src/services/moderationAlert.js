import { supabase } from '../lib/supabaseClient';

export async function notifyModeration(kind, listingId) {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session?.access_token) return;
    await fetch('/api/push/moderation', {
      method: 'POST', keepalive: true,
      headers: { Authorization: 'Bearer ' + data.session.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, listingId }),
    });
  } catch {
    // MySpace remains authoritative if this device cannot send the push request.
  }
}
