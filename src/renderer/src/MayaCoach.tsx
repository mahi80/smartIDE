import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement
} from 'react'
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
const COACH_SIZE_KEY = 'smartide.maya.coach.size.v1'
const COACH_HISTORY_KEY = 'smartide.maya.coach.history.v1'
const COACH_HISTORY_LIMIT = 60
const ASK_RETRY_MS = 1_200

interface CoachLayout {
  textHeight: number | null
  windowWidth: number | null
  panelWidth: number | null
  panelHeight: number | null
}

const EMPTY_LAYOUT: CoachLayout = {
  textHeight: null,
  windowWidth: null,
  panelWidth: null,
  panelHeight: null
}

function readCoachLayout(): CoachLayout {
  try {
    const raw = JSON.parse(window.localStorage.getItem(COACH_SIZE_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return EMPTY_LAYOUT
    const value = raw as Record<string, unknown>
    const num = (input: unknown, min: number, max: number): number | null =>
      typeof input === 'number' && Number.isFinite(input) && input >= min && input <= max
        ? Math.round(input)
        : null
    return {
      textHeight: num(value.textHeight, 48, 1200),
      windowWidth: num(value.windowWidth, 360, 2400),
      panelWidth: num(value.panelWidth, 320, 2000),
      panelHeight: num(value.panelHeight, 260, 1800)
    }
  } catch {
    return EMPTY_LAYOUT
  }
}

interface StripDrag {
  startX: number
  startY: number
  startW: number
  startH: number
  startTextH: number
  dy: number
  wantW: number
  wantH: number
  frame: number | null
}

interface PanelDrag {
  startX: number
  startY: number
  startPanelW: number
  startPanelH: number
  startWinW: number
  startWinH: number
  dx: number
  dy: number
  wantW: number
  wantH: number
  wantWinW: number
  wantWinH: number
  frame: number | null
}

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

type ResponseItem = Extract<CoachItem, { kind: 'coach' | 'maya' }>

function isResponseItem(item: CoachItem): item is ResponseItem {
  if (item.kind === 'user') return false
  return item.text.trim().length > 0 || item.streaming === true || Boolean(item.placeholder)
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
  const initialItemsRef = useRef<CoachItem[] | null>(null)
  if (initialItemsRef.current === null) initialItemsRef.current = readCoachHistory()
  const initialItems = initialItemsRef.current
  const [open, setOpen] = useState(false)
  const [coachOn, setCoachOn] = useState(readCoachEnabled)
  const [items, setItems] = useState<CoachItem[]>(initialItems)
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
  const [layout, setLayout] = useState<CoachLayout>(readCoachLayout)

  const nextIdRef = useRef(initialItems.reduce((max, item) => Math.max(max, item.id), 0) + 1)
  const savedHistoryRef = useRef('')
  const seenRef = useRef<number | null>(null)
  const earlyLiveRef = useRef<Set<number>>(new Set())
  const queuedRef = useRef<TranscriptEntry[]>([])
  const timerRef = useRef<number | null>(null)
  const streamRef = useRef<{ id: number; kind: StreamKind } | null>(null)
  const genRef = useRef(0)
  const flushRef = useRef<() => void>(() => undefined)
  const logRef = useRef<HTMLDivElement>(null)
  const stripTextRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const layoutRef = useRef(layout)
  const stripDragRef = useRef<StripDrag | null>(null)
  const panelDragRef = useRef<PanelDrag | null>(null)
  const resizeSeqRef = useRef(0)

  const updateLayout = useCallback((patch: Partial<CoachLayout>): void => {
    setLayout((previous) => {
      const next = { ...previous, ...patch }
      if (
        next.textHeight === previous.textHeight &&
        next.windowWidth === previous.windowWidth &&
        next.panelWidth === previous.panelWidth &&
        next.panelHeight === previous.panelHeight
      ) {
        return previous
      }
      layoutRef.current = next
      return next
    })
  }, [])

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
    layoutRef.current = layout
    try {
      window.localStorage.setItem(COACH_SIZE_KEY, JSON.stringify(layout))
    } catch {
      /* storage unavailable */
    }
  }, [layout])

  useEffect(() => {
    const stored = layoutRef.current.windowWidth
    if (stored == null || Math.abs(stored - window.innerWidth) < 2) return
    void window.smartide.resizeOverlay({ width: stored }).catch(() => undefined)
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

  const latestCoach = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (item.kind === 'coach') return item
    }
    return null
  }, [items])

  const showing = latestCoach && dismissedId !== latestCoach.id ? latestCoach : null
  const stripHistory = useMemo(
    () => items.filter(isResponseItem).filter((item) => item.id !== dismissedId),
    [items, dismissedId]
  )
  const stripScrollKey = stripHistory
    .map((item) => `${item.id}:${item.text.length}:${item.streaming ? 1 : 0}:${item.error ? 1 : 0}`)
    .join('|')
  const stripLast = stripHistory[stripHistory.length - 1]
  useEffect(() => {
    const box = stripTextRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [stripScrollKey])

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

  const stripHint = showing
    ? showing.text || showing.placeholder || 'Thinking…'
    : busy
      ? thinking
        ? 'Heard a new line — thinking about what they asked…'
        : 'Writing guidance…'
      : listening
        ? "I'm listening to the interviewer. When they ask something, my suggested response appears here."
        : 'Waiting for the interviewer lines in E. Press Listen above if it is off.'

  const maxPanelW = Math.max(240, viewport.w - 16)
  const maxPanelH = Math.max(220, viewport.h - 16)
  const panelW = Math.min(layout.panelWidth ?? 400, maxPanelW)
  const panelH = Math.min(layout.panelHeight ?? 560, maxPanelH)
  const panelLeft = Math.max(8, Math.round((viewport.w - panelW) / 2))
  const panelTop = Math.max(8, Math.round((viewport.h - panelH) / 2))
  const stripHeightStyle =
    layout.textHeight != null ? { height: layout.textHeight, maxHeight: 'none' } : undefined

  const screenPoint = (event: { clientX: number; clientY: number }): { x: number; y: number } => ({
    x: window.screenX + event.clientX,
    y: window.screenY + event.clientY
  })

  const runStripResize = (drag: StripDrag): void => {
    drag.frame = null
    const seq = ++resizeSeqRef.current
    void window.smartide
      .resizeOverlay({ width: drag.wantW, height: drag.wantH })
      .then((bounds) => {
        if (!bounds || seq !== resizeSeqRef.current) return
        if (drag.dy === 0) {
          updateLayout({ windowWidth: bounds.width })
          return
        }
        const desired = Math.max(48, drag.startTextH + drag.dy)
        updateLayout({
          textHeight: Math.round(Math.min(desired, Math.max(48, bounds.height - 400))),
          windowWidth: bounds.width
        })
      })
      .catch(() => undefined)
  }

  const startStripResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const text = stripTextRef.current
    if (!text) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = screenPoint(event)
    const startW = window.innerWidth
    const startH = window.innerHeight
    stripDragRef.current = {
      startX: point.x,
      startY: point.y,
      startW,
      startH,
      startTextH: layout.textHeight ?? Math.max(text.clientHeight, 150),
      dy: 0,
      wantW: startW,
      wantH: startH,
      frame: null
    }
  }

  const moveStripResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = stripDragRef.current
    if (!drag) return
    const point = screenPoint(event)
    const dx = point.x - drag.startX
    const dy = point.y - drag.startY
    drag.dy = dy
    const wantW = Math.round(Math.max(380, Math.min(1800, drag.startW - dx)))
    const wantH = Math.round(Math.max(340, Math.min(1400, drag.startH + dy)))
    if (dy === 0) {
      updateLayout({ windowWidth: wantW })
    } else {
      const optimisticText = Math.round(
        Math.max(48, Math.min(Math.max(48, wantH - 400), drag.startTextH + dy))
      )
      updateLayout({ textHeight: optimisticText, windowWidth: wantW })
    }
    if (wantW === drag.wantW && wantH === drag.wantH) return
    drag.wantW = wantW
    drag.wantH = wantH
    if (drag.frame != null) return
    drag.frame = window.requestAnimationFrame(() => {
      const live = stripDragRef.current
      if (live) runStripResize(live)
    })
  }

  const endStripResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = stripDragRef.current
    if (!drag) return
    if (drag.frame != null) {
      window.cancelAnimationFrame(drag.frame)
      drag.frame = null
      runStripResize(drag)
    }
    stripDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const resetStripResize = (event: ReactMouseEvent<HTMLSpanElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    resizeSeqRef.current += 1
    updateLayout({ textHeight: null, windowWidth: null })
    void window.smartide.resizeOverlay({ reset: true }).catch(() => undefined)
  }

  const runPanelResize = (drag: PanelDrag): void => {
    drag.frame = null
    if (drag.wantWinW <= drag.startWinW && drag.wantWinH <= drag.startWinH) return
    const seq = ++resizeSeqRef.current
    void window.smartide
      .resizeOverlay({ width: drag.wantWinW, height: drag.wantWinH })
      .then((bounds) => {
        if (!bounds || seq !== resizeSeqRef.current) return
        updateLayout({
          panelWidth: Math.round(Math.max(320, Math.min(drag.wantW, bounds.width - 20))),
          panelHeight: Math.round(Math.max(280, Math.min(drag.wantH, bounds.height - 20)))
        })
      })
      .catch(() => undefined)
  }

  const startPanelResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const panel = panelRef.current
    if (!panel) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = screenPoint(event)
    const rect = panel.getBoundingClientRect()
    const startWinW = window.innerWidth
    const startWinH = window.innerHeight
    panelDragRef.current = {
      startX: point.x,
      startY: point.y,
      startPanelW: rect.width,
      startPanelH: rect.height,
      startWinW,
      startWinH,
      dx: 0,
      dy: 0,
      wantW: Math.round(rect.width),
      wantH: Math.round(rect.height),
      wantWinW: startWinW,
      wantWinH: startWinH,
      frame: null
    }
  }

  const movePanelResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = panelDragRef.current
    if (!drag) return
    const point = screenPoint(event)
    const dx = point.x - drag.startX
    const dy = point.y - drag.startY
    drag.dx = dx
    drag.dy = dy
    const wantW = Math.round(Math.max(320, Math.min(2000, drag.startPanelW + dx)))
    const wantH = Math.round(Math.max(280, Math.min(1800, drag.startPanelH + dy)))
    drag.wantW = wantW
    drag.wantH = wantH
    updateLayout({ panelWidth: wantW, panelHeight: wantH })
    const wantWinW = Math.max(drag.wantWinW, wantW + 24)
    const wantWinH = Math.max(drag.wantWinH, wantH + 24)
    if (wantWinW === drag.wantWinW && wantWinH === drag.wantWinH) return
    drag.wantWinW = wantWinW
    drag.wantWinH = wantWinH
    if (drag.frame != null) return
    drag.frame = window.requestAnimationFrame(() => {
      const live = panelDragRef.current
      if (live) runPanelResize(live)
    })
  }

  const endPanelResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = panelDragRef.current
    if (!drag) return
    if (drag.frame != null) {
      window.cancelAnimationFrame(drag.frame)
      drag.frame = null
      runPanelResize(drag)
    }
    panelDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const resetPanelResize = (event: ReactMouseEvent<HTMLSpanElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    resizeSeqRef.current += 1
    panelDragRef.current = null
    updateLayout({ panelWidth: null, panelHeight: null })
  }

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
                onClick={() => void window.smartide.hide()}
                aria-label="Go invisible"
                title="Go invisible — keeps listening and recording in the background (restore with the tray icon or shortcut)"
              >
                I
              </button>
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
            ref={stripTextRef}
            className={`maya-coach-text${stripLast?.error ? ' error' : ''}${stripLast?.streaming ? ' streaming' : ''}`}
            aria-live="polite"
            data-kind={stripHistory.length > 0 ? 'coach' : 'hint'}
            style={stripHeightStyle}
          >
            {stripHistory.length > 0 ? (
              <div className="maya-coach-history">
                {stripHistory.map((item) => (
                  <div key={item.id} className="maya-coach-entry" data-kind={item.kind}>
                    <div className="maya-coach-entry-label">
                      {item.kind === 'coach' ? `Heard: “${item.trigger}”` : 'You asked Maya'}
                    </div>
                    <div className="maya-coach-entry-body">
                      {item.text || item.placeholder || 'Thinking…'}
                      {item.streaming && <span className="maya-caret" aria-hidden="true" />}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              stripHint
            )}
          </div>
        </div>
        <span
          className="maya-coach-grip"
          role="separator"
          aria-label="Resize Maya response"
          title="Drag left or down to enlarge Maya's response. Double-click to reset."
          onPointerDown={startStripResize}
          onPointerMove={moveStripResize}
          onPointerUp={endStripResize}
          onPointerCancel={endStripResize}
          onDoubleClick={resetStripResize}
        />
      </section>
      {open &&
        createPortal(
          <aside
            ref={panelRef}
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
                onClick={() => {
                  setOpen(false)
                  void window.smartide.hide()
                }}
                aria-label="Go invisible from Maya"
                title="Go invisible — keeps listening and recording in the background (restore with the tray icon or shortcut)"
              >
                I
              </button>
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
            <span
              className="maya-panel-grip"
              role="separator"
              aria-label="Resize Maya panel"
              title="Drag to resize Maya's panel. Double-click to reset."
              onPointerDown={startPanelResize}
              onPointerMove={movePanelResize}
              onPointerUp={endPanelResize}
              onPointerCancel={endPanelResize}
              onDoubleClick={resetPanelResize}
            />
          </aside>,
          document.body
        )}
    </>
  )
}
