import React, { useId } from 'react'

export function RailLogo({
  size = 22,
  className = ''
}: {
  size?: number
  className?: string
}): React.ReactElement {
  const uid = useId().replace(/:/g, '')
  const bgGradId = `rail-bg-${uid}`
  const rimGradId = `rail-rim-${uid}`
  const glowGradId = `rail-glow-${uid}`
  const indigoGradId = `rail-indigo-${uid}`
  const titaniumGradId = `rail-titanium-${uid}`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 240 240"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Rail Logo"
    >
      <defs>
        <linearGradient id={bgGradId} x1="120" y1="0" x2="120" y2="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1c1c22" />
          <stop offset="48%" stopColor="#111114" />
          <stop offset="100%" stopColor="#0b0b0d" />
        </linearGradient>

        <radialGradient id={glowGradId} cx="32%" cy="22%" r="70%">
          <stop offset="0%" stopColor="#3e63dd" stopOpacity="0.26" />
          <stop offset="100%" stopColor="#3e63dd" stopOpacity="0" />
        </radialGradient>

        <linearGradient id={rimGradId} x1="120" y1="0" x2="120" y2="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.22" />
          <stop offset="35%" stopColor="#ffffff" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.03" />
        </linearGradient>

        <linearGradient id={indigoGradId} x1="48" y1="48" x2="192" y2="192" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#eef3ff" />
          <stop offset="45%" stopColor="#a5b8f5" />
          <stop offset="100%" stopColor="#3e63dd" />
        </linearGradient>

        <linearGradient id={titaniumGradId} x1="60" y1="180" x2="180" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#727476" />
          <stop offset="50%" stopColor="#e5e1e4" />
          <stop offset="100%" stopColor="#c6c6c8" />
        </linearGradient>
      </defs>

      {/* Machined obsidian squircle tile */}
      <rect x="2" y="2" width="236" height="236" rx="54" fill={`url(#${bgGradId})`} />
      <rect x="2" y="2" width="236" height="236" rx="54" fill={`url(#${glowGradId})`} />
      <rect
        x="3"
        y="3"
        width="234"
        height="234"
        rx="53"
        stroke={`url(#${rimGradId})`}
        strokeWidth="2.5"
      />

      {/* Subtle machined inner track groove */}
      <rect
        x="20"
        y="20"
        width="200"
        height="200"
        rx="40"
        stroke="#ffffff"
        strokeOpacity="0.05"
        strokeWidth="1.5"
      />

      {/* Primary Upper Rail: Sweeping diagonal momentum track forming abstract R */}
      <path
        d="M68 168 L68 74 C68 67.3726 73.3726 62 80 62 L134 62 C156.091 62 174 79.9086 174 102 C174 119.5 162.5 134.5 146.5 139.8 L176 174"
        stroke={`url(#${indigoGradId})`}
        strokeWidth="16"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Secondary Parallel Precision Rail */}
      <path
        d="M98 168 L98 94 C98 90.6863 100.686 88 104 88 L132 88 C140.837 88 148 95.1634 148 104 C148 112.837 140.837 120 132 120 L114 120 L146 156"
        stroke={`url(#${titaniumGradId})`}
        strokeWidth="10"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
