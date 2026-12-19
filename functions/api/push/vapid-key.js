/**
 * Cloudflare Pages Function: Serve Public VAPID Key for Web Push Subscription
 * GET /api/push/vapid-key
 */
export async function onRequestGet(context) {
  const { env } = context;
  const publicKey = String(env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY || '').trim();
  const ready = Boolean(publicKey && String(env.VAPID_PRIVATE_KEY || '').trim() &&
    String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim());

  return new Response(
    JSON.stringify({
      ok: ready,
      publicKey: ready ? publicKey : null,
    }),
    {
      status: ready ? 200 : 503,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  );
}
