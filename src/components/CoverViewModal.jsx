import React, { useState, useRef, useEffect, useCallback } from 'react';

/**
 * CoverViewModal
 * Adjustable cover card crop modal:
 * - Clean, non-flashy neutral white framing with subtle dark outline.
 * - Minimum size limit prevents accidental collapse.
 * - Completely unrestricted bottom & edge sizing: handles (top, bottom, left, right, corners)
 *   can freely extend to cover the 100% full bottom, white margins, or entire picture.
 * - Dedicated "1:1 Square" and "Fit All" quick presets.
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
  const dragStateRef = useRef(null);
  const handlePointerMoveRef = useRef(null);

  // Compute default centered 1:1 square crop
  const getDefaultCrop = useCallback((nw, nh) => {
    if (!nw || !nh) return { x: 0, y: 0, width: 1, height: 1 };
    const maxSquarePx = Math.min(nw, nh);

    const normW = maxSquarePx / nw;
    const normH = maxSquarePx / nh;

    const normX = (1 - normW) / 2;
    const normY = (1 - normH) / 2;

    return { x: normX, y: normY, width: normW, height: normH };
  }, []);

  // Initialize on open: restore saved preference if exists, otherwise show default centered crop
  useEffect(() => {
    if (isOpen && imageUrl) {
      setImageLoaded(false);
      const img = new Image();
      img.crossOrigin = 'anonymous';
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
          const safeW = Math.min(1, Math.max(0.05, savedCrop.width));
          const safeH = Math.min(1, Math.max(0.05, savedCrop.height));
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
      img.src = imageUrl;
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
      setCrop(null);
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen, imageUrl, initialConfig, getDefaultCrop]);

  // Pointer drag initiation: supports moving AND all 8 handles
  const startDrag = (handleType, clientX, clientY) => {
    if (!crop || !imgRef.current || !naturalSize.width || !naturalSize.height) return;
    const nw = naturalSize.width;
    const nh = naturalSize.height;

    dragStateRef.current = {
      type: handleType, // 'move' | 'nw' | 'ne' | 'se' | 'sw' | 'n' | 's' | 'e' | 'w'
      startX: clientX,
      startY: clientY,
      initCrop: { ...crop },
      initPosX: crop.x * nw,
      initPosY: crop.y * nh,
      initW: crop.width * nw,
      initH: crop.height * nh,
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

  // Clicking or tapping outside the crop box centers/slides the crop window to that target point
  const handleContainerPointerDown = (e) => {
    if (!crop || !imgRef.current || !naturalSize.width || !naturalSize.height) return;
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nw = naturalSize.width;
    const nh = naturalSize.height;

    const clickRelX = (clientX - rect.left) / rect.width;
    const clickRelY = (clientY - rect.top) / rect.height;

    // Check if clicked inside the box
    const inBox =
      clickRelX >= crop.x &&
      clickRelX <= crop.x + crop.width &&
      clickRelY >= crop.y &&
      clickRelY <= crop.y + crop.height;

    if (!inBox) {
      if (e.cancelable) {
        try { e.preventDefault(); } catch (err) {}
      }
      const maxX = Math.max(0, 1 - crop.width);
      const maxY = Math.max(0, 1 - crop.height);
      const targetX = Math.max(0, Math.min(maxX, clickRelX - crop.width / 2));
      const targetY = Math.max(0, Math.min(maxY, clickRelY - crop.height / 2));

      const updatedCrop = {
        ...crop,
        x: targetX,
        y: targetY,
      };
      setCrop(updatedCrop);

      dragStateRef.current = {
        type: 'move',
        startX: clientX,
        startY: clientY,
        initCrop: updatedCrop,
        initPosX: targetX * nw,
        initPosY: targetY * nh,
        initW: updatedCrop.width * nw,
        initH: updatedCrop.height * nh,
      };
    }
  };

  // Drag & Resize logic with minimum size limits and unrestricted bottom/edge sizing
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

    const { type, startX, startY, initPosX, initPosY, initW, initH } = dragStateRef.current;

    // Minimum size limit: at least 15% of image dimension (minimum 70px)
    const minLimitW = Math.max(70, Math.round(nw * 0.15));
    const minLimitH = Math.max(70, Math.round(nh * 0.15));

    // Natural pixel deltas
    const deltaX = ((clientX - startX) / rect.width) * nw;
    const deltaY = ((clientY - startY) / rect.height) * nh;

    // 1. FREE MOVE (moves whole window anywhere within boundaries)
    if (type === 'move') {
      const newPosX = Math.max(0, Math.min(nw - initW, initPosX + deltaX));
      const newPosY = Math.max(0, Math.min(nh - initH, initPosY + deltaY));
      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: initW / nw,
        height: initH / nh,
      });
      return;
    }

    // 2. BOTTOM EDGE (S) - Freely extends down to 100% full bottom without restriction
    if (type === 's') {
      const targetBottom = Math.max(initPosY + minLimitH, Math.min(nh, initPosY + initH + deltaY));
      const newH = targetBottom - initPosY;
      setCrop({
        x: initPosX / nw,
        y: initPosY / nh,
        width: initW / nw,
        height: newH / nh,
      });
      return;
    }

    // 3. TOP EDGE (N) - Freely extends up to top without restriction
    if (type === 'n') {
      const targetTop = Math.max(0, Math.min(initPosY + initH - minLimitH, initPosY + deltaY));
      const newH = (initPosY + initH) - targetTop;
      setCrop({
        x: initPosX / nw,
        y: targetTop / nh,
        width: initW / nw,
        height: newH / nh,
      });
      return;
    }

    // 4. RIGHT EDGE (E) - Freely extends right to edge
    if (type === 'e') {
      const targetRight = Math.max(initPosX + minLimitW, Math.min(nw, initPosX + initW + deltaX));
      const newW = targetRight - initPosX;
      setCrop({
        x: initPosX / nw,
        y: initPosY / nh,
        width: newW / nw,
        height: initH / nh,
      });
      return;
    }

    // 5. LEFT EDGE (W) - Freely extends left to edge
    if (type === 'w') {
      const targetLeft = Math.max(0, Math.min(initPosX + initW - minLimitW, initPosX + deltaX));
      const newW = (initPosX + initW) - targetLeft;
      setCrop({
        x: targetLeft / nw,
        y: initPosY / nh,
        width: newW / nw,
        height: initH / nh,
      });
      return;
    }

    // 6. BOTTOM-RIGHT CORNER (SE) - Extends right & bottom freely to full bounds
    if (type === 'se') {
      const targetRight = Math.max(initPosX + minLimitW, Math.min(nw, initPosX + initW + deltaX));
      const targetBottom = Math.max(initPosY + minLimitH, Math.min(nh, initPosY + initH + deltaY));
      const newW = targetRight - initPosX;
      const newH = targetBottom - initPosY;
      setCrop({
        x: initPosX / nw,
        y: initPosY / nh,
        width: newW / nw,
        height: newH / nh,
      });
      return;
    }

    // 7. BOTTOM-LEFT CORNER (SW) - Extends left & bottom freely to full bounds
    if (type === 'sw') {
      const targetLeft = Math.max(0, Math.min(initPosX + initW - minLimitW, initPosX + deltaX));
      const targetBottom = Math.max(initPosY + minLimitH, Math.min(nh, initPosY + initH + deltaY));
      const newW = (initPosX + initW) - targetLeft;
      const newH = targetBottom - initPosY;
      setCrop({
        x: targetLeft / nw,
        y: initPosY / nh,
        width: newW / nw,
        height: newH / nh,
      });
      return;
    }

    // 8. TOP-RIGHT CORNER (NE)
    if (type === 'ne') {
      const targetRight = Math.max(initPosX + minLimitW, Math.min(nw, initPosX + initW + deltaX));
      const targetTop = Math.max(0, Math.min(initPosY + initH - minLimitH, initPosY + deltaY));
      const newW = targetRight - initPosX;
      const newH = (initPosY + initH) - targetTop;
      setCrop({
        x: initPosX / nw,
        y: targetTop / nh,
        width: newW / nw,
        height: newH / nh,
      });
      return;
    }

    // 9. TOP-LEFT CORNER (NW)
    if (type === 'nw') {
      const targetLeft = Math.max(0, Math.min(initPosX + initW - minLimitW, initPosX + deltaX));
      const targetTop = Math.max(0, Math.min(initPosY + initH - minLimitH, initPosY + deltaY));
      const newW = (initPosX + initW) - targetLeft;
      const newH = (initPosY + initH) - targetTop;
      setCrop({
        x: targetLeft / nw,
        y: targetTop / nh,
        width: newW / nw,
        height: newH / nh,
      });
      return;
    }
  }, [naturalSize]);

  // Keep latest reference for global listeners
  handlePointerMoveRef.current = handlePointerMove;

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  // Mouse wheel zooming
  const handleWheel = (e) => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    const nw = naturalSize.width;
    const nh = naturalSize.height;

    const minLimitW = Math.max(70, Math.round(nw * 0.15));
    const minLimitH = Math.max(70, Math.round(nh * 0.15));

    const currentW = crop.width * nw;
    const currentH = crop.height * nh;

    const zoomFactor = -Math.sign(e.deltaY) * 0.05;
    const newW = Math.max(minLimitW, Math.min(nw, currentW + currentW * zoomFactor));
    const newH = Math.max(minLimitH, Math.min(nh, currentH + currentH * zoomFactor));

    const centerX = (crop.x + crop.width / 2) * nw;
    const centerY = (crop.y + crop.height / 2) * nh;

    const newPosX = Math.max(0, Math.min(nw - newW, centerX - newW / 2));
    const newPosY = Math.max(0, Math.min(nh - newH, centerY - newH / 2));

    setCrop({
      x: newPosX / nw,
      y: newPosY / nh,
      width: newW / nw,
      height: newH / nh,
    });
  };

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

  // Preset 1: Snap to centered 1:1 Square
  const handleSnapSquare = () => {
    if (naturalSize.width && naturalSize.height) {
      setCrop(getDefaultCrop(naturalSize.width, naturalSize.height));
    }
  };

  // Preset 2: Fit entire full picture (cover all bounds)
  const handleFitFull = () => {
    setCrop({ x: 0, y: 0, width: 1, height: 1 });
  };

  // Reset to default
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

    const sWidth = Math.max(10, Math.min(nw, Math.round(safeCropW * nw)));
    const sHeight = Math.max(10, Math.min(nh, Math.round(safeCropH * nh)));
    const sx = Math.max(0, Math.min(nw - sWidth, Math.round(safeCropX * nw)));
    const sy = Math.max(0, Math.min(nh - sHeight, Math.round(safeCropY * nh)));

    const outSize = 1000;
    const canvas = document.createElement('canvas');
    canvas.width = outSize;
    canvas.height = outSize;
    const ctx = canvas.getContext('2d');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      // If already a square, fill completely
      if (Math.abs(sWidth - sHeight) < 2) {
        ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, outSize, outSize);
      } else {
        // Soft ambient background
        try {
          ctx.save();
          ctx.filter = 'blur(22px) brightness(0.45)';
          ctx.drawImage(img, sx, sy, sWidth, sHeight, -20, -20, outSize + 40, outSize + 40);
          ctx.restore();
        } catch (e) {
          ctx.fillStyle = '#0c0e09';
          ctx.fillRect(0, 0, outSize, outSize);
        }
        ctx.fillStyle = 'rgba(12, 14, 9, 0.35)';
        ctx.fillRect(0, 0, outSize, outSize);

        // Draw clean centered subject without any distortion
        const scale = Math.min(outSize / sWidth, outSize / sHeight);
        const dw = Math.round(sWidth * scale);
        const dh = Math.round(sHeight * scale);
        const dx = Math.round((outSize - dw) / 2);
        const dy = Math.round((outSize - dh) / 2);

        ctx.drawImage(img, sx, sy, sWidth, sHeight, dx, dy, dw, dh);
      }

      let dataUrl = canvas.toDataURL('image/webp', 0.92);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      }

      onSave(dataUrl, { crop });
      onClose();
    };
    img.onerror = () => {
      onSave(imageUrl, { crop });
      onClose();
    };
    img.src = imageUrl;
  };

  if (!isOpen || !imageUrl) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md select-none animate-in fade-in duration-200"
      onMouseUp={handlePointerUp}
      onTouchEnd={handlePointerUp}
    >
      <div
        className="w-full max-w-xl bg-[#0c0e09] border border-white/15 rounded-[22px] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header: Clean, refined title and quick framing presets */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-white tracking-wide">
              Cover View
            </h3>
            <span className="text-[10px] font-medium text-white/75 bg-white/10 px-2 py-0.5 rounded-full border border-white/15">
              Card Preview
            </span>
          </div>

          {/* Quick framing actions */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSnapSquare}
              className="text-[11px] font-medium text-white/70 hover:text-white px-2 py-1 rounded hover:bg-white/10 transition-colors cursor-pointer border border-white/10"
              title="Snap to centered square"
            >
              1:1 Square
            </button>
            <button
              type="button"
              onClick={handleFitFull}
              className="text-[11px] font-medium text-white/70 hover:text-white px-2 py-1 rounded hover:bg-white/10 transition-colors cursor-pointer border border-white/10"
              title="Include entire picture"
            >
              Fit All
            </button>
            <button
              type="button"
              onClick={onClose}
              className="text-white/60 hover:text-white ml-2 p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer text-sm font-bold"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Viewport: Full unclipped image with ample breathing room */}
        <div
          className="relative w-full h-[60vh] sm:h-[66vh] bg-black/95 flex items-center justify-center p-4 sm:p-6 select-none overflow-hidden"
          onMouseMove={handlePointerMove}
          onTouchMove={handlePointerMove}
          onWheel={handleWheel}
        >
          {imageLoaded && crop ? (
            <div
              className="relative max-w-full max-h-full inline-block cursor-pointer select-none"
              onMouseDown={handleContainerPointerDown}
              onTouchStart={handleContainerPointerDown}
            >
              {/* Full Image Displayed Unclipped with ample padding */}
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Full Cover View"
                draggable={false}
                className="max-w-full max-h-[52vh] sm:max-h-[58vh] w-auto h-auto object-contain block pointer-events-none select-none"
              />

              {/* Darkened overlay outside the crop box */}
              <div
                className="absolute inset-0 pointer-events-none"
                style={{
                  background: `rgba(0, 0, 0, 0.62)`,
                  clipPath: `polygon(
                    0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%,
                    ${crop.x * 100}% ${crop.y * 100}%,
                    ${crop.x * 100}% ${(crop.y + crop.height) * 100}%,
                    ${(crop.x + crop.width) * 100}% ${(crop.y + crop.height) * 100}%,
                    ${(crop.x + crop.width) * 100}% ${crop.y * 100}%,
                    ${crop.x * 100}% ${crop.y * 100}%
                  )`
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
                className="absolute border border-white/90 cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.65)] flex items-center justify-center group touch-none"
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

                {/* 4 Clean Minimalist Corner Handles */}
                {/* Top-Left NW */}
                <div
                  onMouseDown={(e) => handlePointerDown('nw', e)}
                  onTouchStart={(e) => handlePointerDown('nw', e)}
                  className="absolute -top-3 -left-3 w-6 h-6 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize (Top-Left)"
                >
                  <div className="w-2.5 h-2.5 bg-white border border-black/40 rounded-[2px] shadow-sm pointer-events-none" />
                </div>

                {/* Top-Right NE */}
                <div
                  onMouseDown={(e) => handlePointerDown('ne', e)}
                  onTouchStart={(e) => handlePointerDown('ne', e)}
                  className="absolute -top-3 -right-3 w-6 h-6 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize (Top-Right)"
                >
                  <div className="w-2.5 h-2.5 bg-white border border-black/40 rounded-[2px] shadow-sm pointer-events-none" />
                </div>

                {/* Bottom-Right SE */}
                <div
                  onMouseDown={(e) => handlePointerDown('se', e)}
                  onTouchStart={(e) => handlePointerDown('se', e)}
                  className="absolute -bottom-3 -right-3 w-6 h-6 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize (Bottom-Right)"
                >
                  <div className="w-2.5 h-2.5 bg-white border border-black/40 rounded-[2px] shadow-sm pointer-events-none" />
                </div>

                {/* Bottom-Left SW */}
                <div
                  onMouseDown={(e) => handlePointerDown('sw', e)}
                  onTouchStart={(e) => handlePointerDown('sw', e)}
                  className="absolute -bottom-3 -left-3 w-6 h-6 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize (Bottom-Left)"
                >
                  <div className="w-2.5 h-2.5 bg-white border border-black/40 rounded-[2px] shadow-sm pointer-events-none" />
                </div>

                {/* 4 Clean Edge Handles (Non-Flashy) */}
                {/* Top Edge N */}
                <div
                  onMouseDown={(e) => handlePointerDown('n', e)}
                  onTouchStart={(e) => handlePointerDown('n', e)}
                  className="absolute -top-2.5 left-1/2 -translate-x-1/2 w-8 h-5 flex items-center justify-center cursor-ns-resize z-20 touch-none"
                  title="Resize Top"
                >
                  <div className="w-4 h-1.5 bg-white border border-black/30 rounded-full shadow-sm pointer-events-none" />
                </div>

                {/* Bottom Edge S (Directly extends down to bottom without restriction) */}
                <div
                  onMouseDown={(e) => handlePointerDown('s', e)}
                  onTouchStart={(e) => handlePointerDown('s', e)}
                  className="absolute -bottom-2.5 left-1/2 -translate-x-1/2 w-8 h-5 flex items-center justify-center cursor-ns-resize z-20 touch-none"
                  title="Extend Bottom"
                >
                  <div className="w-4 h-1.5 bg-white border border-black/30 rounded-full shadow-sm pointer-events-none" />
                </div>

                {/* Left Edge W */}
                <div
                  onMouseDown={(e) => handlePointerDown('w', e)}
                  onTouchStart={(e) => handlePointerDown('w', e)}
                  className="absolute top-1/2 -left-2.5 -translate-y-1/2 w-5 h-8 flex items-center justify-center cursor-ew-resize z-20 touch-none"
                  title="Resize Left"
                >
                  <div className="w-1.5 h-4 bg-white border border-black/30 rounded-full shadow-sm pointer-events-none" />
                </div>

                {/* Right Edge E */}
                <div
                  onMouseDown={(e) => handlePointerDown('e', e)}
                  onTouchStart={(e) => handlePointerDown('e', e)}
                  className="absolute top-1/2 -right-2.5 -translate-y-1/2 w-5 h-8 flex items-center justify-center cursor-ew-resize z-20 touch-none"
                  title="Resize Right"
                >
                  <div className="w-1.5 h-4 bg-white border border-black/30 rounded-full shadow-sm pointer-events-none" />
                </div>
              </div>
            </div>
          ) : (
            <div className="text-white/40 text-xs font-mono">Loading image...</div>
          )}
        </div>

        {/* Footer: Reset, Cancel, Set Cover */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-white/10 bg-[#090b07]">
          <button
            type="button"
            onClick={handleReset}
            className="text-white/60 hover:text-white text-xs font-medium px-2 py-1 rounded hover:bg-white/10 transition-colors cursor-pointer"
          >
            Reset
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-5 py-1.5 bg-[#70D100] hover:bg-[#5eb000] text-black text-xs font-bold rounded-lg transition-all cursor-pointer shadow active:scale-95"
            >
              Set Cover
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
