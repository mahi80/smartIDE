import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'

export function loadLayoutNumber(key: string, fallback: number): number {
  try {
    const value = Number(window.localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : fallback
  } catch {
    return fallback
  }
}

export function saveLayoutNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(Math.round(value)))
  } catch {
    /* storage unavailable */
  }
}

interface SplitGripProps {
  axis: 'x' | 'y'
  onDelta: (delta: number) => void
  label: string
}

export function SplitGrip({ axis, onDelta, label }: SplitGripProps): ReactElement {
  const dragging = useRef(false)
  const last = useRef(0)
  const [active, setActive] = useState(false)
  const bodyClass = axis === 'x' ? 'resizing-x' : 'resizing-y'

  const down = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    dragging.current = true
    last.current = axis === 'x' ? event.clientX : event.clientY
    setActive(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* pointer already gone */
    }
    document.body.classList.add(bodyClass)
  }

  const move = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging.current) return
    const position = axis === 'x' ? event.clientX : event.clientY
    const delta = position - last.current
    last.current = position
    if (delta) onDelta(delta)
  }

  const up = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragging.current) return
    dragging.current = false
    setActive(false)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* already released */
    }
    document.body.classList.remove(bodyClass)
  }

  return (
    <div
      className={`split-grip ${axis} ${active ? 'active' : ''}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      title={label}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onLostPointerCapture={up}
    />
  )
}
