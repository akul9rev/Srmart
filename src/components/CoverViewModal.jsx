import React, { useState, useRef, useEffect, useCallback } from 'react';

/**
 * CoverViewModal
 * Displays the entire image, with a 1:1 square crop window indicating exactly
 * how much of the image is occupied by the marketplace card.
 * - By default: Centered 1:1 crop window sized to fit our square card.
 * - Movement: User can drag and move the window anywhere across the full image.
 * - Sizing restriction: CANNOT be increased larger than default card window size.
 * - Reduction: Can be reduced down to a healthy minimum limit (40%).
 * - Zero fluff / no excessive text: Simple, clean, robust.
 */
export default function CoverViewModal({
  isOpen,
  imageUrl,
  onClose,
  onSave,
}) {
  const [imageLoaded, setImageLoaded] = useState(false);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });

  // Normalized crop window { x: 0..1, y: 0..1, width: 0..1, height: 0..1 }
  // Both width and height are in fraction of image natural width and height.
  // In pixel terms: cropPxWidth === cropPxHeight (always 1:1 square).
  const [crop, setCrop] = useState(null);

  // Size scale factor from 0.4 (40% healthy min) to 1.0 (100% max allowed)
  const [scaleFactor, setScaleFactor] = useState(1.0);

  const containerRef = useRef(null);
  const imgRef = useRef(null);
  const dragStateRef = useRef(null);

  // Calculate default 1:1 square crop for natural dimensions
  const getDefaultCrop = useCallback((nw, nh, scale = 1.0) => {
    if (!nw || !nh) return { x: 0, y: 0, width: 1, height: 1 };
    const maxSquarePx = Math.min(nw, nh);
    const squarePx = maxSquarePx * Math.max(0.4, Math.min(1.0, scale));

    const normW = squarePx / nw;
    const normH = squarePx / nh;

    // Centered initially
    const normX = (1 - normW) / 2;
    const normY = (1 - normH) / 2;

    return { x: normX, y: normY, width: normW, height: normH };
  }, []);

  // Initialize on open
  useEffect(() => {
    if (isOpen && imageUrl) {
      setImageLoaded(false);
      setScaleFactor(1.0);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
        setCrop(getDefaultCrop(img.naturalWidth, img.naturalHeight, 1.0));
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
  }, [isOpen, imageUrl, getDefaultCrop]);

  // Handle scale factor change (can reduce down to 40%, but CANNOT exceed 100%)
  const handleScaleChange = (newScale) => {
    const clampedScale = Math.max(0.4, Math.min(1.0, newScale));
    setScaleFactor(clampedScale);

    if (!naturalSize.width || !naturalSize.height || !crop) return;
    const nw = naturalSize.width;
    const nh = naturalSize.height;
    const maxSquarePx = Math.min(nw, nh);
    const newSquarePx = maxSquarePx * clampedScale;

    const newNormW = newSquarePx / nw;
    const newNormH = newSquarePx / nh;

    // Keep current center if possible, otherwise clamp to image bounds
    const centerX = crop.x + crop.width / 2;
    const centerY = crop.y + crop.height / 2;

    let newX = centerX - newNormW / 2;
    let newY = centerY - newNormH / 2;

    newX = Math.max(0, Math.min(1 - newNormW, newX));
    newY = Math.max(0, Math.min(1 - newNormH, newY));

    setCrop({
      x: newX,
      y: newY,
      width: newNormW,
      height: newNormH,
    });
  };

  // Dragging the crop window across the image
  const handlePointerDown = (e) => {
    if (!crop || !imgRef.current) return;
    e.preventDefault();
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    dragStateRef.current = {
      startX: clientX,
      startY: clientY,
      initCropX: crop.x,
      initCropY: crop.y,
    };
  };

  const handlePointerMove = (e) => {
    if (!dragStateRef.current || !imgRef.current || !crop) return;
    const clientX = e.clientX ?? e.touches?.[0]?.clientX;
    const clientY = e.clientY ?? e.touches?.[0]?.clientY;
    if (clientX === undefined || clientY === undefined) return;

    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const deltaX = (clientX - dragStateRef.current.startX) / rect.width;
    const deltaY = (clientY - dragStateRef.current.startY) / rect.height;

    // Strict boundary restriction: Window must stay completely inside the image
    const minX = 0;
    const maxX = 1 - crop.width;
    const minY = 0;
    const maxY = 1 - crop.height;

    const newX = Math.max(minX, Math.min(maxX, dragStateRef.current.initCropX + deltaX));
    const newY = Math.max(minY, Math.min(maxY, dragStateRef.current.initCropY + deltaY));

    setCrop((prev) => ({
      ...prev,
      x: newX,
      y: newY,
    }));
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  const handleReset = () => {
    setScaleFactor(1.0);
    if (naturalSize.width && naturalSize.height) {
      setCrop(getDefaultCrop(naturalSize.width, naturalSize.height, 1.0));
    }
  };

  // Save the cropped square cover
  const handleSave = () => {
    if (!crop || !naturalSize.width || !naturalSize.height) return;

    const nw = naturalSize.width;
    const nh = naturalSize.height;

    // Source rect in natural pixels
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

      onSave(dataUrl, { crop, scaleFactor });
      onClose();
    };
    img.onerror = () => {
      onSave(imageUrl, { crop, scaleFactor });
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

        {/* Viewport: Full image with interactive restricted square crop window */}
        <div 
          ref={containerRef}
          className="relative w-full h-[52vh] sm:h-[58vh] bg-black/95 flex items-center justify-center p-3 overflow-hidden"
          onMouseMove={handlePointerMove}
          onTouchMove={handlePointerMove}
        >
          {imageLoaded && crop ? (
            <div className="relative max-w-full max-h-full inline-block">
              {/* Full Image Displayed Unclipped */}
              <img
                ref={imgRef}
                src={imageUrl}
                alt="Full Cover View"
                draggable={false}
                className="max-w-full max-h-[50vh] sm:max-h-[56vh] object-contain block pointer-events-none"
              />

              {/* Darkened overlay outside the crop window */}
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

              {/* Movable Square Crop Window */}
              <div
                onMouseDown={handlePointerDown}
                onTouchStart={handlePointerDown}
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                className="absolute border-2 border-[#70D100] cursor-move shadow-[0_0_0_1px_rgba(0,0,0,0.5),0_0_15px_rgba(112,209,0,0.4)] flex items-center justify-center group touch-none"
              >
                {/* Rule of thirds grid lines inside the square window */}
                <div className="absolute inset-0 pointer-events-none opacity-40 grid grid-cols-3 grid-rows-3">
                  <div className="border-r border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-r border-b border-white/50" />
                  <div className="border-b border-white/50" />
                  <div className="border-r border-white/50" />
                  <div className="border-r border-white/50" />
                  <div />
                </div>

                {/* Corner accents */}
                <span className="absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-white pointer-events-none" />
                <span className="absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-white pointer-events-none" />
                <span className="absolute bottom-0 left-0 w-3 h-3 border-b-2 border-l-2 border-white pointer-events-none" />
                <span className="absolute bottom-0 right-0 w-3 h-3 border-b-2 border-r-2 border-white pointer-events-none" />

                {/* Drag hint badge */}
                <div className="bg-black/70 backdrop-blur-xs text-white/90 text-[10px] font-mono font-medium px-2 py-0.5 rounded-md pointer-events-none border border-white/10 shadow">
                  Drag to move
                </div>
              </div>
            </div>
          ) : (
            <div className="text-white/40 text-xs font-mono">Loading image...</div>
          )}
        </div>

        {/* Minimal Controls: Window Size Reduction Slider */}
        <div className="px-5 py-3 bg-[#0c0e09] border-t border-white/10 flex flex-col gap-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-white/70 font-medium">Window Size</span>
            <span className="text-[#70D100] font-mono font-bold text-xs">
              {Math.round(scaleFactor * 100)}% {scaleFactor >= 1.0 ? '(Max Card Size)' : ''}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[10px] text-white/40 font-mono">Min 40%</span>
            <input
              type="range"
              min="0.4"
              max="1.0"
              step="0.02"
              value={scaleFactor}
              onChange={(e) => handleScaleChange(parseFloat(e.target.value))}
              className="flex-1 accent-[#70D100] cursor-pointer h-1.5 bg-white/15 rounded-lg appearance-none"
              title="Reduce crop window size (cannot exceed default card size)"
            />
            <span className="text-[10px] text-[#70D100] font-mono font-bold">100%</span>
          </div>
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
