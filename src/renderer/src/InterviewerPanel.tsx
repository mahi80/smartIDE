import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { TranscriptEntry } from '../../shared/types'

interface Props {
  listening: boolean
  level: number
  items: TranscriptEntry[]
  autoAnswer: boolean
  notice: string | null
  path: string | null
  open: boolean
  onToggle: () => void
  onToggleOpen: () => void
  onAutoAnswer: (value: boolean) => void
  onAnswer: (item: TranscriptEntry) => void
  onOpenFile: () => void
}

export function InterviewerPanel({
  listening,
  level,
  items,
  autoAnswer,
  notice,
  path,
  open,
  onToggle,
  onToggleOpen,
  onAutoAnswer,
  onAnswer,
  onOpenFile
}: Props): ReactElement {
  const linesRef = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const visible = items.filter((item) => !hidden.has(item.id))

  useEffect(() => {
    const lines = linesRef.current
    if (lines) lines.scrollTop = lines.scrollHeight
  }, [items, hidden])

  return (
    <section className="interview">
      <div className="interview-bar">
        <span className={`interview-mic ${listening ? 'live' : ''}`} />
        <div className="interview-level">
          <span style={{ width: `${Math.round(Math.min(1, level) * 100)}%` }} />
        </div>
        <button
          className="ghost"
          onClick={onToggle}
          aria-label={listening ? 'Pause listening' : 'Start listening'}
        >
          {listening ? '❚❚' : '▸'}
        </button>
        <button
          className={open ? 'mode on' : 'mode'}
          onClick={onToggleOpen}
          aria-label="Transcript"
        >
          ☰
        </button>
      </div>

      {notice && <div className="interview-notice">{notice}</div>}

      {open && (
        <div className="interview-body">
          <div className="interview-tools">
            <label className="interview-auto">
              <input
                type="checkbox"
                checked={autoAnswer}
                onChange={(event) => onAutoAnswer(event.target.checked)}
                aria-label="Automatic answers"
              />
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
          <div className="interview-lines" ref={linesRef}>
            {visible.map((item) => (
              <div
                key={item.id}
                className={`interview-line ${item.question ? 'question' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => onAnswer(item)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onAnswer(item)
                  }
                }}
                title="Answer this"
              >
                <div className="interview-line-head">
                  <span>{item.at}</span>
                  <span className="interview-line-right">
                    {item.question && (
                      <span className="badge">{item.answered ? 'ANSWERED' : 'QUESTION'}</span>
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
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
