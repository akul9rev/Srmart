import React, { useState, useEffect, useRef } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { CATEGORIES } from '../data/products';

export default function SearchBar({ placeholder, showCount = true }) {
  const { searchQuery, setSearchQuery, selectedCategory, setSelectedCategory, filteredProducts, totalListingsCount, hasMoreListings } = useMarketplace();
  const pillsRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  const checkScroll = () => {
    if (pillsRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = pillsRef.current;
      setCanScrollLeft(scrollLeft > 5);
      setCanScrollRight(scrollLeft < scrollWidth - clientWidth - 5);
    }
  };

  useEffect(() => {
    checkScroll();
    const timer = setTimeout(checkScroll, 100);
    const el = pillsRef.current;
    if (el) {
      el.addEventListener('scroll', checkScroll, { passive: true });
      window.addEventListener('resize', checkScroll);
      return () => {
        clearTimeout(timer);
        el.removeEventListener('scroll', checkScroll);
        window.removeEventListener('resize', checkScroll);
      };
    }
  }, []);

  const scrollPills = (direction) => {
    if (pillsRef.current) {
      const scrollAmount = direction === 'left' ? -220 : 220;
      pillsRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
      setTimeout(checkScroll, 350);
    }
  };

  // Auto-scroll active category pill into center of view whenever selectedCategory changes or on mount
  useEffect(() => {
    if (!pillsRef.current) return;
    const scrollActivePill = () => {
      const container = pillsRef.current;
      if (!container) return;
      const targetBtn = container.querySelector('[data-active="true"]');
      if (targetBtn) {
        const btnLeft = targetBtn.offsetLeft;
        const btnWidth = targetBtn.offsetWidth;
        const containerWidth = container.clientWidth;
        const targetScrollLeft = Math.max(0, btnLeft - (containerWidth / 2) + (btnWidth / 2));
        container.scrollTo({ left: targetScrollLeft, behavior: 'smooth' });
        setTimeout(checkScroll, 350);
      }
    };

    const timer1 = setTimeout(scrollActivePill, 60);
    const timer2 = setTimeout(scrollActivePill, 250);
    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
    };
  }, [selectedCategory]);

  const handleInputChange = (e) => {
    const val = e.target.value;
    setSearchQuery(val);
    try {
      if (val && val.trim()) {
        sessionStorage.setItem('srmart_search_query', val);
      } else {
        sessionStorage.removeItem('srmart_search_query');
      }
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        if (val && val.trim()) {
          url.searchParams.set('q', val.trim());
        } else {
          url.searchParams.delete('q');
          url.searchParams.delete('search');
        }
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      }
    } catch {}
  };

  const handleClear = () => {
    setSearchQuery('');
    try {
      sessionStorage.removeItem('srmart_search_query');
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('q');
        url.searchParams.delete('search');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      }
    } catch {}
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-4 sm:space-y-5">
      {/* Search Input Box */}
      <div className="relative group">
        <div className="absolute inset-y-0 left-0 pl-4 sm:pl-6 flex items-center pointer-events-none text-black/40 group-focus-within:text-[#3F7700] transition-colors">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
        </div>

        <input
          type="text"
          aria-label="Search campus listings"
          value={searchQuery}
          onChange={handleInputChange}
          placeholder={placeholder || "Search items, projects, calculators, uniforms..."}
          className="w-full pl-12 sm:pl-16 pr-12 py-3 sm:py-4 bg-white border border-black/15 rounded-full text-sm sm:text-lg text-black placeholder:text-black/40 outline-none focus:border-[#70D100] focus:ring-4 focus:ring-[#70D100]/20 shadow-md transition-all font-medium"
        />

        {searchQuery && (
          <button
            onClick={handleClear}
            className="absolute inset-y-0 right-0 pr-4 sm:pr-6 flex items-center text-black/40 hover:text-black cursor-pointer"
            aria-label="Clear search"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>

      {/* Category Pills Row: Pinned "All" + Horizontally Scrollable Categories */}
      <div className="w-full flex items-center gap-2">
        {(() => {
          const isAllActive = selectedCategory === 'All';
          return (
            <button
              type="button"
              data-category="All"
              data-active={isAllActive ? "true" : "false"}
              onClick={() => {
                setSelectedCategory('All');
                try {
                  sessionStorage.removeItem('srmart_selected_category');
                  if (typeof window !== 'undefined') {
                    const url = new URL(window.location.href);
                    if (url.pathname === '/browse') {
                      url.searchParams.delete('category');
                      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
                    }
                  }
                } catch {}
              }}
              className={`px-4 py-2 rounded-full text-xs sm:text-sm font-medium transition-all whitespace-nowrap cursor-pointer flex-shrink-0 ${
                isAllActive
                  ? 'bg-black text-[#70D100] shadow-md scale-105 border border-black font-semibold'
                  : 'bg-white text-black/70 hover:text-black border border-black/10 hover:border-black/30'
              }`}
            >
              All
            </button>
          );
        })()}

        <div className="relative flex-1 min-w-0">
          {/* Overlapping Left Arrow */}
          {canScrollLeft && (
            <button
              type="button"
              onClick={() => scrollPills('left')}
              className="absolute left-0 top-1/2 -translate-y-1/2 z-10 flex flex-shrink-0 w-8 h-8 items-center justify-center rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,0.18)] text-black hover:bg-black hover:text-white active:scale-95 transition-all cursor-pointer border border-black/15 text-lg font-bold select-none"
              aria-label="Scroll categories left"
            >
              ‹
            </button>
          )}

          {/* Scrollable Container (Full Width, Underneath Arrows) */}
          <div
            ref={pillsRef}
            className="w-full flex items-center gap-2 overflow-x-auto py-1 no-scrollbar scroll-smooth"
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          >
            {CATEGORIES.filter((c) => c !== 'All').map((category) => {
              const isActive = selectedCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  data-category={category}
                  data-active={isActive ? "true" : "false"}
                  onClick={() => {
                    setSelectedCategory(category);
                    try {
                      sessionStorage.setItem('srmart_selected_category', category);
                      if (typeof window !== 'undefined') {
                        const url = new URL(window.location.href);
                        if (url.pathname === '/browse') {
                          url.searchParams.set('category', category);
                          window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
                        }
                      }
                    } catch {}
                  }}
                  className={`px-4 py-2 rounded-full text-xs sm:text-sm font-medium transition-all whitespace-nowrap cursor-pointer flex-shrink-0 ${
                    isActive
                      ? 'bg-black text-[#70D100] shadow-md scale-105 border border-black font-semibold'
                      : 'bg-white text-black/70 hover:text-black border border-black/10 hover:border-black/30'
                  }`}
                >
                  {category}
                </button>
              );
            })}
          </div>

          {/* Overlapping Right Arrow */}
          {canScrollRight && (
            <button
              type="button"
              onClick={() => scrollPills('right')}
              className="absolute right-0 top-1/2 -translate-y-1/2 z-10 flex flex-shrink-0 w-8 h-8 items-center justify-center rounded-full bg-white shadow-[0_2px_8px_rgba(0,0,0,0.18)] text-black hover:bg-black hover:text-white active:scale-95 transition-all cursor-pointer border border-black/15 text-lg font-bold select-none"
              aria-label="Scroll categories right"
            >
              ›
            </button>
          )}
        </div>
      </div>

      {/* Results Count Banner */}
      {showCount && (
        <div className="flex items-center justify-between text-xs sm:text-sm text-dark-grey px-2 font-medium">
          <span>
            Showing{' '}
            <strong className="text-black font-semibold">
              {searchQuery || selectedCategory !== 'All' || !hasMoreListings
                ? (Array.isArray(filteredProducts) ? filteredProducts.length : 0)
                : Math.max(totalListingsCount || 0, Array.isArray(filteredProducts) ? filteredProducts.length : 0)}
            </strong>{' '}
            items listed on campus
          </span>
          {(searchQuery || selectedCategory !== 'All') && (
            <button
              onClick={() => {
                setSearchQuery('');
                setSelectedCategory('All');
                try {
                  sessionStorage.removeItem('srmart_search_query');
                  sessionStorage.removeItem('srmart_selected_category');
                  if (typeof window !== 'undefined') {
                    const url = new URL(window.location.href);
                    url.searchParams.delete('q');
                    url.searchParams.delete('search');
                    url.searchParams.delete('category');
                    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
                  }
                } catch {}
              }}
              className="text-[#3F7700] hover:underline font-semibold cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
