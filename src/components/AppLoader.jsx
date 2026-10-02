import React from 'react';

export default function AppLoader({ message = 'Loading Campus Marketplace...' }) {
  return (
    <div className="fixed inset-0 bg-[#0f110d] flex flex-col items-center justify-center z-[99999] select-none font-supreme">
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
        <div className="w-[72px] h-[72px] rounded-full bg-[#141611]/95 border border-white/15 flex items-center justify-center shadow-[0_8px_25px_rgba(0,0,0,0.6)] relative z-10">
          <img
            src="/images/logo-icon-white.png"
            alt="SRMART"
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
