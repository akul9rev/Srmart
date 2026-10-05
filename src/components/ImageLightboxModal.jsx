import React, { useState, useEffect, useRef, useCallback } from 'react';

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
      document.body.style.overflow = 'hidden';
    } else {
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
        onClose();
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
  }, [isOpen, handleNext, handlePrev, onClose]);

  // Desktop Mouse Wheel Zoom
  const handleWheel = (e) => {
    e.preventDefault();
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
      e.preventDefault();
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

  const currentImage = images[currentIndex] || images[0] || '/images/placeholder.svg';
  const hasMultiple = images.length > 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Image Preview Zoom"
      className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-2xl flex flex-col justify-between select-none animate-fadeIn"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* TOP HEADER CONTROLS BAR */}
      <header className="w-full px-4 sm:px-8 py-3.5 pt-[max(0.9rem,env(safe-area-inset-top))] flex items-center justify-between gap-3 z-30 bg-gradient-to-b from-black/80 to-transparent">
        {/* Left: Counter & Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          {hasMultiple && (
            <span className="px-3 py-1 rounded-full bg-white/10 border border-white/15 text-white/90 text-xs font-mono font-medium">
              {currentIndex + 1} / {images.length}
            </span>
          )}
          {title && (
            <span className="text-white/70 text-xs sm:text-sm font-medium truncate max-w-[200px] sm:max-w-md hidden xs:inline">
              {title}
            </span>
          )}
        </div>

        {/* Center: Interactive Zoom Controls Pill */}
        <div className="flex items-center gap-1 sm:gap-1.5 bg-black/70 border border-white/20 backdrop-blur-md px-2 py-1 rounded-full shadow-2xl">
          {/* Zoom Out Button */}
          <button
            type="button"
            onClick={zoomOut}
            disabled={scale <= 1}
            className="p-1.5 sm:p-2 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed"
            title="Zoom Out (-)"
            aria-label="Zoom Out"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          {/* Scale Display */}
          <button
            type="button"
            onClick={resetZoom}
            className="px-2 py-0.5 text-xs font-mono font-semibold text-[#70D100] hover:text-white transition-colors cursor-pointer"
            title="Click to Reset Zoom (1:1)"
          >
            {Math.round(scale * 100)}%
          </button>

          {/* Zoom In Button */}
          <button
            type="button"
            onClick={zoomIn}
            disabled={scale >= 4}
            className="p-1.5 sm:p-2 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed"
            title="Zoom In (+)"
            aria-label="Zoom In"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>

          {/* Reset Zoom Button */}
          {scale > 1 && (
            <button
              type="button"
              onClick={resetZoom}
              className="ml-1 p-1 sm:p-1.5 rounded-full text-white/60 hover:text-white hover:bg-white/15 transition-all cursor-pointer text-[11px] font-mono"
              title="Reset Zoom"
              aria-label="Reset Zoom"
            >
              Reset
            </button>
          )}
        </div>

        {/* Right: Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="p-2 sm:p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white/90 hover:text-white border border-white/20 backdrop-blur-md transition-all cursor-pointer shadow-lg hover:scale-105 active:scale-95 flex items-center justify-center"
          title="Close (Esc)"
          aria-label="Close Preview"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </header>

      {/* MAIN VIEWPORT CANVAS */}
      <div
        className="flex-1 relative overflow-hidden flex items-center justify-center touch-none"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          touchAction: 'none',
          cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'zoom-in',
        }}
      >
        {/* The Scalable/Pannable Image */}
        <div
          className="relative max-w-full max-h-full flex items-center justify-center p-2 sm:p-4 transition-transform duration-75 ease-out"
          style={{
            transform: `translate3d(${position.x}px, ${position.y}px, 0px) scale(${scale})`,
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
          onDoubleClick={handleDoubleTap}
        >
          <img
            src={currentImage}
            alt={title || 'Product Photo'}
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = '/images/placeholder.svg';
            }}
            className="max-h-[82vh] max-w-[95vw] sm:max-w-[85vw] object-contain rounded-lg sm:rounded-xl shadow-2xl pointer-events-none select-none"
            draggable={false}
          />
        </div>

        {/* Previous Image Navigation Arrow */}
        {hasMultiple && (
          <button
            type="button"
            onClick={handlePrev}
            className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 z-30 p-3 sm:p-4 rounded-full bg-black/60 hover:bg-black/85 text-white/90 hover:text-white border border-white/20 backdrop-blur-md transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 flex items-center justify-center"
            title="Previous (Left Arrow)"
            aria-label="Previous Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
        )}

        {/* Next Image Navigation Arrow */}
        {hasMultiple && (
          <button
            type="button"
            onClick={handleNext}
            className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 z-30 p-3 sm:p-4 rounded-full bg-black/60 hover:bg-black/85 text-white/90 hover:text-white border border-white/20 backdrop-blur-md transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 flex items-center justify-center"
            title="Next (Right Arrow)"
            aria-label="Next Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
      </div>

      {/* BOTTOM THUMBNAIL CAROUSEL & HINT */}
      <footer className="w-full px-4 py-3 pb-[max(0.9rem,env(safe-area-inset-bottom))] z-30 bg-gradient-to-t from-black/80 to-transparent flex flex-col items-center gap-2">
        {/* Gesture Hint on Mobile / Desktop */}
        <p className="text-[11px] text-white/40 font-mono tracking-wide hidden sm:block">
          {scale > 1
            ? 'Drag to pan • Double-click or click Reset to fit'
            : 'Scroll or click + / − to zoom • Double-click to zoom in • Arrow keys to navigate'}
        </p>

        {/* Thumbnail Row */}
        {hasMultiple && (
          <div className="flex items-center gap-2.5 overflow-x-auto max-w-full px-2 py-1 scrollbar-none">
            {images.map((img, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleIndexChange(idx)}
                className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-lg overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
                  currentIndex === idx
                    ? 'border-[#70D100] scale-105 shadow-[0_0_12px_rgba(112,209,0,0.5)]'
                    : 'border-white/20 opacity-50 hover:opacity-100 hover:border-white/50'
                }`}
              >
                <img
                  src={img}
                  alt={`Thumbnail ${idx + 1}`}
                  onError={(e) => {
                    e.target.onerror = null;
                    e.target.src = '/images/placeholder.svg';
                  }}
                  className="w-full h-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
      </footer>
    </div>
  );
}
