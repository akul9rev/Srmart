/**
 * Cloudflare Pages Function: Serve Public VAPID Key for Web Push Subscription
 * GET /api/push/vapid-key
 */
export async function onRequestGet(context) {
  const { env } = context;
  const publicKey = String(env.VAPID_PUBLIC_KEY || env.VITE_VAPID_PUBLIC_KEY || '').trim();

  return new Response(
    JSON.stringify({
      ok: Boolean(publicKey),
      publicKey: publicKey || null,
    }),
    {
      status: publicKey ? 200 : 503,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  );
}
