import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { MayaAnswerEntry, MayaMood, Mode, TranscriptEntry } from '../../shared/types'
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
const COACH_HISTORY_KEY = 'smartide.maya.coach.history.v1'
const COACH_HISTORY_LIMIT = 60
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

function toAnswerEntry(item: CoachItem): MayaAnswerEntry {
  if (item.kind === 'user') return { id: item.id, kind: 'user', text: item.text }
  if (item.kind === 'coach') {
    return {
      id: item.id,
      kind: 'coach',
      trigger: item.trigger,
      text: item.text,
      streaming: item.streaming === true,
      error: item.error === true,
      placeholder: item.placeholder
    }
  }
  return {
    id: item.id,
    kind: 'maya',
    text: item.text,
    streaming: item.streaming === true,
    error: item.error === true,
    placeholder: item.placeholder
  }
}

function readCoachHistory(): CoachItem[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(COACH_HISTORY_KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    const seen = new Set<number>()
    const list: CoachItem[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const value = entry as Record<string, unknown>
      const id = typeof value.id === 'number' && Number.isFinite(value.id) && value.id > 0
        ? Math.round(value.id)
        : null
      const text = typeof value.text === 'string' ? value.text.slice(0, 12_000) : ''
      if (id == null || seen.has(id) || !text.trim()) continue
      if (value.kind === 'user') {
        seen.add(id)
        list.push({ id, kind: 'user', text })
      } else if (value.kind === 'coach') {
        seen.add(id)
        list.push({
          id,
          kind: 'coach',
          trigger: typeof value.trigger === 'string' ? value.trigger.slice(0, 300) : '',
          text,
          error: value.error === true
        })
      } else if (value.kind === 'maya') {
        seen.add(id)
        list.push({ id, kind: 'maya', text, error: value.error === true })
      }
    }
    return list.sort((a, b) => a.id - b.id).slice(-COACH_HISTORY_LIMIT)
  } catch {
    return []
  }
}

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

