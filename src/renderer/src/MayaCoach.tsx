import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { MayaMood, Mode, TranscriptEntry } from '../../shared/types'
import {
  formatCoachConversation,
  isCoachWorthy,
  MAYA_COACH_DEBOUNCE_MS,
  MAYA_ERROR_MS,
  MAYA_HAPPY_MS,
  type MayaSignal
} from '../../shared/mayaCore'
import { MayaGirl, MOOD_PALETTE } from './MayaAvatar'

const COACH_KEY = 'smartide.maya.coach.v1'
const ASK_RETRY_MS = 1_200

interface Props {
  mode: Mode
  listening: boolean
  transcript: TranscriptEntry[]
  ready: boolean
  lastAnswer?: string
}

interface TextualItem {
  id: number
  text: string
  streaming?: boolean
  error?: boolean
  placeholder?: string
}

type CoachItem =
  | { id: number; kind: 'user'; text: string }
  | (TextualItem & { kind: 'coach'; trigger: string })
  | (TextualItem & { kind: 'maya' })

interface FinishResult {
  ok: boolean
  text?: string
  error?: string
  canceled?: boolean
  stopText?: string
}

type StreamKind = 'coach' | 'ask'

function readCoachEnabled(): boolean {
  try {
    return window.localStorage.getItem(COACH_KEY) !== '0'
  } catch {
    return true
  }
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function short(text: string, max = 140): string {
  const value = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function SignalList({ signals }: { signals: MayaSignal[] }): ReactElement {
  return (
    <ul className="maya-signals">
      {signals.map((signal, index) => (
        <li key={index} className={`maya-signal maya-signal-${signal.tone}`}>
          {signal.text}
        </li>
      ))}
    </ul>
  )
}

export function MayaCoach({ mode, listening, transcript, ready, lastAnswer }: Props): ReactElement | null {
  const enabled = mode === 'explain'
  const [open, setOpen] = useState(false)
  const [coachOn, setCoachOn] = useState(readCoachEnabled)
  const [items, setItems] = useState<CoachItem[]>([])
  const [draft, setDraft] = useState('')
  const [thinking, setThinking] = useState(false)
  const [streamKind, setStreamKind] = useState<StreamKind | null>(null)
  const [dismissedId, setDismissedId] = useState<number | null>(null)
  const [designChars, setDesignChars] = useState(0)
  const [lastSuccessAt, setLastSuccessAt] = useState(0)
  const [lastErrorAt, setLastErrorAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight
  }))

  const nextIdRef = useRef(1)
  const seenRef = useRef<number | null>(null)
  const earlyLiveRef = useRef<Set<number>>(new Set())
  const queuedRef = useRef<TranscriptEntry[]>([])
  const timerRef = useRef<number | null>(null)
  const streamRef = useRef<{ id: number; kind: StreamKind } | null>(null)
  const genRef = useRef(0)
  const flushRef = useRef<() => void>(() => undefined)
  const logRef = useRef<HTMLDivElement>(null)

  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const coachOnRef = useRef(coachOn)
  coachOnRef.current = coachOn
  const listeningRef = useRef(listening)
  listeningRef.current = listening
  const transcriptRef = useRef(transcript)
  transcriptRef.current = transcript
  const lastAnswerRef = useRef(lastAnswer ?? '')
  lastAnswerRef.current = lastAnswer ?? ''

  const newId = useCallback((): number => {
    const id = nextIdRef.current
    nextIdRef.current += 1
    return id
  }, [])

  const finishItem = useCallback((id: number, result: FinishResult): void => {
    setItems((previous) =>
      previous.map((item): CoachItem => {
        if (item.id !== id || item.kind === 'user') return item
        if (result.ok && result.text) {
          return {
            ...item,
            text: result.text,
            streaming: false,
            placeholder: undefined,
            error: false
          }
        }
        if (result.canceled) {
          return {
            ...item,
            text: item.text.trim() ? item.text : (result.stopText ?? 'Stopped.'),
            streaming: false,
            placeholder: undefined,
            error: false
          }
        }
        return {
          ...item,
          text: result.error ?? 'Maya could not answer.',
          streaming: false,
          placeholder: undefined,
          error: true
        }
      })
    )
  }, [])

  const overlayContext = useCallback((): string => {
    const entries = transcriptRef.current
    const questions = entries.filter((entry) => entry.question).length
    const lines = [
      'Mode: E — explain (live interviewer conversation in the overlay window).',
      listeningRef.current
        ? 'E is listening to the interviewer audio.'
        : 'E is not listening right now; lines come from the saved transcript.',
      `Transcript: ${entries.length} line${entries.length === 1 ? '' : 's'}, ${questions} question${questions === 1 ? '' : 's'}.`
    ]
    const last = entries[entries.length - 1]
    if (last) lines.push(`Latest interviewer line: ${short(last.text, 400)}`)
    if (lastAnswerRef.current.trim()) {
      lines.push(`Latest answer already shown in the assistant chat: ${short(lastAnswerRef.current, 800)}`)
    }
    return lines.join('\n')
  }, [])

  const startCoach = useCallback(
    async (batch: TranscriptEntry[], explicitTrigger?: string): Promise<void> => {
      const trigger = short(explicitTrigger ?? batch.map((entry) => entry.text).join(' '), 1500)
      if (!trigger) return

      const current = streamRef.current
      if (current?.kind === 'ask') {
        queuedRef.current = [...batch, ...queuedRef.current]
        setThinking(true)
        if (timerRef.current != null) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          flushRef.current()
        }, ASK_RETRY_MS)
        return
      }
      if (current?.kind === 'coach') {
        genRef.current += 1
        void window.smartide.maya.cancelGuide()
        const oldId = current.id
        setItems((previous) => {
          let changed = false
          const next: CoachItem[] = []
          for (const item of previous) {
            if (item.id !== oldId || item.kind === 'user') {
              next.push(item)
              continue
            }
            if (!item.text.trim()) {
              changed = true
              continue
            }
            if (item.streaming) {
              next.push({ ...item, streaming: false, placeholder: undefined })
              changed = true
            } else {
              next.push(item)
            }
          }
          return changed ? next : previous
        })
      }

      const gen = genRef.current + 1
      genRef.current = gen
      const id = newId()
      const item: CoachItem = {
        id,
        kind: 'coach',
        trigger: short(trigger, 180),
        text: '',
        placeholder: 'Thinking about what they asked…',
        streaming: true
      }
      setItems((previous) => [...previous, item])
      streamRef.current = { id, kind: 'coach' }
      setStreamKind('coach')
      setThinking(false)
      setDismissedId(null)
      try {
        const result = await window.smartide.maya.guide({
          trigger,
          conversation: formatCoachConversation(transcriptRef.current),
          context: overlayContext()
        })
        if (genRef.current !== gen) return
        if (streamRef.current?.id === id) streamRef.current = null
        setStreamKind(null)
        if (result.ok && result.text) {
          finishItem(id, result)
          setLastSuccessAt(Date.now())
        } else if (result.canceled) {
          finishItem(id, result)
        } else {
          finishItem(id, result)
          setLastErrorAt(Date.now())
        }
      } catch (error) {
        if (genRef.current !== gen) return
        if (streamRef.current?.id === id) streamRef.current = null
        setStreamKind(null)
        finishItem(id, { ok: false, error: cleanError(error) })
        setLastErrorAt(Date.now())
      }
    },
    [finishItem, newId, overlayContext]
  )

  const cancelCoachStream = useCallback((): void => {
    const target = streamRef.current
    if (!target || target.kind !== 'coach') return
    streamRef.current = null
    genRef.current += 1
    void window.smartide.maya.cancelGuide()
    setStreamKind(null)
    setThinking(false)
    finishItem(target.id, { ok: false, canceled: true, stopText: 'Stopped.' })
  }, [finishItem])

  const askMaya = useCallback(
    async (question: string): Promise<void> => {
      const text = question.trim()
      if (!text) return
      if (streamRef.current?.kind === 'ask') return
      if (streamRef.current?.kind === 'coach') cancelCoachStream()
      const id = newId()
      const item: CoachItem = { id, kind: 'maya', text: '', placeholder: 'Thinking…', streaming: true }
      setItems((previous) => [...previous, item])
      streamRef.current = { id, kind: 'ask' }
      setStreamKind('ask')
      try {
        const result = await window.smartide.maya.ask({
          question: text,
          context: overlayContext()
        })
        if (streamRef.current?.id !== id) {
          finishItem(id, { ok: false, canceled: true, stopText: 'Stopped.' })
          return
        }
        streamRef.current = null
        setStreamKind(null)
        if (result.ok && result.text) {
          finishItem(id, result)
          setLastSuccessAt(Date.now())
        } else if (result.canceled) {
          finishItem(id, result)
        } else {
          finishItem(id, result)
          setLastErrorAt(Date.now())
        }
      } catch (error) {
        if (streamRef.current?.id === id) streamRef.current = null
        setStreamKind(null)
        finishItem(id, { ok: false, error: cleanError(error) })
        setLastErrorAt(Date.now())
      }
      if (queuedRef.current.length && timerRef.current == null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          flushRef.current()
        }, 300)
      }
    },
    [cancelCoachStream, finishItem, newId, overlayContext]
  )

  const flush = useCallback((): void => {
    const batch = queuedRef.current
    queuedRef.current = []
    setThinking(false)
    if (!batch.length) return
    if (!enabledRef.current) return
    void startCoach(batch)
  }, [startCoach])
  flushRef.current = flush

  const stopAll = (): void => {
    const target = streamRef.current
    if (!target) return
    if (target.kind === 'coach') {
      cancelCoachStream()
      return
    }
    streamRef.current = null
    setStreamKind(null)
    void window.smartide.maya.cancel()
    finishItem(target.id, { ok: false, canceled: true, stopText: 'Stopped.' })
  }

  useEffect(() => {
    return window.smartide.maya.onDelta((delta) => {
      const target = streamRef.current
      if (!target || !delta) return
      setItems((previous) =>
        previous.map((item) =>
          item.id === target.id && item.kind !== 'user'
            ? { ...item, text: item.text + delta }
            : item
        )
      )
    })
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const onResize = (): void => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    try {
      if (coachOn) window.localStorage.removeItem(COACH_KEY)
      else window.localStorage.setItem(COACH_KEY, '0')
    } catch {
      /* storage unavailable */
    }
  }, [coachOn])

  useEffect(() => {
    if (!enabled) {
      setOpen(false)
      return
    }
    if (!open) return
    void window.smartide
      .designDoc()
      .then((doc) => setDesignChars(doc.text.length))
      .catch(() => undefined)
  }, [enabled, open])

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [items, open, streamKind])

  useEffect(() => {
    const list = [...transcript].sort((a, b) => a.id - b.id)
    const maxId = list.length ? list[list.length - 1].id : 0
    if (!ready) {
      // Before the saved transcript loads, anything in the list arrived live.
      for (const entry of list) earlyLiveRef.current.add(entry.id)
      return
    }
    let fresh: TranscriptEntry[]
    if (seenRef.current === null) {
      const live = earlyLiveRef.current
      earlyLiveRef.current = new Set()
      fresh = list.filter((entry) => live.has(entry.id))
    } else {
      fresh = list.filter((entry) => entry.id > (seenRef.current as number))
    }
    seenRef.current = maxId
    if (!fresh.length) return
    if (mode !== 'explain' || !coachOnRef.current) return
    const worthy = fresh.filter((entry) => isCoachWorthy(entry))
    if (!worthy.length) return
    queuedRef.current = [...queuedRef.current, ...worthy]
    setThinking(true)
    if (timerRef.current != null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      flushRef.current()
    }, MAYA_COACH_DEBOUNCE_MS)
  }, [transcript, ready, mode])

  useEffect(() => {
    if (enabled) return
    cancelCoachStream()
  }, [enabled, cancelCoachStream])

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      queuedRef.current = []
      genRef.current += 1
      if (streamRef.current?.kind === 'coach') void window.smartide.maya.cancelGuide()
      streamRef.current = null
    }
  }, [])

  const busy = thinking || streamKind !== null
  const mood: MayaMood = busy
    ? 'working'
    : lastErrorAt > 0 && now - lastErrorAt < MAYA_ERROR_MS
      ? 'alert'
      : lastSuccessAt > 0 && now - lastSuccessAt < MAYA_HAPPY_MS
        ? 'happy'
        : 'idle'

  const latestCoach = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (item.kind === 'coach') return item
    }
    return null
  }, [items])

  const signals = useMemo<MayaSignal[]>(() => {
    const entries = transcript
    const questions = entries.filter((entry) => entry.question).length
    const list: MayaSignal[] = [
      listening
        ? { tone: 'ok', text: 'E is listening to the interviewer audio.' }
        : {
            tone: 'warn',
            text: 'E is not listening. Press Listen in the interviewer bar so I can hear the interviewer.'
          },
      {
        tone: 'info',
        text: `Interviewer transcript: ${entries.length} line${entries.length === 1 ? '' : 's'}, ${questions} question${questions === 1 ? '' : 's'}.`
      },
      coachOn
        ? { tone: 'ok', text: 'Live coaching: on.' }
        : { tone: 'warn', text: 'Live coaching: paused.' },
      designChars > 0
        ? {
            tone: 'ok',
            text: `Design document: ${designChars.toLocaleString('en-US')} characters.`
          }
        : { tone: 'warn', text: 'Design document: not generated yet.' }
    ]
    const last = entries[entries.length - 1]
    if (last) list.splice(2, 0, { tone: 'info', text: `Latest line: ${short(last.text, 120)}` })
    return list
  }, [listening, transcript, coachOn, designChars])

  if (!enabled) return null

  const palette = MOOD_PALETTE[mood]
  const headline = busy
    ? thinking
      ? 'Heard a new line — thinking…'
      : 'Writing guidance…'
    : mood === 'happy'
      ? 'Guidance ready'
      : mood === 'alert'
        ? 'Needs attention'
        : 'Listening to the interview'
  const speech = busy
    ? streamKind === 'ask'
      ? 'Answering your question about the interview…'
      : 'Reading the latest interviewer line and drafting a short response for you…'
    : mood === 'alert'
      ? 'My last answer failed. Check the API key or connection, then try again.'
      : 'I follow the interviewer conversation in E and suggest what to say. Ask me anything about the interview, the design document, or what to answer next.'

  const showing = latestCoach && dismissedId !== latestCoach.id ? latestCoach : null
  const stripText = showing
    ? showing.text || showing.placeholder || 'Thinking…'
    : busy
      ? thinking
        ? 'Heard a new line — thinking about what they asked…'
        : 'Writing guidance…'
      : listening
        ? "I'm listening to the interviewer. When they ask something, my suggested response appears here."
        : 'Waiting for the interviewer lines in E. Press Listen above if it is off.'

  const panelW = Math.min(400, viewport.w - 16)
  const panelH = Math.min(560, viewport.h - 16)
  const panelLeft = Math.max(8, Math.round((viewport.w - panelW) / 2))
  const panelTop = Math.max(8, Math.round((viewport.h - panelH) / 2))

  const suggestFromLatest = (): void => {
    if (busy) return
    const list = [...transcript].sort((a, b) => a.id - b.id)
    const last = list[list.length - 1]
    if (!last) return
    void startCoach([last])
  }

  const submitDraft = (): void => {
    const text = draft.trim()
    if (!text || streamRef.current?.kind === 'ask') return
    setDraft('')
    setItems((previous) => [...previous, { id: newId(), kind: 'user', text }])
    void askMaya(text)
  }

  const onDraftKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submitDraft()
    }
  }

  const renderItem = (item: CoachItem): ReactElement => {
    if (item.kind === 'user') {
      return (
        <div key={item.id} className="maya-item maya-user">
          {item.text}
        </div>
      )
    }
    if (item.kind === 'coach') {
      return (
        <div
          key={item.id}
          className={`maya-item maya-say maya-coach-say${item.error ? ' maya-error' : ''}${item.streaming ? ' maya-streaming' : ''}`}
          data-kind="coach"
        >
          <div className="maya-coach-trigger">Heard: “{item.trigger}”</div>
          <div className="maya-coach-body">
            {item.text || (item.placeholder ?? '')}
            {item.streaming && <span className="maya-caret" aria-hidden="true" />}
          </div>
        </div>
      )
    }
    return (
      <div
        key={item.id}
        className={`maya-item maya-say${item.error ? ' maya-error' : ''}${item.streaming ? ' maya-streaming' : ''}`}
      >
        {item.text || (item.placeholder ?? '')}
        {item.streaming && <span className="maya-caret" aria-hidden="true" />}
      </div>
    )
  }

  return (
    <>
      <section className={`maya-coach mood-${mood}`} data-mood={mood} aria-label="Maya live coaching">
        <button
          type="button"
          className="maya-coach-avatar"
          onClick={() => setOpen(true)}
          aria-label="Open Maya coaching panel"
          title={`Maya: ${headline}`}
        >
          <MayaGirl mood={mood} size={32} />
          {palette.badge && (
            <span className="maya-badge" aria-hidden="true">
              {palette.badge}
            </span>
          )}
        </button>
        <div className="maya-coach-main">
          <div className="maya-coach-line">
            <strong>Maya</strong>
            <span className="maya-coach-status">{headline}</span>
            <span className="maya-coach-actions">
              {showing && (
                <button
                  type="button"
                  className="ghost maya-coach-mini"
                  onClick={() => setDismissedId(showing.id)}
                  aria-label="Dismiss guidance"
                  title="Dismiss this guidance"
                >
                  ×
                </button>
              )}
              <button
                type="button"
                className="ghost maya-coach-mini"
                onClick={() => setOpen(true)}
                aria-label="Open Maya panel"
                title="Open Maya panel"
              >
                Open
              </button>
            </span>
          </div>
          <div
            className={`maya-coach-text${showing?.error ? ' error' : ''}${showing?.streaming ? ' streaming' : ''}`}
            aria-live="polite"
            data-kind={showing ? 'coach' : 'hint'}
          >
            {stripText}
            {showing?.streaming && <span className="maya-caret" aria-hidden="true" />}
          </div>
        </div>
      </section>
      {open &&
        createPortal(
          <aside
            className="maya-panel maya-coach-panel"
            role="dialog"
            aria-label="Maya coaching"
            data-mood={mood}
            style={{ left: panelLeft, top: panelTop, width: panelW, height: panelH }}
          >
            <header className="maya-head">
              <span className={`maya-head-avatar mood-${mood}`}>
                <MayaGirl mood={mood} size={32} />
              </span>
              <div className="maya-heading">
                <strong>Maya</strong>
                <span className="maya-headline">{headline}</span>
              </div>
              <button
                type="button"
                className="ghost maya-close"
                onClick={() => setOpen(false)}
                aria-label="Close Maya coaching"
              >
                Close
              </button>
            </header>
            <p className="maya-speech" aria-live="polite">
              {speech}
            </p>
            <section className="maya-see" aria-label="What Maya sees">
              <div className="maya-see-title">What I see</div>
              <SignalList signals={signals} />
            </section>
            <div className="maya-quick">
              <label
                className="maya-coach-toggle"
                title="When on, Maya responds to every new interviewer line in E."
              >
                <input
                  type="checkbox"
                  checked={coachOn}
                  onChange={(event) => setCoachOn(event.target.checked)}
                />
                <span>Live coach in E</span>
              </label>
              <button
                type="button"
                className="ghost"
                disabled={busy || transcript.length === 0}
                onClick={suggestFromLatest}
              >
                Suggest a response
              </button>
              <button
                type="button"
                className="ghost"
                disabled={busy || items.length === 0}
                onClick={() => setItems([])}
              >
                Clear
              </button>
            </div>
            <div className="maya-log" ref={logRef}>
              {items.length === 0 ? (
                <p className="maya-empty">
                  I listen to the interviewer in E and suggest what to say as they talk. My guidance
                  shows in the strip above and stays here in full. Ask me a follow-up below.
                </p>
              ) : (
                items.map(renderItem)
              )}
            </div>
            <form
              className="maya-compose"
              onSubmit={(event) => {
                event.preventDefault()
                submitDraft()
              }}
            >
              <textarea
                aria-label="Ask Maya about the interview"
                placeholder="Ask Maya: what should I say next?"
                value={draft}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onDraftKeyDown}
              />
              {busy ? (
                <button type="button" className="maya-send maya-stop" onClick={stopAll}>
                  Stop
                </button>
              ) : (
                <button type="submit" className="maya-send" disabled={!draft.trim()}>
                  Send
                </button>
              )}
            </form>
          </aside>,
          document.body
        )}
    </>
  )
}
