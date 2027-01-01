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
  const silverGradId = `rail-silver-${uid}`
  const cyanGradId = `rail-cyan-${uid}`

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
        <linearGradient id={bgGradId} x1="40" y1="16" x2="200" y2="224" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3056D3" />
          <stop offset="48%" stopColor="#192F7C" />
          <stop offset="100%" stopColor="#0B1333" />
        </linearGradient>
        <radialGradient id={glowGradId} cx="30%" cy="18%" r="70%">
          <stop offset="0%" stopColor="#7CB0FF" stopOpacity="0.38" />
          <stop offset="100%" stopColor="#0B1333" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimGradId} x1="120" y1="2" x2="120" y2="238" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F1F5F9" stopOpacity="0.92" />
          <stop offset="50%" stopColor="#94A3B8" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#CBD5E1" stopOpacity="0.82" />
        </linearGradient>
        <linearGradient id={silverGradId} x1="68" y1="48" x2="178" y2="192" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="45%" stopColor="#DDE3EC" />
          <stop offset="100%" stopColor="#A8B3C5" />
        </linearGradient>
        <linearGradient id={cyanGradId} x1="96" y1="64" x2="168" y2="184" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#A5F3FC" />
          <stop offset="50%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#67E8F9" />
        </linearGradient>
      </defs>

      <rect x="4" y="4" width="232" height="232" rx="52" fill={`url(#${bgGradId})`} />
      <rect x="4" y="4" width="232" height="232" rx="52" fill={`url(#${glowGradId})`} />
      <rect
        x="6"
        y="6"
        width="228"
        height="228"
        rx="50"
        stroke={`url(#${rimGradId})`}
        strokeWidth="5.5"
      />

      <rect x="68" y="56" width="20" height="132" rx="4.5" fill={`url(#${silverGradId})`} />

      <path
        d="M100 67 L134 67 C154 67 167 80 167 99 C167 112 158 123 143 133 L121 148 C113 154 109 162 109 173 L109 186"
        stroke={`url(#${silverGradId})`}
        strokeWidth="22"
        strokeLinecap="butt"
        strokeLinejoin="round"
      />
      <path
        d="M135 138 L167 176"
        stroke={`url(#${silverGradId})`}
        strokeWidth="22"
        strokeLinecap="round"
      />
      <rect x="96" y="56" width="12" height="22" rx="4" fill={`url(#${silverGradId})`} />
      <rect x="98" y="176" width="22" height="12" rx="4" fill={`url(#${silverGradId})`} />

      <path
        d="M97 67 L134 67 C154 67 167 80 167 99 C167 112 158 123 143 133 L121 148 C113 154 109 162 109 173 L109 187"
        stroke={`url(#${cyanGradId})`}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M139 135 C133 140 132 145 138 151 L171 182"
        stroke={`url(#${cyanGradId})`}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
