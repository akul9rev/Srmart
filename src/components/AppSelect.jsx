import React, { useState, useRef, useEffect } from 'react';

export default function AppSelect({
  value,
  onChange,
  options = [],
  placeholder = 'Select option...',
  className = '',
  size = 'md',
  error = false,
  id,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const triggerRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  // Normalize options to array of { value, label }
  const normalizedOptions = options.map((opt) => {
    if (typeof opt === 'object' && opt !== null) {
      return { value: opt.value, label: opt.label ?? opt.value };
    }
    return { value: opt, label: opt };
  });

  const selectedOpt = normalizedOptions.find((opt) => String(opt.value) === String(value));
  const displayLabel = selectedOpt ? selectedOpt.label : (value || placeholder);

  const isSmall = size === 'sm';

  return (
    <div className={`relative w-full ${className}`} ref={dropdownRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`w-full flex items-center justify-between text-left transition-colors cursor-pointer outline-none ${
          isSmall
            ? 'bg-black border border-white/15 rounded-xl px-3 py-2 text-xs text-white'
            : 'bg-[#171914] border rounded-xl px-4 py-3 text-sm text-white'
        } ${
          error
            ? 'border-red-500'
            : isOpen
            ? 'border-[#70D100] ring-2 ring-[#70D100]/25'
            : 'border-white/15 hover:border-white/30'
        }`}
      >
        <span className={`truncate ${!selectedOpt && !value ? 'text-white/40' : 'text-white'}`}>
          {displayLabel}
        </span>
        <svg
          width="12"
          height="8"
          viewBox="0 0 12 8"
          fill="none"
          className={`shrink-0 ml-2 text-white/50 transition-transform duration-200 ${
            isOpen ? 'rotate-180 text-[#70D100]' : ''
          }`}
        >
          <path
            d="M1.5 2L6 6.5L10.5 2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>

      {isOpen && (
        <div className="absolute left-0 right-0 top-full mt-1.5 z-50 max-h-60 overflow-y-auto no-scrollbar bg-[#161813] border border-white/20 rounded-2xl shadow-[0_15px_35px_rgba(0,0,0,0.85)] p-1.5 space-y-0.5 backdrop-blur-xl animate-fadeIn">
          {normalizedOptions.map((opt) => {
            const isSelected = String(opt.value) === String(value);
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  if (typeof onChange === 'function') onChange(opt.value);
                  setIsOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-xs sm:text-sm transition-all flex items-center justify-between cursor-pointer ${
                  isSelected
                    ? 'bg-[#70D100]/20 text-[#70D100] font-semibold'
                    : 'text-white/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="truncate pr-2">{opt.label}</span>
                {isSelected && <span className="text-[#70D100] font-bold text-xs shrink-0">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
