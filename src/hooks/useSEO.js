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
  script.textContent = JSON.stringify(data);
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
} = {}) {
  useEffect(() => {
    if (typeof document === 'undefined') return;

    // 1. Document Title
    const formattedTitle = title
      ? (title.includes('SRMART') ? title : `${title} — SRMART | SRM Student Marketplace`)
      : 'SRMART — SRM Student Marketplace | Buy & Sell on Campus';
    document.title = formattedTitle;

    // 2. Meta Description
    const metaDesc = description || 'Buy and sell textbooks, calculators, lab coats, cycles, furniture, and hostel essentials directly with fellow SRM students in Kattankulathur.';
    setMetaTag('meta[name="description"]', 'content', metaDesc);

    // 3. Canonical URL
    const cleanPath = (canonicalPath || '/').split('?')[0];
    const canonicalUrl = `${BASE_URL}${cleanPath === '/' ? '/' : cleanPath.replace(/\/+$/, '')}`;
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
    if (structuredData) {
      setJsonLd('dynamic-page-jsonld', structuredData);
    } else {
      setJsonLd('dynamic-page-jsonld', null);
    }

    return () => {
      setJsonLd('dynamic-page-jsonld', null);
    };
  }, [title, description, canonicalPath, image, noindex, structuredData]);
}
