import React, { useState, useRef, useEffect, useCallback } from 'react';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import {
  acquireBodyScrollLock,
  releaseBodyScrollLock,
  registerModalHistoryKey,
  unregisterModalHistoryKey,
} from '../hooks/useModalFocusTrap';

/**
 * CoverViewModal
 * Strictly locked 1:1 square crop on the full image:
 * - Full unclipped image is displayed with a dimmed outer overlay.
 * - By default: Centered 1:1 square crop window showing card occupancy.
 * - Drag inside the square window to move it around anywhere on the photo.
 * - Drag any of the 4 corner handles (NW, NE, SE, SW) to resize/minimize the square.
 * - Strict restrictions:
 *   - Strictly locked to 1:1 square aspect ratio.
 *   - Cannot exceed maximum card size (Math.min(nw, nh)) to maintain marketplace consistency.
 *   - Can be minimized down to a clean lower limit.
 * - Solid 4-quadrant overlay eliminates subpixel bottom leaks / glitches.
 * - Crisp, distortion-free output export for marketplace square cards.
 */
export default function CoverViewModal({
  isOpen,
  imageUrl,
  initialConfig = null,
  onClose,
  onSave,
}) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });

  // Normalized crop { x, y, width, height }
  const [crop, setCrop] = useState(null);

  const imgRef = useRef(null);
  const viewportRef = useRef(null);
  const dragStateRef = useRef(null);
  const handlePointerMoveRef = useRef(null);
  const handleWheelRef = useRef(null);
  const prevIsOpenRef = useRef(false);
  const prevImageUrlRef = useRef(null);
  const modalContainerRef = useRef(null);
  const lastFocusedRef = useRef(null);

  // History tracking for hardware / browser Back button & iOS swipe-back gesture
  const pushedHistoryRef = useRef(false);
  const isClosingViaBackRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Safe close handler coordinating history pop and callback
  const handleClose = useCallback(() => {
    if (pushedHistoryRef.current && !isClosingViaBackRef.current) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = true;
      try {
        if (window.location.hash === '#cover-frame' && window.history.state?.srmart_cover_view) {
          window.history.back();
        } else {
          unregisterModalHistoryKey('srmart_cover_view');
        }
      } catch (e) {
        unregisterModalHistoryKey('srmart_cover_view');
      }
    }
    if (typeof onCloseRef.current === 'function') {
      onCloseRef.current();
    }
  }, []);

  // Compute default centered 1:1 square crop (cannot exceed photo's min dimension)
  const getDefaultCrop = useCallback((nw, nh) => {
    if (!nw || !nh) return { x: 0, y: 0, width: 1, height: 1 };
    const maxSquarePx = Math.min(nw, nh);

    const normW = maxSquarePx / nw;
    const normH = maxSquarePx / nh;

    const normX = (1 - normW) / 2;
    const normY = (1 - normH) / 2;

    return { x: normX, y: normY, width: normW, height: normH };
  }, []);

  // Initialize ONLY on opening or when imageUrl changes.
  // CRITICAL: Must NEVER re-run while modal is actively open, preventing crop from dragging/resetting back to default!
  useEffect(() => {
    if (!isOpen || !imageUrl) {
      setCrop(null);
      setImageLoaded(false);
      prevIsOpenRef.current = false;
      prevImageUrlRef.current = null;
      return;
    }

    const isNewlyOpened = !prevIsOpenRef.current;
    const isUrlChanged = imageUrl !== prevImageUrlRef.current;
    prevIsOpenRef.current = true;
    prevImageUrlRef.current = imageUrl;

    // If modal is already open and displaying the same image, keep user's active crop locked!
    if (!isNewlyOpened && !isUrlChanged) {
      return;
    }

    setImageLoaded(false);
    const optimizedUrl = getOptimizedImageUrl(imageUrl);
    const img = new Image();
    if (typeof optimizedUrl === 'string' && !optimizedUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      setNaturalSize({ width: nw, height: nh });

      const savedCrop = initialConfig?.crop || initialConfig;
      if (
        savedCrop &&
        typeof savedCrop.x === 'number' &&
        typeof savedCrop.y === 'number' &&
        typeof savedCrop.width === 'number' &&
        typeof savedCrop.height === 'number' &&
        savedCrop.width > 0 &&
        savedCrop.height > 0
      ) {
        const maxSquarePx = Math.min(nw, nh);
        const minSquarePx = Math.max(60, Math.round(maxSquarePx * 0.2));
        const currentSizePx = Math.max(minSquarePx, Math.min(maxSquarePx, Math.round(savedCrop.width * nw)));
        const safeW = currentSizePx / nw;
        const safeH = currentSizePx / nh;
        const safeX = Math.max(0, Math.min(1 - safeW, savedCrop.x));
        const safeY = Math.max(0, Math.min(1 - safeH, savedCrop.y));
        setCrop({
          x: safeX,
          y: safeY,
          width: safeW,
          height: safeH,
        });
      } else {
        setCrop(getDefaultCrop(nw, nh));
      }

      setImageLoaded(true);
    };
    img.onerror = () => {
      setCrop(null);
      setImageLoaded(true);
    };
    img.src = optimizedUrl;
  }, [isOpen, imageUrl, initialConfig, getDefaultCrop]);

  // Push hash history state on open so Browser Back / iOS edge-swipe closes modal without leaving form or timing out
  useEffect(() => {
    if (!isOpen || !imageUrl) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = false;
      return;
    }

    try {
      const currentState = window.history.state || {};
      if (!currentState.srmart_cover_view || window.location.hash !== '#cover-frame') {
        const nextUrl = new URL(window.location.href);
        nextUrl.hash = 'cover-frame';
        window.history.pushState(
          { ...currentState, srmart_cover_view: true },
          '',
          nextUrl.toString()
        );
        pushedHistoryRef.current = true;
        registerModalHistoryKey('srmart_cover_view');
      }
    } catch (e) {}

    const handleBackClose = () => {
      if (pushedHistoryRef.current && window.location.hash !== '#cover-frame') {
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
          if (window.location.hash === '#cover-frame' && window.history.state?.srmart_cover_view) {
            window.history.back();
          } else {
            unregisterModalHistoryKey('srmart_cover_view');
          }
        } catch (e) {
          unregisterModalHistoryKey('srmart_cover_view');
        }
      }
    };
  }, [isOpen, imageUrl]);

  // Lock body scroll, trap Tab focus, and restore trigger focus on close
  useEffect(() => {
    if (!isOpen || !imageUrl) {
      releaseBodyScrollLock('cover-view-modal');
      return;
    }

    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    acquireBodyScrollLock('cover-view-modal');

    const getFocusables = () => {
      if (!modalContainerRef.current) return [];
      return Array.from(
        modalContainerRef.current.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => {
        if (el.getClientRects().length === 0) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });
    };

    const focusTimer = setTimeout(() => {
      const focusables = getFocusables();
      if (focusables.length > 0 && !modalContainerRef.current?.contains(document.activeElement)) {
        focusables[0].focus();
      }
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = getFocusables();
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first || !modalContainerRef.current?.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !modalContainerRef.current?.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      releaseBodyScrollLock('cover-view-modal');
      window.removeEventListener('keydown', handleKeyDown);
      const returnTarget = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (returnTarget && returnTarget.isConnected && typeof returnTarget.focus === 'function') {
        setTimeout(() => {
          try {
            returnTarget.focus();
          } catch (e) {}
        }, 0);
      }
    };
  }, [isOpen, imageUrl, handleClose]);

  // Pointer drag initiation: supports moving AND 4 corner handles
  const startDrag = (handleType, clientX, clientY) => {
    if (!crop || !imgRef.current || !naturalSize.width || !naturalSize.height) return;
    dragStateRef.current = {
      type: handleType, // 'move' | 'nw' | 'ne' | 'se' | 'sw'
      startX: clientX,
      startY: clientY,
      initCrop: { ...crop },
    };
  };

  const handlePointerDown = (handleType, e) => {
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    e.stopPropagation();
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;
    startDrag(handleType, clientX, clientY);
  };

  // Drag & Corner Resize logic with strict 1:1 aspect ratio and maximum card size constraint
  const handlePointerMove = useCallback((e) => {
    if (!dragStateRef.current || !imgRef.current) return;
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nw = naturalSize.width;
    const nh = naturalSize.height;
    if (!nw || !nh) return;

    const { type, startX, startY, initCrop } = dragStateRef.current;

    // Strict maximum restriction: Cannot exceed full photo square dimension to maintain consistency
    const maxSquarePx = Math.min(nw, nh);
    // Lower limit: user can minimize down to 20% (minimum 60px)
    const minSquarePx = Math.max(60, Math.round(maxSquarePx * 0.2));

    // 1. FREE MOVE
    if (type === 'move') {
      const deltaX = (clientX - startX) / rect.width;
      const deltaY = (clientY - startY) / rect.height;

      const maxX = Math.max(0, 1 - initCrop.width);
      const maxY = Math.max(0, 1 - initCrop.height);

      const newX = Math.max(0, Math.min(maxX, initCrop.x + deltaX));
      const newY = Math.max(0, Math.min(maxY, initCrop.y + deltaY));

      setCrop({
        ...initCrop,
        x: newX,
        y: newY,
      });
      return;
    }

    // Pointer position in natural image pixels
    const pointerImgX = ((clientX - rect.left) / rect.width) * nw;
    const pointerImgY = ((clientY - rect.top) / rect.height) * nh;

    // 2. BOTTOM-RIGHT CORNER (SE)
    if (type === 'se') {
      const anchorX = initCrop.x;
      const anchorY = initCrop.y;
      const candW = pointerImgX - anchorX * nw;
      const candH = pointerImgY - anchorY * nh;

      let newSizePx = (candW + candH) / 2;
      const maxAllowed = Math.min(nw - anchorX * nw, nh - anchorY * nh, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      setCrop({
        x: anchorX,
        y: anchorY,
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
      return;
    }

    // 3. TOP-LEFT CORNER (NW)
    if (type === 'nw') {
      const anchorRightPx = (initCrop.x + initCrop.width) * nw;
      const anchorBottomPx = (initCrop.y + initCrop.height) * nh;
      const candW = anchorRightPx - pointerImgX;
      const candH = anchorBottomPx - pointerImgY;

      let newSizePx = (candW + candH) / 2;
      const maxAllowed = Math.min(anchorRightPx, anchorBottomPx, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newX = (anchorRightPx - newSizePx) / nw;
      const newY = (anchorBottomPx - newSizePx) / nh;
      setCrop({
        x: Math.max(0, newX),
        y: Math.max(0, newY),
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
      return;
    }

    // 4. TOP-RIGHT CORNER (NE)
    if (type === 'ne') {
      const anchorLeftPx = initCrop.x * nw;
      const anchorBottomPx = (initCrop.y + initCrop.height) * nh;
      const candW = pointerImgX - anchorLeftPx;
      const candH = anchorBottomPx - pointerImgY;

      let newSizePx = (candW + candH) / 2;
      const maxAllowed = Math.min(nw - anchorLeftPx, anchorBottomPx, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newY = (anchorBottomPx - newSizePx) / nh;
      setCrop({
        x: anchorLeftPx / nw,
        y: Math.max(0, newY),
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
      return;
    }

    // 5. BOTTOM-LEFT CORNER (SW)
    if (type === 'sw') {
      const anchorRightPx = (initCrop.x + initCrop.width) * nw;
      const anchorTopPx = initCrop.y * nh;
      const candW = anchorRightPx - pointerImgX;
      const candH = pointerImgY - anchorTopPx;

      let newSizePx = (candW + candH) / 2;
      const maxAllowed = Math.min(anchorRightPx, nh - anchorTopPx, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newX = (anchorRightPx - newSizePx) / nw;
      setCrop({
        x: Math.max(0, newX),
        y: anchorTopPx / nh,
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
      return;
    }
  }, [naturalSize]);

  // Keep latest reference for global listeners
  handlePointerMoveRef.current = handlePointerMove;

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  // Mouse wheel zooming (strictly locked 1:1 square, capped at maxSquarePx)
  const handleWheel = (e) => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    const nw = naturalSize.width;
    const nh = naturalSize.height;

    const maxSquarePx = Math.min(nw, nh);
    const minSquarePx = Math.max(60, Math.round(maxSquarePx * 0.2));

    const currentSizePx = crop.width * nw;
    // Scroll up (deltaY < 0) shrinks the crop box to zoom in; scroll down expands up to maxSquarePx
    const zoomFactor = Math.sign(e.deltaY) * 0.08;
    const newSizePx = Math.max(minSquarePx, Math.min(maxSquarePx, currentSizePx + currentSizePx * zoomFactor));

    const centerX = (crop.x + crop.width / 2) * nw;
    const centerY = (crop.y + crop.height / 2) * nh;

    const newPosX = Math.max(0, Math.min(nw - newSizePx, centerX - newSizePx / 2));
    const newPosY = Math.max(0, Math.min(nh - newSizePx, centerY - newSizePx / 2));

    setCrop({
      x: newPosX / nw,
      y: newPosY / nh,
      width: newSizePx / nw,
      height: newSizePx / nh,
    });
  };
  handleWheelRef.current = handleWheel;

  useEffect(() => {
    const el = viewportRef.current;
    if (!isOpen || !el) return;
    const onWheel = (e) => handleWheelRef.current?.(e);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isOpen, imageLoaded]);

  // Global window listeners
  useEffect(() => {
    const onWindowMove = (e) => {
      if (!dragStateRef.current) return;
      if (e.cancelable) {
        try {
          e.preventDefault();
        } catch (err) {}
      }
      handlePointerMoveRef.current?.(e);
    };

    const onWindowUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
      }
    };

    window.addEventListener('mousemove', onWindowMove);
    window.addEventListener('mouseup', onWindowUp);
    window.addEventListener('touchmove', onWindowMove, { passive: false });
    window.addEventListener('touchend', onWindowUp);
    window.addEventListener('touchcancel', onWindowUp);

    return () => {
      window.removeEventListener('mousemove', onWindowMove);
      window.removeEventListener('mouseup', onWindowUp);
      window.removeEventListener('touchmove', onWindowMove);
      window.removeEventListener('touchend', onWindowUp);
      window.removeEventListener('touchcancel', onWindowUp);
    };
  }, []);

  // Reset to default centered crop
  const handleReset = () => {
    if (naturalSize.width && naturalSize.height) {
      setCrop(getDefaultCrop(naturalSize.width, naturalSize.height));
    }
  };

  // Export cropped image with clean aspect ratio rendering for marketplace card
  const handleSave = () => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;

    const nw = naturalSize.width;
    const nh = naturalSize.height;

    const safeCropW = Math.min(1, Math.max(0.01, crop.width));
    const safeCropH = Math.min(1, Math.max(0.01, crop.height));
    const safeCropX = Math.min(1 - safeCropW, Math.max(0, crop.x));
    const safeCropY = Math.min(1 - safeCropH, Math.max(0, crop.y));

    // Force strict square pixel dimensions matching the exact cropped region
    const rawCropPx = Math.round(Math.min(safeCropW * nw, safeCropH * nh));
    const cropPx = Math.max(10, Math.min(Math.min(nw, nh), rawCropPx));

    const sx = Math.max(0, Math.min(nw - cropPx, Math.round(safeCropX * nw)));
    const sy = Math.max(0, Math.min(nh - cropPx, Math.round(safeCropY * nh)));

    // Maintain pristine native resolution up to 1440px (retina-ready, crisp across all screens)
    const outSize = Math.min(1440, Math.max(800, cropPx));
    const canvas = document.createElement('canvas');
    canvas.width = outSize;
    canvas.height = outSize;
    const ctx = canvas.getContext('2d');

    const finishExport = (imgSource) => {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // Pure edge-to-edge square crop: zero borders, zero letterboxing, zero distortion
      ctx.drawImage(imgSource, sx, sy, cropPx, cropPx, 0, 0, outSize, outSize);

      let dataUrl = canvas.toDataURL('image/webp', 0.86);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.86);
      }

      if (typeof onSave === 'function') onSave(dataUrl, { crop });
      handleClose();
    };

    // First try synchronous export using the already rendered imgRef.current
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      try {
        finishExport(imgRef.current);
        return;
      } catch (err) {
        console.warn('Sync export failed, falling back to offscreen Image:', err);
      }
    }

    // Fallback: asynchronous offscreen Image with explicit crossOrigin
    const optimizedExportUrl = getOptimizedImageUrl(imageUrl);
    const img = new Image();
    if (typeof optimizedExportUrl === 'string' && !optimizedExportUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      try {
        finishExport(img);
      } catch (exportErr) {
        console.warn('Offscreen export failed, falling back to full image:', exportErr);
        if (typeof onSave === 'function') onSave(imageUrl, { crop });
        handleClose();
      }
    };
    img.onerror = () => {
      if (typeof onSave === 'function') onSave(imageUrl, { crop });
      handleClose();
    };
    img.src = optimizedExportUrl;
  };

  if (!isOpen || !imageUrl) return null;

  return (
    <div
      ref={modalContainerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Adjust cover framing"
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md select-none animate-fadeIn"
      style={{
        paddingTop: 'max(12px, env(safe-area-inset-top, 12px))',
        paddingBottom: 'max(12px, env(safe-area-inset-bottom, 12px))',
        paddingLeft: 'max(12px, env(safe-area-inset-left, 12px))',
        paddingRight: 'max(12px, env(safe-area-inset-right, 12px))',
      }}
      onMouseUp={handlePointerUp}
      onTouchEnd={handlePointerUp}
    >
      <div
        className="w-full max-w-xl max-h-[92dvh] bg-[#0c0e09] border border-white/15 rounded-[22px] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: Clean, simple & direct */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-white/10 bg-[#0e100a]">
          <div>
            <h3 className="text-sm font-semibold text-white tracking-wide">
              Feed Thumbnail
            </h3>
            <p className="text-xs text-white/50 mt-0.5">
              This square is how your item will appear in the feed
            </p>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center rounded-xl text-white/70 hover:text-white bg-white/5 hover:bg-white/15 border border-white/10 transition-colors cursor-pointer text-base font-bold shrink-0 ml-3 touch-manipulation active:scale-95"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Viewport: Full unclipped image with ample breathing room */}
        <div
          ref={viewportRef}
          className="relative w-full flex-1 min-h-0 h-[55dvh] sm:h-[64dvh] bg-black/95 flex items-center justify-center p-4 sm:p-6 select-none overflow-hidden"
        >
          {imageLoaded && crop ? (
            <div className="relative inline-block leading-none select-none rounded-[2px]">
              {/* Full Image Displayed Unclipped with ample padding */}
              <img
                ref={imgRef}
                src={getOptimizedImageUrl(imageUrl)}
                alt="Full Cover View"
                crossOrigin={typeof imageUrl === 'string' && !imageUrl.startsWith('data:') ? 'anonymous' : undefined}
                draggable={false}
                className="max-w-full max-h-[52vh] sm:max-h-[58vh] w-auto h-auto object-contain block pointer-events-none select-none"
              />

              {/* 4-Quadrant Solid Darkened Overlay (100% leak-proof, eliminates subpixel bottom glitch) */}
              {/* Top area */}
              <div
                className="absolute top-0 left-0 right-0 pointer-events-none bg-black/65"
                style={{ height: `${crop.y * 100}%` }}
              />
              {/* Bottom area */}
              <div
                className="absolute left-0 right-0 bottom-0 pointer-events-none bg-black/65"
                style={{ top: `${(crop.y + crop.height) * 100}%` }}
              />
              {/* Left area */}
              <div
                className="absolute left-0 pointer-events-none bg-black/65"
                style={{
                  top: `${crop.y * 100}%`,
                  height: `${crop.height * 100}%`,
                  width: `${crop.x * 100}%`,
                }}
              />
              {/* Right area */}
              <div
                className="absolute right-0 pointer-events-none bg-black/65"
                style={{
                  top: `${crop.y * 100}%`,
                  height: `${crop.height * 100}%`,
                  left: `${(crop.x + crop.width) * 100}%`,
                }}
              />

              {/* Clean, Non-Flashy Crop Window */}
              <div
                onMouseDown={(e) => handlePointerDown('move', e)}
                onTouchStart={(e) => handlePointerDown('move', e)}
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                className="absolute border border-white/90 cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.65)] flex items-center justify-center group touch-none select-none"
              >
                {/* Subtle rule of thirds grid lines */}
                <div className="absolute inset-0 pointer-events-none opacity-25 grid grid-cols-3 grid-rows-3">
                  <div className="border-r border-b border-white" />
                  <div className="border-r border-b border-white" />
                  <div className="border-b border-white" />
                  <div className="border-r border-b border-white" />
                  <div className="border-r border-b border-white" />
                  <div className="border-b border-white" />
                  <div className="border-r border-b border-white" />
                  <div className="border-r border-b border-white" />
                  <div />
                </div>

                {/* 4 Clean Minimalist Corner Handles (strictly 1:1 square resize, cannot exceed max bounds) */}
                {/* Top-Left NW */}
                <div
                  onMouseDown={(e) => handlePointerDown('nw', e)}
                  onTouchStart={(e) => handlePointerDown('nw', e)}
                  className="absolute -top-[22px] -left-[22px] w-11 h-11 flex items-center justify-center cursor-nwse-resize z-30 touch-none select-none touch-manipulation"
                  title="Resize Square (Top-Left)"
                >
                  <div className="w-3.5 h-3.5 bg-white border border-black/70 rounded-[3px] shadow-md pointer-events-none" />
                </div>

                {/* Top-Right NE */}
                <div
                  onMouseDown={(e) => handlePointerDown('ne', e)}
                  onTouchStart={(e) => handlePointerDown('ne', e)}
                  className="absolute -top-[22px] -right-[22px] w-11 h-11 flex items-center justify-center cursor-nesw-resize z-30 touch-none select-none touch-manipulation"
                  title="Resize Square (Top-Right)"
                >
                  <div className="w-3.5 h-3.5 bg-white border border-black/70 rounded-[3px] shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Right SE */}
                <div
                  onMouseDown={(e) => handlePointerDown('se', e)}
                  onTouchStart={(e) => handlePointerDown('se', e)}
                  className="absolute -bottom-[22px] -right-[22px] w-11 h-11 flex items-center justify-center cursor-nwse-resize z-30 touch-none select-none touch-manipulation"
                  title="Resize Square (Bottom-Right)"
                >
                  <div className="w-3.5 h-3.5 bg-white border border-black/70 rounded-[3px] shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Left SW */}
                <div
                  onMouseDown={(e) => handlePointerDown('sw', e)}
                  onTouchStart={(e) => handlePointerDown('sw', e)}
                  className="absolute -bottom-[22px] -left-[22px] w-11 h-11 flex items-center justify-center cursor-nesw-resize z-30 touch-none select-none touch-manipulation"
                  title="Resize Square (Bottom-Left)"
                >
                  <div className="w-3.5 h-3.5 bg-white border border-black/70 rounded-[3px] shadow-md pointer-events-none" />
                </div>
              </div>
            </div>
          ) : (
            <div className="text-white/40 text-xs font-mono" role="status">{imageLoaded ? 'This photo could not be loaded. Close the editor and try the photo again.' : 'Loading image…'}</div>
          )}
        </div>

        {/* Footer: Reset, Cancel, Set Cover */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-white/10 bg-[#090b07]">
          <button
            type="button"
            onClick={handleReset}
            className="text-white/60 hover:text-white text-xs font-medium px-2 py-1 rounded hover:bg-white/10 transition-colors cursor-pointer touch-manipulation"
          >
            Reset
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="px-3.5 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer touch-manipulation min-h-[38px] flex items-center"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-5 py-1.5 bg-[#70D100] hover:bg-[#5eb000] text-black text-xs font-bold rounded-lg transition-all cursor-pointer shadow active:scale-95 flex items-center gap-1.5 touch-manipulation min-h-[38px]"
            >
              <span>Save</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
