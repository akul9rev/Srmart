import React, { useRef, useEffect, useMemo } from 'react';
import { useMarketplace } from '../context/MarketplaceContext';
import { CATEGORIES } from '../data/products';
import SearchBar from '../components/SearchBar';
import ProductCard from '../components/ProductCard';
import { sortProducts } from '../utils/productRanking';
import { useSEO } from '../hooks/useSEO';

export default function HomePage({ onNavigate, scrollToSection }) {
  useSEO({
    title: 'SRMART — SRM Student Marketplace | Buy & Sell on Campus',
    description: 'Buy and sell textbooks, calculators, lab coats, cycles, furniture, and hostel essentials directly with fellow SRM students in Kattankulathur.',
    canonicalPath: '/',
    noindex: false,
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

  // 5 top official campus categories + More (total 6 tiles with theme-aligned icons)
  const displayCategoryTiles = [
    { 
      name: 'Projects', 
      category: 'Projects',
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="4" width="16" height="16" rx="2"/>
          <rect x="9" y="9" width="6" height="6"/>
          <line x1="9" y1="1" x2="9" y2="4"/>
          <line x1="15" y1="1" x2="15" y2="4"/>
          <line x1="9" y1="20" x2="9" y2="23"/>
          <line x1="15" y1="20" x2="15" y2="23"/>
          <line x1="20" y1="9" x2="23" y2="9"/>
          <line x1="20" y1="14" x2="23" y2="14"/>
          <line x1="1" y1="9" x2="4" y2="9"/>
          <line x1="1" y1="14" x2="4" y2="14"/>
        </svg>
      )
    },
    { 
      name: 'Lab & Uniforms', 
      category: 'Lab & Uniforms',
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2v7.31a2 2 0 0 1-.37 1.17l-5.26 7.89A2 2 0 0 0 6 21h12a2 2 0 0 0 1.63-2.63l-5.26-7.89a2 2 0 0 1-.37-1.17V2"/>
          <line x1="8.5" y1="2" x2="15.5" y2="2"/>
          <line x1="7" y1="16" x2="17" y2="16"/>
        </svg>
      )
    },
    { 
      name: 'Calculators', 
      category: 'Calculators',
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="2" width="16" height="20" rx="2"/>
          <line x1="8" y1="6" x2="16" y2="6"/>
          <line x1="16" y1="14" x2="16" y2="18"/>
          <path d="M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M8 18h.01M12 18h.01"/>
        </svg>
      )
    },
    { 
      name: 'Flat Deals', 
      category: 'Flat Deals',
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
        </svg>
      )
    },
    { 
      name: 'Furniture', 
      category: 'Furniture',
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 13h18v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6z"/>
          <path d="M3 13V8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v5"/>
          <line x1="6" y1="18" x2="6" y2="21"/>
          <line x1="18" y1="18" x2="18" y2="21"/>
        </svg>
      )
    },
    { 
      name: 'More', 
      category: 'All', 
      isMore: true,
      icon: (
        <svg className="w-4 h-4 text-[#70D100]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" rx="1"/>
          <rect x="14" y="3" width="7" height="7" rx="1"/>
          <rect x="14" y="14" width="7" height="7" rx="1"/>
          <rect x="3" y="14" width="7" height="7" rx="1"/>
        </svg>
      )
    },
  ];

  const dealsItems = useMemo(() => {
    const rawList = products && products.length > 0 ? products : filteredProducts || [];
    return sortProducts(rawList, 'recommended', { conversations, savedProductIds })
      .filter((p) => p && p.status !== 'sold')
      .slice(0, 2);
  }, [products, filteredProducts, conversations, savedProductIds]);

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
      <section className="block md:hidden pt-5 pb-16 px-5 bg-off-white relative overflow-hidden min-h-screen">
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
                src="/images/logo-icon.png"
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
                currentUser.avatar ? (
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
            <div className="flex items-center justify-between mb-3 px-1">
              <h2 className="text-[12px] uppercase tracking-[0.18em] font-semibold text-black/60">
                What Do You Need?
              </h2>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('All');
                  handleNav('/browse');
                }}
                className="text-[11px] font-semibold text-[#3F7700] active:text-black transition-colors flex items-center gap-0.5 cursor-pointer"
              >
                <span>View all</span>
                <span>→</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {displayCategoryTiles.map((tile) => (
                <button
                  key={tile.name}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(tile.category);
                    handleNav('/browse');
                  }}
                  className="group relative flex flex-col items-center justify-center py-3.5 px-2 bg-gradient-to-b from-[#181b13] to-[#0e100c] border border-white/12 border-t-white/25 rounded-2xl text-center shadow-[0_4px_14px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.1)] active:scale-[0.94] active:border-[#70D100]/80 active:shadow-[0_0_18px_rgba(112,209,0,0.45)] transition-all duration-150 cursor-pointer select-none overflow-hidden min-h-[82px]"
                >
                  {/* Subtle permanent ambient neon glow bloom at the top edge */}
                  <div className="absolute inset-x-0 top-0 h-10 bg-[radial-gradient(ellipse_at_top,rgba(112,209,0,0.2),transparent_70%)] pointer-events-none" />

                  {/* Micro-Icon in glowing dark pill container */}
                  <div className="relative z-10 w-7 h-7 rounded-lg bg-black/60 border border-[#70D100]/30 flex items-center justify-center mb-1.5 shadow-[0_0_10px_rgba(112,209,0,0.22)] group-active:border-[#70D100] group-active:scale-110 transition-all">
                    {tile.icon}
                  </div>

                  {/* Category Name Label */}
                  <span className="relative z-10 text-[11px] sm:text-[12px] font-medium tracking-tight text-white/95 leading-tight group-active:text-[#70D100] transition-colors line-clamp-1">
                    {tile.name}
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
              <div className="grid grid-cols-2 gap-3.5 items-start">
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
    </div>
  );
}

