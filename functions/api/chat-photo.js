import { createClient } from '@supabase/supabase-js';
import { parseChatPhotoReference } from '../../src/utils/chatPhoto.js';

const isId = value => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value || '');
const respond = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
});

export async function onRequestPost({ request, env }) {
  const host = env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co';
  const publicKey = env.VITE_SUPABASE_ANON_KEY;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer \S+$/.test(authorization)) return respond({ error: 'Sign in required.' }, 401);
  if (!publicKey || !serviceKey) return respond({ error: 'Chat photos are temporarily unavailable.' }, 503);
  const body = await request.json().catch(() => null);
  if (!isId(body?.messageId)) return respond({ error: 'Photo unavailable.' }, 404);

  try {
    const reader = createClient(host, publicKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    // Row-level message access is checked with the caller's token, never the service role.
    const { data: message, error } = await reader.from('messages')
      .select('text,sender_id').eq('id', body.messageId).maybeSingle();
    if (error || !message) return respond({ error: 'Photo unavailable.' }, 404);
    const attachment = parseChatPhotoReference(message.text?.match(/^\[IMAGE:\s*([^\]]+)\]/)?.[1]?.trim());
    if (!attachment || attachment.path.split('/')[0] !== message.sender_id) {
      return respond({ error: 'Photo unavailable.' }, 404);
    }

    // Older files only resolve after being moved into private storage. Never fall back to the public URL.
    const admin = createClient(host, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { data, error: signError } = await admin.storage.from('chat-attachments').createSignedUrl(attachment.path, 120);
    if (signError || !data?.signedUrl) return respond({ error: 'Photo unavailable.' }, 404);
    return respond({ url: data.signedUrl });
  } catch {
    return respond({ error: 'Chat photos are temporarily unavailable.' }, 503);
  }
}
