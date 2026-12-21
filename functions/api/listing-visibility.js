/** Lightweight authoritative check for the small set of cards about to be featured. */
export async function onRequestGet({ request, env, waitUntil }) {
  const url = new URL(request.url);
  const ids = [...new Set(String(url.searchParams.get('ids') || '').split(',').filter(Boolean))].sort();
  if (!ids.length || ids.length > 12 || ids.some(id => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    return Response.json({ error: 'Invalid listing IDs' }, { status: 400 });
  }
  const key = new Request(`${url.origin}/api/listing-visibility?ids=${ids.join(',')}`);
  const cache = globalThis.caches?.default;
  try {
    const cached = await cache?.match(key);
    if (cached) return cached;
    const host = env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co';
    const apiKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';
    if (!apiKey) return Response.json({ error: 'Catalog unavailable' }, { status: 503 });
    const params = new URLSearchParams({ select: 'id', id: `in.(${ids.join(',')})`, status: 'eq.available', limit: String(ids.length) });
    const origin = await fetch(`${host.replace(/\/+$/, '')}/rest/v1/listings?${params}`, {
      headers: { apikey: apiKey, Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    const rows = origin.ok ? await origin.json().catch(() => null) : null;
    if (!Array.isArray(rows)) return Response.json({ error: 'Catalog unavailable' }, { status: 503 });
    const result = Response.json({ available: rows.map(row => row.id) }, {
      headers: { 'Cache-Control': 'public, max-age=10, s-maxage=20' },
    });
    if (cache && typeof waitUntil === 'function') waitUntil(cache.put(key, result.clone()).catch(() => {}));
    return result;
  } catch {
    return Response.json({ error: 'Catalog unavailable' }, { status: 503 });
  }
}
