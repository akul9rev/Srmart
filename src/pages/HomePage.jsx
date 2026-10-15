import React, { useRef, useEffect, useMemo, useState } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { CATEGORIES } from '../data/products';
import SearchBar from '../components/SearchBar';
import ProductCard from '../components/ProductCard';
import { sortProducts } from '../utils/productRanking';
import { useSEO } from '../hooks/useSEO';
import { isGoogleAvatar } from '../utils/avatarUtils';

export default function HomePage({ onNavigate, scrollToSection }) {
  useSEO({
    title: 'SRMART | Buy & Sell Campus Marketplace for SRM',
    description: 'SRMART is the verified peer-to-peer campus marketplace for SRM students in Chennai & Kattankulathur (SRMIST). Buy & sell cycles, calculators, lab coats, books, and hostel items.',
    canonicalPath: '/',
    noindex: false,
    keywords: 'srm mart, srmart, srm marketplace, srm market, srm campus marketplace, srm, srm chennai, srmist kattankulathur, srm ktr marketplace, srm ktr, srm student marketplace, srm university, srm used cycles, srm bicycles, srm lab coat, srm scientific calculator, srm casio fx-991cw, srm engineering books, srm drafter, srm hostel items, srm mattress, srm cooler, buy and sell srm, srm second hand, srm ramapuram, srm vadapalani',
  });

  const {
    products,
    filteredProducts,
    currentUser,
    openAuthModal,
    setSelectedCategory,
    conversations,
    savedProductIds,
    listingsError,
    refreshListings,
  } = useMarketplace();
  const marketplaceRef = useRef(null);

  // 5 top official campus categories + More (total 6 tiles)
  const displayCategoryTiles = [
    { name: 'Projects', category: 'Projects' },
    { name: 'Lab & Uniforms', category: 'Lab & Uniforms' },
    { name: 'Calculators', category: 'Calculators' },
    { name: 'Flat Deals', category: 'Flat Deals' },
    { name: 'Furniture', category: 'Furniture' },
    { name: 'More →', category: 'All', isMore: true },
  ];

  // Stabilized campus deals: maintain rock-solid card positions during app boot to eliminate flickering
  const [dealsItems, setDealsItems] = useState(() => {
    const rawList = Array.isArray(products) && products.length > 0 ? products : [];
    const valid = rawList.filter(
      (p) => p && p.id && p.status === 'available' && !p.isDeleted && p.status !== 'deleted' && p.status !== 'hidden'
    );
    return sortProducts(valid, 'recommended').slice(0, 2);
  });

  useEffect(() => {
    const valid = (Array.isArray(products) ? products : []).filter(
      (p) => p && p.id && p.status === 'available' && !p.isDeleted && p.status !== 'deleted' && p.status !== 'hidden'
    );
    if (valid.length === 0) {
      setDealsItems([]);
      return;
    }

    const freshDeals = sortProducts(valid, 'recommended').slice(0, 2);
    if (freshDeals.length === 0) return;

    setDealsItems((prev) => {
      if (!prev || prev.length === 0) return freshDeals;

      // Check if both currently displayed deals are still active and available in the catalog
      const prevAvailable = prev.every((oldP) =>
        valid.some((v) => String(v.id) === String(oldP.id))
      );

      // If existing displayed deals are still valid, update them in-place with latest data (e.g. price updates)
      // without swapping card positions so the UI never flickers on app open
      if (prevAvailable) {
        return prev.map((oldP) => valid.find((v) => String(v.id) === String(oldP.id)) || oldP);
      }

      return freshDeals;
    });
  }, [products]);

  useEffect(() => {
    if (scrollToSection === 'how-it-works' || window.location.hash === '#how-it-works' || window.location.pathname === '/process') {
      setTimeout(() => {
        const el = document.getElementById('how-it-works');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
        }
      }, 120);
    }
  }, [scrollToSection]);

  const handleNav = (path, e) => {
    if (e) e.preventDefault();
    onNavigate(path);
  };

  const scrollToMarketplace = () => {
    if (marketplaceRef.current) {
      marketplaceRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleMouseMove = (e) => {
    const card = e.currentTarget;
    const rect = card.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    card.style.setProperty('--mouse-x', `${x}px`);
    card.style.setProperty('--mouse-y', `${y}px`);
  };

  const bentoSteps = [
    {
      num: '01',
      title: 'Find Something On Campus',
      desc: 'Browse textbooks, calculators, cycles, headphones, and hostel essentials listed by fellow students.',
      actionText: 'Next Step →',
      gridClass: 'sm:col-span-2 sm:row-span-1 md:col-span-2 md:row-span-1',
      titleClass: 'text-2xl sm:text-3xl lg:text-4xl',
      descClass: 'text-base sm:text-lg',
    },
    {
      num: '02',
      title: 'Connect & Negotiate',
      desc: 'Send an instant message to sellers to negotiate price or ask questions.',
      actionText: 'Next Step →',
      gridClass: 'sm:col-span-1 sm:row-span-1 md:col-span-1 md:row-span-1',
      titleClass: 'text-xl sm:text-2xl',
      descClass: 'text-sm sm:text-base',
    },
    {
      num: '03',
      title: 'Meet & Exchange',
      desc: 'Meet up on your way to class at Java Canteen, Tech Park, UB, or Hostels for an instant handover.',
      actionText: 'Browse →',
      gridClass: 'sm:col-span-1 sm:row-span-1 md:col-span-1 md:row-span-1',
      titleClass: 'text-xl sm:text-2xl',
      descClass: 'text-sm sm:text-base',
    },
  ];


  return (
    <div className="min-h-screen bg-off-white font-supreme">
      {/* MOBILE APP HOME PAGE (Mobile Only: block md:hidden) */}
      <section className="block md:hidden pt-safe-top pb-16 px-5 bg-off-white relative overflow-hidden min-h-screen">
        {/* Background Matrix Pattern Header with precise 20% top fade */}
        <div 
          className="absolute top-0 left-1/2 -translate-x-1/2 w-[200%] max-w-[2368px] h-[520px] pointer-events-none opacity-50 z-0"
          style={{
            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.5) 4%, black 10%, black 75%, transparent 100%)',
            maskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.5) 4%, black 10%, black 75%, transparent 100%)'
          }}
        >
          <img 
            alt="LED Matrix pattern" 
            src="/images/led-matrix.png" 
            className="w-full h-full object-cover scale-y-[-1]" 
          />
        </div>

        <div className="relative z-10">
          {/* Top App Bar: SRMART on left with white navbar pill, Profile avatar on right */}
          <div className="flex items-center justify-between py-1 mb-14">
            <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 bg-white/95 backdrop-blur-[16px] rounded-full border border-white/80 shadow-[0_10px_35px_rgba(0,0,0,0.08)]">
              <img
                src="/images/logo-icon.png?v=restore-2"
                alt="SRMART Logo"
                className="w-7 h-7 object-contain"
              />
              <span className="font-unica text-2xl leading-none text-black tracking-wider uppercase font-normal">
                SR<span className="text-[#70D100]">MART</span>
              </span>
            </div>

            {/* Profile Picture */}
            <button
              type="button"
              onClick={(e) => {
                if (currentUser) {
                  handleNav('/myspace', e);
                } else {
                  openAuthModal();
                }
              }}
              className="w-9 h-9 rounded-full bg-black border-2 border-black hover:border-[#70D100] transition-all cursor-pointer overflow-hidden flex items-center justify-center shadow-sm active:scale-95 flex-shrink-0"
              aria-label="Profile"
            >
              {currentUser ? (
                currentUser.avatar && !isGoogleAvatar(currentUser.avatar) ? (
                  <>
                    <img
                      src={currentUser.avatar}
                      alt={currentUser.name || 'User'}
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.target.style.display = 'none';
                        if (e.target.nextElementSibling) {
                          e.target.nextElementSibling.style.display = 'flex';
                        }
                      }}
                    />
                    <span
                      style={{ display: 'none' }}
                      className="w-full h-full items-center justify-center leading-none text-sm font-unica font-bold bg-[#70D100] text-black"
                    >
                      {currentUser.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'U'}
                    </span>
                  </>
                ) : (
                  <span className="w-full h-full flex items-center justify-center leading-none text-sm font-unica font-bold bg-[#70D100] text-black">
                    {currentUser.name ? currentUser.name.trim().charAt(0).toUpperCase() : 'U'}
                  </span>
                )
              ) : (
                <div className="w-full h-full flex items-center justify-center text-white/90 hover:text-[#70D100] transition-colors">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </div>
              )}
            </button>
          </div>

          {/* Hero Section */}
          <div className="text-center mb-8">
            <h2 className="text-[34px] font-medium tracking-tight leading-[1.12] text-black mb-3">
              Your Campus.<br />
              <span className="text-[#3F7700]">Your Marketplace.</span>
            </h2>
            <p className="text-sm text-black/75 leading-relaxed font-normal">
              Buy what you need.<br />
              Sell what you don't.
            </p>

            {/* Action Buttons */}
            <div className="mt-6 flex flex-col gap-2.5 w-full max-w-[280px] mx-auto">
              <button
                onClick={() => handleNav('/browse')}
                className="w-full inline-flex items-center justify-center gap-2 font-medium text-[13px] uppercase tracking-wider bg-black text-white py-3.5 px-6 rounded-full hover:bg-black/90 active:scale-[0.98] transition-all shadow-md cursor-pointer"
              >
                <span>Browse Marketplace</span>
              </button>
              <button
                onClick={() => handleNav('/publish')}
                className="w-full inline-flex items-center justify-center font-medium text-[13px] uppercase tracking-wider bg-white text-black border border-black/20 hover:border-black/50 py-3.5 px-6 rounded-full active:scale-[0.98] transition-all cursor-pointer"
              >
                <span>Sell Item</span>
              </button>
            </div>
          </div>

          {/* WHAT DO YOU NEED? */}
          <div className="mt-10 mb-8">
            <h2 className="text-[12px] uppercase tracking-[0.18em] font-semibold text-black/60 text-center mb-4">
              What Do You Need?
            </h2>

            <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
              {displayCategoryTiles.map((tile, idx) => (
                <button
                  key={tile.name}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(tile.category);
                    try {
                      sessionStorage.setItem('srmart_scroll_to_cat', 'true');
                    } catch {}
                    handleNav(tile.category === 'All' ? '/browse' : `/browse?category=${encodeURIComponent(tile.category)}&from=home`);
                  }}
                  className="group relative flex items-center justify-center py-3.5 px-1.5 bg-[#141611] hover:bg-[#182112] rounded-xl text-center text-[11px] min-[380px]:text-[12px] sm:text-[13px] font-semibold text-white hover:text-[#70D100] hover:scale-105 active:scale-95 active:text-[#70D100] transition-all duration-200 shadow-md hover:shadow-[0_0_18px_rgba(112,209,0,0.35)] cursor-pointer select-none overflow-hidden"
                >
                  {/* Subtle resting border on outer edge (100% visible on idle buttons) */}
                  <span className="absolute inset-0 rounded-xl border border-white/15 pointer-events-none group-hover:border-[#70D100] transition-colors z-[1]" />

                  {/* Circling Neon Green Runner Beam (100% invisible when idle; active button traces the exact outer edge) */}
                  <span 
                    className="absolute inset-[-150%] pointer-events-none opacity-0 z-[2]"
                    style={{
                      background: 'conic-gradient(from 0deg, transparent 0deg, transparent 265deg, rgba(112, 209, 0, 0.5) 305deg, #70D100 360deg)',
                      animation: 'circleBeam 15s linear infinite both',
                      animationDelay: `${idx * 2.5}s`
                    }}
                  />

                  {/* Inner overlay keeping the original button face intact, revealing the cursor running along the outer 2px edge */}
                  <span className="absolute inset-[2px] bg-[#141611] group-hover:bg-[#182112] group-active:bg-[#141b10] rounded-[10px] pointer-events-none transition-colors duration-200 z-[3]" />

                  {/* Original hover state overlay */}
                  <div className="absolute inset-0 bg-[#70D100]/10 opacity-0 group-hover:opacity-100 group-active:opacity-100 transition-opacity pointer-events-none z-[4]" />

                  {/* Label: turns green whenever the cursor is circling this button, white otherwise */}
                  <span 
                    className="relative z-10 flex items-center justify-center gap-1 leading-tight tracking-wide transition-colors"
                    style={{
                      animation: 'categoryTextGreen 15s ease-in-out infinite both',
                      animationDelay: `${idx * 2.5}s`
                    }}
                  >
                    {tile.isMore ? (
                      <>
                        <span>More</span>
                        <span className="text-[#70D100] font-bold group-hover:translate-x-1 group-active:translate-x-1 transition-transform">→</span>
                      </>
                    ) : (
                      <span>{tile.name}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* CAMPUS DEALS */}
          <div className="mt-10">
            <h2 className="text-[12px] uppercase tracking-[0.18em] font-semibold text-black/60 text-center mb-4">
              Campus Deals
            </h2>

            {listingsError ? (
              <div className="text-center py-6 px-4 bg-white/70 rounded-2xl border border-black/5 shadow-xs">
                <p className="text-xs text-black/70 mb-2.5">Couldn't load campus deals right now.</p>
                <button
                  type="button"
                  onClick={refreshListings}
                  className="px-4 py-1.5 bg-black text-white rounded-full text-[11px] font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer"
                >
                  Try Again
                </button>
              </div>
            ) : dealsItems.length > 0 ? (
              <div className="grid grid-cols-2 gap-3.5">
                {dealsItems.map((product) => (
                  <ProductCard key={product.id} product={product} onNavigate={onNavigate} />
                ))}
              </div>
            ) : (
              <p className="text-center text-xs text-black/50 py-6">No campus deals right now.</p>
            )}

            <div className="mt-7 text-center">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('All');
                  handleNav('/browse');
                }}
                className="inline-flex items-center gap-3 px-7 py-3 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer shadow-lg active:scale-95"
              >
                <span>View All Campus Items</span>
                <span className="flex items-center justify-center rounded-full size-5 bg-[#70D100] text-black font-bold text-xs">
                  →
                </span>
              </button>
            </div>

            {/* Got Something You Don't Need Anymore Section */}
            <div className="mt-14 text-center">
              <h2 className="text-2xl min-[380px]:text-[26px] font-medium text-black leading-tight mb-2.5">
                Got something you don't need anymore?
              </h2>
              <p className="text-xs sm:text-sm text-black/70 mb-6 max-w-xs mx-auto leading-relaxed">
                Give it a second life with someone on campus.
              </p>

              <button 
                onClick={() => handleNav('/publish')}
                className="inline-flex items-center justify-center font-medium text-xs sm:text-sm uppercase tracking-wider bg-black text-white px-8 py-3.5 rounded-full hover:bg-black/90 active:scale-95 shadow-lg transition-all cursor-pointer"
              >
                <span>
                  List <span className="text-[#70D100]">Item</span>
                </span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Hero Section (Desktop Only - 100% Original & Locked) */}
      <section className="hidden md:block relative min-h-0 sm:min-h-[85vh] pt-28 sm:pt-36 lg:pt-44 pb-12 sm:pb-16 overflow-hidden">
        {/* Background LED Matrix Pattern */}
        <div className="absolute inset-x-0 top-0 h-[350px] sm:h-[500px] lg:h-[700px] -translate-y-20 sm:-translate-y-40 opacity-60 pointer-events-none scale-y-[-1]">
          <img
            alt="LED matrix pattern background"
            src="/images/led-matrix.png"
            className="w-full h-full object-cover"
          />
        </div>

        <div className="relative z-20 max-w-4xl mx-auto text-center px-4 sm:px-6">
          <h1 className="text-3xl sm:text-5xl md:text-6xl lg:text-7xl font-medium leading-[1.08] tracking-tight text-black mb-3.5 sm:mb-8">
            Your Campus.<br />
            <span className="text-[#3F7700]">Your Marketplace.</span>
            <span className="sr-only"> — SRM Student Marketplace</span>
          </h1>

          <p className="text-sm sm:text-lg md:text-xl lg:text-2xl text-black/90 leading-relaxed max-w-2xl mx-auto">
            Buy and sell the things you actually need, directly from students around campus.
          </p>

          <div className="mt-7 sm:mt-10 lg:mt-12 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4 w-full max-w-xs sm:max-w-none mx-auto">
            <button
              onClick={scrollToMarketplace}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 font-medium text-[15px] sm:text-[16px] leading-normal whitespace-nowrap transition-all cursor-pointer bg-black text-white px-6 py-3 rounded-full hover:bg-black/90 shadow-xl hover:scale-105"
            >
              <span className="uppercase tracking-wider">Browse Marketplace</span>
              <span className="flex items-center justify-center rounded-full size-7 sm:size-8 bg-white text-black flex-shrink-0">
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                  <path d="M6 1V11M6 11L1 6M6 11L11 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
            </button>

            <button 
              onClick={() => handleNav('/publish')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 font-medium text-[15px] sm:text-[16px] leading-normal whitespace-nowrap transition-all cursor-pointer bg-white text-black border border-black/20 px-7 py-3 rounded-full hover:bg-black/5 hover:border-black/40"
            >
              <span className="uppercase tracking-wider">Sell Item</span>
            </button>
          </div>
        </div>

        {/* Hands Background Graphics (Desktop Only - 100% Original & Locked) */}
        <div className="hidden md:block absolute -bottom-5 sm:-bottom-10 md:-bottom-20 left-0 right-0 h-[250px] sm:h-[350px] md:h-[400px] pointer-events-none hands-container">
          <div className="hand-left absolute left-0 bottom-0 w-[180px] sm:w-[350px] md:w-[500px] h-[280px] sm:h-[380px] md:h-[450px]">
            <div className="absolute inset-0 bg-[#70D100] hand-left-mask" />
          </div>
          <div className="hand-right absolute right-0 bottom-0 w-[180px] sm:w-[350px] md:w-[500px] h-[280px] sm:h-[380px] md:h-[450px]">
            <div className="absolute inset-0 bg-[#70D100] hand-right-mask" />
          </div>
        </div>
      </section>

      {/* MARKETPLACE PREVIEW SECTION (Desktop Only - locked) */}
      <section ref={marketplaceRef} className="hidden md:block pt-2 md:pt-16 pb-14 sm:pb-20 lg:py-24 bg-off-white relative">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="hidden md:block text-center mb-8 sm:mb-10">
            <h2 className="text-2xl sm:text-4xl md:text-5xl font-medium text-black mb-2 sm:mb-3">
              Explore <span className="text-[#3F7700]">Campus Listings</span>
            </h2>
            <p className="text-dark-grey text-sm sm:text-lg max-w-xl mx-auto px-2">
              Campus deals on projects, uniforms, calculators, and everyday essentials.
            </p>
          </div>

          {/* Search & Category Filters */}
          <SearchBar placeholder="Search items..." />

          {/* Product Cards Grid (Top 6 Items Preview) */}
          <div className="mt-5 sm:mt-12">
            {listingsError ? (
              <div className="text-center py-16 bg-white rounded-card border border-black/10 p-8 max-w-md mx-auto">
                <div className="w-12 h-12 rounded-full bg-red-50 text-red-500 flex items-center justify-center mx-auto mb-3 text-xl font-bold">
                  ⚠️
                </div>
                <h3 className="text-xl font-medium text-black mb-1">Couldn't load listings</h3>
                <p className="text-dark-grey text-sm mb-4">
                  Please check your connection and try again.
                </p>
                <button 
                  onClick={refreshListings}
                  className="px-6 py-2.5 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider cursor-pointer hover:bg-black/90 shadow-sm"
                >
                  Try Again
                </button>
              </div>
            ) : filteredProducts.length > 0 ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-6 lg:gap-8 items-start">
                  {filteredProducts.slice(0, 6).map((product) => (
                    <ProductCard key={product.id} product={product} onNavigate={onNavigate} />
                  ))}
                </div>

                <div className="mt-12 text-center">
                  <button
                    onClick={() => handleNav('/browse')}
                    className="inline-flex items-center gap-3 px-8 py-3.5 bg-black text-white rounded-full text-sm font-semibold uppercase tracking-wider hover:bg-[#3F7700] transition-all cursor-pointer shadow-xl hover:scale-105"
                  >
                    <span>View All Campus Items</span>
                    <span className="flex items-center justify-center rounded-full size-6 bg-[#70D100] text-black font-bold">
                      →
                    </span>
                  </button>
                </div>
              </>
            ) : (
              <div className="text-center py-16 bg-white rounded-card border border-black/10 p-8">
                <div className="w-12 h-12 rounded-full bg-black/5 text-[#3F7700] flex items-center justify-center mx-auto mb-3 text-xl font-bold">
                  🔍
                </div>
                <h3 className="text-xl font-medium text-black mb-1">No items found</h3>
                <p className="text-dark-grey text-sm mb-4">
                  We couldn't find any products matching your search or category filter.
                </p>
                <button 
                  onClick={() => handleNav('/publish')}
                  className="px-6 py-2.5 bg-black text-white rounded-full text-xs font-semibold uppercase tracking-wider cursor-pointer hover:bg-black/90"
                >
                  Be The First To Sell This Item
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* HOW IT WORKS SECTION (Desktop Only) */}
      <section id="how-it-works" className="hidden md:block py-16 sm:py-20 lg:py-28 bg-off-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <div className="mb-12 sm:mb-16 text-center max-w-2xl mx-auto">
            <h2 className="text-3xl sm:text-4xl md:text-5xl font-medium text-black leading-tight">
              How SR<span className="text-[#70D100]">MART</span> Works
            </h2>
            <p className="mt-3 text-base sm:text-lg text-dark-grey">
              Buying and selling on campus in three effortless steps.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 sm:gap-6">
            {bentoSteps.map((step) => (
              <div
                key={step.num}
                onMouseMove={handleMouseMove}
                className={`group relative overflow-hidden rounded-[16px] bg-black p-6 sm:p-8 transition-all duration-500 cursor-default ${step.gridClass}`}
              >
                <div
                  className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-500 pointer-events-none"
                  style={{
                    background: 'radial-gradient(circle at var(--mouse-x, 50%) var(--mouse-y, 50%), rgba(112, 209, 0, 0.18) 0%, transparent 60%)'
                  }}
                />

                <div className="relative z-10 h-full flex flex-col justify-between">
                  <div>
                    <span className="text-[#70D100] font-medium text-sm sm:text-base mb-3 inline-block">
                      {step.num}
                    </span>
                    <h3 className={`font-medium leading-tight text-white mb-3 ${step.titleClass}`}>
                      {step.title}
                    </h3>
                    <p className={`text-white/70 leading-relaxed ${step.descClass}`}>
                      {step.desc}
                    </p>
                  </div>

                  <div className="mt-6 pt-4 border-t border-white/10">
                    {step.actionText.includes('Browse') ? (
                      <button
                        onClick={() => handleNav('/browse')}
                        className="text-[11px] uppercase tracking-widest text-[#70D100] font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        {step.actionText}
                      </button>
                    ) : (
                      <span className="text-[11px] uppercase tracking-widest text-[#70D100]/70 font-semibold flex items-center gap-1 select-none cursor-default pointer-events-none">
                        {step.actionText}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WHY THIS MARKETPLACE SECTION (Desktop Only) */}
      <section className="hidden md:block py-14 sm:py-20 lg:py-24 bg-[#0f110d] text-white relative overflow-hidden">
        <div className="absolute inset-x-0 top-0 h-px bg-[#70D100]/30" />

        {/* Decorative Sphere Image (Desktop Only) */}
        <div className="absolute hidden lg:block left-0 top-1/2 -translate-y-1/2 -translate-x-1/3 w-[700px] h-[700px] opacity-40 pointer-events-none">
          <img
            alt="Sphere graphic"
            src="/images/sphere.png"
            className="w-full h-full object-contain mix-blend-lighten animate-pulse duration-[8000ms]"
          />
        </div>

        <div className="relative z-10 max-w-7xl mx-auto px-5 sm:px-6 lg:pl-64">
          <div className="max-w-2xl">
            <h2 className="text-2xl sm:text-4xl md:text-5xl font-medium leading-[1.15] text-white mb-4 sm:mb-6">
              Everything You Need.<br />
              <span className="text-[#70D100]">Already On Campus.</span>
            </h2>

            <div className="space-y-3.5 sm:space-y-4 text-white/80 text-[15px] sm:text-base lg:text-lg leading-relaxed">
              <p>
                Students often have projects, lab coats, calculators, mattresses and furniture they no longer need, while other students around campus are searching for those exact items.
              </p>
              <p>
                SRMART connects you directly within your campus community for quick handovers at well-lit landmarks like Tech Park, Java Canteen, UB Building, Abode Valley, Estancia, Boys Hostel, or Girls Hostel.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* FINAL CTA SECTION (Desktop Only - locked) */}
      <section className="hidden md:block pt-6 sm:pt-20 pb-16 sm:pb-20 lg:py-28 bg-off-white text-center">
        <div className="max-w-4xl mx-auto px-4 sm:px-6">
          <h2 className="text-3xl sm:text-4xl md:text-5xl lg:text-6xl font-medium text-black leading-tight mb-4">
            Got something you don't need anymore?
          </h2>
          <p className="text-base sm:text-xl text-dark-grey mb-8">
            Give it a second life with someone on campus.
          </p>

          <button 
            onClick={() => handleNav('/publish')}
            className="inline-flex items-center gap-3 font-medium text-base sm:text-lg leading-normal whitespace-nowrap transition-all cursor-pointer bg-black text-white pl-8 pr-4 py-4 rounded-[39px] hover:bg-black/90 shadow-2xl hover:scale-105"
          >
            <span className="uppercase tracking-wider font-semibold">Sell An Item</span>
            <span className="flex items-center justify-center rounded-full size-10 bg-[#70D100] text-black">
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none">
                <path d="M1 6H11M11 6L6 1M11 6L6 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
          </button>
        </div>
      </section>

      {/* HOMEPAGE FOOTER (Mobile & Desktop) with WhatsApp Community Link */}
      <footer className="w-full bg-[#07090b] text-white border-t border-white/10 pt-12 pb-32 sm:pb-16 px-4 sm:px-6 lg:px-8 font-supreme relative z-10">
        <div className="max-w-7xl mx-auto space-y-10">
          
          {/* WhatsApp Community & Feedback Highlight Card */}
          <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0e1711] via-[#0d1310] to-[#0a0c0e] border border-[#25D366]/25 p-6 sm:p-8 shadow-[0_10px_35px_rgba(0,0,0,0.5)]">
            <div className="absolute top-0 right-0 w-80 h-80 bg-[#25D366]/10 rounded-full blur-3xl pointer-events-none" />
            
            <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="space-y-2 max-w-xl">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#25D366]/15 border border-[#25D366]/30 text-[#25D366] text-xs font-semibold uppercase tracking-wider">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
                    <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.41a8.17 8.17 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.57 11.66c-.19-.09-1.12-.55-1.29-.62-.17-.06-.3-.09-.43.09-.13.19-.49.62-.6.75-.11.12-.22.14-.41.05-.19-.09-.8-.29-1.52-.94-.56-.5-.94-1.12-1.05-1.31-.11-.19-.01-.29.08-.38.09-.09.19-.22.28-.34.1-.11.13-.19.19-.31.06-.13.03-.24-.02-.33-.05-.09-.43-1.03-.59-1.41-.15-.37-.31-.32-.43-.33h-.37c-.13 0-.33.05-.5.24-.17.19-.66.65-.66 1.58 0 .93.68 1.83.77 1.96.1.13 1.34 2.05 3.25 2.87.45.2.81.31 1.08.4.46.15.87.12 1.2.08.37-.06 1.12-.46 1.28-.9.16-.45.16-.83.11-.91-.05-.08-.18-.13-.37-.22"/>
                  </svg>
                  <span>Official WhatsApp Community</span>
                </div>
                <h3 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                  Have Feedback or Suggestions for SRMART?
                </h3>
                <p className="text-white/70 text-xs sm:text-sm leading-relaxed">
                  Join our SRM student WhatsApp community! Suggest new features, report bugs, ask questions, or connect with peers across campus in real time.
                </p>
              </div>

              <div className="flex-shrink-0">
                <a
                  href="https://chat.whatsapp.com/YOUR_COMMUNITY_INVITE"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2.5 px-6 py-3.5 bg-[#25D366] hover:bg-[#20bd59] active:scale-95 text-black font-bold text-sm rounded-full shadow-[0_0_30px_rgba(37,211,102,0.35)] transition-all hover:scale-105 cursor-pointer group"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                    <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.41a8.17 8.17 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.57 11.66c-.19-.09-1.12-.55-1.29-.62-.17-.06-.3-.09-.43.09-.13.19-.49.62-.6.75-.11.12-.22.14-.41.05-.19-.09-.8-.29-1.52-.94-.56-.5-.94-1.12-1.05-1.31-.11-.19-.01-.29.08-.38.09-.09.19-.22.28-.34.1-.11.13-.19.19-.31.06-.13.03-.24-.02-.33-.05-.09-.43-1.03-.59-1.41-.15-.37-.31-.32-.43-.33h-.37c-.13 0-.33.05-.5.24-.17.19-.66.65-.66 1.58 0 .93.68 1.83.77 1.96.1.13 1.34 2.05 3.25 2.87.45.2.81.31 1.08.4.46.15.87.12 1.2.08.37-.06 1.12-.46 1.28-.9.16-.45.16-.83.11-.91-.05-.08-.18-.13-.37-.22"/>
                  </svg>
                  <span>Join WhatsApp Community</span>
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform">
                    <path d="M1 11L11 1M11 1H4M11 1V8" />
                  </svg>
                </a>
              </div>
            </div>
          </div>

          {/* Links & Brand Section */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pt-4 border-t border-white/10">
            <div className="flex items-center gap-3">
              <a
                href="/"
                onClick={(e) => handleNav('/', e)}
                className="flex items-center gap-2.5 group cursor-pointer"
              >
                <img
                  src="/images/logo-icon.png?v=restore-2"
                  alt="SRMART Logo"
                  className="w-8 h-8 object-contain brightness-0 invert group-hover:scale-105 transition-transform"
                />
                <span className="font-unica text-2xl text-white tracking-wider uppercase font-bold">
                  SR<span className="text-[#70D100]">MART</span>
                </span>
              </a>
              <span className="text-white/30 text-xs hidden sm:inline">|</span>
              <span className="text-white/50 text-xs hidden sm:inline">Campus Marketplace for SRMIST</span>
            </div>

            <div className="flex flex-wrap items-center gap-5 sm:gap-7 font-unica text-sm sm:text-base text-white/70">
              <a
                href="/browse"
                onClick={(e) => handleNav('/browse', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                Browse
              </a>
              <a
                href="/publish"
                onClick={(e) => handleNav('/publish', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                Sell Item
              </a>
              <a
                href="/myspace"
                onClick={(e) => handleNav('/myspace', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                MySpace
              </a>
              <a
                href="/process"
                onClick={(e) => handleNav('/process', e)}
                className="hover:text-[#70D100] transition-colors cursor-pointer uppercase tracking-wider"
              >
                How It Works
              </a>
            </div>
          </div>

          {/* Bottom Bar: Copyright & Location */}
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-white/40">
            <p>
              © 2026 SR<span className="text-[#70D100]">MART</span>. Built exclusively for SRM students.
            </p>
            <div className="flex items-center gap-2 text-white/50 text-[11px] sm:text-xs">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 text-[#70D100]">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              <span>Kattankulathur, Chennai Campus</span>
            </div>
          </div>

        </div>
      </footer>
    </div>
  );
}

