import React, { useState, useRef, useEffect, useCallback } from 'react';

/**
 * CoverViewModal
 * Standard 1:1 square crop on the full image:
 * - Full unclipped image is displayed with a dimmed outer overlay.
 * - By default: Centered 1:1 square crop window.
 * - Drag inside the square window to move it anywhere freely.
 * - Drag any of the 4 corner handles (NW, NE, SE, SW) or 4 edge handles (N, S, E, W) to resize.
 * - Unrestricted resizing:
 *   - Strictly 1:1 square aspect ratio at all times.
 *   - Unrestricted size from small touch scale up to full image dimension.
 *   - Automatic sliding when hitting image boundaries: dragging downwards or horizontally
 *     seamlessly slides the box so it can extend to the 100% full bottom of any picture.
 *   - Zero artificial minimum limits or corner lockouts.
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

  // Normalized crop { x, y, width, height } where width & height in natural pixels are equal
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

  // Initialize on open: restore saved preference if exists, otherwise show default centered square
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
          const safeW = Math.min(1, Math.max(0.01, savedCrop.width));
          const safeH = Math.min(1, Math.max(0.01, savedCrop.height));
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

  // Pointer drag initiation: supports moving AND 8-directional resizing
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
      initSizePx: crop.width * nw,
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

  // Clicking or tapping outside the crop box centers/slides the square to that target point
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
        initSizePx: updatedCrop.width * nw,
      };
    }
  };

  // Unrestricted 1:1 Square Drag & Resize logic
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

    const { type, startX, startY, initPosX, initPosY, initSizePx } = dragStateRef.current;

    // Strict 1:1 square within image boundaries
    const maxSizePx = Math.min(nw, nh);
    const minSizePx = Math.min(24, maxSizePx);

    // Natural pixel deltas
    const deltaX = ((clientX - startX) / rect.width) * nw;
    const deltaY = ((clientY - startY) / rect.height) * nh;

    // 1. FREE MOVE
    if (type === 'move') {
      const newPosX = Math.max(0, Math.min(nw - initSizePx, initPosX + deltaX));
      const newPosY = Math.max(0, Math.min(nh - initSizePx, initPosY + deltaY));
      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: initSizePx / nw,
        height: initSizePx / nh,
      });
      return;
    }

    // 2. BOTTOM EDGE (S) - Directly extends to full bottom without restriction
    if (type === 's') {
      const candBottom = initPosY + initSizePx + deltaY;
      const targetBottom = Math.max(initPosY + minSizePx, Math.min(nh, candBottom));
      const desiredSize = targetBottom - initPosY;

      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));
      // If desiredSize hits maxSizePx on tall pictures, slide posY downward so bottom edge tracks targetBottom
      const newPosY = Math.max(0, Math.min(nh - newSize, targetBottom - newSize));
      const newPosX = Math.max(0, Math.min(nw - newSize, initPosX));

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 3. TOP EDGE (N) - Directly extends to top
    if (type === 'n') {
      const candTop = initPosY + deltaY;
      const targetTop = Math.max(0, Math.min(initPosY + initSizePx - minSizePx, candTop));
      const desiredSize = (initPosY + initSizePx) - targetTop;

      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));
      let newPosY = Math.max(0, Math.min(nh - newSize, (initPosY + initSizePx) - newSize));
      if (candTop <= 0) {
        newPosY = 0;
      }
      const newPosX = Math.max(0, Math.min(nw - newSize, initPosX));

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 4. RIGHT EDGE (E) - Directly extends to right edge
    if (type === 'e') {
      const candRight = initPosX + initSizePx + deltaX;
      const targetRight = Math.max(initPosX + minSizePx, Math.min(nw, candRight));
      const desiredSize = targetRight - initPosX;

      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));
      const newPosX = Math.max(0, Math.min(nw - newSize, targetRight - newSize));
      const newPosY = Math.max(0, Math.min(nh - newSize, initPosY));

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 5. LEFT EDGE (W) - Directly extends to left edge
    if (type === 'w') {
      const candLeft = initPosX + deltaX;
      const targetLeft = Math.max(0, Math.min(initPosX + initSizePx - minSizePx, candLeft));
      const desiredSize = (initPosX + initSizePx) - targetLeft;

      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));
      let newPosX = Math.max(0, Math.min(nw - newSize, (initPosX + initSizePx) - newSize));
      if (candLeft <= 0) {
        newPosX = 0;
      }
      const newPosY = Math.max(0, Math.min(nh - newSize, initPosY));

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 6. BOTTOM-RIGHT CORNER (SE) - Seamlessly slides if horizontal or vertical bounds hit
    if (type === 'se') {
      const candDelta = Math.max(deltaX, deltaY);
      const desiredSize = initSizePx + candDelta;
      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));

      const targetBottom = Math.max(minSizePx, Math.min(nh, initPosY + initSizePx + deltaY));
      const targetRight = Math.max(minSizePx, Math.min(nw, initPosX + initSizePx + deltaX));

      let newPosX = initPosX;
      let newPosY = initPosY;

      // Sliding horizontally to permit full vertical extension without freezing
      if (newPosX + newSize > nw) {
        newPosX = Math.max(0, nw - newSize);
      }
      // Sliding vertically if bottom hit
      if (newPosY + newSize > nh) {
        newPosY = Math.max(0, nh - newSize);
      }

      // If user continues dragging down past maxSizePx, slide Y downward all the way to bottom
      if (deltaY > 0 && targetBottom > newPosY + newSize) {
        newPosY = Math.max(0, Math.min(nh - newSize, targetBottom - newSize));
      }
      // If user continues dragging right past maxSizePx, slide X rightward all the way to right
      if (deltaX > 0 && targetRight > newPosX + newSize) {
        newPosX = Math.max(0, Math.min(nw - newSize, targetRight - newSize));
      }

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 7. BOTTOM-LEFT CORNER (SW) - Sliding to reach full bottom
    if (type === 'sw') {
      const candDelta = Math.max(-deltaX, deltaY);
      const desiredSize = initSizePx + candDelta;
      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));

      const targetBottom = Math.max(minSizePx, Math.min(nh, initPosY + initSizePx + deltaY));
      const targetLeft = Math.max(0, Math.min(nw - minSizePx, initPosX + deltaX));

      const anchorRight = initPosX + initSizePx;
      let newPosX = anchorRight - newSize;
      let newPosY = initPosY;

      if (newPosX < 0) {
        newPosX = 0;
      }
      if (newPosY + newSize > nh) {
        newPosY = Math.max(0, nh - newSize);
      }

      // Slide down if dragging towards bottom past maxSizePx
      if (deltaY > 0 && targetBottom > newPosY + newSize) {
        newPosY = Math.max(0, Math.min(nh - newSize, targetBottom - newSize));
      }
      if (-deltaX > 0 && newPosX > targetLeft) {
        newPosX = Math.max(0, Math.min(nw - newSize, targetLeft));
      }

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 8. TOP-RIGHT CORNER (NE)
    if (type === 'ne') {
      const candDelta = Math.max(deltaX, -deltaY);
      const desiredSize = initSizePx + candDelta;
      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));

      const targetTop = Math.max(0, Math.min(nh - minSizePx, initPosY + deltaY));
      const targetRight = Math.max(minSizePx, Math.min(nw, initPosX + initSizePx + deltaX));

      const anchorBottom = initPosY + initSizePx;
      let newPosX = initPosX;
      let newPosY = anchorBottom - newSize;

      if (newPosY < 0) {
        newPosY = 0;
      }
      if (newPosX + newSize > nw) {
        newPosX = Math.max(0, nw - newSize);
      }

      if (-deltaY > 0 && targetTop < newPosY) {
        newPosY = Math.max(0, Math.min(nh - newSize, targetTop));
      }
      if (deltaX > 0 && targetRight > newPosX + newSize) {
        newPosX = Math.max(0, Math.min(nw - newSize, targetRight - newSize));
      }

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }

    // 9. TOP-LEFT CORNER (NW)
    if (type === 'nw') {
      const candDelta = Math.max(-deltaX, -deltaY);
      const desiredSize = initSizePx + candDelta;
      const newSize = Math.max(minSizePx, Math.min(maxSizePx, desiredSize));

      const targetTop = Math.max(0, Math.min(nh - minSizePx, initPosY + deltaY));
      const targetLeft = Math.max(0, Math.min(nw - minSizePx, initPosX + deltaX));

      const anchorRight = initPosX + initSizePx;
      const anchorBottom = initPosY + initSizePx;
      let newPosX = anchorRight - newSize;
      let newPosY = anchorBottom - newSize;

      if (newPosX < 0) newPosX = 0;
      if (newPosY < 0) newPosY = 0;

      if (-deltaY > 0 && targetTop < newPosY) {
        newPosY = Math.max(0, Math.min(nh - newSize, targetTop));
      }
      if (-deltaX > 0 && targetLeft < newPosX) {
        newPosX = Math.max(0, Math.min(nw - newSize, targetLeft));
      }

      setCrop({
        x: newPosX / nw,
        y: newPosY / nh,
        width: newSize / nw,
        height: newSize / nh,
      });
      return;
    }
  }, [naturalSize]);

  // Keep latest reference for global listeners
  handlePointerMoveRef.current = handlePointerMove;

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  // Mouse wheel zooming for ultra-smooth square size adjustment
  const handleWheel = (e) => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    const nw = naturalSize.width;
    const nh = naturalSize.height;
    const maxSizePx = Math.min(nw, nh);
    const minSizePx = Math.min(24, maxSizePx);

    const currentSizePx = crop.width * nw;
    const zoomDelta = -Math.sign(e.deltaY) * Math.max(12, Math.round(maxSizePx * 0.04));
    const newSizePx = Math.max(minSizePx, Math.min(maxSizePx, currentSizePx + zoomDelta));
    if (newSizePx === currentSizePx) return;

    // Zoom centered around current crop center
    const currentCenterX = (crop.x + crop.width / 2) * nw;
    const currentCenterY = (crop.y + crop.height / 2) * nh;

    const newPosX = Math.max(0, Math.min(nw - newSizePx, currentCenterX - newSizePx / 2));
    const newPosY = Math.max(0, Math.min(nh - newSizePx, currentCenterY - newSizePx / 2));

    setCrop({
      x: newPosX / nw,
      y: newPosY / nh,
      width: newSizePx / nw,
      height: newSizePx / nh,
    });
  };

  // Global window listeners so fast touch/mouse movements never drop the drag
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

  // Reset to default centered square
  const handleReset = () => {
    if (naturalSize.width && naturalSize.height) {
      setCrop(getDefaultCrop(naturalSize.width, naturalSize.height));
    }
  };

  // Export cropped square image
  const handleSave = () => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;

    const nw = naturalSize.width;
    const nh = naturalSize.height;

    const safeCropW = Math.min(1, Math.max(0, crop.width));
    const safeCropH = Math.min(1, Math.max(0, crop.height));
    const safeCropX = Math.min(1 - safeCropW, Math.max(0, crop.x));
    const safeCropY = Math.min(1 - safeCropH, Math.max(0, crop.y));

    const sWidth = Math.min(nw, Math.round(safeCropW * nw));
    const sHeight = Math.min(nh, Math.round(safeCropH * nh));
    const squareSidePx = Math.max(10, Math.min(sWidth, sHeight));

    const sx = Math.max(0, Math.min(nw - squareSidePx, Math.round(safeCropX * nw)));
    const sy = Math.max(0, Math.min(nh - squareSidePx, Math.round(safeCropY * nh)));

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
      ctx.drawImage(img, sx, sy, squareSidePx, squareSidePx, 0, 0, outSize, outSize);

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
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-white tracking-wide">
              Cover View
            </h3>
            <span className="text-[10px] font-semibold uppercase tracking-wider bg-[#70D100]/20 text-[#70D100] px-2 py-0.5 rounded-full border border-[#70D100]/30">
              Square Card
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/60 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer text-sm font-bold"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Viewport: Full unclipped image with ample breathing room for handles */}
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
                  background: `rgba(0, 0, 0, 0.65)`,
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

              {/* Movable & Resizable 1:1 Square Crop Box */}
              <div
                onMouseDown={(e) => handlePointerDown('move', e)}
                onTouchStart={(e) => handlePointerDown('move', e)}
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                className="absolute border-2 border-[#70D100] cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.7),0_0_15px_rgba(112,209,0,0.4)] flex items-center justify-center group touch-none"
              >
                {/* Rule of thirds grid lines inside the square box */}
                <div className="absolute inset-0 pointer-events-none opacity-40 grid grid-cols-3 grid-rows-3">
                  <div className="border-r border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div />
                </div>

                {/* 4 Corner Resize Handles */}
                {/* Top-Left NW */}
                <div
                  onMouseDown={(e) => handlePointerDown('nw', e)}
                  onTouchStart={(e) => handlePointerDown('nw', e)}
                  className="absolute -top-3.5 -left-3.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize (Top-Left)"
                >
                  <div className="w-3.5 h-3.5 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Top-Right NE */}
                <div
                  onMouseDown={(e) => handlePointerDown('ne', e)}
                  onTouchStart={(e) => handlePointerDown('ne', e)}
                  className="absolute -top-3.5 -right-3.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize (Top-Right)"
                >
                  <div className="w-3.5 h-3.5 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Right SE */}
                <div
                  onMouseDown={(e) => handlePointerDown('se', e)}
                  onTouchStart={(e) => handlePointerDown('se', e)}
                  className="absolute -bottom-3.5 -right-3.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize (Bottom-Right)"
                >
                  <div className="w-3.5 h-3.5 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Left SW */}
                <div
                  onMouseDown={(e) => handlePointerDown('sw', e)}
                  onTouchStart={(e) => handlePointerDown('sw', e)}
                  className="absolute -bottom-3.5 -left-3.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize (Bottom-Left)"
                >
                  <div className="w-3.5 h-3.5 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* 4 Edge Handles for extending freely in any direction */}
                {/* Top Edge N */}
                <div
                  onMouseDown={(e) => handlePointerDown('n', e)}
                  onTouchStart={(e) => handlePointerDown('n', e)}
                  className="absolute -top-3 left-1/2 -translate-x-1/2 w-10 h-6 flex items-center justify-center cursor-ns-resize z-20 touch-none"
                  title="Extend Top"
                >
                  <div className="w-5 h-2 bg-white border border-[#70D100] rounded-full shadow-md pointer-events-none" />
                </div>

                {/* Bottom Edge S */}
                <div
                  onMouseDown={(e) => handlePointerDown('s', e)}
                  onTouchStart={(e) => handlePointerDown('s', e)}
                  className="absolute -bottom-3 left-1/2 -translate-x-1/2 w-10 h-6 flex items-center justify-center cursor-ns-resize z-20 touch-none"
                  title="Extend to Full Bottom"
                >
                  <div className="w-5 h-2 bg-white border border-[#70D100] rounded-full shadow-md pointer-events-none" />
                </div>

                {/* Left Edge W */}
                <div
                  onMouseDown={(e) => handlePointerDown('w', e)}
                  onTouchStart={(e) => handlePointerDown('w', e)}
                  className="absolute top-1/2 -left-3 -translate-y-1/2 w-6 h-10 flex items-center justify-center cursor-ew-resize z-20 touch-none"
                  title="Extend Left"
                >
                  <div className="w-2 h-5 bg-white border border-[#70D100] rounded-full shadow-md pointer-events-none" />
                </div>

                {/* Right Edge E */}
                <div
                  onMouseDown={(e) => handlePointerDown('e', e)}
                  onTouchStart={(e) => handlePointerDown('e', e)}
                  className="absolute top-1/2 -right-3 -translate-y-1/2 w-6 h-10 flex items-center justify-center cursor-ew-resize z-20 touch-none"
                  title="Extend Right"
                >
                  <div className="w-2 h-5 bg-white border border-[#70D100] rounded-full shadow-md pointer-events-none" />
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
