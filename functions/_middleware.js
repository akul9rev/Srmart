/**
 * Cloudflare Pages Middleware: Edge SEO Head Injection
 * Injects route-specific <title>, <meta description>, <link rel="canonical">,
 * <meta name="robots">, Open Graph, and Twitter Card tags into raw HTML
 * responses BEFORE client-side JS executes.
 *
 * Zero UI / logo / brand name changes. Zero extra Supabase egress for static
 * and category routes; minimal cached projection for /product/:slug only.
 */

const BASE_URL = 'https://srmart.pages.dev';
const DEFAULT_IMAGE = `${BASE_URL}/images/og-preview.png`;

const PRIVATE_PREFIXES = [
  '/login',
  '/register',
  '/signup',
  '/auth',
  '/forgot-password',
  '/myspace',
  '/profile',
  '/publish',
  '/sell',
  '/post',
  '/saved',
  '/my-items',
  '/myitems',
];

const STATIC_ROUTE_META = {
  '/process': {
    title: 'Campus Safety & Meetup Guide | SRMART',
    description:
      'Learn how to buy and sell safely on SRMART at SRMIST Kattankulathur, Ramapuram, and Vadapalani. Safe campus meetup points include Arch Gate, Tech Park, Java Green, and UB.',
    canonical: `${BASE_URL}/process`,
  },
  '/contact': {
    title: 'Contact SRMART | SRM Campus Marketplace',
    description:
      'Get help or reach the SRMART team for campus marketplace support, listing inquiries, and safety reports at SRMIST Chennai.',
    canonical: `${BASE_URL}/contact`,
  },
  '/privacy': {
    title: 'Privacy Policy | SRMART',
    description:
      'Read how SRMART protects student account data, private messages, and listing information on the SRM campus marketplace.',
    canonical: `${BASE_URL}/privacy`,
  },
  '/terms': {
    title: 'Terms of Service | SRMART',
    description:
      'Terms and community guidelines for buying and selling on SRMART, the peer-to-peer campus marketplace for SRM students.',
    canonical: `${BASE_URL}/terms`,
  },
  '/refund-policy': {
    title: 'Refund Policy | SRMART',
    description:
      'Refund and cancellation policy for optional paid Boost upgrades on SRMART.',
    canonical: `${BASE_URL}/refund-policy`,
  },
};

// These paths are still supported by the client router.
const STATIC_ROUTE_ALIASES = new Map([
  ['/privacy-policy', '/privacy'],
  ['/privacy.html', '/privacy'],
  ['/legal/privacy', '/privacy'],
  ['/terms-of-service', '/terms'],
  ['/cancellation-policy', '/refund-policy'],
  ['/refund', '/refund-policy'],
  ['/contact-us', '/contact'],
]);

const VALID_CATEGORIES = new Set([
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
  'Other',
]);

function shouldBypass(pathname) {
  if (STATIC_ROUTE_ALIASES.has(pathname.replace(/\/+$/, '').toLowerCase())) return false;
  if (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/storage/') ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/images/') ||
    pathname.startsWith('/fonts/') ||
    pathname === '/sitemap.xml' ||
    pathname === '/robots.txt' ||
    pathname === '/sw.js' ||
    pathname === '/manifest.json'
  ) {
    return true;
  }
  const lastSegment = pathname.split('/').pop() || '';
  return lastSegment.includes('.');
}

