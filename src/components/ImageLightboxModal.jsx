import React, { useState, useEffect, useRef, useCallback } from 'react';
import { getOptimizedImageUrl } from '../utils/cdnUtils';

/**
 * ImageLightboxModal - Fullscreen Image Viewer with Interactive Zoom In / Zoom Out
 * Supports desktop mouse wheel, click-and-drag panning, zoom buttons, keyboard controls,
 * and mobile pinch-to-zoom & double-tap gestures for both website and PWA app.
 */
export default function ImageLightboxModal({
  images = [],
  initialIndex = 0,
  isOpen = false,
  onClose,
  title = '',
  onIndexChange,
}) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [showThumbnails, setShowThumbnails] = useState(false);

  // Touch tracking for pinch-to-zoom & mobile panning / swiping
  const touchStartDistRef = useRef(null);
  const initialPinchScaleRef = useRef(1);
  const lastTouchTimeRef = useRef(0);
  const touchStartPosRef = useRef({ x: 0, y: 0 });
  const swipeStartRef = useRef({ x: 0, y: 0 });

  // Synchronize index when opened
  useEffect(() => {
    if (isOpen) {
      setCurrentIndex(initialIndex);
      setScale(1);
      setPosition({ x: 0, y: 0 });
      setShowThumbnails(false);
      document.body.style.overflow = 'hidden';
    } else {
      setShowThumbnails(false);
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen, initialIndex]);

  // Reset zoom & pan when image changes
  const handleIndexChange = (newIndex) => {
    setCurrentIndex(newIndex);
    setScale(1);
    setPosition({ x: 0, y: 0 });
    if (onIndexChange) onIndexChange(newIndex);
  };

  const handlePrev = useCallback((e) => {
    if (e) e.stopPropagation();
    if (images.length <= 1) return;
    handleIndexChange(currentIndex > 0 ? currentIndex - 1 : images.length - 1);
  }, [currentIndex, images.length]);

  const handleNext = useCallback((e) => {
    if (e) e.stopPropagation();
    if (images.length <= 1) return;
    handleIndexChange(currentIndex < images.length - 1 ? currentIndex + 1 : 0);
  }, [currentIndex, images.length]);

  // Zoom helpers (min 1x, max 4x)
  const zoomIn = (e) => {
    if (e) e.stopPropagation();
    setScale((prev) => {
      const next = Math.min(prev + 0.5, 4);
      if (next === 1) setPosition({ x: 0, y: 0 });
      return next;
    });
  };

  const zoomOut = (e) => {
    if (e) e.stopPropagation();
    setScale((prev) => {
      const next = Math.max(prev - 0.5, 1);
      if (next === 1) setPosition({ x: 0, y: 0 });
      return next;
    });
  };

  const resetZoom = (e) => {
    if (e) e.stopPropagation();
    setScale(1);
    setPosition({ x: 0, y: 0 });
  };

  // Keyboard controls
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (showThumbnails) {
          setShowThumbnails(false);
        } else {
          onClose();
        }
      } else if (e.key === 'ArrowLeft') {
        handlePrev();
      } else if (e.key === 'ArrowRight') {
        handleNext();
      } else if (e.key === '+' || e.key === '=') {
        zoomIn();
      } else if (e.key === '-') {
        zoomOut();
      } else if (e.key === '0') {
        resetZoom();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleNext, handlePrev, onClose, showThumbnails]);

  // Desktop Mouse Wheel Zoom
  const handleWheel = (e) => {
    if (e && e.cancelable) e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setScale((prev) => {
      const next = Math.min(Math.max(prev + delta, 1), 4);
      if (next === 1) setPosition({ x: 0, y: 0 });
      return next;
    });
  };

  // Double Click / Double Tap to toggle zoom
  const handleDoubleTap = (e) => {
    e.stopPropagation();
    if (scale > 1) {
      resetZoom();
    } else {
      setScale(2.2);
    }
  };

  // Mouse drag handlers
  const handleMouseDown = (e) => {
    if (scale <= 1) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y });
  };

  const handleMouseMove = (e) => {
    if (!isDragging || scale <= 1) return;
    setPosition({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  // Touch handlers (Mobile pinch & drag & swipe)
  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      // Pinch gesture start
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      touchStartDistRef.current = dist;
      initialPinchScaleRef.current = scale;
    } else if (e.touches.length === 1) {
      const touch = e.touches[0];
      touchStartPosRef.current = { x: touch.clientX - position.x, y: touch.clientY - position.y };
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY };

      // Check double tap on mobile (< 300ms)
      const now = Date.now();
      if (now - lastTouchTimeRef.current < 300) {
        handleDoubleTap(e);
      }
      lastTouchTimeRef.current = now;
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && touchStartDistRef.current) {
      // Pinching
      if (e && e.cancelable) e.preventDefault();
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      const ratio = dist / touchStartDistRef.current;
      const nextScale = Math.min(Math.max(initialPinchScaleRef.current * ratio, 1), 4);
      setScale(nextScale);
      if (nextScale === 1) setPosition({ x: 0, y: 0 });
    } else if (e.touches.length === 1 && scale > 1) {
      // Panning when zoomed in
      const touch = e.touches[0];
      setPosition({
        x: touch.clientX - touchStartPosRef.current.x,
        y: touch.clientY - touchStartPosRef.current.y,
      });
    }
  };

  const handleTouchEnd = (e) => {
    if (e.touches.length < 2) {
      touchStartDistRef.current = null;
    }
    // If scale is 1 and user performed a horizontal swipe, change image
    if (scale <= 1 && e.changedTouches && e.changedTouches.length === 1 && swipeStartRef.current) {
      const touch = e.changedTouches[0];
      const diffX = touch.clientX - swipeStartRef.current.x;
      const diffY = touch.clientY - swipeStartRef.current.y;
      if (Math.abs(diffX) > 50 && Math.abs(diffY) < 80) {
        if (diffX < 0) {
          handleNext();
        } else {
          handlePrev();
        }
      }
    }
  };

  if (!isOpen || !images || images.length === 0) return null;

  const resolveImageSrc = (img) => {
    if (!img) return '/images/placeholder.svg';
    if (typeof img === 'string') return img;
    return img.url || img.imageUrl || img.image_url || img.src || '/images/placeholder.svg';
  };

  const currentImage = resolveImageSrc(images[currentIndex] || images[0]);
  const hasMultiple = images.length > 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Image Preview Zoom"
      className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-2xl select-none animate-fadeIn flex items-center justify-center overflow-hidden"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* TOP CONTROL BAR (Dedicated top margin zone, never overlaps the picture) */}
      <header className="fixed top-0 left-0 right-0 z-40 h-14 sm:h-16 px-3 sm:px-6 flex items-center justify-between pointer-events-none">
        {/* Left: Counter, Title & Optional Thumbnails Toggle */}
        <div className="pointer-events-auto flex items-center gap-2 sm:gap-2.5">
          {hasMultiple && (
            <span className="px-2.5 py-1 rounded-full bg-[#171914]/90 border border-white/20 text-white/90 text-xs font-mono font-medium backdrop-blur-xl shadow-lg">
              {currentIndex + 1} / {images.length}
            </span>
          )}

          {hasMultiple && (
            <button
              type="button"
              onClick={() => setShowThumbnails((prev) => !prev)}
              className={`hidden md:flex px-2.5 py-1 rounded-full border text-xs font-mono items-center gap-1.5 transition-all shadow-lg cursor-pointer backdrop-blur-xl ${
                showThumbnails
                  ? 'bg-[#70D100]/20 border-[#70D100] text-[#70D100]'
                  : 'bg-[#171914]/90 hover:bg-[#20241b] border-white/20 text-white/80 hover:text-white'
              }`}
              title="All Photos"
              aria-label="Toggle all photos thumbnails drawer"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7"></rect>
                <rect x="14" y="3" width="7" height="7"></rect>
                <rect x="14" y="14" width="7" height="7"></rect>
                <rect x="3" y="14" width="7" height="7"></rect>
              </svg>
              <span className="text-[11px] font-sans font-medium">All Photos</span>
            </button>
          )}

          {title && (
            <span className="text-white/70 text-xs sm:text-sm font-medium truncate max-w-[130px] sm:max-w-xs md:max-w-md hidden sm:inline bg-[#171914]/80 px-3 py-1 rounded-full border border-white/10 backdrop-blur-xl shadow-lg">
              {title}
            </span>
          )}
        </div>

        {/* Right: Zoom Controls & Close Button */}
        <div className="pointer-events-auto flex items-center gap-2 sm:gap-3">
          {/* Zoom Controls Pill */}
          <div className="flex items-center gap-1 sm:gap-1.5 bg-[#171914]/90 border border-white/20 backdrop-blur-xl px-2 py-1 rounded-full shadow-lg">
            <button
              type="button"
              onClick={zoomOut}
              disabled={scale <= 1}
              className="p-1 sm:p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed"
              title="Zoom Out (-)"
              aria-label="Zoom Out"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            <button
              type="button"
              onClick={resetZoom}
              className="px-1.5 py-0.5 text-xs font-mono font-semibold text-[#70D100] hover:text-white transition-colors cursor-pointer"
              title="Click to Reset Zoom (100%)"
            >
              {Math.round(scale * 100)}%
            </button>

            <button
              type="button"
              onClick={zoomIn}
              disabled={scale >= 4}
              className="p-1 sm:p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed"
              title="Zoom In (+)"
              aria-label="Zoom In"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            {scale > 1 && (
              <button
                type="button"
                onClick={resetZoom}
                className="ml-0.5 px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-white/90 hover:text-white text-[10px] font-mono transition-all cursor-pointer"
                title="Reset Zoom to 100%"
                aria-label="Reset Zoom"
              >
                Reset
              </button>
            )}
          </div>

          {/* Close Button */}
          <button
            type="button"
            onClick={onClose}
            className="p-2 sm:p-2.5 rounded-full bg-[#171914]/90 hover:bg-[#20241b] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-lg hover:scale-105 active:scale-95 flex items-center justify-center"
            title="Close (Esc)"
            aria-label="Close Preview"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      {/* MAIN VIEWPORT CANVAS - Generous margins ensure the unzoomed image NEVER touches or goes behind any UI */}
      <div
        className="w-full h-full relative overflow-hidden flex items-center justify-center pt-16 sm:pt-20 pb-20 md:pb-8 px-4 sm:px-16 touch-none"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          touchAction: 'none',
          cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default',
        }}
      >
        {/* The Scalable/Pannable Image Container */}
        <div
          className="relative flex items-center justify-center transition-transform duration-75 ease-out"
          style={{
            transform: `translate3d(${position.x}px, ${position.y}px, 0px) scale(${scale})`,
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
          onDoubleClick={handleDoubleTap}
        >
          <img
            src={getOptimizedImageUrl(currentImage)}
            alt={title || 'Product Photo'}
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = '/images/placeholder.svg';
            }}
            className={`w-auto h-auto object-contain rounded-lg sm:rounded-xl shadow-2xl pointer-events-none select-none ${
              hasMultiple ? 'max-h-[calc(100dvh-9.5rem)]' : 'max-h-[calc(100dvh-5.5rem)]'
            } md:max-h-[calc(100dvh-6.5rem)] max-w-[calc(100dvw-2rem)] md:max-w-[calc(100dvw-8rem)]`}
            draggable={false}
          />
        </div>

        {/* Previous Image Navigation Arrow (Hidden on mobile web app, visible on desktop website) */}
        {hasMultiple && (
          <button
            type="button"
            onClick={handlePrev}
            className="hidden md:flex fixed left-2 sm:left-4 top-1/2 -translate-y-1/2 z-30 p-2.5 sm:p-3.5 rounded-full bg-[#171914]/85 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 items-center justify-center"
            title="Previous (Left Arrow)"
            aria-label="Previous Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
        )}

        {/* Next Image Navigation Arrow (Hidden on mobile web app, visible on desktop website) */}
        {hasMultiple && (
          <button
            type="button"
            onClick={handleNext}
            className="hidden md:flex fixed right-2 sm:right-4 top-1/2 -translate-y-1/2 z-30 p-2.5 sm:p-3.5 rounded-full bg-[#171914]/85 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 items-center justify-center"
            title="Next (Right Arrow)"
            aria-label="Next Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
      </div>

      {/* ALWAYS-VISIBLE BOTTOM THUMBNAIL STRIP (Original Drawer - Mobile Web App only, hidden on desktop website) */}
      {hasMultiple && (
        <div
          className="fixed bottom-3.5 left-1/2 -translate-x-1/2 z-30 max-w-[calc(100dvw-1.5rem)] px-2.5 py-1.5 bg-[#171914]/85 border border-white/20 backdrop-blur-xl rounded-2xl shadow-2xl flex md:hidden items-center gap-2 overflow-x-auto scrollbar-none"
          onClick={(e) => e.stopPropagation()}
        >
          {images.map((img, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleIndexChange(idx)}
              className={`relative w-12 h-12 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
                currentIndex === idx
                  ? 'border-[#70D100] scale-105 shadow-[0_0_12px_rgba(112,209,0,0.5)]'
                  : 'border-white/20 opacity-60 hover:opacity-100 hover:border-white/50'
              }`}
              title={`View Photo ${idx + 1}`}
              aria-label={`View Photo ${idx + 1}`}
            >
              <img
                src={getOptimizedImageUrl(img)}
                alt={`Thumbnail ${idx + 1}`}
                onError={(e) => {
                  e.target.onerror = null;
                  e.target.src = '/images/placeholder.svg';
                }}
                className="w-full h-full object-cover"
              />
              {currentIndex === idx && (
                <div className="absolute inset-0 bg-[#70D100]/10 pointer-events-none" />
              )}
            </button>
          ))}
        </div>
      )}

      {/* OPTIONAL ON-DEMAND THUMBNAILS DRAWER (Compact floating card dock - Desktop website only) */}
      {hasMultiple && showThumbnails && (
        <div className="hidden md:block">
          {/* Subtle click-outside backdrop to dismiss */}
          <div
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] transition-opacity cursor-pointer animate-fadeIn"
            onClick={() => setShowThumbnails(false)}
            aria-hidden="true"
          />

          {/* Centered Island Floating Card */}
          <div
            className="fixed bottom-5 sm:bottom-7 left-1/2 -translate-x-1/2 z-50 w-[94vw] max-w-lg p-3 sm:p-3.5 bg-[#141712]/95 border border-white/20 backdrop-blur-2xl rounded-2xl sm:rounded-3xl shadow-[0_20px_60px_rgba(0,0,0,0.9)] animate-fadeIn"
            onClick={(e) => e.stopPropagation()}
            role="region"
            aria-label="Thumbnails Gallery"
          >
            {/* Compact Header: Title and Close Button grouped tightly */}
            <div className="flex items-center justify-between px-1 pb-2 border-b border-white/10">
              <div className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-[#70D100] animate-pulse"></span>
                <span className="text-white/90 text-xs font-mono font-medium tracking-wide">
                  Photos • {currentIndex + 1} of {images.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowThumbnails(false)}
                className="p-1 sm:p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-all cursor-pointer flex items-center justify-center hover:scale-105 active:scale-95"
                title="Close"
                aria-label="Close photo drawer"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Thumbnail Row */}
            <div className="flex items-center gap-2.5 overflow-x-auto pt-2.5 pb-0.5 scrollbar-none justify-start sm:justify-center">
              {images.map((img, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    handleIndexChange(idx);
                    setShowThumbnails(false);
                  }}
                  className={`relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
                    currentIndex === idx
                      ? 'border-[#70D100] scale-105 shadow-[0_0_14px_rgba(112,209,0,0.6)]'
                      : 'border-white/15 opacity-60 hover:opacity-100 hover:border-white/40'
                  }`}
                  title={`View Photo ${idx + 1}`}
                >
                  <img
                    src={getOptimizedImageUrl(img)}
                    alt={`Thumbnail ${idx + 1}`}
                    onError={(e) => {
                      e.target.onerror = null;
                      e.target.src = '/images/placeholder.svg';
                    }}
                    className="w-full h-full object-cover"
                  />
                  {currentIndex === idx && (
                    <div className="absolute inset-0 bg-[#70D100]/10 pointer-events-none" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

