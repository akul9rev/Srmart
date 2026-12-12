import React, { useState, useRef, useEffect, useCallback } from 'react';
import { getOptimizedImageUrl } from '../utils/cdnUtils';
import {
  acquireBodyScrollLock,
  releaseBodyScrollLock,
  registerModalHistoryKey,
  unregisterModalHistoryKey,
} from '../hooks/useModalFocusTrap';

/**
 * Pure helper: compute normalized crop rect for a given mode.
 * Lives OUTSIDE the component to avoid hook dependency cycles.
 */
function computeCropForMode(mode, img, currentNormCrop) {
  if (!img || !img.naturalWidth || !img.naturalHeight) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }

  if (mode === 'default') {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (nh > nw) {
      const ratio = nw / nh;
      return { x: 0, y: (1 - ratio) / 2, width: 1, height: ratio };
    } else if (nw > nh) {
      const ratio = nh / nw;
      return { x: (1 - ratio) / 2, y: 0, width: ratio, height: 1 };
    } else {
      return { x: 0, y: 0, width: 1, height: 1 };
    }
  }

  if (mode === 'full') {
    return { x: 0, y: 0, width: 1, height: 1 };
  }

  if (mode === 'custom') {
    return currentNormCrop || { x: 0, y: 0, width: 1, height: 1 };
  }

  return { x: 0, y: 0, width: 1, height: 1 };
}

/**
 * ImageCropModal
 * Zero-scroll, single-screen professional crop modal.
 * - Normalized coordinate system: Entire image is 100% visible, never cut in half or distorted.
 * - Defaults to 'Custom Sizing' selected on open.
 * - Order: Custom Sizing -> Default -> Fit to Full -> Reset.
 * - Accurate 1:1 Listing Preview in real-time (without any "1:1" badge).
 */
