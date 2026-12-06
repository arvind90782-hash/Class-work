import React, { useState } from 'react';

const KVS_SCHOOL_LOGO_URL =
  'https://i.pinimg.com/736x/5a/4e/f9/5a4ef9b9d7806da10afb1e9b3efdb22d.jpg';

/**
 * Renders the Kendriya Vidyalaya school emblem following the KVS Graphic Identity Manual:
 * - Strictly on a clean solid pure-white (#FFFFFF) surface
 * - Zero gradients, shadows, filters, or colour alterations
 * - Graceful crisp vector fallback if external image host is unavailable
 */
export function SchoolEmblem({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const [imgFailed, setImgFailed] = useState(false);

  const sizeClass =
    size === 'sm'
      ? 'h-10 w-10 p-1'
      : size === 'lg'
        ? 'h-20 w-20 p-2'
        : 'h-12 w-12 p-1.5';

  return (
    <div
      className={`${sizeClass} rounded-xl bg-white border border-[#D7B56D]/60 flex items-center justify-center shrink-0 overflow-hidden`}
    >
      {!imgFailed ? (
        <img
          src={KVS_SCHOOL_LOGO_URL}
          alt="Kendriya Vidyalaya Sangathan Emblem"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <svg
          viewBox="0 0 64 64"
          aria-label="Kendriya Vidyalaya Emblem"
          className="h-full w-full"
        >
          {/* Golden Rising Sun */}
          <circle cx="32" cy="20" r="9" fill="#E69500" />
          <path
            d="M32 5 V9 M20 8 L23 11 M44 8 L41 11 M12 17 L16 18 M52 17 L48 18"
            stroke="#E69500"
            strokeWidth="2"
            strokeLinecap="round"
          />
          {/* Open Book Leaves */}
          <path
            d="M32 30 C24 26 14 28 8 34 L8 44 C14 38 24 36 32 40 C40 36 50 38 56 44 L56 34 C50 28 40 26 32 30 Z"
            fill="#603132"
          />
          <path d="M32 30 V40" stroke="#FFFFFF" strokeWidth="1.5" />
          {/* Tricolour Base Bands */}
          <path d="M12 49 H52" stroke="#FF9933" strokeWidth="3" strokeLinecap="round" />
          <path d="M16 55 H48" stroke="#128807" strokeWidth="3" strokeLinecap="round" />
        </svg>
      )}
    </div>
  );
}
