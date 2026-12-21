import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'
import type { Mode, TranscriptEntry } from '../../shared/types'

interface Props {
  mode: Mode
  active: boolean
  listening: boolean
  items: TranscriptEntry[]
  autoAnswer: boolean
  notice: string | null
  path: string | null
  open: boolean
  popout?: boolean
  onToggle: () => void
  onToggleOpen: () => void
  onPopOut?: () => void
  onAutoAnswer: (value: boolean) => void
  onAnswer: (item: TranscriptEntry) => void
  onOpenFile: () => void
}

export function InterviewerPanel({
  mode,
  active,
  listening,
  items,
  autoAnswer,
  notice,
  path,
  open,
  popout = false,
  onToggle,
  onToggleOpen,
  onPopOut,
  onAutoAnswer,
  onAnswer,
  onOpenFile
}: Props): ReactElement {
  const linesRef = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const visible = items.filter((item) => !hidden.has(item.id))
  const [linesHeight, setLinesHeight] = useState<number | null>(null)
  const dragRef = useRef<{ startY: number; startH: number } | null>(null)

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    dragRef.current = {
      startY: event.clientY,
      startH: linesRef.current?.clientHeight ?? 160
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const next = drag.startH - (event.clientY - drag.startY)
    setLinesHeight(Math.max(48, Math.min(window.innerHeight * 0.6, next)))
  }

  const endDrag = (): void => {
    dragRef.current = null
  }

  useEffect(() => {
    const lines = linesRef.current
    if (lines) lines.scrollTop = lines.scrollHeight
  }, [items, hidden])

  return (
    <section className={popout ? 'interview interview-popout' : 'interview'}>
      <div className="interview-bar">
        {popout && <span className="interview-popout-title">Interviewer</span>}
        <button
          className="ghost"
          onClick={onToggle}
          disabled={mode === 'plan'}
          aria-label={listening ? 'Pause listening' : 'Start listening'}
          title={
            mode === 'solve'
              ? 'S listens silently and answers coding tasks automatically'
              : mode === 'plan'
                ? 'Listening is off in P'
                : undefined
          }
        >
          {listening ? '❚❚' : '▸'}
        </button>
        {onPopOut && (
          <button
            className="ghost"
            onClick={onPopOut}
            aria-label="Open interviewer in a popup window"
            title="Open interviewer in a popup window"
          >
            ⤢
          </button>
        )}
        {!popout && (
          <button
            className={open ? 'mode on' : 'mode'}
            onClick={onToggleOpen}
            aria-label="Transcript"
          >
            ☰
          </button>
        )}
      </div>

      {notice && <div className="interview-notice">{notice}</div>}

      {open && (
        <div className="interview-body">
          <div className="interview-tools">
            <label
              className="interview-auto"
              title="In E, answer every interviewer line. In S, coding tasks and code questions are answered automatically."
            >
              <input
                type="checkbox"
                checked={autoAnswer}
                onChange={(event) => onAutoAnswer(event.target.checked)}
                aria-label="Auto-answer heard questions in Explain mode"
                disabled={!active}
              />
              <span>auto · E</span>
            </label>
            <div className="interview-tools-right">
              <button
                className="interview-mini"
                onClick={() => setHidden(new Set())}
                disabled={hidden.size === 0}
                aria-label="Restore hidden lines"
              >
                R
              </button>
              <button
                className="interview-mini"
                onClick={onOpenFile}
                disabled={!path}
                aria-label="Open the transcript file"
              >
                ↗
              </button>
            </div>
          </div>
          <div
            className="interview-lines"
            ref={linesRef}
            style={linesHeight != null ? { height: linesHeight, maxHeight: 'none' } : undefined}
          >
            {!active && (
              <div className="interview-inactive">
                {mode === 'solve'
                  ? 'S listens silently. Coding tasks and code questions are answered in chat with code, tests and an IDE highlight; the transcript stays hidden.'
                  : 'P plans from your requirements only. Switch to E to transcribe, or S for code highlights and code + tests.'}
              </div>
            )}
            {visible.map((item) => {
              const you = item.speaker === 'you'
              return (
              <div
                key={item.id}
                className={`interview-line${item.question ? ' question' : ''}${you ? ' you' : ''}`}
                role={you ? undefined : 'button'}
                tabIndex={you ? undefined : 0}
                onClick={you ? undefined : () => onAnswer(item)}
                onKeyDown={
                  you
                    ? undefined
                    : (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onAnswer(item)
                        }
                      }
                }
                title={you ? 'Your recorded answer' : 'Answer this'}
              >
                <div className="interview-line-head">
                  <span>{item.at}</span>
                  <span className="interview-line-right">
                    {you ? (
                      <span className="badge you">YOU</span>
                    ) : (
                      item.question && (
                        <span className="badge">{item.answered ? 'ANSWERED' : 'QUESTION'}</span>
                      )
                    )}
                    <button
                      type="button"
                      className="dismiss"
                      aria-label="Hide this line"
                      onClick={(event) => {
                        event.stopPropagation()
                        setHidden((previous) => new Set(previous).add(item.id))
                      }}
                    >
                      ×
                    </button>
                  </span>
                </div>
                <div className="interview-line-text">{item.text}</div>
              </div>
              )
            })}
          </div>
          {!popout && (
            <div
              className="split-handle"
              title="Drag to resize the transcript"
              onPointerDown={startDrag}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            />
          )}
        </div>
      )}
    </section>
  )
}