export function MayaCoach({ mode, listening, transcript, ready, lastAnswer }: Props): ReactElement | null {
  const enabled = mode === 'explain'
  const initialItemsRef = useRef<CoachItem[] | null>(null)
  if (initialItemsRef.current === null) initialItemsRef.current = readCoachHistory()
  const initialItems = initialItemsRef.current
  const [coachOn, setCoachOn] = useState(readCoachEnabled)
  const [items, setItems] = useState<CoachItem[]>(initialItems)
  const [thinking, setThinking] = useState(false)
  const [streamKind, setStreamKind] = useState<StreamKind | null>(null)
  const [designChars, setDesignChars] = useState(0)
  const [memoryOn, setMemoryOn] = useState(true)
  const [lastSuccessAt, setLastSuccessAt] = useState(0)
  const [lastErrorAt, setLastErrorAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  const nextIdRef = useRef(initialItems.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  const savedHistoryRef = useRef('')
  const seenRef = useRef<number | null>(null)
  const earlyLiveRef = useRef<Set<number>>(new Set())
  const queuedRef = useRef<TranscriptEntry[]>([])
  const timerRef = useRef<number | null>(null)
  const streamRef = useRef<{ id: number; kind: StreamKind } | null>(null)
  const genRef = useRef(0)
  const flushRef = useRef<() => void>(() => undefined)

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

  useEffect(() => {
    let cancelled = false
    void window.smartide.sessionMemory
      .get()
      .then((value) => {
        if (!cancelled) setMemoryOn(value !== false)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const toggleMemory = useCallback((): void => {
    const next = !memoryOn
    setMemoryOn(next)
    void window.smartide.sessionMemory
      .set(next)
      .then((saved) => setMemoryOn(saved === true))
      .catch(() => setMemoryOn(!next))
  }, [memoryOn])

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
    try {
      if (coachOn) window.localStorage.removeItem(COACH_KEY)
      else window.localStorage.setItem(COACH_KEY, '0')
    } catch {
      /* storage unavailable */
    }
  }, [coachOn])

  useEffect(() => {
    let alive = true
    void window.smartide
      .designDoc()
      .then((doc) => {
        if (alive) setDesignChars(doc.text.length)
      })
      .catch(() => undefined)
    const off = window.smartide.onDesignChanged((event) => setDesignChars(event.chars))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    try {
      const saved = items
        .filter((item) =>
          item.kind === 'user' ? item.text.trim().length > 0 : !item.streaming && item.text.trim().length > 0
        )
        .slice(-COACH_HISTORY_LIMIT)
        .map((item) => {
          if (item.kind === 'user') return { id: item.id, kind: 'user', text: item.text }
          if (item.kind === 'coach') {
            return {
              id: item.id,
              kind: 'coach',
              trigger: item.trigger,
              text: item.text,
              error: item.error === true
            }
          }
          return { id: item.id, kind: 'maya', text: item.text, error: item.error === true }
        })
      const serialized = JSON.stringify(saved)
      if (serialized === savedHistoryRef.current) return
      savedHistoryRef.current = serialized
      if (saved.length > 0) window.localStorage.setItem(COACH_HISTORY_KEY, serialized)
      else window.localStorage.removeItem(COACH_HISTORY_KEY)
    } catch {
      /* storage unavailable */
    }
  }, [items])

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
      memoryOn
        ? {
            tone: 'ok',
            text: 'Session memory: ON — screenshots and interviewer asks are kept for building the codebase.'
          }
        : {
            tone: 'warn',
            text: 'Session memory: OFF — screenshots and interviewer asks are not kept for the agent.'
          },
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
  }, [listening, transcript, coachOn, memoryOn, designChars])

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
  const statusText = busy
    ? thinking
      ? 'Heard a new line — thinking about what they asked…'
      : 'Writing guidance for the latest line…'
    : mood === 'alert'
      ? 'My last answer failed. Open Answers to retry or check the API key.'
      : 'Answers open in their own window. I keep listening to the interviewer in E.'

  const suggestFromLatest = (): void => {
    if (busy) return
    const list = [...transcript].sort((a, b) => a.id - b.id)
    const last = list[list.length - 1]
    if (!last) return
    void startCoach([last])
  }

  const actionsRef = useRef({
    ask: (_text: string): void => undefined,
    suggest: (): void => undefined,
    stop: (): void => undefined,
    clear: (): void => undefined,
    setCoach: (_value: boolean): void => undefined
  })
  actionsRef.current = {
    ask: (text: string): void => {
      const trimmed = text.trim()
      if (!trimmed || streamRef.current?.kind === 'ask') return
      setItems((previous) => [...previous, { id: newId(), kind: 'user', text: trimmed }])
      void askMaya(trimmed)
    },
    suggest: suggestFromLatest,
    stop: stopAll,
    clear: () => setItems([]),
    setCoach: (value: boolean) => setCoachOn(value)
  }

  useEffect(() => {
    return window.smartide.mayaAnswers.onCommand((command) => {
      const actions = actionsRef.current
      if (command.type === 'ask') actions.ask(command.text)
      else if (command.type === 'suggest') actions.suggest()
      else if (command.type === 'stop') actions.stop()
      else if (command.type === 'clear') actions.clear()
      else if (command.type === 'set-coach') actions.setCoach(command.value)
    })
  }, [])

  const questions = transcript.filter((entry) => entry.question).length
  useEffect(() => {
    const timer = window.setTimeout(() => {
      window.smartide.mayaAnswers.publish({
        active: enabled,
        entries: items.map(toAnswerEntry),
        coachOn,
        busy,
        mood,
        headline,
        signals,
        transcriptCount: transcript.length,
        questionCount: questions
      })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [enabled, items, coachOn, busy, mood, headline, signals, transcript.length, questions])

  if (!enabled) return null

  return (
    <>
      <section className={`maya-coach mood-${mood}`} data-mood={mood} aria-label="Maya live coaching">
        <button
          type="button"
          className="maya-coach-avatar"
          onClick={() => void window.smartide.showMayaAnswers()}
          aria-label="Open Maya answers window"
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
              {busy && (
                <button
                  type="button"
                  className="ghost maya-coach-mini"
                  onClick={stopAll}
                  aria-label="Stop Maya"
                  title="Stop the current answer"
                >
                  Stop
                </button>
              )}
              <button
                type="button"
                className="ghost maya-coach-mini maya-memory-toggle"
                data-active={memoryOn ? 'true' : 'false'}
                onClick={toggleMemory}
                aria-label={memoryOn ? 'Turn session memory off' : 'Turn session memory on'}
                aria-pressed={memoryOn}
                title={
                  memoryOn
                    ? 'Session memory is ON: screenshots + interviewer asks are kept and used by the agent to build the codebase. Click to turn off and clear it.'
                    : 'Session memory is OFF: no screenshots are captured or kept. Click to turn on.'
                }
              >
                {memoryOn ? 'Memory ON' : 'Memory OFF'}
              </button>
              <button
                type="button"
                className="ghost maya-coach-mini"
                onClick={() => void window.smartide.hide()}
                aria-label="Go invisible"
                title="Go invisible — keeps listening and recording in the background (restore with the tray icon or shortcut)"
              >
                I
              </button>
              <button
                type="button"
                className="ghost maya-coach-mini"
                onClick={() => void window.smartide.showMayaAnswers()}
                aria-label="Open Maya answers"
                title="Open the Maya answers window"
              >
                Answers
              </button>
            </span>
          </div>
          <div className="maya-coach-text" aria-live="polite" data-kind="hint">
            {statusText}
          </div>
        </div>
      </section>
    </>
  )
}