function truncateText(value, maxLen = 155) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function escapeJsonLd(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function resolveStaticMeta(url) {
  const rawPath = url.pathname || '/';
  const pathname = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
  const lower = pathname.toLowerCase();

  if (lower === '/') return null; // index.html already carries homepage SEO

  if (PRIVATE_PREFIXES.some((p) => lower === p || lower.startsWith(`${p}/`))) {
    return {
      robots: 'noindex, nofollow',
      canonical: `${BASE_URL}${pathname}`,
      stripHomeJsonLd: true,
    };
  }

  if (lower === '/browse') {
    const rawCat = url.searchParams.get('category')?.trim() || '';
    const category = VALID_CATEGORIES.has(rawCat) ? rawCat : '';
    if (category) {
      const catUrl = `${BASE_URL}/browse?category=${encodeURIComponent(category)}`;
      return {
        title: `${category} for SRM Students | SRMART`,
        description: `Find verified second-hand ${category.toLowerCase()} on SRM Mart (SRMART). Buy and sell directly with SRM students across Kattankulathur, Ramapuram, and Vadapalani Chennai.`,
        canonical: catUrl,
        robots: 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1',
        stripHomeJsonLd: true,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: `${category} for SRM Students | SRMART`,
          url: catUrl,
          isPartOf: { '@type': 'WebSite', name: 'SRMART', url: `${BASE_URL}/` },
          breadcrumb: {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'SRMART', item: `${BASE_URL}/` },
              { '@type': 'ListItem', position: 2, name: 'Browse', item: `${BASE_URL}/browse` },
              { '@type': 'ListItem', position: 3, name: category, item: catUrl },
            ],
          },
        },
      };
    }
    return {
      title: 'Browse SRM Campus Listings | SRMART',
      description:
        'Browse all student listings on SRM Mart (SRMART). Find used cycles, calculators, textbooks, lab coats, mattresses, and electronics from SRMIST students in Chennai & Kattankulathur.',
      canonical: `${BASE_URL}/browse`,
      robots: 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1',
      stripHomeJsonLd: true,
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Browse SRM Campus Listings | SRMART',
        url: `${BASE_URL}/browse`,
        isPartOf: { '@type': 'WebSite', name: 'SRMART', url: `${BASE_URL}/` },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'SRMART', item: `${BASE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Browse', item: `${BASE_URL}/browse` },
          ],
        },
      },
    };
  }

  const staticMeta = Object.hasOwn(STATIC_ROUTE_META, lower)
    ? STATIC_ROUTE_META[lower] : STATIC_ROUTE_META[STATIC_ROUTE_ALIASES.get(lower)];
  if (staticMeta) {
    return {
      ...staticMeta,
      robots: 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1',
      stripHomeJsonLd: true,
    };
  }

  return {
    title: 'Page not found | SRMART',
    description: 'This page could not be found on SRMART.',
    robots: 'noindex, nofollow',
    canonical: `${BASE_URL}${pathname}`,
    stripHomeJsonLd: true,
  };
}

async function resolveProductMeta(slug, env, context) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug || !/^[a-z0-9-]+$/.test(cleanSlug)) {
    return {
      robots: 'noindex, nofollow',
      canonical: `${BASE_URL}/product/`,
    };
  }

  const cache = caches.default;
  const cacheKey = new Request(`${BASE_URL}/__seo_product/${cleanSlug}`, { method: 'GET' });
  try {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return await cached.json();
    }
  } catch (e) {}

  const supabaseHost = (env.VITE_SUPABASE_URL || 'https://rnqdoziuhzkwfekkodll.supabase.co').replace(/\/+$/, '');
  const anonKey =
    env.VITE_SUPABASE_ANON_KEY ||
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJucWRveml1aHprd2Zla2tvZGxsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkzOTMzNzQsImV4cCI6MjEwNDk2OTM3NH0.097ZAG1k1-137aIKk50GQGx_xA-OidJLVpuMd3LdgLM';

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(
      `${supabaseHost}/rest/v1/listings?select=title,price,category,condition,description,cover_image_url,status,sold_at,auto_delete_at,photos_purged:specifications->>photos_purged&slug=eq.${encodeURIComponent(cleanSlug)}&limit=1`,
      {
        method: 'GET',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
        },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;
    const rows = await res.json().catch(() => null);
    const item = Array.isArray(rows) ? rows[0] : null;

    let meta;
    const isSoldExpired =
      item?.status === 'sold' &&
      ((item.auto_delete_at && new Date(item.auto_delete_at).getTime() <= Date.now()) ||
        (item.sold_at && Date.now() - new Date(item.sold_at).getTime() > 7 * 24 * 60 * 60 * 1000) ||
        item.photos_purged === 'true');
    if (!item || (item.status !== 'available' && item.status !== 'sold') || isSoldExpired) {
      meta = {
        title: 'Listing Unavailable | SRMART',
        description: 'This listing is no longer available on SRMART campus marketplace.',
        robots: 'noindex, nofollow',
        canonical: `${BASE_URL}/product/${cleanSlug}`,
        stripHomeJsonLd: true,
      };
    } else {
      const numericPrice = Number(item.price);
      const priceText = Number.isFinite(numericPrice) ? `₹${numericPrice.toLocaleString('en-IN')}` : '';
      const rawTitle = String(item.title || 'Campus Item').trim();
      const title = priceText ? `${rawTitle} (${priceText}) | SRMART` : `${rawTitle} | SRMART`;
      const descPrefix = [item.condition, item.category, priceText].filter(Boolean).join(' · ');
      const descBody = item.description
        ? truncateText(item.description, 110)
        : `Buy directly from an SRM student on SRMART campus marketplace in Chennai & Kattankulathur.`;
      const description = truncateText(descPrefix ? `${descPrefix} — ${descBody}` : descBody, 160);
      const image =
        typeof item.cover_image_url === 'string' && /^https:\/\//i.test(item.cover_image_url)
          ? item.cover_image_url
          : DEFAULT_IMAGE;
      const productUrl = `${BASE_URL}/product/${cleanSlug}`;

      meta = {
        title,
        description,
        canonical: productUrl,
        image,
        ogType: 'product',
        robots: 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1',
        stripHomeJsonLd: true,
        jsonLd: {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: rawTitle,
          description,
          image: [image],
          ...(item.category ? { category: item.category } : {}),
          offers: {
            '@type': 'Offer',
            url: productUrl,
            priceCurrency: 'INR',
            price: Number.isFinite(numericPrice) ? numericPrice : 0,
            availability: item.status === 'sold' ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
            itemCondition: String(item.condition || '').toLowerCase().includes('new')
              ? 'https://schema.org/NewCondition'
              : 'https://schema.org/UsedCondition',
          },
        },
      };
    }

    try {
      const cacheRes = new Response(JSON.stringify(meta), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=30, s-maxage=30' },
      });
      if (context && typeof context.waitUntil === 'function') {
        context.waitUntil(cache.put(cacheKey, cacheRes).catch(() => {}));
      } else {
        await cache.put(cacheKey, cacheRes);
      }
    } catch (e) {}

    return meta;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

function applySeoRewriter(response, meta) {
  let rewriter = new HTMLRewriter();

  if (meta.title) {
    rewriter = rewriter
      .on('title', {
        element(el) {
          el.setInnerContent(meta.title);
        },
      })
      .on('meta[property="og:title"]', {
        element(el) {
          el.setAttribute('content', meta.title);
        },
      })
      .on('meta[name="twitter:title"]', {
        element(el) {
          el.setAttribute('content', meta.title);
        },
      });
  }

  if (meta.description) {
    rewriter = rewriter
      .on('meta[name="description"]', {
        element(el) {
          el.setAttribute('content', meta.description);
        },
      })
      .on('meta[property="og:description"]', {
        element(el) {
          el.setAttribute('content', meta.description);
        },
      })
      .on('meta[name="twitter:description"]', {
        element(el) {
          el.setAttribute('content', meta.description);
        },
      });
  }

  if (meta.canonical) {
    rewriter = rewriter
      .on('link[rel="canonical"]', {
        element(el) {
          el.setAttribute('href', meta.canonical);
        },
      })
      .on('meta[property="og:url"]', {
        element(el) {
          el.setAttribute('content', meta.canonical);
        },
      });
  }

  if (meta.robots) {
    rewriter = rewriter.on('meta[name="robots"]', {
      element(el) {
        el.setAttribute('content', meta.robots);
      },
    });
  }

  if (meta.image) {
    rewriter = rewriter
      .on('meta[property="og:image"]', {
        element(el) {
          el.setAttribute('content', meta.image);
        },
      })
      .on('meta[property="og:image:secure_url"]', {
        element(el) {
          el.setAttribute('content', meta.image);
        },
      })
      .on('meta[name="twitter:image"]', {
        element(el) {
          el.setAttribute('content', meta.image);
        },
      });
  }

  if (meta.ogType) {
    rewriter = rewriter.on('meta[property="og:type"]', {
      element(el) {
        el.setAttribute('content', meta.ogType);
      },
    });
  }

  if (meta.stripHomeJsonLd) {
    rewriter = rewriter.on('script[type="application/ld+json"]', {
      element(el) {
        el.remove();
      },
    });
  }

  if (meta.jsonLd) {
    rewriter = rewriter.on('head', {
      element(el) {
        el.append(`<script id="edge-route-jsonld" type="application/ld+json">${escapeJsonLd(meta.jsonLd)}</script>`, { html: true });
      },
    });
  }

  return rewriter.transform(response);
}

export async function onRequest(context) {
  const { request, next, env } = context;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return next();
  }

  const url = new URL(request.url);
  if (shouldBypass(url.pathname)) {
    return next();
  }

  const response = await next();
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html') || typeof HTMLRewriter === 'undefined') {
    return response;
  }

  const productMatch = url.pathname.match(/^\/product\/([^/]+)\/?$/i);
  const meta = productMatch
    ? await resolveProductMeta(productMatch[1], env, context)
    : resolveStaticMeta(url);

  if (!meta) {
    return response;
  }

  return applySeoRewriter(response, meta);
}
