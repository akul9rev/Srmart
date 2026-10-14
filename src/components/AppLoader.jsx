import React from 'react';

export default function AppLoader({ message = 'Campus Marketplace' }) {
  return (
    <div className="fixed inset-0 h-[100vh] h-[100dvh] bg-[#000000] flex flex-col items-center justify-center z-[99999] select-none font-supreme">
      {/* Ambient Radial Glow */}
      <div className="absolute w-72 h-72 rounded-full bg-[#70D100]/15 blur-3xl pointer-events-none animate-pulse" />

      {/* Cart Container with Glowing Green Spinner Ring */}
      <div className="relative w-28 h-28 flex items-center justify-center">
        {/* Animated Green Circle SVG Ring */}
        <svg
          className="absolute inset-0 w-full h-full animate-spin"
          style={{ animationDuration: '1.4s' }}
          viewBox="0 0 100 100"
        >
          {/* Faint Background Track */}
          <circle
            cx="50"
            cy="50"
            r="44"
            fill="none"
            stroke="rgba(255, 255, 255, 0.08)"
            strokeWidth="3"
          />
          {/* Dynamic Green Loading Arc */}
          <circle
            cx="50"
            cy="50"
            r="44"
            fill="none"
            stroke="#70D100"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray="276"
            strokeDashoffset="190"
            style={{ filter: 'drop-shadow(0 0 10px rgba(112, 209, 0, 0.8))' }}
          />
        </svg>

        {/* Center Cart Badge */}
        <div className="w-[72px] h-[72px] rounded-full bg-[rgba(14,14,14,0.95)] border border-white/15 flex items-center justify-center shadow-[0_8px_25px_rgba(0,0,0,0.6)] relative z-10">
          <img
            src="data:image/png;base64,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"
            alt=""
            className="w-11 h-11 object-contain drop-shadow-md"
          />
        </div>
      </div>

      {/* Text Branding */}
      <div className="mt-6 text-center relative z-10 space-y-1">
        <h2 className="font-unica text-2xl tracking-widest text-white uppercase leading-none">
          SR<span className="text-[#70D100]">MART</span>
        </h2>
        <p className="text-[11px] font-mono tracking-widest uppercase text-white/50">
          {message}
        </p>
      </div>
    </div>
  );
}
