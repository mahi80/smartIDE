import type { ReactElement } from 'react'
import type { MayaMood } from '../../shared/types'

export const MOOD_PALETTE: Record<MayaMood, { shirt: string; badge: string }> = {
  idle: { shirt: '#5f7cf7', badge: '' },
  working: { shirt: '#d29922', badge: '…' },
  happy: { shirt: '#3fb950', badge: '✓' },
  alert: { shirt: '#f85149', badge: '!' }
}

export function MayaGirl({ mood, size }: { mood: MayaMood; size: number }): ReactElement {
  const palette = MOOD_PALETTE[mood]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`maya-girl maya-girl-${mood}`}
      aria-hidden="true"
    >
      <g className="maya-girl-bob">
        <path
          d="M13 32c0-12 8-21 19-21s19 9 19 21c0 9-1 15-3 21H16c-2-6-3-12-3-21z"
          fill="#33284a"
        />
        <path d="M17 62c1-9 7-13 15-13s14 4 15 13z" fill={palette.shirt} />
        <path d="M29 49l3 4 3-4z" fill="#ffffff" opacity="0.85" />
        <rect x="29" y="41" width="6" height="7" rx="2" fill="#f2c2a8" />
        <ellipse cx="32" cy="30" rx="12.5" ry="13.5" fill="#ffd9c2" />
        <path
          d="M19.5 30c-.4-9 5-15 12.5-15s12.9 6 12.5 15c-1.8-4-4.5-6.5-8-7.5-2.2 2-5 3-8.5 3-3.2 0-5.5 1.2-6.8 3.5-.6.6-1.2.9-1.7 1z"
          fill="#33284a"
        />
        <circle cx="24" cy="35.5" r="2" fill="#ff9f8f" opacity="0.5" />
        <circle cx="40" cy="35.5" r="2" fill="#ff9f8f" opacity="0.5" />
        {mood === 'idle' && (
          <>
            <path
              d="M23.5 26.2c1.6-.9 3.6-.9 5.2 0"
              fill="none"
              stroke="#33284a"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <path
              d="M35.3 26.2c1.6-.9 3.6-.9 5.2 0"
              fill="none"
              stroke="#33284a"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <circle cx="27" cy="30.6" r="1.8" fill="#2b2136" />
            <circle cx="37" cy="30.6" r="1.8" fill="#2b2136" />
            <circle cx="27.6" cy="30" r="0.55" fill="#ffffff" />
            <circle cx="37.6" cy="30" r="0.55" fill="#ffffff" />
            <path
              d="M28 36.2c1.8 2.2 6.2 2.2 8 0"
              fill="none"
              stroke="#8a4b3a"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </>
        )}
        {mood === 'working' && (
          <>
            <path
              d="M23.5 25.6l5 1.4"
              stroke="#33284a"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <path
              d="M40.5 25.6l-5 1.4"
              stroke="#33284a"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <circle cx="27.4" cy="31" r="1.9" fill="#2b2136" />
            <circle cx="36.6" cy="31" r="1.9" fill="#2b2136" />
            <circle cx="28" cy="30.3" r="0.55" fill="#ffffff" />
            <circle cx="37.2" cy="30.3" r="0.55" fill="#ffffff" />
            <path
              d="M29 36.4c1 .9 5 .9 6 0"
              fill="none"
              stroke="#8a4b3a"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </>
        )}
        {mood === 'happy' && (
          <>
            <path
              d="M23.8 30.4c1.3-2 4.3-2 5.6 0"
              fill="none"
              stroke="#2b2136"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M34.6 30.4c1.3-2 4.3-2 5.6 0"
              fill="none"
              stroke="#2b2136"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M26.2 34.8c1.6 4.4 10 4.4 11.6 0z"
              fill="#b83b3b"
              stroke="#8a4b3a"
              strokeWidth="0.6"
              strokeLinejoin="round"
            />
            <g className="maya-hand-thumb">
              <path d="M45 54l5-13" stroke={palette.shirt} strokeWidth="5.2" strokeLinecap="round" />
              <circle cx="51.4" cy="38.4" r="4.6" fill="#ffd9c2" />
              <rect x="49.4" y="28.6" width="4" height="8.4" rx="2" fill="#ffd9c2" />
            </g>
          </>
        )}
        {mood === 'alert' && (
          <>
            <path
              d="M23.4 24.6c1.7-1.9 4.4-2.1 6.4-1.1"
              fill="none"
              stroke="#33284a"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <path
              d="M40.6 24.6c-1.7-1.9-4.4-2.1-6.4-1.1"
              fill="none"
              stroke="#33284a"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <circle cx="27" cy="30.6" r="3.5" fill="#ffffff" />
            <circle cx="37" cy="30.6" r="3.5" fill="#ffffff" />
            <circle cx="27" cy="30.8" r="1.7" fill="#2b2136" />
            <circle cx="37" cy="30.8" r="1.7" fill="#2b2136" />
            <path
              d="M27.8 37.4c2-1.9 6.4-1.9 8.4 0"
              fill="none"
              stroke="#8a4b3a"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
            <g className="maya-sweat">
              <path
                d="M45.6 20.6c1.5 2.1 2.5 3.5 2.5 4.9a2.5 2.5 0 0 1-5 0c0-1.4 1-2.8 2.5-4.9z"
                fill="#7cc4ff"
              />
            </g>
            <g className="maya-hands-alert">
              <path
                d="M19 54L10.6 41"
                stroke={palette.shirt}
                strokeWidth="5"
                strokeLinecap="round"
              />
              <path
                d="M45 54l8.4-13"
                stroke={palette.shirt}
                strokeWidth="5"
                strokeLinecap="round"
              />
              <circle cx="9.8" cy="38.4" r="4.4" fill="#ffd9c2" />
              <circle cx="54.2" cy="38.4" r="4.4" fill="#ffd9c2" />
            </g>
          </>
        )}
      </g>
    </svg>
  )
}
