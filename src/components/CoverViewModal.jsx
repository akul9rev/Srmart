import React, { useState, useRef, useEffect } from 'react';

/**
 * CoverViewModal
 * A clean, simple modal to adjust how the listing cover photo appears inside the marketplace card.
 * - Restricted to the exact 1:1 square dimensions of the marketplace card.
 * - Size slider: can reduce size down to 60%, but CANNOT increase beyond 100% (default 100%).
 * - Sliding / Panning: user can drag or slide position inside the card boundaries.
 * - Default size & position are applied if user doesn't adjust.
 */
export default function CoverViewModal({
  isOpen,
  imageUrl,
  initialConfig = null,
  onClose,
  onSave,
}) {
  // Scale range: 60% (0.6) to 100% (1.0) - strictly capped at 1.0 (cannot increase)
  const [scale, setScale] = useState(initialConfig?.scale || 1.0);
  // Position offsets: -50% to +50%
  const [offsetX, setOffsetX] = useState(initialConfig?.offsetX || 0);
  const [offsetY, setOffsetY] = useState(initialConfig?.offsetY || 0);
  const [isProcessing, setIsProcessing] = useState(false);

  const containerRef = useRef(null);
  const imgRef = useRef(null);
  const dragStartRef = useRef(null);

  // Sync initial config on open
  useEffect(() => {
    if (isOpen) {
      setScale(initialConfig?.scale || 1.0);
      setOffsetX(initialConfig?.offsetX || 0);
      setOffsetY(initialConfig?.offsetY || 0);
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen, initialConfig]);

  if (!isOpen || !imageUrl) return null;

  // Handle direct dragging on the picture
  const handlePointerDown = (clientX, clientY) => {
    dragStartRef.current = {
      startX: clientX,
      startY: clientY,
      initOffsetX: offsetX,
      initOffsetY: offsetY,
    };
  };

  const handlePointerMove = (clientX, clientY) => {
    if (!dragStartRef.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const dx = ((clientX - dragStartRef.current.startX) / rect.width) * 100;
    const dy = ((clientY - dragStartRef.current.startY) / rect.height) * 100;

    // Restrict pan offset based on current scale
    const maxPan = 40;
    setOffsetX(Math.max(-maxPan, Math.min(maxPan, dragStartRef.current.initOffsetX + dx)));
    setOffsetY(Math.max(-maxPan, Math.min(maxPan, dragStartRef.current.initOffsetY + dy)));
  };

  const handlePointerUp = () => {
    dragStartRef.current = null;
  };

  const handleReset = () => {
    setScale(1.0);
    setOffsetX(0);
    setOffsetY(0);
  };

  // Generate framed square canvas export on save
  const handleSave = async () => {
    setIsProcessing(true);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const outSize = 1000;
        const canvas = document.createElement('canvas');
        canvas.width = outSize;
        canvas.height = outSize;
        const ctx = canvas.getContext('2d');

        // Card background matching marketplace card
        ctx.fillStyle = '#12140f';
        ctx.fillRect(0, 0, outSize, outSize);

        const nw = img.naturalWidth;
        const nh = img.naturalHeight;

        // Base cover scale
        const baseScale = Math.max(outSize / nw, outSize / nh);
        const drawW = nw * baseScale * scale;
        const drawH = nh * baseScale * scale;

        const panPxX = (offsetX / 100) * outSize;
        const panPxY = (offsetY / 100) * outSize;

        const drawX = (outSize - drawW) / 2 + panPxX;
        const drawY = (outSize - drawH) / 2 + panPxY;

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, drawX, drawY, drawW, drawH);

        let dataUrl = canvas.toDataURL('image/webp', 0.9);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        }

        onSave(dataUrl, { scale, offsetX, offsetY });
        onClose();
        setIsProcessing(false);
      };
      img.onerror = () => {
        onSave(imageUrl, { scale, offsetX, offsetY });
        onClose();
        setIsProcessing(false);
      };
      img.src = imageUrl;
    } catch (e) {
      console.error('Error generating cover view:', e);
      setIsProcessing(false);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-200">
      <div 
        className="w-full max-w-[420px] bg-[#0d0f09] border border-white/15 rounded-[24px] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <span>Cover View</span>
              <span className="text-[10px] font-semibold uppercase tracking-wider bg-[#70D100]/20 text-[#70D100] px-2 py-0.5 rounded-full border border-[#70D100]/30">
                Card Preview
              </span>
            </h3>
            <p className="text-[11px] text-white/50">
              Adjust how this photo displays on marketplace cards
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-white/50 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer text-base"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        {/* Center: Exact Marketplace Card Preview with Draggable Image */}
        <div className="p-5 flex flex-col items-center select-none bg-[#080906]">
          <div
            ref={containerRef}
            onMouseDown={(e) => {
              e.preventDefault();
              handlePointerDown(e.clientX, e.clientY);
            }}
            onMouseMove={(e) => {
              if (dragStartRef.current) {
                handlePointerMove(e.clientX, e.clientY);
              }
            }}
            onMouseUp={handlePointerUp}
            onMouseLeave={handlePointerUp}
            onTouchStart={(e) => {
              if (e.touches[0]) {
                handlePointerDown(e.touches[0].clientX, e.touches[0].clientY);
              }
            }}
            onTouchMove={(e) => {
              if (dragStartRef.current && e.touches[0]) {
                e.preventDefault();
                handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
              }
            }}
            onTouchEnd={handlePointerUp}
            className="w-60 h-60 sm:w-68 sm:h-68 aspect-square rounded-[18px] bg-[#12140f] border-2 border-white/20 shadow-2xl overflow-hidden relative flex items-center justify-center cursor-grab active:cursor-grabbing touch-none"
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt="Cover view"
              draggable={false}
              style={{
                transform: `scale(${scale}) translate(${offsetX}%, ${offsetY}%)`,
                transition: dragStartRef.current ? 'none' : 'transform 0.15s ease-out',
              }}
              className="w-full h-full object-cover select-none pointer-events-none"
            />

            {/* Subtle Pan Hint Overlay */}
            <div className="absolute bottom-2 right-2 bg-black/60 backdrop-blur-xs px-2 py-0.5 rounded-md text-[10px] text-white/60 font-mono pointer-events-none">
              Drag to slide
            </div>
          </div>
        </div>

        {/* Sliders & Controls */}
        <div className="px-5 py-3.5 space-y-3.5 bg-[#0d0f09] border-t border-white/10">
          {/* Size Slider: 60% to 100% */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-white/70 font-medium flex items-center gap-1.5">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="11" cy="11" r="8"/>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
                Picture Size
              </span>
              <span className="text-[#70D100] font-mono font-bold text-xs">
                {Math.round(scale * 100)}%
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="text-[10px] text-white/40 font-mono">60%</span>
              <input
                type="range"
                min="0.6"
                max="1.0"
                step="0.01"
                value={scale}
                onChange={(e) => setScale(parseFloat(e.target.value))}
                className="flex-1 accent-[#70D100] cursor-pointer h-1.5 bg-white/15 rounded-lg appearance-none"
              />
              <span className="text-[10px] text-white/40 font-mono">100%</span>
            </div>
          </div>

          {/* Horizontal Position / Slide Slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-white/70 font-medium flex items-center gap-1.5">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="15 18 9 12 15 6"/>
                </svg>
                Slide Horizontal
              </span>
              <span className="text-white/50 font-mono text-[11px]">
                {offsetX === 0 ? 'Center' : `${offsetX > 0 ? '+' : ''}${Math.round(offsetX)}%`}
              </span>
            </div>
            <input
              type="range"
              min="-35"
              max="35"
              step="1"
              value={offsetX}
              onChange={(e) => setOffsetX(parseFloat(e.target.value))}
              className="w-full accent-[#70D100] cursor-pointer h-1.5 bg-white/15 rounded-lg appearance-none"
            />
          </div>

          {/* Vertical Position / Slide Slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-white/70 font-medium flex items-center gap-1.5">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polyline points="18 15 12 9 6 15"/>
                </svg>
                Slide Vertical
              </span>
              <span className="text-white/50 font-mono text-[11px]">
                {offsetY === 0 ? 'Center' : `${offsetY > 0 ? '+' : ''}${Math.round(offsetY)}%`}
              </span>
            </div>
            <input
              type="range"
              min="-35"
              max="35"
              step="1"
              value={offsetY}
              onChange={(e) => setOffsetY(parseFloat(e.target.value))}
              className="w-full accent-[#70D100] cursor-pointer h-1.5 bg-white/15 rounded-lg appearance-none"
            />
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-white/10 bg-[#0d0f09]">
          <button
            type="button"
            onClick={handleReset}
            className="text-white/60 hover:text-white text-xs font-medium px-2.5 py-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            Reset Default
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              className="px-3.5 py-1.5 text-xs text-white/70 hover:text-white hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isProcessing}
              className="px-5 py-1.5 bg-[#70D100] hover:bg-[#5eb000] text-black text-xs font-bold rounded-lg transition-all cursor-pointer shadow active:scale-95 disabled:opacity-50"
            >
              {isProcessing ? 'Saving...' : 'Set Cover'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
