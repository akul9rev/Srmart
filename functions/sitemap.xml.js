/**
 * Cloudflare Pages Function: Dynamic XML Sitemap
 * Serves /sitemap.xml with core routes, all real category URLs, and up to 200
 * live available product pages. Cached for 1 hour at the Cloudflare Edge to
 * keep Supabase egress minimal.
 */

const BASE_URL = 'https://srmart.pages.dev';
const DEFAULT_LASTMOD = '2026-12-20';

const CATEGORIES = [
  'Flat Deals',
  'Lab & Uniforms',
  'Projects',
  'Calculators',
  'Bike & Scooty',
  'Furniture',
  'Hostel Essentials',
  'Flat Essentials',
  'Books',
  'Electronics',
];

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIsoDate(value, fallback = DEFAULT_LASTMOD) {
  if (!value) return fallback;
  const parsed = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(parsed) ? parsed : fallback;
}

function buildStaticEntries() {
  const entries = [
    {
      loc: `${BASE_URL}/`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'daily',
      priority: '1.0',
      image: {
        loc: `${BASE_URL}/images/og-preview.png`,
        title: 'SRMART — SRM Student Campus Marketplace Chennai',
        caption: 'The verified peer-to-peer campus marketplace for SRM students in Kattankulathur, Ramapuram, and Vadapalani Chennai',
      },
    },
    {
      loc: `${BASE_URL}/browse`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'hourly',
      priority: '0.9',
    },
    ...CATEGORIES.map((category) => ({
      loc: `${BASE_URL}/browse?category=${encodeURIComponent(category)}`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'daily',
      priority: '0.85',
    })),
    {
      loc: `${BASE_URL}/process`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'weekly',
      priority: '0.8',
    },
    {
      loc: `${BASE_URL}/contact`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'monthly',
      priority: '0.5',
    },
    {
      loc: `${BASE_URL}/privacy`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'monthly',
      priority: '0.3',
    },
    {
      loc: `${BASE_URL}/terms`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'monthly',
      priority: '0.3',
    },
    {
      loc: `${BASE_URL}/refund-policy`,
      lastmod: DEFAULT_LASTMOD,
      changefreq: 'monthly',
      priority: '0.3',
    },
  ];
  return entries;
}

function renderXml(entries) {
  const urls = entries
    .map((entry) => {
      const imageBlock = entry.image
        ? `\n    <image:image>\n      <image:loc>${escapeXml(entry.image.loc)}</image:loc>\n      <image:title>${escapeXml(entry.image.title)}</image:title>\n      <image:caption>${escapeXml(entry.image.caption)}</image:caption>\n    </image:image>`
        : '';
      return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>${imageBlock}\n  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls}\n</urlset>\n`;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      },
    });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405 });
  }

  const cache = caches.default;
  // Ignore sitemap responses cached before the product fetch was required.
  const cacheKey = new Request(`${BASE_URL}/sitemap.xml?cacheVersion=2`, { method: 'GET' });

  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return request.method === 'HEAD'
        ? new Response(null, { status: cached.status, headers: cached.headers })
        : cached;
    }
  } catch (e) {}

  const entries = buildStaticEntries();
  let catalogLoaded = false;
  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `${supabaseHost}/rest/v1/listings?select=slug,updated_at&status=eq.available&slug=not.is.null&order=updated_at.desc&limit=200`,
      {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
        signal: controller.signal,
      }
    );
    if (res.ok) {
      const rows = await res.json();
      if (Array.isArray(rows)) {
        catalogLoaded = true;
        const seen = new Set();
        for (const row of rows) {
          const slug = typeof row?.slug === 'string' ? row.slug.trim() : '';
          if (!slug || !/^[a-zA-Z0-9-]+$/.test(slug) || seen.has(slug)) continue;
          seen.add(slug);
          entries.push({
            loc: `${BASE_URL}/product/${slug}`,
            lastmod: toIsoDate(row.updated_at),
            changefreq: 'daily',
            priority: '0.7',
          });
        }
      }
    }
  } catch (e) {
    // Fall back to static/category entries so crawlers always get a valid 200 sitemap.
  } finally {
    clearTimeout(timeoutId);
  }

  const xml = renderXml(entries);
  const response = new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': catalogLoaded ? 'public, max-age=3600, s-maxage=3600' : 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });

  if (catalogLoaded) {
    try {
      context.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
    } catch (e) {}
  }

  return request.method === 'HEAD'
    ? new Response(null, { status: 200, headers: response.headers })
    : response;
}
