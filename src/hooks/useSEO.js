import { useEffect } from 'react';

const BASE_URL = 'https://srmart.pages.dev';
const DEFAULT_IMAGE = `${BASE_URL}/images/og-preview.png`;

function setMetaTag(selector, attribute, value) {
  if (typeof document === 'undefined') return;
  let element = document.querySelector(selector);
  if (!element) {
    element = document.createElement('meta');
    if (selector.startsWith('meta[name=')) {
      const name = selector.match(/meta\[name="([^"]+)"\]/)?.[1];
      if (name) element.setAttribute('name', name);
    } else if (selector.startsWith('meta[property=')) {
      const prop = selector.match(/meta\[property="([^"]+)"\]/)?.[1];
      if (prop) element.setAttribute('property', prop);
    }
    document.head.appendChild(element);
  }
  element.setAttribute(attribute, value);
}

function setCanonical(url) {
  if (typeof document === 'undefined') return;
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
}

function setJsonLd(id, data) {
  if (typeof document === 'undefined') return;
  let script = document.getElementById(id);
  if (!data) {
    if (script) script.remove();
    return;
  }
  if (!script) {
    script = document.createElement('script');
    script.id = id;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Lightweight, zero-dependency hook for dynamic SEO metadata and schema.org structured data in React SPA
 */
export function useSEO({
  title,
  description,
  canonicalPath = '/',
  image,
  noindex = false,
  structuredData = null,
  keywords = null,
} = {}) {
  const structuredJson = structuredData ? JSON.stringify(structuredData) : '';

  useEffect(() => {
    if (typeof document === 'undefined') return;

    // 1. Document Title
    const formattedTitle = typeof title === 'string' && title.trim()
      ? (title.includes('SRMART') || title.includes('Srmart') ? title : `${title} — Srmart`)
      : 'SRMART | Buy & Sell Campus Marketplace for SRM';
    document.title = formattedTitle;

    // 2. Meta Description
    const metaDesc = description || 'SRMART is the dedicated campus marketplace for SRM students in Chennai & Kattankulathur. Buy & sell cycles, calculators, lab coats, books, and hostel items on SRM market.';
    setMetaTag('meta[name="description"]', 'content', metaDesc);

    // 2b. Keywords
    const metaKeywords = keywords || 'srm mart, srmart, srm marketplace, srm market, srm campus marketplace, srm, srm chennai, srmist kattankulathur, srm ktr marketplace, srm ktr, srm student marketplace, srm used cycles, srm lab coat, srm scientific calculator, srm casio fx-991cw, srm engineering books, srm hostel items, buy and sell srm';
    setMetaTag('meta[name="keywords"]', 'content', metaKeywords);

    // 3. Canonical URL (preserve allowlisted ?category= on /browse, drop noisy/tracking params)
    const [rawPath = '/', rawQuery = ''] = String(canonicalPath || '/').split('?');
    const normalizedPath = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
    let canonicalQuery = '';
    if (normalizedPath === '/browse' && rawQuery) {
      const params = new URLSearchParams(rawQuery);
      const category = params.get('category');
      if (category && category.trim() && category.trim().toLowerCase() !== 'all') {
        canonicalQuery = `?category=${encodeURIComponent(category.trim())}`;
      }
    }
    const canonicalUrl = `${BASE_URL}${normalizedPath}${canonicalQuery}`;
    setCanonical(canonicalUrl);

    // 4. Robots Directives (Strict noindex on private routes)
    const robotsContent = noindex
      ? 'noindex, nofollow'
      : 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';
    setMetaTag('meta[name="robots"]', 'content', robotsContent);

    // 5. Open Graph Metadata
    setMetaTag('meta[property="og:title"]', 'content', formattedTitle);
    setMetaTag('meta[property="og:description"]', 'content', metaDesc);
    setMetaTag('meta[property="og:url"]', 'content', canonicalUrl);
    setMetaTag('meta[property="og:image"]', 'content', image || DEFAULT_IMAGE);

    // 6. Twitter / X Card Metadata
    setMetaTag('meta[name="twitter:title"]', 'content', formattedTitle);
    setMetaTag('meta[name="twitter:description"]', 'content', metaDesc);
    setMetaTag('meta[name="twitter:image"]', 'content', image || DEFAULT_IMAGE);

    // 7. Dynamic Schema.org JSON-LD (e.g. Product / Offer)
    document.getElementById('edge-route-jsonld')?.remove();
    if (structuredJson) {
      setJsonLd('dynamic-page-jsonld', JSON.parse(structuredJson));
    } else {
      setJsonLd('dynamic-page-jsonld', null);
    }

    return () => {
      setJsonLd('dynamic-page-jsonld', null);
    };
  }, [title, description, canonicalPath, image, noindex, structuredJson, keywords]);
}
