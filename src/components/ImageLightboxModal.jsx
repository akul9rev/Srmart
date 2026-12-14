import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import {
  acquireBodyScrollLock,
  releaseBodyScrollLock,
  registerModalHistoryKey,
  unregisterModalHistoryKey,
} from '../hooks/useModalFocusTrap';

/**
 * ImageLightboxModal - Fullscreen Image Viewer with Interactive Zoom In / Zoom Out
 * Supports desktop mouse wheel, click-and-drag panning, zoom buttons, keyboard controls,
 * and mobile pinch-to-zoom & double-tap gestures with native notch / safe-area avoidance.
 * Includes popstate history integration so phone Back button / edge swipe closes the lightbox
 * cleanly without navigating away from the Product Details Page.
 */
export default function ImageLightboxModal({
  images = [],
  initialIndex = 0,
  isOpen = false,
  onClose,
  title = '',
  onIndexChange,
  returnFocusTo = null,
}) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [showThumbnails, setShowThumbnails] = useState(false);

  // Touch tracking for pinch-to-zoom & mobile panning / swiping / double-tap
  const touchStartDistRef = useRef(null);
  const initialPinchScaleRef = useRef(1);
  const touchStartPosRef = useRef({ x: 0, y: 0 });
  const swipeStartRef = useRef(null);
  const lastTapRef = useRef({ time: 0, x: 0, y: 0 });
  const lastTouchDoubleTapRef = useRef(0);
  const justDoubleTappedRef = useRef(false);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const lastFocusedRef = useRef(null);
  const stageRef = useRef(null);
  const imgElRef = useRef(null);

  // History tracking for hardware / browser Back button & iOS swipe-back gesture
  const pushedHistoryRef = useRef(false);
  const isClosingViaBackRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const wasOpenRef = useRef(false);

  // Safe close handler that coordinates history popping and modal closing
  const handleClose = useCallback(() => {
    if (pushedHistoryRef.current && !isClosingViaBackRef.current) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = true;
      try {
        window.history.back();
      } catch (e) {
        unregisterModalHistoryKey('srmart_lightbox');
      }
    }
    if (typeof onCloseRef.current === 'function') {
      onCloseRef.current();
    }
  }, []);

  // Push history state on open so pressing Phone Back / iOS edge-swipe closes lightbox instead of jumping to browse
  useEffect(() => {
    if (!isOpen) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = false;
      return;
    }

    try {
      const currentState = window.history.state || {};
      if (!currentState.srmart_lightbox || window.location.hash !== '#photo') {
        const nextUrl = new URL(window.location.href);
        nextUrl.hash = 'photo';
        window.history.pushState(
          { ...currentState, srmart_lightbox: true },
          '',
          nextUrl.toString()
        );
        pushedHistoryRef.current = true;
        registerModalHistoryKey('srmart_lightbox');
      }
    } catch (e) { }

    const handleBackClose = () => {
      if (window.location.hash !== '#photo') {
        pushedHistoryRef.current = false;
        isClosingViaBackRef.current = true;
        if (typeof onCloseRef.current === 'function') {
          onCloseRef.current();
        }
      }
    };

    window.addEventListener('popstate', handleBackClose);
    window.addEventListener('hashchange', handleBackClose);
    return () => {
      window.removeEventListener('popstate', handleBackClose);
      window.removeEventListener('hashchange', handleBackClose);
      if (pushedHistoryRef.current && !isClosingViaBackRef.current) {
        pushedHistoryRef.current = false;
        try {
          if (window.location.hash === '#photo' && window.history.state?.srmart_lightbox) {
            window.history.back();
          } else {
            unregisterModalHistoryKey('srmart_lightbox');
          }
        } catch (e) {
          unregisterModalHistoryKey('srmart_lightbox');
        }
      }
    };
  }, [isOpen]);

  // Synchronize index only when transitioning open/closed
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setCurrentIndex(initialIndex);
      setScale(1);
      setPosition({ x: 0, y: 0 });
      setShowThumbnails(false);
    } else if (!isOpen && wasOpenRef.current) {
      setShowThumbnails(false);
    }
    wasOpenRef.current = isOpen;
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
    if (images.length <= 1 || currentIndex <= 0) return;
    handleIndexChange(currentIndex - 1);
  }, [currentIndex, images.length]);

  const handleNext = useCallback((e) => {
    if (e) e.stopPropagation();
    if (images.length <= 1 || currentIndex >= images.length - 1) return;
    handleIndexChange(currentIndex + 1);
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
      if (next === 1) {
        setPosition({ x: 0, y: 0 });
      } else {
        setPosition((pos) => clampPan(pos.x, pos.y, next));
      }
      return next;
    });
  };

  const resetZoom = (e) => {
    if (e) e.stopPropagation();
    setScale(1);
    setPosition({ x: 0, y: 0 });
  };

  const clampPan = useCallback((x, y, targetScale) => {
    const cw = stageRef.current?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 400);
    const ch = stageRef.current?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 800);
    const iw = imgElRef.current?.offsetWidth || cw;
    const ih = imgElRef.current?.offsetHeight || ch;
    const maxPanX = Math.max(0, (iw * targetScale - cw) / 2);
    const maxPanY = Math.max(0, (ih * targetScale - ch) / 2);
    return {
      x: Math.max(-maxPanX, Math.min(maxPanX, x)),
      y: Math.max(-maxPanY, Math.min(maxPanY, y)),
    };
  }, []);

  // Double Click / Double Tap toggle zoom centered on the tap point
  const toggleZoomAtPoint = useCallback((clientX, clientY) => {
    const currentScale = scaleRef.current;
    if (currentScale > 1.05) {
      setScale(1);
      setPosition({ x: 0, y: 0 });
      return;
    }

    const targetScale = 2.5;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 400;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const tapX = typeof clientX === 'number' ? clientX : vw / 2;
    const tapY = typeof clientY === 'number' ? clientY : vh / 2;

    const offsetX = (vw / 2 - tapX) * (targetScale - 1);
    const offsetY = (vh / 2 - tapY) * (targetScale - 1);

    setScale(targetScale);
    setPosition(clampPan(offsetX, offsetY, targetScale));
  }, [clampPan]);

  // Capture and restore trigger focus across open/close transitions + lock body scroll safely
  useEffect(() => {
    if (!isOpen) {
      releaseBodyScrollLock('image-lightbox-modal');
      return;
    }
    acquireBodyScrollLock('image-lightbox-modal');
    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    return () => {
      releaseBodyScrollLock('image-lightbox-modal');
      const preferredTarget = returnFocusTo?.current;
      const returnTarget = (preferredTarget && preferredTarget.isConnected) ? preferredTarget : lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (returnFocusTo && returnFocusTo.current === preferredTarget) {
        returnFocusTo.current = null;
      }
      if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === 'function') {
        setTimeout(() => {
          try {
            returnTarget.focus();
          } catch (e) { }
        }, 0);
      }
    };
  }, [isOpen, returnFocusTo]);

  // Keyboard controls + focus trap
  useEffect(() => {
    if (!isOpen) return;

    const focusTimer = setTimeout(() => {
      closeBtnRef.current?.focus?.();
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')
        ).filter((el) => {
          if (el.getClientRects().length === 0) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        });
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !dialogRef.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (showThumbnails) {
          setShowThumbnails(false);
        } else {
          handleClose();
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

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, handleNext, handlePrev, handleClose, showThumbnails]);

  // Desktop Mouse Wheel Zoom
  const handleWheel = (e) => {
    if (e && e.cancelable) e.preventDefault();
    const delta = e.deltaY < 0 ? 0.25 : -0.25;
    setScale((prev) => {
      const next = Math.min(Math.max(prev + delta, 1), 4);
      if (next === 1) {
        setPosition({ x: 0, y: 0 });
      } else if (next < prev) {
        setPosition((pos) => clampPan(pos.x, pos.y, next));
      }
      return next;
    });
  };

  // Mouse drag handlers
  const handleMouseDown = (e) => {
    if (scale <= 1) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - position.x, y: e.clientY - position.y });
  };

  const handleMouseMove = (e) => {
    if (!isDragging || scale <= 1) return;
    setPosition(clampPan(e.clientX - dragStart.x, e.clientY - dragStart.y, scale));
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  useEffect(() => {
    if (!isDragging) return;
    const onWindowMouseUp = () => setIsDragging(false);
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [isDragging]);

  // Touch handlers (Mobile pinch & drag & swipe & double-tap)
  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      // Pinch gesture start
      swipeStartRef.current = null;
      justDoubleTappedRef.current = false;
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      touchStartDistRef.current = dist;
      initialPinchScaleRef.current = scaleRef.current;
    } else if (e.touches.length === 1) {
      const touch = e.touches[0];
      const now = Date.now();
      const last = lastTapRef.current;
      const timeDiff = now - last.time;
      const dist = Math.hypot(touch.clientX - last.x, touch.clientY - last.y);

      // Reliable mobile double-tap detection (40ms - 350ms, within 44px radius)
      if (timeDiff > 40 && timeDiff < 350 && dist < 44) {
        lastTapRef.current = { time: 0, x: 0, y: 0 };
        lastTouchDoubleTapRef.current = now;
        justDoubleTappedRef.current = true;
        swipeStartRef.current = null;
        setIsDragging(false);
        toggleZoomAtPoint(touch.clientX, touch.clientY);
        return;
      }

      justDoubleTappedRef.current = false;
      lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY };
      touchStartPosRef.current = { x: touch.clientX - position.x, y: touch.clientY - position.y };
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
      if (scaleRef.current > 1) {
        setIsDragging(true);
      }
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2 && touchStartDistRef.current) {
      // Pinching
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.hypot(touch1.clientX - touch2.clientX, touch1.clientY - touch2.clientY);
      const ratio = dist / touchStartDistRef.current;
      const nextScale = Math.min(Math.max(initialPinchScaleRef.current * ratio, 1), 4);
      setScale(nextScale);
      if (nextScale <= 1.02) {
        setPosition({ x: 0, y: 0 });
      } else {
        setPosition((prev) => clampPan(prev.x, prev.y, nextScale));
      }
    } else if (e.touches.length === 1 && scaleRef.current > 1 && !justDoubleTappedRef.current) {
      // Panning when zoomed in
      const touch = e.touches[0];
      setPosition(clampPan(
        touch.clientX - touchStartPosRef.current.x,
        touch.clientY - touchStartPosRef.current.y,
        scaleRef.current
      ));
    }
  };

  const handleTouchEnd = (e) => {
    setIsDragging(false);
    if (e.touches.length < 2) {
      touchStartDistRef.current = null;
    }
    if (justDoubleTappedRef.current) {
      justDoubleTappedRef.current = false;
      return;
    }
    // If scale is 1 and user performed a horizontal swipe, change image
    if (scaleRef.current <= 1.05 && e.changedTouches && e.changedTouches.length === 1 && swipeStartRef.current) {
      const touch = e.changedTouches[0];
      const diffX = touch.clientX - swipeStartRef.current.x;
      const diffY = touch.clientY - swipeStartRef.current.y;
      swipeStartRef.current = null;
      if (Math.abs(diffX) > 45 && Math.abs(diffY) < 70) {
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

  const modalContent = (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Image Preview Zoom"
      className="fixed inset-0 z-[9999] bg-black/95 select-none flex flex-col overflow-hidden"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      {/* TOP CONTROL BAR - In-flow flex header so it NEVER gets pushed off-screen or overlapped on iOS */}
      <header
        className="shrink-0 w-full z-20 flex items-center justify-between gap-2 select-none"
        style={{
          paddingTop: 'max(14px, env(safe-area-inset-top, 14px))',
          paddingLeft: 'max(14px, env(safe-area-inset-left, 14px))',
          paddingRight: 'max(14px, env(safe-area-inset-right, 14px))',
          paddingBottom: '10px',
        }}
      >
        {/* Left: Counter, Title & Optional Thumbnails Toggle */}
        <div className="min-w-0 flex-1 flex items-center gap-2 sm:gap-2.5">
          {hasMultiple && (
            <span className="shrink-0 px-3 py-1.5 rounded-full bg-[#171914] border border-white/25 text-white/95 text-xs font-mono font-medium shadow-xl">
              {currentIndex + 1} / {images.length}
            </span>
          )}

          {hasMultiple && (
            <button
              type="button"
              onClick={() => setShowThumbnails((prev) => !prev)}
              className={`hidden md:flex shrink-0 px-3 py-1.5 rounded-full border text-xs font-mono items-center gap-1.5 transition-all shadow-xl cursor-pointer ${showThumbnails
                ? 'bg-[#70D100]/20 border-[#70D100] text-[#70D100]'
                : 'bg-[#171914] hover:bg-[#20241b] border-white/20 text-white/80 hover:text-white'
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
            <span className="text-white/70 text-xs sm:text-sm font-medium truncate max-w-[130px] sm:max-w-xs md:max-w-md hidden sm:inline bg-[#171914]/90 px-3 py-1 rounded-full border border-white/10 shadow-lg">
              {title}
            </span>
          )}
        </div>

        {/* Right: Zoom Controls & Apple HIG 44px Close Button */}
        <div className="shrink-0 flex items-center gap-2 sm:gap-3">
          {/* Zoom Controls Pill */}
          <div className="flex items-center gap-1 sm:gap-1.5 bg-[#171914] border border-white/25 px-2 py-1 rounded-full shadow-xl">
            <button
              type="button"
              onClick={zoomOut}
              disabled={scale <= 1}
              className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed touch-manipulation"
              title="Zoom Out (-)"
              aria-label="Zoom Out"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            <button
              type="button"
              onClick={resetZoom}
              className="px-1.5 sm:px-2 py-0.5 text-xs font-mono font-semibold text-[#70D100] hover:text-white transition-colors cursor-pointer touch-manipulation"
              title="Click to Reset Zoom (100%)"
            >
              {Math.round(scale * 100)}%
            </button>

            <button
              type="button"
              onClick={zoomIn}
              disabled={scale >= 4}
              className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent transition-all cursor-pointer disabled:cursor-not-allowed touch-manipulation"
              title="Zoom In (+)"
              aria-label="Zoom In"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            {scale > 1 && (
              <button
                type="button"
                onClick={resetZoom}
                className="hidden sm:inline-flex ml-0.5 px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-white/90 hover:text-white text-[10px] font-mono transition-all cursor-pointer touch-manipulation"
                title="Reset Zoom to 100%"
                aria-label="Reset Zoom"
              >
                Reset
              </button>
            )}
          </div>

          {/* Prominent Apple HIG 44px Close Button (Always visible, isolated, high contrast) */}
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-[#22261c] hover:bg-[#2f3626] active:bg-[#3a422f] text-white border border-white/35 transition-all cursor-pointer shadow-2xl flex items-center justify-center active:scale-90 hover:scale-105 touch-manipulation shrink-0"
            title="Close (Esc)"
            aria-label="Close Fullscreen View"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      {/* MAIN VIEWPORT CANVAS - Flex-1 automatically fits between top header and bottom thumbnails */}
      <div
        ref={stageRef}
        className="flex-1 min-h-0 w-full box-border relative overflow-hidden flex items-center justify-center select-none px-3 py-2 sm:px-6 sm:py-3"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{
          paddingBottom: !hasMultiple ? 'max(16px, env(safe-area-inset-bottom, 16px))' : undefined,
          paddingLeft: 'max(12px, env(safe-area-inset-left, 12px))',
          paddingRight: 'max(12px, env(safe-area-inset-right, 12px))',
          touchAction: 'none',
          cursor: scale > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default',
        }}
      >
        {/* The Scalable/Pannable Image Container */}
        <div
          className="w-full h-full relative flex items-center justify-center select-none"
          style={{
            transform: `translate3d(${position.x}px, ${position.y}px, 0px) scale(${scale})`,
            transformOrigin: 'center center',
            willChange: 'transform',
            transition: isDragging ? 'none' : 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1)',
            touchAction: 'none',
          }}
          onDoubleClick={(e) => {
            if (Date.now() - lastTouchDoubleTapRef.current < 600) return;
            toggleZoomAtPoint(e.clientX, e.clientY);
          }}
        >
          <img
            ref={imgElRef}
            src={getOptimizedImageUrl(currentImage)}
            alt={title || 'Product Photo'}
            onError={(e) => {
              e.target.onerror = null;
              e.target.src = '/images/placeholder.svg';
            }}
            className="max-w-full max-h-full w-auto h-auto object-contain rounded-lg sm:rounded-xl shadow-2xl pointer-events-none select-none"
            style={{
              WebkitTouchCallout: 'none',
              WebkitUserSelect: 'none',
              userSelect: 'none',
            }}
            draggable={false}
          />
        </div>

        {/* Previous Image Navigation Arrow (Hidden on mobile web app, visible on desktop website) */}
        {hasMultiple && currentIndex > 0 && (
          <button
            type="button"
            onClick={handlePrev}
            className="hidden md:flex absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3.5 rounded-full bg-[#171914]/90 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 items-center justify-center"
            title="Previous (Left Arrow)"
            aria-label="Previous Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
        )}

        {/* Next Image Navigation Arrow (Hidden on mobile web app, visible on desktop website) */}
        {hasMultiple && currentIndex < images.length - 1 && (
          <button
            type="button"
            onClick={handleNext}
            className="hidden md:flex absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-20 p-2.5 sm:p-3.5 rounded-full bg-[#171914]/90 hover:bg-[#171914] text-white/90 hover:text-white border border-white/20 backdrop-blur-xl transition-all cursor-pointer shadow-2xl hover:scale-110 active:scale-95 items-center justify-center"
            title="Next (Right Arrow)"
            aria-label="Next Image"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        )}
      </div>

      {/* ALWAYS-VISIBLE BOTTOM THUMBNAIL STRIP - In-flow flex footer on mobile above Home Indicator */}
      {hasMultiple && (
        <div
          className="shrink-0 w-full z-20 flex md:hidden justify-center px-3 pt-2"
          style={{
            paddingBottom: 'max(14px, env(safe-area-inset-bottom, 14px))',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="max-w-full px-3 py-3 bg-[#171914] border border-white/20 rounded-2xl shadow-2xl flex items-center gap-2 overflow-x-auto scrollbar-none">
            {images.map((img, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => handleIndexChange(idx)}
                className={`relative w-12 h-12 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer touch-manipulation ${currentIndex === idx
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
            <div className="flex items-center gap-2.5 overflow-x-auto py-3 px-2 scrollbar-none justify-start sm:justify-center">
              {images.map((img, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    handleIndexChange(idx);
                    setShowThumbnails(false);
                  }}
                  className={`relative w-14 h-14 sm:w-16 sm:h-16 rounded-xl overflow-hidden border-2 transition-all flex-shrink-0 cursor-pointer ${currentIndex === idx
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

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}

