import React from 'react';

interface FluxoraLogoProps {
  className?: string;
}

/**
 * Original abstract transformation symbol for FLUXORA:
 * Two interlocking angular-to-fluid flux ribbons converging across a central pivot,
 * representing format transformation in motion.
 */
export function FluxoraLogo({ className = 'w-8 h-8' }: FluxoraLogoProps) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="fluxora-grad-a" x1="4" y1="6" x2="32" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="#3B82F6" />
        </linearGradient>
        <linearGradient id="fluxora-grad-b" x1="30" y1="6" x2="6" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
      </defs>
      <rect
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="9"
        className="fill-[#0B1222] stroke-violet-500/30"
        strokeWidth="1"
      />
      {/* Upper angular input vector morphing into orbital arc */}
      <path
        d="M9 12.5L15.5 7.5H26.5C24.5 11.2 21.8 13.8 18 15.2C14.8 16.4 12.2 16.5 9 12.5Z"
        fill="url(#fluxora-grad-a)"
      />
      {/* Lower inverse transformation ribbon */}
      <path
        d="M27 23.5L20.5 28.5H9.5C11.5 24.8 14.2 22.2 18 20.8C21.2 19.6 23.8 19.5 27 23.5Z"
        fill="url(#fluxora-grad-b)"
      />
      {/* Central transformation nexus */}
      <path
        d="M12 18C15 15.8 21 20.2 24 18"
        stroke="#E2E8F0"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <circle cx="18" cy="18" r="2.1" fill="#F8FAFC" />
    </svg>
  );
}
