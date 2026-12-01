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
          <circle cx="32" cy="24" r="10" fill="#D7B56D" />
          <path
            d="M12 36 Q22 30 32 36 Q42 30 52 36 L52 46 Q42 40 32 46 Q22 40 12 46 Z"
            fill="#603132"
          />
          <path d="M10 51 H54" stroke="#FF9939" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M14 57 H50" stroke="#128807" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
      )}
    </div>
  );
}
