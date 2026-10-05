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
      className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-2xl select-none animate-fadeIn flex items-center justify-center overflow-hidden"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* TOP-LEFT: Counter & Title (Out of the way of the image) */}
      <div className="fixed top-4 left-4 sm:top-6 sm:left-6 z-40 flex items-center gap-2.5 pointer-events-none">
        {hasMultiple && (
          <span className="px-3 py-1 rounded-full bg-[#171914]/90 border border-white/20 text-white/90 text-xs font-mono font-medium backdrop-blur-xl shadow-lg">
            {currentIndex + 1} / {images.length}
          </span>
        )}
        {title && (
          <span className="text-white/70 text-xs sm:text-sm font-medium truncate max-w-[200px] sm:max-w-md hidden sm:inline bg-[#171914]/80 px-3 py-1 rounded-full border border-white/10 backdrop-blur-xl shadow-lg">
            {title}
          </span>
        )}
      </div>

      {/* TOP-RIGHT: Close Button (Out of the way of the image) */}
      <button
        type="button"
        onClick={onClose}
        className="fixed top-4 right-4 sm:top-6 sm:right-6 z-40 p-2 sm:p-2.5 rounded-full bg-[#171914]/90 hover:bg-[#20241b] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-105 active:scale-95 flex items-center justify-center"
        title="Close (Esc)"
        aria-label="Close Preview"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      {/* SIDE / BOTTOM-RIGHT: Floating Zoom Controls Pill (Never blocks portrait or landscape photos) */}
      <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 flex items-center gap-1 sm:gap-1.5 bg-[#171914]/90 border border-white/20 backdrop-blur-xl px-2 py-1.5 rounded-full shadow-[0_8px_32px_rgba(0,0,0,0.8)]">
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

        {/* Scale Percentage Display (Click to reset) */}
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
            className="ml-1 px-2.5 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white/90 hover:text-white text-[11px] font-mono transition-all cursor-pointer"
            title="Reset Zoom to 100%"
            aria-label="Reset Zoom"
          >
            Reset
          </button>
        )}
      </div>

      {/* MAIN VIEWPORT CANVAS - 100% of viewport with safe clearance for 100% visibility */}
      <div
        className="w-full h-full relative overflow-hidden flex items-center justify-center p-3 sm:p-6 touch-none"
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
            src={currentImage}
            alt={title || 'Product Photo'}
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = '/images/placeholder.svg';
            }}
            className="max-h-[calc(100dvh-3rem)] sm:max-h-[calc(100dvh-4.5rem)] max-w-[calc(100dvw-2rem)] sm:max-w-[calc(100dvw-5rem)] w-auto h-auto object-contain rounded-lg sm:rounded-xl shadow-2xl pointer-events-none select-none"
            draggable={false}
          />
        </div>

        {/* Previous Image Navigation Arrow */}
        {hasMultiple && (
          <button
            type="button"
            onClick={handlePrev}
            className="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 z-40 p-3 sm:p-4 rounded-full bg-[#171914]/85 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 flex items-center justify-center"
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
            className="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 z-40 p-3 sm:p-4 rounded-full bg-[#171914]/85 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 flex items-center justify-center"
            title="Next (Right Arrow)"
            aria-label="Next Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
      </div>

      {/* BOTTOM THUMBNAIL STRIP (Rendered ONLY if there are multiple images, centered and never obstructing single photos) */}
      {hasMultiple && (
        <div className="fixed bottom-4 sm:bottom-6 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100dvw-180px)] px-3 py-1.5 bg-[#171914]/90 border border-white/20 backdrop-blur-xl rounded-2xl shadow-2xl flex items-center gap-2 overflow-x-auto scrollbar-none">
          {images.map((img, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleIndexChange(idx)}
              className={`relative w-10 h-10 sm:w-12 sm:h-12 rounded-lg overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${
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
    </div>
  );
}