export default function ImageCropModal({
  isOpen,
  imageUrl,
  imageIndex = 0,
  savedCropConfig = null,
  onClose,
  onSaveCrop,
}) {
  // Modes: 'custom' (Custom Sizing - freeform resize) | 'default' (1:1 square) | 'full' (Fit to Full - entire image)
  const [cropMode, setCropMode] = useState('custom');
  // Normalized crop box: { x: 0..1, y: 0..1, width: 0..1, height: 0..1 } relative to natural image
  const [normCrop, setNormCrop] = useState({ x: 0, y: 0, width: 1, height: 1 });
  const [isProcessing, setIsProcessing] = useState(false);
  const [isImageReady, setIsImageReady] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const canvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const imgRef = useRef(null);
  const dragActionRef = useRef(null);
  const modalContainerRef = useRef(null);
  const lastFocusedRef = useRef(null);
  // Keep a ref for normCrop so event handlers always read the latest value
  const normCropRef = useRef(normCrop);
  normCropRef.current = normCrop;
  const lastCustomNormCropRef = useRef(null);

  // History tracking for hardware / browser Back button & iOS swipe-back gesture
  const pushedHistoryRef = useRef(false);
  const isClosingViaBackRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Safe close handler that coordinates history popping and modal closing
  const handleClose = useCallback(() => {
    if (pushedHistoryRef.current && !isClosingViaBackRef.current) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = true;
      try {
        if (window.location.hash === '#crop' && window.history.state?.srmart_crop_view) {
          window.history.back();
        } else {
          unregisterModalHistoryKey('srmart_crop_view');
        }
      } catch (e) {
        unregisterModalHistoryKey('srmart_crop_view');
      }
    }
    if (typeof onCloseRef.current === 'function') {
      onCloseRef.current();
    }
  }, []);

  // Push hash history state on open so Browser Back / iOS edge-swipe closes crop modal without leaving form or timing out
  useEffect(() => {
    if (!isOpen) {
      pushedHistoryRef.current = false;
      isClosingViaBackRef.current = false;
      return;
    }

    try {
      const currentState = window.history.state || {};
      if (!currentState.srmart_crop_view || window.location.hash !== '#crop') {
        const nextUrl = new URL(window.location.href);
        nextUrl.hash = 'crop';
        window.history.pushState(
          { ...currentState, srmart_crop_view: true },
          '',
          nextUrl.toString()
        );
        pushedHistoryRef.current = true;
        registerModalHistoryKey('srmart_crop_view');
      }
    } catch (e) {}

    const handleBackClose = () => {
      if (pushedHistoryRef.current && window.location.hash !== '#crop') {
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
          if (window.location.hash === '#crop' && window.history.state?.srmart_crop_view) {
            window.history.back();
          } else {
            unregisterModalHistoryKey('srmart_crop_view');
          }
        } catch (e) {
          unregisterModalHistoryKey('srmart_crop_view');
        }
      }
    };
  }, [isOpen]);

  // Lock body scroll, trap Tab focus, and restore trigger focus on close
  useEffect(() => {
    if (!isOpen) {
      releaseBodyScrollLock('image-crop-modal');
      return;
    }

    lastFocusedRef.current = typeof document !== 'undefined' ? document.activeElement : null;
    acquireBodyScrollLock('image-crop-modal');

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
      if (focusables.length > 0 && (!modalContainerRef.current?.contains(document.activeElement))) {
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
      releaseBodyScrollLock('image-crop-modal');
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
  }, [isOpen, handleClose]);

  // Compute image placement inside canvas (fully visible, centered with safe padding)
  const getImageDrawRect = useCallback((canvasW, canvasH) => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight) return null;

    // Responsive padding: 14px on mobile phones, 24px on desktop screens
    const pad = canvasW < 520 ? 14 : 24;
    const maxW = Math.max(10, canvasW - pad * 2);
    const maxH = Math.max(10, canvasH - pad * 2);

    const baseScale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
    const drawW = Math.round(img.naturalWidth * baseScale);
    const drawH = Math.round(img.naturalHeight * baseScale);

    const drawX = Math.round((canvasW - drawW) / 2);
    const drawY = Math.round((canvasH - drawH) / 2);

    return { x: drawX, y: drawY, width: drawW, height: drawH, baseScale };
  }, []);

  // Load image on open and restore saved preference (e.g. custom sizing) if available
  useEffect(() => {
    if (!isOpen || !imageUrl) {
      imgRef.current = null;
      setIsImageReady(false);
      return;
    }

    imgRef.current = null;
    setIsImageReady(false);

    const optimizedUrl = getOptimizedImageUrl(imageUrl);
    setIsImageReady(false);
    setLoadError(false);
    const img = new Image();
    if (typeof optimizedUrl === 'string' && !optimizedUrl.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      imgRef.current = img;
      const initialMode = savedCropConfig?.mode || 'custom';
      const existingCustom =
        savedCropConfig?.customNormCrop ||
        (savedCropConfig?.mode === 'custom' ? savedCropConfig.normCrop : null);
      lastCustomNormCropRef.current = existingCustom ? { ...existingCustom } : null;
      setCropMode(initialMode);
      if (savedCropConfig?.normCrop) {
        setNormCrop(savedCropConfig.normCrop);
      } else if (initialMode === 'full') {
        setNormCrop({ x: 0, y: 0, width: 1, height: 1 });
      } else {
        setNormCrop(computeCropForMode('default', img, null));
      }
      setIsImageReady(true);
    };
    img.onerror = () => {
      setIsProcessing(false);
      setIsImageReady(false);
      setLoadError(true);
    };
    img.src = optimizedUrl;
  }, [isOpen, imageUrl, savedCropConfig]);

  // Handle mode switches
  const handleModeChange = (mode) => {
    if (cropMode === 'custom' && normCropRef.current) {
      lastCustomNormCropRef.current = { ...normCropRef.current };
    }
    setCropMode(mode);
    if (mode === 'default') {
      // Pristine original default 1:1 centered crop
      setNormCrop(computeCropForMode('default', imgRef.current, null));
    } else if (mode === 'full') {
      // Fit to Full frame
      setNormCrop({ x: 0, y: 0, width: 1, height: 1 });
    } else if (mode === 'custom') {
      // Custom Sizing: restore saved custom crop if available, otherwise current/default
      const savedNorm =
        lastCustomNormCropRef.current ||
        savedCropConfig?.customNormCrop ||
        (savedCropConfig?.mode === 'custom' ? savedCropConfig.normCrop : null);
      setNormCrop(savedNorm ? { ...savedNorm } : computeCropForMode('default', imgRef.current, null));
    }
  };

  // Reset to default custom sizing view
  const handleReset = () => {
    lastCustomNormCropRef.current = null;
    setCropMode('custom');
    setNormCrop(computeCropForMode('default', imgRef.current, null));
  };

  // Get pixel coordinates of crop box on the canvas
  const getCanvasCropBox = (draw) => {
    if (!draw || !normCrop) return null;
    return {
      x: draw.x + normCrop.x * draw.width,
      y: draw.y + normCrop.y * draw.height,
      width: normCrop.width * draw.width,
      height: normCrop.height * draw.height,
    };
  };

  // Calculate 8 handle coordinates for custom mode
  const getHandleCoordinates = (box) => {
    if (!box) return {};
    const { x, y, width: w, height: h } = box;
    return {
      nw: { x, y },
      n:  { x: x + w / 2, y },
      ne: { x: x + w, y },
      e:  { x: x + w, y: y + h / 2 },
      se: { x: x + w, y: y + h },
      s:  { x: x + w / 2, y: y + h },
      sw: { x, y: y + h },
      w:  { x, y: y + h / 2 },
    };
  };

  // Draw the preview canvas and the live listing preview
  const drawPreview = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !img.naturalWidth) return;

    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w <= 0 || h <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    // Dark canvas background
    ctx.fillStyle = '#080906';
    ctx.fillRect(0, 0, w, h);

    const draw = getImageDrawRect(w, h);
    if (!draw) {
      ctx.restore();
      return;
    }

    // 1. Draw the ENTIRE full image clearly at 100% opacity
    ctx.drawImage(img, draw.x, draw.y, draw.width, draw.height);

    const box = getCanvasCropBox(draw);
    if (!box) {
      ctx.restore();
      return;
    }

    // 2. Draw subtle dark tint OUTSIDE the crop box so the whole image is visible while the crop area is clear
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    // Top
    if (box.y > draw.y) {
      ctx.fillRect(draw.x, draw.y, draw.width, box.y - draw.y);
    }
    // Bottom
    const boxBottom = box.y + box.height;
    const drawBottom = draw.y + draw.height;
    if (drawBottom > boxBottom) {
      ctx.fillRect(draw.x, boxBottom, draw.width, drawBottom - boxBottom);
    }
    // Left
    if (box.x > draw.x) {
      ctx.fillRect(draw.x, box.y, box.x - draw.x, box.height);
    }
    // Right
    const boxRight = box.x + box.width;
    const drawRight = draw.x + draw.width;
    if (drawRight > boxRight) {
      ctx.fillRect(boxRight, box.y, drawRight - boxRight, box.height);
    }

    // 3. Subtle 3x3 grid inside the crop window
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);

    for (let i = 1; i <= 2; i++) {
      const gx = box.x + (box.width / 3) * i;
      ctx.beginPath();
      ctx.moveTo(gx, box.y);
      ctx.lineTo(gx, box.y + box.height);
      ctx.stroke();

      const gy = box.y + (box.height / 3) * i;
      ctx.beginPath();
      ctx.moveTo(box.x, gy);
      ctx.lineTo(box.x + box.width, gy);
      ctx.stroke();
    }

    // 4. Vibrant green crop border
    ctx.setLineDash([]);
    ctx.strokeStyle = '#70D100';
    ctx.lineWidth = 2;
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    // 5. Handles in custom mode
    if (cropMode === 'custom') {
      const handles = getHandleCoordinates(box);
      Object.values(handles).forEach((pt) => {
        ctx.fillStyle = '#70D100';
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }

    ctx.restore();

    // 6. Update Live Listing Preview (Accurate square marketplace card view)
    const prevCanvas = previewCanvasRef.current;
    if (prevCanvas && img && img.naturalWidth) {
      const pCtx = prevCanvas.getContext('2d');
      const pw = prevCanvas.width;
      const ph = prevCanvas.height;
      pCtx.clearRect(0, 0, pw, ph);

      // Natural image slice based on normCrop
      const srcX = Math.round(normCrop.x * img.naturalWidth);
      const srcY = Math.round(normCrop.y * img.naturalHeight);
      const srcW = Math.max(1, Math.round(normCrop.width * img.naturalWidth));
      const srcH = Math.max(1, Math.round(normCrop.height * img.naturalHeight));

      pCtx.imageSmoothingEnabled = true;
      pCtx.imageSmoothingQuality = 'high';

      if (cropMode === 'default') {
        // Default 1:1 square crop: fills the square card 100% edge-to-edge
        pCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, pw, ph);
      } else {
        // Custom Sizing or Fit to Full:
        // Fits the complete cropped selection inside the square card with an ambient background
        const scale = Math.min(pw / srcW, ph / srcH);
        const dw = Math.round(srcW * scale);
        const dh = Math.round(srcH * scale);
        const dx = Math.round((pw - dw) / 2);
        const dy = Math.round((ph - dh) / 2);

        // 1. Soft ambient blurred backdrop that matches image colors (no harsh black gaps!)
        try {
          pCtx.save();
          pCtx.filter = 'blur(18px) brightness(0.55)';
          pCtx.drawImage(img, srcX, srcY, srcW, srcH, -20, -20, pw + 40, ph + 40);
          pCtx.restore();
        } catch (e) {
          pCtx.fillStyle = '#12140f';
          pCtx.fillRect(0, 0, pw, ph);
        }

        // 2. Draw crisp sharp subject centered
        pCtx.drawImage(img, srcX, srcY, srcW, srcH, dx, dy, dw, dh);
      }
    }
  }, [normCrop, cropMode, getImageDrawRect]);

  // Event-driven redraw when crop/mode/size changes (eliminates 60fps idle CPU/GPU blur loop)
  useEffect(() => {
    if (!isOpen || !isImageReady) return;
    let frameId = requestAnimationFrame(() => drawPreview());
    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined' && canvasRef.current) {
      resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(frameId);
        frameId = requestAnimationFrame(() => drawPreview());
      });
      resizeObserver.observe(canvasRef.current);
    }
    return () => {
      cancelAnimationFrame(frameId);
      if (resizeObserver) resizeObserver.disconnect();
    };
  }, [isOpen, isImageReady, drawPreview]);

