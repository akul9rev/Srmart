import React, { useState, useRef, useEffect, useCallback } from 'react';

/**
 * CoverViewModal
 * Standard 1:1 square crop on the full image:
 * - Full unclipped image is displayed with a dimmed outer overlay.
 * - By default: Centered 1:1 square crop window showing card occupancy.
 * - Drag inside the square window to move it around.
 * - Drag any of the 4 corner handles (NW, NE, SE, SW) to resize the square.
 * - Strict restrictions:
 *   - Strictly 1:1 aspect ratio.
 *   - Cannot exceed image boundaries or maximum card size.
 *   - Can be reduced down to a healthy minimum limit (25% of image dimension).
 * - Zero extra slider fluff: standard crop square behavior used everywhere.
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

  // Normalized crop { x, y, width, height } where width & height in pixels are equal
  const [crop, setCrop] = useState(null);

  const imgRef = useRef(null);
  const dragStateRef = useRef(null);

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

  // Initialize on open: restore saved preference if exists, otherwise show default
  useEffect(() => {
    if (isOpen && imageUrl) {
      setImageLoaded(false);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });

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
          const safeW = Math.min(1, Math.max(0.1, savedCrop.width));
          const safeH = Math.min(1, Math.max(0.1, savedCrop.height));
          const safeX = Math.max(0, Math.min(1 - safeW, savedCrop.x));
          const safeY = Math.max(0, Math.min(1 - safeH, savedCrop.y));
          setCrop({
            x: safeX,
            y: safeY,
            width: safeW,
            height: safeH,
          });
        } else {
          setCrop(getDefaultCrop(img.naturalWidth, img.naturalHeight));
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

  // Pointer drag handling: supports moving AND corner resizing
  const startDrag = (handleType, clientX, clientY) => {
    if (!crop || !imgRef.current) return;
    dragStateRef.current = {
      type: handleType, // 'move' | 'nw' | 'ne' | 'se' | 'sw'
      startX: clientX,
      startY: clientY,
      initCrop: { ...crop },
    };
  };

  const handlePointerDownMove = (e) => {
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    e.stopPropagation();
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;
    startDrag('move', clientX, clientY);
  };

  const handlePointerDownCorner = (handleType, e) => {
    if (e.cancelable) {
      try { e.preventDefault(); } catch (err) {}
    }
    e.stopPropagation();
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;
    startDrag(handleType, clientX, clientY);
  };

  // Allows user to tap or drag anywhere on the photo outside the crop box to center/slide the box there
  const handleContainerPointerDown = (e) => {
    if (!crop || !imgRef.current) return;
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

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
      };
    }
  };

  const handlePointerMove = (e) => {
    if (!dragStateRef.current || !imgRef.current || !crop) return;
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const { type, startX, startY, initCrop } = dragStateRef.current;
    const nw = naturalSize.width;
    const nh = naturalSize.height;
    if (!nw || !nh) return;

    const minSquarePx = Math.min(nw, nh) * 0.25; // Healthy lower limit (25%)
    const maxSquarePx = Math.min(nw, nh);        // Cannot exceed full photo dimension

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

    // Current pointer position in natural image pixels
    const pointerImgX = ((clientX - rect.left) / rect.width) * nw;
    const pointerImgY = ((clientY - rect.top) / rect.height) * nh;

    if (type === 'se') {
      const anchorX = initCrop.x;
      const anchorY = initCrop.y;
      const candW = pointerImgX - anchorX * nw;
      const candH = pointerImgY - anchorY * nh;

      let newSizePx = Math.max(candW, candH);
      const maxAllowed = Math.min(nw - anchorX * nw, nh - anchorY * nh, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newW = newSizePx / nw;
      const newH = newSizePx / nh;
      setCrop({
        x: anchorX,
        y: anchorY,
        width: newW,
        height: newH,
      });
    } else if (type === 'nw') {
      const anchorRightPx = (initCrop.x + initCrop.width) * nw;
      const anchorBottomPx = (initCrop.y + initCrop.height) * nh;
      const candW = anchorRightPx - pointerImgX;
      const candH = anchorBottomPx - pointerImgY;

      let newSizePx = Math.max(candW, candH);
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
    } else if (type === 'ne') {
      const anchorLeftPx = initCrop.x * nw;
      const anchorBottomPx = (initCrop.y + initCrop.height) * nh;
      const candW = pointerImgX - anchorLeftPx;
      const candH = anchorBottomPx - pointerImgY;

      let newSizePx = Math.max(candW, candH);
      const maxAllowed = Math.min(nw - anchorLeftPx, anchorBottomPx, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newY = (anchorBottomPx - newSizePx) / nh;
      setCrop({
        x: anchorLeftPx / nw,
        y: Math.max(0, newY),
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
    } else if (type === 'sw') {
      const anchorRightPx = (initCrop.x + initCrop.width) * nw;
      const anchorTopPx = initCrop.y * nh;
      const candW = anchorRightPx - pointerImgX;
      const candH = pointerImgY - anchorTopPx;

      let newSizePx = Math.max(candW, candH);
      const maxAllowed = Math.min(anchorRightPx, nh - anchorTopPx, maxSquarePx);
      newSizePx = Math.max(minSquarePx, Math.min(maxAllowed, newSizePx));

      const newX = (anchorRightPx - newSizePx) / nw;
      setCrop({
        x: Math.max(0, newX),
        y: anchorTopPx / nh,
        width: newSizePx / nw,
        height: newSizePx / nh,
      });
    }
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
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
      handlePointerMove(e);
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
  }, [naturalSize]);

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

    const sx = crop.x * nw;
    const sy = crop.y * nh;
    const sWidth = crop.width * nw;
    const sHeight = crop.height * nh;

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
      ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, outSize, outSize);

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

        {/* Viewport: Full image with interactive movable and resizable square crop box */}
        <div
          className="relative w-full h-[58vh] sm:h-[64vh] bg-black/95 flex items-center justify-center p-3 overflow-hidden"
          onMouseMove={handlePointerMove}
          onTouchMove={handlePointerMove}
        >
          {imageLoaded && crop ? (
            <div
              className="relative max-w-full max-h-full inline-block cursor-pointer select-none"
              onMouseDown={handleContainerPointerDown}
              onTouchStart={handleContainerPointerDown}
            >
              {/* Full Image Displayed Unclipped */}
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Full Cover View"
                draggable={false}
                className="max-w-full max-h-[56vh] sm:max-h-[62vh] object-contain block pointer-events-none select-none"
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

              {/* Movable & Resizable Square Crop Box */}
              <div
                onMouseDown={handlePointerDownMove}
                onTouchStart={handlePointerDownMove}
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                className="absolute border-2 border-[#70D100] cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.6),0_0_15px_rgba(112,209,0,0.35)] flex items-center justify-center group touch-none"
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

                {/* 4 Standard Corner Resize Handles */}
                {/* Top-Left */}
                <div
                  onMouseDown={(e) => handlePointerDownCorner('nw', e)}
                  onTouchStart={(e) => handlePointerDownCorner('nw', e)}
                  className="absolute -top-3.5 -left-3.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize square"
                >
                  <div className="w-3 h-3 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Top-Right */}
                <div
                  onMouseDown={(e) => handlePointerDownCorner('ne', e)}
                  onTouchStart={(e) => handlePointerDownCorner('ne', e)}
                  className="absolute -top-3.5 -right-3.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize square"
                >
                  <div className="w-3 h-3 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Right */}
                <div
                  onMouseDown={(e) => handlePointerDownCorner('se', e)}
                  onTouchStart={(e) => handlePointerDownCorner('se', e)}
                  className="absolute -bottom-3.5 -right-3.5 w-7 h-7 flex items-center justify-center cursor-nwse-resize z-20 touch-none"
                  title="Resize square"
                >
                  <div className="w-3 h-3 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
                </div>

                {/* Bottom-Left */}
                <div
                  onMouseDown={(e) => handlePointerDownCorner('sw', e)}
                  onTouchStart={(e) => handlePointerDownCorner('sw', e)}
                  className="absolute -bottom-3.5 -left-3.5 w-7 h-7 flex items-center justify-center cursor-nesw-resize z-20 touch-none"
                  title="Resize square"
                >
                  <div className="w-3 h-3 bg-white border-2 border-[#70D100] rounded-sm shadow-md pointer-events-none" />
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
