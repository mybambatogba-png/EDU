import React from 'react';

interface EdukaLogoProps {
  size?: number;
  showWordmark?: boolean;
}

export const EdukaLogo: React.FC<EdukaLogoProps> = ({size = 34, showWordmark = true}) => {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0 drop-shadow-xs"
      >
        {/* Rounded Emerald Crest Backdrop */}
        <rect width="64" height="64" rx="16" fill="#0E6B3D" />

        {/* Orange QR Finder Corners */}
        <path
          d="M11 20V11H20M44 11H53V20M11 44V53H20M44 53H53V44"
          stroke="#EA580C"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Shield Outline */}
        <path
          d="M32 13L48 19.5V33.5C48 43.2 41.2 50.6 32 54C22.8 50.6 16 43.2 16 33.5V19.5L32 13Z"
          fill="#0B5731"
          stroke="#FFFFFF"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />

        {/* Inner Orange Shield Accent */}
        <path
          d="M32 17L44.5 22V33C44.5 40.5 39.2 46.5 32 49.5C24.8 46.5 19.5 40.5 19.5 33V22L32 17Z"
          stroke="#EA580C"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />

        {/* Stylized Graduation Cap */}
        <path d="M32 21L43 26.2L32 31.4L21 26.2L32 21Z" fill="#FFFFFF" />
        <path
          d="M25.5 28.8V33.2C25.5 34.8 28.4 36.2 32 36.2C35.6 36.2 38.5 34.8 38.5 33.2V28.8"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path d="M22.5 27V33.5" stroke="#EA580C" strokeWidth="1.8" strokeLinecap="round" />

        {/* Open Book Base */}
        <path
          d="M23 41.5C25.8 39.8 29.2 40.2 32 42.5C34.8 40.2 38.2 39.8 41 41.5V45.2C38.2 43.7 34.8 44 32 46C29.2 44 25.8 43.7 23 45.2V41.5Z"
          fill="#FFFFFF"
        />
      </svg>

      {showWordmark && (
        <span className="text-xl font-display font-extrabold tracking-tight leading-none">
          <span className="text-[#0E6B3D]">EDU</span>
          <span className="text-[#EA580C]">KA</span>
        </span>
      )}
    </span>
  );
};