// Helper to identify what part of the crop box the pointer is interacting with
function getPointerTarget(x, y, box, cropMode) {
  if (!box) return null;

  // 'default' and 'full' modes are FOREVER FIXED: no resizing, no moving!
  // ONLY 'custom' (Custom Sizing) mode allows resizing and moving.
  if (cropMode !== 'custom') {
    return null;
  }

  const cornerRadius = 18;
  const edgeThreshold = 14;

  // 1. Corners (highest priority)
  const corners = {
    nw: { x: box.x, y: box.y },
    ne: { x: box.x + box.width, y: box.y },
    se: { x: box.x + box.width, y: box.y + box.height },
    sw: { x: box.x, y: box.y + box.height },
  };
  for (const [name, pt] of Object.entries(corners)) {
    if (Math.hypot(x - pt.x, y - pt.y) <= cornerRadius) {
      return { type: 'handle', handle: name };
    }
  }

  // 2. Edges (allows dragging anywhere along top, bottom, left, or right edges)
  // Top edge (n)
  if (
    Math.abs(y - box.y) <= edgeThreshold &&
    x >= box.x - edgeThreshold &&
    x <= box.x + box.width + edgeThreshold
  ) {
    return { type: 'handle', handle: 'n' };
  }
  // Bottom edge (s)
  if (
    Math.abs(y - (box.y + box.height)) <= edgeThreshold &&
    x >= box.x - edgeThreshold &&
    x <= box.x + box.width + edgeThreshold
  ) {
    return { type: 'handle', handle: 's' };
  }
  // Left edge (w)
  if (
    Math.abs(x - box.x) <= edgeThreshold &&
    y >= box.y - edgeThreshold &&
    y <= box.y + box.height + edgeThreshold
  ) {
    return { type: 'handle', handle: 'w' };
  }
  // Right edge (e)
  if (
    Math.abs(x - (box.x + box.width)) <= edgeThreshold &&
    y >= box.y - edgeThreshold &&
    y <= box.y + box.height + edgeThreshold
  ) {
    return { type: 'handle', handle: 'e' };
  }

  // 3. Inside crop box -> move
  if (
    x >= box.x &&
    x <= box.x + box.width &&
    y >= box.y &&
    y <= box.y + box.height
  ) {
    return { type: 'move' };
  }

  return null;
}

