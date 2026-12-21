import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  MayaAnswerEntry,
  MayaAnswersState
} from '../../shared/types'
import { MayaGirl } from './MayaAvatar'

const DEFAULT_STATE: MayaAnswersState = {
  active: true,
  entries: [],
  coachOn: true,
  busy: false,
  mood: 'idle',
  headline: 'Waiting for the interviewer',
  signals: [],
  transcriptCount: 0,
  questionCount: 0
}

function ExpandIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M9 2h5v5M7 14H2V9M14 2 9 7M2 14l5-5" />
    </svg>
  )
}

function RestoreIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M14 7H9V2M2 9h5v5M9 7l5-5M7 9l-5 5" />
    </svg>
  )
}

function CloseIcon(): ReactElement {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M3 3l10 10M13 3 3 13" />
    </svg>
  )
}

function renderAnswerLines(text: string): ReactElement[] {
  return text.split('\n').map((line, index) => {
    const trimmed = line.trimStart()
    const spoken = /^(Say:|Heads-up:|Key terms:)/i.test(trimmed)
    return (
      <span
        key={index}
        className={spoken ? 'maya-answer-speak' : 'maya-answer-line'}
      >
        {line}
        {'\n'}
      </span>
    )
  })
}

function renderEntry(entry: MayaAnswerEntry): ReactElement {
  if (entry.kind === 'user') {
    return (
      <div key={entry.id} className="maya-item maya-user">
        {entry.text}
      </div>
    )
  }
  if (entry.kind === 'coach') {
    return (
      <div
        key={entry.id}
        className={`maya-item maya-say maya-coach-say${entry.error ? ' maya-error' : ''}`}
        data-kind="coach"
      >
        <div className="maya-coach-body">
          {entry.trigger && (
            <div className="maya-asked">
              <span className="maya-asked-label">Asked</span>
              <span className="maya-asked-text">{entry.trigger}</span>
            </div>
          )}
          <div className="maya-coach-answer">
            {renderAnswerLines(entry.text || entry.placeholder || '')}
            {entry.streaming && <span className="maya-caret" aria-hidden="true" />}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div
      key={entry.id}
      className={`maya-item maya-say${entry.error ? ' maya-error' : ''}`}
      data-kind="maya"
    >
      {entry.text || entry.placeholder || ''}
      {entry.streaming && <span className="maya-caret" aria-hidden="true" />}
    </div>
  )
}

export function MayaAnswersPopout(): ReactElement {
  const [state, setState] = useState<MayaAnswersState | null>(null)
  const [draft, setDraft] = useState('')
  const [expanded, setExpanded] = useState(false)
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    const off = window.smartide.mayaAnswers.onState((next) => {
      if (alive) setState(next)
    })
    window.smartide.mayaAnswers
      .state()
      .then((initial) => {
        if (alive && initial) setState((previous) => previous ?? initial)
      })
      .catch(() => undefined)
    return () => {
      alive = false
      off()
    }
  }, [])

  const view = state ?? DEFAULT_STATE

  const scrollKey = useMemo(
    () =>
      view.entries
        .map(
          (entry) =>
            `${entry.id}:${entry.text.length}:${entry.kind !== 'user' && entry.streaming ? 1 : 0}`
        )
        .join('|'),
    [view.entries]
  )

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [scrollKey])

  const send = (): void => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    window.smartide.mayaAnswers.command({ type: 'ask', text })
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const toggleExpand = (): void => {
    void window.smartide.mayaAnswers
      .toggleExpand()
      .then((result) => {
        if (result) setExpanded(result.expanded)
      })
      .catch(() => setExpanded((value) => !value))
  }

  return (
    <div className="maya-answers-window" data-mood={view.mood}>
      <header className="maya-answers-head">
        <span className={`maya-head-avatar mood-${view.mood}`}>
          <MayaGirl mood={view.mood} size={30} />
        </span>
        <span className="maya-head-spacer" />
        <button
          type="button"
          className="ghost maya-answers-btn maya-icon-btn"
          onClick={toggleExpand}
          aria-label={expanded ? 'Restore Maya answers window' : 'Expand Maya answers window'}
          title={expanded ? 'Restore the compact window' : 'Expand the window for long answers'}
        >
          {expanded ? <RestoreIcon /> : <ExpandIcon />}
        </button>
        <button
          type="button"
          className="ghost maya-answers-btn maya-icon-btn"
          onClick={() => window.close()}
          aria-label="Close Maya answers"
          title="Close this window"
        >
          <CloseIcon />
        </button>
      </header>

      {!view.active && (
        <div className="maya-answers-inactive">
          Maya answers are only live in E (explain) mode. History is kept below.
        </div>
      )}

      <div className="maya-quick">
        <label className="maya-answers-toggle" title="When on, Maya responds to every new interviewer line.">
          <input
            type="checkbox"
            checked={view.coachOn}
            disabled={!view.active}
            onChange={(event) =>
              window.smartide.mayaAnswers.command({
                type: 'set-coach',
                value: event.target.checked
              })
            }
          />
          <span>Live coach in E</span>
        </label>
        <button
          type="button"
          className="ghost"
          disabled={view.busy || view.transcriptCount === 0}
          onClick={() => window.smartide.mayaAnswers.command({ type: 'suggest' })}
        >
          Suggest a response
        </button>
        <button
          type="button"
          className="ghost"
          disabled={view.busy || view.entries.length === 0}
          onClick={() => window.smartide.mayaAnswers.command({ type: 'clear' })}
        >
          Clear
        </button>
      </div>

      <div className="maya-log maya-answers-log" ref={logRef}>
        {view.entries.length === 0 ? (
          <p className="maya-empty">
            Maya listens to the interviewer in E and writes suggested answers here. Ask a
            follow-up below.
          </p>
        ) : (
          view.entries.map(renderEntry)
        )}
      </div>

      <form
        className="maya-compose"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
      >
        <textarea
          aria-label="Ask Maya about the interview"
          placeholder="Ask Maya: what should I say next?"
          value={draft}
          rows={2}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {view.busy ? (
          <button
            type="button"
            className="maya-send maya-stop"
            onClick={() => window.smartide.mayaAnswers.command({ type: 'stop' })}
          >
            Stop
          </button>
        ) : (
          <button type="submit" className="maya-send" disabled={!draft.trim()}>
            Send
          </button>
        )}
      </form>
    </div>
  )
}