function getCursorForTarget(target) {
  if (!target) return 'default';
  if (target.type === 'move') return 'move';
  if (target.type === 'handle') {
    const map = {
      nw: 'nwse-resize',
      se: 'nwse-resize',
      ne: 'nesw-resize',
      sw: 'nesw-resize',
      n: 'ns-resize',
      s: 'ns-resize',
      w: 'ew-resize',
      e: 'ew-resize',
    };
    return map[target.handle] || 'pointer';
  }
  return 'default';
}

  // Pointer interactions: dragging & resizing
  // Uses window-level events so drag continues smoothly even when mouse leaves the canvas
  const handlePointerDown = useCallback((clientX, clientY) => {
    const canvas = canvasRef.current;
    const currentNorm = normCropRef.current;
    if (!canvas || !currentNorm) return;

    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const draw = getImageDrawRect(rect.width, rect.height);
    if (!draw) return;

    const box = {
      x: draw.x + currentNorm.x * draw.width,
      y: draw.y + currentNorm.y * draw.height,
      width: currentNorm.width * draw.width,
      height: currentNorm.height * draw.height,
    };

    const target = getPointerTarget(x, y, box, cropMode);
    if (!target) return;

    dragActionRef.current = {
      type: target.type,
      handle: target.handle,
      startX: x,
      startY: y,
      origNorm: { ...currentNorm },
      canvasRect: rect,
      drawRect: draw,
    };
  }, [cropMode, getImageDrawRect]);

  const handlePointerMove = useCallback((clientX, clientY) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Hover mode: update cursor style
    if (!dragActionRef.current) {
      const currentNorm = normCropRef.current;
      if (!currentNorm) return;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const draw = getImageDrawRect(rect.width, rect.height);
      if (!draw) return;

      const box = {
        x: draw.x + currentNorm.x * draw.width,
        y: draw.y + currentNorm.y * draw.height,
        width: currentNorm.width * draw.width,
        height: currentNorm.height * draw.height,
      };

      const target = getPointerTarget(x, y, box, cropMode);
      canvas.style.cursor = getCursorForTarget(target);
      return;
    }

    // Active drag: calculate deltas against snapshot from drag start
    const { type, handle, startX, startY, origNorm, canvasRect, drawRect } = dragActionRef.current;
    const x = clientX - canvasRect.left;
    const y = clientY - canvasRect.top;
    const dx = x - startX;
    const dy = y - startY;

    const dxNorm = dx / drawRect.width;
    const dyNorm = dy / drawRect.height;

    if (type === 'move') {
      const nx = Math.max(0, Math.min(1 - origNorm.width, origNorm.x + dxNorm));
      const ny = Math.max(0, Math.min(1 - origNorm.height, origNorm.y + dyNorm));

      setNormCrop({
        ...origNorm,
        x: nx,
        y: ny,
      });
    } else if (type === 'handle') {
      const origRight = origNorm.x + origNorm.width;
      const origBottom = origNorm.y + origNorm.height;
      const minSize = 0.04;

      let nx = origNorm.x;
      let ny = origNorm.y;
      let nw = origNorm.width;
      let nh = origNorm.height;

      // Vertical resizing (n or s)
      // For 'n': anchor bottom at origBottom, clamp top between 0 and origBottom - minSize
      if (handle.includes('n')) {
        ny = Math.max(0, Math.min(origBottom - minSize, origNorm.y + dyNorm));
        nh = origBottom - ny;
      } else if (handle.includes('s')) {
        // For 's': anchor top at origNorm.y, clamp height between minSize and 1 - origNorm.y
        nh = Math.max(minSize, Math.min(1 - origNorm.y, origNorm.height + dyNorm));
      }

      // Horizontal resizing (w or e)
      // For 'w': anchor right at origRight, clamp left between 0 and origRight - minSize
      if (handle.includes('w')) {
        nx = Math.max(0, Math.min(origRight - minSize, origNorm.x + dxNorm));
        nw = origRight - nx;
      } else if (handle.includes('e')) {
        // For 'e': anchor left at origNorm.x, clamp width between minSize and 1 - origNorm.x
        nw = Math.max(minSize, Math.min(1 - origNorm.x, origNorm.width + dxNorm));
      }

      setNormCrop({ x: nx, y: ny, width: nw, height: nh });
    }
  }, [cropMode, getImageDrawRect]);

  const handlePointerUp = useCallback(() => {
    dragActionRef.current = null;
    if (canvasRef.current) {
      canvasRef.current.style.cursor = 'default';
    }
  }, []);

  // Register window-level mouse and touch events during active drag
  useEffect(() => {
    const onDocMouseMove = (e) => {
      if (dragActionRef.current) {
        e.preventDefault();
        handlePointerMove(e.clientX, e.clientY);
      }
    };
    const onDocMouseUp = () => {
      if (dragActionRef.current) {
        handlePointerUp();
      }
    };
    const onDocTouchMove = (e) => {
      if (dragActionRef.current && e.touches[0]) {
        e.preventDefault();
        handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onDocTouchEnd = () => {
      if (dragActionRef.current) {
        handlePointerUp();
      }
    };

    window.addEventListener('mousemove', onDocMouseMove);
    window.addEventListener('mouseup', onDocMouseUp);
    window.addEventListener('touchmove', onDocTouchMove, { passive: false });
    window.addEventListener('touchend', onDocTouchEnd);
    window.addEventListener('touchcancel', onDocTouchEnd);
    return () => {
      window.removeEventListener('mousemove', onDocMouseMove);
      window.removeEventListener('mouseup', onDocMouseUp);
      window.removeEventListener('touchmove', onDocTouchMove);
      window.removeEventListener('touchend', onDocTouchEnd);
      window.removeEventListener('touchcancel', onDocTouchEnd);
    };
  }, [handlePointerMove, handlePointerUp]);

  // Apply Crop & Save
  const handleApplyCrop = async () => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth || !img.naturalHeight || !normCrop) return;

    setIsProcessing(true);

    try {
      // Natural pixel slice derived directly from normalized crop
      const srcX = Math.round(normCrop.x * img.naturalWidth);
      const srcY = Math.round(normCrop.y * img.naturalHeight);
      const srcW = Math.max(10, Math.round(normCrop.width * img.naturalWidth));
      const srcH = Math.max(10, Math.round(normCrop.height * img.naturalHeight));

      let croppedDataUrl;

      if (cropMode === 'full') {
        // Fit to Full: Retain the authentic pristine uncropped image directly!
        // Zero lossy re-compression, zero base64 memory bloat, zero canvas taint risk.
        croppedDataUrl = imageUrl;
      } else if (cropMode === 'default') {
        // Master square output canvas for default 1:1 square crop (crisp high-def WebP)
        const maxDim = 1600;
        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = maxDim;
        exportCanvas.height = maxDim;
        const exportCtx = exportCanvas.getContext('2d');
        exportCtx.imageSmoothingEnabled = true;
        exportCtx.imageSmoothingQuality = 'high';

        try {
          exportCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, maxDim, maxDim);
          croppedDataUrl = exportCanvas.toDataURL('image/webp', 0.85);
          if (!croppedDataUrl.startsWith('data:image/webp')) {
            croppedDataUrl = exportCanvas.toDataURL('image/jpeg', 0.85);
          }
        } catch (canvasErr) {
          console.warn('Image crop canvas export failed, falling back to original:', canvasErr);
          croppedDataUrl = imageUrl;
        }
      } else {
        // 'custom' (Custom Sizing):
        // Export the authentic natural crop slice with zero letterboxing / zero baked-in dark bars!
        const maxDim = 1600;
        let outW = srcW;
        let outH = srcH;
        if (outW > maxDim || outH > maxDim) {
          if (outW > outH) {
            outH = Math.round((outH * maxDim) / outW);
            outW = maxDim;
          } else {
            outW = Math.round((outW * maxDim) / outH);
            outH = maxDim;
          }
        }
        outW = Math.max(10, outW);
        outH = Math.max(10, outH);

        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = outW;
        exportCanvas.height = outH;
        const exportCtx = exportCanvas.getContext('2d');
        exportCtx.imageSmoothingEnabled = true;
        exportCtx.imageSmoothingQuality = 'high';

        try {
          exportCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
          croppedDataUrl = exportCanvas.toDataURL('image/webp', 0.85);
          if (!croppedDataUrl.startsWith('data:image/webp')) {
            croppedDataUrl = exportCanvas.toDataURL('image/jpeg', 0.85);
          }
        } catch (canvasErr) {
          console.warn('Image crop canvas export failed, falling back to original:', canvasErr);
          croppedDataUrl = imageUrl;
        }
      }

      if (typeof onSaveCrop === 'function') {
        const preservedCustomNormCrop =
          cropMode === 'custom'
            ? { ...normCrop }
            : lastCustomNormCropRef.current ||
              savedCropConfig?.customNormCrop ||
              (savedCropConfig?.mode === 'custom' && savedCropConfig?.normCrop
                ? { ...savedCropConfig.normCrop }
                : null);

        onSaveCrop(croppedDataUrl || imageUrl, imageIndex, {
          mode: cropMode,
          normCrop: { ...normCrop },
          ...(preservedCustomNormCrop ? { customNormCrop: preservedCustomNormCrop } : {}),
        });
      }
      handleClose();
    } catch (err) {
      console.error('Error applying crop:', err);
    } finally {
      setIsProcessing(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      ref={modalContainerRef}
      role="dialog"
      aria-modal="true"
      aria-label="Crop and adjust photo"
      className="fixed inset-0 z-[60] flex items-center justify-center p-0 sm:p-4 bg-black/90 backdrop-blur-sm overflow-hidden animate-fadeIn"
      style={{
        paddingTop: 'max(8px, env(safe-area-inset-top, 8px))',
        paddingBottom: 'max(8px, env(safe-area-inset-bottom, 8px))',
        paddingLeft: 'max(8px, env(safe-area-inset-left, 8px))',
        paddingRight: 'max(8px, env(safe-area-inset-right, 8px))',
      }}
      onClick={handleClose}
    >
      <div
        className="relative w-full sm:max-w-5xl h-full sm:h-[88vh] sm:max-h-[640px] bg-[#11130d] sm:border sm:border-white/15 sm:rounded-2xl overflow-hidden shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Bar: Options order (Custom Sizing -> Default -> Fit to Full), Reset and Close */}
        <div className="flex-shrink-0 flex items-center justify-between px-3 sm:px-4 py-2 sm:py-2.5 border-b border-white/10 bg-[#0d0f09]">
          <div className="flex items-center gap-1 sm:gap-2 overflow-x-auto scrollbar-none py-0.5 min-w-0">
            <button
              type="button"
              onClick={() => handleModeChange('custom')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer whitespace-nowrap touch-manipulation min-h-[36px] flex items-center ${
                cropMode === 'custom'
                  ? 'bg-[#70D100] text-black font-semibold'
                  : 'text-white/70 hover:text-white hover:bg-white/10'
              }`}
            >
              Custom Sizing
            </button>

            <button
              type="button"
              onClick={() => handleModeChange('default')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer whitespace-nowrap touch-manipulation min-h-[36px] flex items-center ${
                cropMode === 'default'
                  ? 'bg-[#70D100] text-black font-semibold'
                  : 'text-white/70 hover:text-white hover:bg-white/10'
              }`}
            >
              Default
            </button>

            <button
              type="button"
              onClick={() => handleModeChange('full')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer whitespace-nowrap touch-manipulation min-h-[36px] flex items-center ${
                cropMode === 'full'
                  ? 'bg-[#70D100] text-black font-semibold'
                  : 'text-white/70 hover:text-white hover:bg-white/10'
              }`}
            >
              Fit to Full
            </button>

            <div className="w-[1px] h-3.5 sm:h-4 bg-white/15 mx-0.5 sm:mx-1 flex-shrink-0" />

            <button
              type="button"
              onClick={handleReset}
              className="px-2 sm:px-2.5 py-1.5 rounded-lg text-[11px] sm:text-xs text-white/60 hover:text-white hover:bg-white/10 transition-all cursor-pointer whitespace-nowrap touch-manipulation min-h-[36px] flex items-center"
            >
              Reset
            </button>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="min-w-[44px] min-h-[44px] w-11 h-11 flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-white/80 hover:text-white font-bold text-base transition-colors cursor-pointer shrink-0 ml-1.5 touch-manipulation active:scale-95"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Center: Zero-Scroll Content (Column on mobile app, Row on desktop website) */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          {/* Main Interactive Canvas Editor (Whole image 100% visible) */}
          <div className="flex-1 min-h-0 w-full h-full bg-[#070805] relative overflow-hidden flex items-center justify-center select-none">
            {!isImageReady && !loadError && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-[#070805] pointer-events-none">
                <div className="w-8 h-8 rounded-full border-2 border-[#70D100] border-t-transparent animate-spin" />
                <span className="text-white/70 text-xs font-medium">Loading photo...</span>
              </div>
            )}
            {loadError && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#070805] p-6 text-center">
                <span className="text-red-300 text-xs sm:text-sm font-medium">Could not load this photo for cropping.</span>
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            )}
            <canvas
              ref={canvasRef}
              onMouseDown={(e) => { e.preventDefault(); handlePointerDown(e.clientX, e.clientY); }}
              onMouseMove={(e) => {
                if (!dragActionRef.current) {
                  handlePointerMove(e.clientX, e.clientY);
                }
              }}
              onTouchStart={(e) => {
                if (e.touches[0]) handlePointerDown(e.touches[0].clientX, e.touches[0].clientY);
              }}
              onTouchMove={(e) => {
                if (dragActionRef.current && e.touches[0]) {
                  e.preventDefault();
                  handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
                }
              }}
              onTouchEnd={handlePointerUp}
              className="w-full h-full block touch-none"
            />
          </div>

          {/* Right (Mobile: Sleek Horizontal Preview Bar; Desktop: Dedicated Right Panel) */}
          <div className="flex-shrink-0 bg-[#0d0f09] border-t sm:border-t-0 sm:border-l border-white/10 p-2 sm:p-3.5 flex flex-row sm:flex-col items-center justify-between sm:justify-center gap-2 sm:gap-2.5 overflow-hidden select-none w-full sm:w-[220px] md:w-[270px] sm:h-full">
            <div className="flex flex-col sm:items-center text-left sm:text-center min-w-0">
              <span className="text-[10px] sm:text-xs uppercase tracking-wider text-white/80 font-bold whitespace-nowrap">
                Listing Preview
              </span>
              <span className="text-[9px] sm:text-[10px] text-white/40 font-mono leading-tight truncate sm:whitespace-normal">
                Card view in marketplace
              </span>
            </div>

            {/* Accurate Preview Card - Always a true square marketplace card */}
            <div className="w-16 h-16 sm:w-44 sm:h-44 md:w-52 md:h-52 aspect-square rounded-[12px] sm:rounded-[18px] bg-[#12140f] border border-white/20 sm:border-2 shadow-2xl overflow-hidden relative flex items-center justify-center flex-shrink-0">
              <canvas
                ref={previewCanvasRef}
                width={320}
                height={320}
                className="w-full h-full block"
              />
            </div>
          </div>
        </div>

        {/* Bottom Bar: Cancel & Save */}
        <div 
          className="flex-shrink-0 flex items-center justify-end gap-2 px-3 sm:px-4 py-2 sm:py-2.5 border-t border-white/10 bg-[#0d0f09]"
          style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom, 10px))' }}
        >
          <button
            type="button"
            onClick={handleClose}
            disabled={isProcessing}
            className="px-4 py-2 rounded-xl text-xs text-white/70 hover:text-white hover:bg-white/10 transition-all cursor-pointer font-medium touch-manipulation min-h-[40px] flex items-center"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApplyCrop}
            disabled={isProcessing || !isImageReady}
            className="px-6 py-2 rounded-xl bg-[#70D100] hover:bg-[#5eb000] text-black text-xs font-bold transition-all cursor-pointer disabled:opacity-50 shadow-md active:scale-95 touch-manipulation min-h-[40px] flex items-center"
          >
            {isProcessing ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
