import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import type { EvalProgress, EvalReport, MayaGap, MayaLiveState, MayaSessionStatus, PlanInfo, RunInfo } from '../../shared/types'
import { workRequest, type WorkRequest } from '../../shared/mayaWork'
import { EvalPanel } from './EvalPanel'
import { MarkdownLite } from './MarkdownLite'
import { MayaGirl, MOOD_PALETTE } from './MayaAvatar'
import { readPlanPrompt, sameProjectRoot, writePlanPrompt } from './designScope'
import {
  appendPlanRequirement,
  buildMayaContext,
  buildMayaStatus,
  gapFixInstruction,
  interpretMayaMessage,
  MAYA_HELP_TEXT,
  planRequirementLine,
  statusReportText,
  summarizeBrowserSnapshot,
  type MayaBrowserSnapshot,
  type MayaOutcome,
  type MayaPlanSnapshot,
  type MayaRunSnapshot,
  type MayaSignal,
  type MayaStatus
} from '../../shared/mayaCore'

const AVATAR_SIZE = 64
const POS_KEY = 'smartide.maya.pos.v1'
const SIZE_KEY = 'smartide.maya.size.v1'
const DEFAULT_PANEL_W = 368
const DEFAULT_PANEL_H = 520
const MIN_PANEL_W = 300
const MIN_PANEL_H = 260
const MAX_GAP_PROPOSALS_PER_ITEM = 2
const RESIZE_DIRS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const
type ResizeDir = (typeof RESIZE_DIRS)[number]

interface Pos {
  x: number
  y: number
}

interface PanelRect {
  x: number
  y: number
  w: number
  h: number
}

interface PanelSize {
  w: number
  h: number
}

type ProposalAction =
  | { type: 'pause'; stopChat: boolean; stopDesign: boolean; runIds: string[] }
  | { type: 'resume'; runIds: string[] }
  | { type: 'fix-design'; gap: MayaGap }
  | { type: 'append-plan'; gap: MayaGap }

type MayaItem =
  | { id: number; kind: 'user'; text: string }
  | {
      id: number
      kind: 'maya'
      text: string
      streaming?: boolean
      error?: boolean
      placeholder?: string
    }
  | { id: number; kind: 'gaps'; summary: string; gaps: MayaGap[]; reportId: string }
  | {
      id: number
      kind: 'proposal'
      title: string
      detail: string
      action: ProposalAction
      status: 'pending' | 'running' | 'done' | 'denied' | 'error'
      result?: string
    }

interface MayaRuntime {
  chatStreaming: boolean
  designStreaming: boolean
  runs: RunInfo[]
}

function clampPos(pos: Pos): Pos {
  const maxX = Math.max(8, window.innerWidth - AVATAR_SIZE - 8)
  const maxY = Math.max(8, window.innerHeight - AVATAR_SIZE - 8)
  return {
    x: Math.min(Math.max(8, pos.x), maxX),
    y: Math.min(Math.max(8, pos.y), maxY)
  }
}

function defaultPos(): Pos {
  return {
    x: Math.max(12, window.innerWidth - AVATAR_SIZE - 24),
    y: Math.max(12, window.innerHeight - AVATAR_SIZE - 120)
  }
}

function readPos(): Pos {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(POS_KEY) ?? '{}') as {
      x?: unknown
      y?: unknown
    }
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return clampPos({ x: parsed.x, y: parsed.y })
    }
  } catch {
    /* fall through to the default corner */
  }
  return defaultPos()
}

function readPanelSize(): PanelSize {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SIZE_KEY) ?? '{}') as {
      w?: unknown
      h?: unknown
    }
    if (
      typeof parsed.w === 'number' &&
      typeof parsed.h === 'number' &&
      Number.isFinite(parsed.w) &&
      Number.isFinite(parsed.h)
    ) {
      return {
        w: Math.max(MIN_PANEL_W, Math.min(4000, parsed.w)),
        h: Math.max(MIN_PANEL_H, Math.min(4000, parsed.h))
      }
    }
  } catch {
    /* fall through to the default size */
  }
  return { w: DEFAULT_PANEL_W, h: DEFAULT_PANEL_H }
}

function clampPanelRect(rect: PanelRect, width: number, height: number): PanelRect {
  const maxW = Math.max(200, width - 16)
  const maxH = Math.max(200, height - 16)
  const w = Math.min(Math.max(MIN_PANEL_W, rect.w), maxW)
  const h = Math.min(Math.max(MIN_PANEL_H, rect.h), maxH)
  return {
    x: Math.min(Math.max(8, rect.x), Math.max(8, width - w - 8)),
    y: Math.min(Math.max(8, rect.y), Math.max(8, height - h - 8)),
    w,
    h
  }
}

function defaultPanelRect(pos: Pos, size: PanelSize, width: number, height: number): PanelRect {
  const maxW = Math.max(200, width - 16)
  const maxH = Math.max(200, height - 16)
  const w = Math.min(Math.max(MIN_PANEL_W, size.w), maxW)
  const h = Math.min(Math.max(MIN_PANEL_H, size.h), maxH)
  let x = pos.x - w - 12
  if (x < 12) x = pos.x + AVATAR_SIZE + 12
  x = Math.min(Math.max(12, x), Math.max(12, width - w - 12))
  const y = Math.min(Math.max(12, pos.y + AVATAR_SIZE - h), Math.max(12, height - h - 12))
  return { x, y, w, h }
}

function cleanError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function reportText(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

function formatClock(stamp: number | null): string {
  if (!stamp) return 'not yet'
  const date = new Date(stamp)
  const age = Math.max(0, Date.now() - stamp)
  if (age < 60_000) return 'just now'
  if (age < 3_600_000) return `${Math.round(age / 60_000)}m ago`
  if (age < 86_400_000) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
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

function SurfaceSummary({
  surface,
  signals
}: {
  surface: MayaLiveState['surface']
  signals: MayaSignal[]
}): ReactElement {
  return (
    <div className="maya-surface">
      <div className="maya-arch-head">
        <h3 className="maya-arch-title">Design workspace</h3>
        {surface.activeView && <span className="maya-flag">{surface.activeView}</span>}
      </div>
      <SignalList signals={signals} />
      {(surface.designRequirementIds.length > 0 || surface.askCompletedAt !== null) && (
        <details>
          <summary>Requirements and sources</summary>
          {surface.designRequirementIds.length > 0 && (
            <p>Requirement IDs: {surface.designRequirementIds.join(', ')}</p>
          )}
          {surface.askCompletedAt !== null && (
            <p>
              {surface.askKeyRequirements} key requirements · {surface.askRequiredBehaviors} required behaviors
              {surface.askSources.length > 0 && ` · Sources: ${surface.askSources.join(', ')}`}
            </p>
          )}
          {surface.askMissingItems.length > 0 && (
            <ul aria-label="Missing asks">
              {surface.askMissingItems.map((item, index) => <li key={index}>{item}</li>)}
            </ul>
          )}
        </details>
      )}
    </div>
  )
}

function HistoryList({
  label,
  entries
}: {
  label: 'Journey timeline' | 'Compliance log'
  entries: MayaLiveState['journey'] | MayaLiveState['compliance']
}): ReactElement {
  const [expanded, setExpanded] = useState(false)
  const previewSize = 4
  const visible = expanded ? entries : entries.slice(0, previewSize)
  return (
    <div className="maya-history">
      <h3 className="maya-arch-title">{label}</h3>
      <ol aria-label={label}>
        {visible.map((entry) => {
          const journey = 'stage' in entry
          const recommendation = !journey && entry.recommendation
          const resolved = !journey && (entry.action === 'resolved' || entry.action === 'cleared')
          const summary = (
            <>
              <span className="maya-history-meta">
                {formatClock(entry.createdAt)} · {journey && `${entry.stage} · `}{entry.action} · {entry.severity}
              </span>{' '}
              {entry.title}
            </>
          )
          return (
            <li key={entry.id} className={`sev-${resolved ? 'ok' : entry.severity}`}>
              {entry.detail || recommendation ? (
                <details>
                  <summary>{summary}</summary>
                  {entry.detail && <p>{entry.detail}</p>}
                  {recommendation && <p>Recommendation: {recommendation}</p>}
                </details>
              ) : summary}
            </li>
          )
        })}
      </ol>
      {!entries.length && <span className="maya-arch-more">No entries yet.</span>}
      {entries.length > previewSize && (
        <button
          type="button"
          className="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Hide' : 'Show'} older {label === 'Journey timeline' ? 'events' : 'compliance entries'}{' '}
          ({entries.length - previewSize})
        </button>
      )}
    </div>
  )
}

export function Maya({
  projectRoot,
  projects,
  chatPanel,
  onWork,
  onSessionChange
}: {
  onWork: (request: WorkRequest) => void
  onSessionChange?: (session: MayaSessionStatus | null) => void
  projectRoot: string | null
  projects: { root: string }[]
  chatPanel: (sessionId?: string) => ReactNode
}): ReactElement {
  const [open, setOpen] = useState(false)
  const [memoryOn, setMemoryOn] = useState(true)
  const [interviewOn, setInterviewOn] = useState(true)
  const [tab, setTab] = useState<'agent' | 'chat' | 'eval'>('agent')
  const [evalReport, setEvalReport] = useState<EvalReport | null>(null)
  const [evalRunning, setEvalRunning] = useState(false)
  const [evalProgress, setEvalProgress] = useState<EvalProgress | null>(null)
  const [evalError, setEvalError] = useState<string | null>(null)
  const [evalNotice, setEvalNotice] = useState<string | null>(null)
  const [hidden, setHidden] = useState(false)
  const [pos, setPos] = useState<Pos>(readPos)
  const [panelSize, setPanelSize] = useState<PanelSize>(readPanelSize)
  const [panelRect, setPanelRect] = useState<PanelRect | null>(null)
  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight
  }))
  const [dragging, setDragging] = useState(false)
  const [chatStreaming, setChatStreaming] = useState(false)
  const [chatApprovalCommand, setChatApprovalCommand] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<MayaOutcome | null>(null)
  const [runs, setRuns] = useState<RunInfo[]>([])
  const [plans, setPlans] = useState<PlanInfo[]>([])
  const [designChars, setDesignChars] = useState(0)
  const [planPromptChars, setPlanPromptChars] = useState(() =>
    projectRoot ? readPlanPrompt(projectRoot).length : 0
  )
  const [designStreaming, setDesignStreaming] = useState(false)
  const [browserState, setBrowserState] = useState<MayaBrowserSnapshot | null>(null)
  const [session, setSession] = useState<MayaSessionStatus | null>(null)
  const [sessionError, setSessionError] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [priorId, setPriorId] = useState('')
  const [live, setLive] = useState<MayaLiveState | null>(null)
  const [liveBusy, setLiveBusy] = useState<'audit' | 'checkpoint' | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [items, setItems] = useState<MayaItem[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'ask' | 'gaps' | 'action' | null>(null)

  const nextIdRef = useRef(1)
  const askIdRef = useRef<number | null>(null)
  const busyRef = useRef(busy)
  busyRef.current = busy
  const posRef = useRef(pos)
  posRef.current = pos
  const panelRectRef = useRef(panelRect)
  panelRectRef.current = panelRect
  const panelSizeRef = useRef(panelSize)
  panelSizeRef.current = panelSize
  const runtimeRef = useRef<MayaRuntime>({ chatStreaming, designStreaming, runs })
  runtimeRef.current = { chatStreaming, designStreaming, runs }
  const dragRef = useRef<{
    startX: number
    startY: number
    originX: number
    originY: number
    panelStart: PanelRect | null
    moved: boolean
    pointerId: number
  } | null>(null)
  const suppressClickRef = useRef(false)
  const logRef = useRef<HTMLDivElement>(null)

  const newId = useCallback((): number => {
    const id = nextIdRef.current
    nextIdRef.current += 1
    return id
  }, [])

  const pushItem = useCallback((item: MayaItem): void => {
    setItems((previous) => [...previous, item])
  }, [])

  const refreshDesign = useCallback((): void => {
    if (!projectRoot) return
    void window.smartide
      .designDoc(projectRoot)
      .then((doc) => setDesignChars(doc.text.length))
      .catch(() => undefined)
  }, [projectRoot])

  const runSnapshot = useMemo<MayaRunSnapshot[]>(
    () =>
      runs.map((run) => ({
        id: run.id,
        title: run.title,
        status: run.status,
        pendingApproval: run.pendingApproval?.command ?? null,
        error: run.error,
        finishedAt: run.finishedAt,
        merged: run.merged
      })),
    [runs]
  )

  const planSnapshot = useMemo<MayaPlanSnapshot[]>(
    () =>
      plans.map((plan) => ({
        id: plan.id,
        title: plan.title,
        status: plan.status,
        stepsTotal: plan.steps.length,
        stepsDone: plan.steps.filter((step) => step.status === 'done').length,
        updatedAt: plan.updatedAt,
        error: plan.error
      })),
    [plans]
  )

  const status = useMemo<MayaStatus>(
    () =>
      buildMayaStatus({
        chatStreaming,
        chatApprovalCommand,
        lastOutcome: outcome,
        runs: runSnapshot,
        plans: planSnapshot,
        designChars,
        planPromptChars,
        designStreaming,
        now,
        browser: browserState,
        architect: live?.architect ?? null,
        surface: live?.surface ?? null
      }),
    [
      chatStreaming,
      chatApprovalCommand,
      outcome,
      runSnapshot,
      planSnapshot,
      designChars,
      planPromptChars,
      designStreaming,
      now,
      browserState,
      live
    ]
  )
  const statusRef = useRef(status)
  statusRef.current = status

  const palette = MOOD_PALETTE[status.mood]
  const pausedRunIds = runs.filter((run) => run.status === 'paused').map((run) => run.id)
  const canPause =
    chatStreaming ||
    designStreaming ||
    runs.some((run) => run.status === 'running' || run.status === 'waiting')

  useEffect(() => {
    try {
      window.localStorage.setItem(POS_KEY, JSON.stringify(pos))
    } catch {
      /* storage unavailable */
    }
  }, [pos])

  useEffect(() => {
    try {
      window.localStorage.setItem(SIZE_KEY, JSON.stringify(panelSize))
    } catch {
      /* storage unavailable */
    }
  }, [panelSize])

  useEffect(() => {
    const onResize = (): void => {
      const width = window.innerWidth
      const height = window.innerHeight
      setViewport({ w: width, h: height })
      setPos((previous) => clampPos(previous))
      setPanelRect((previous) =>
        previous ? clampPanelRect(previous, width, height) : previous
      )
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    refreshDesign()
    return window.smartide.onDesignChanged(refreshDesign)
  }, [refreshDesign])

  useEffect(() => window.smartide.maya.onShow(() => setHidden(false)), [])

  const roots = JSON.stringify(projects.map((tree) => tree.root))
  useEffect(() => {
    let current = true
    void window.smartide.maya.selectProject(projectRoot, JSON.parse(roots))
      .then((next) => {
        if (!current) return
        setSession(next)
        setSessionError(Boolean(projectRoot && !next))
      })
      .catch(() => { if (current) setSessionError(true) })
    return () => { current = false }
  }, [projectRoot, roots])

  const chooseSession = async (id: string): Promise<void> => {
    if (!session || choosing) return
    setChoosing(true)
    try {
      const next = await window.smartide.maya.chooseSession(session.selection, id)
      if (next) setSession(next)
      setSessionError(!next)
    } catch {
      setSessionError(true)
    } finally {
      setChoosing(false)
    }
  }

  const [archiveOverride, setArchiveOverride] = useState<MayaSessionStatus['archive'] | null>(null)
  useEffect(() => window.smartide.maya.onArchiveChanged((enabled) => {
    setArchiveOverride(enabled ? 'postgres' : 'local')
  }), [])
  const archive = archiveOverride ?? session?.archive
  const sessionId = session?.sessionId
  useEffect(() => { onSessionChange?.(session) }, [session, onSessionChange])
  useEffect(() => {
    setLive(null)
    if (!projectRoot || !sessionId) return
    let current = true
    const accept = (state: MayaLiveState | null): void => {
      if (!current || !state?.root || state.sessionId !== sessionId || !sameProjectRoot(state.root, projectRoot)) return
      setLive((previous) => previous && previous.updatedAt > state.updatedAt ? previous : state)
    }
    const off = window.smartide.maya.onLiveState(accept)
    void window.smartide.maya.liveState(projectRoot).then(accept).catch(() => undefined)
    return () => { current = false; off() }
  }, [projectRoot, sessionId])

  const auditArchitect = useCallback((): void => {
    const api = window.smartide.maya
    setLiveBusy('audit')
    void api
      .refreshArchitect(projectRoot ?? undefined)
      .catch(() => undefined)
      .finally(() => setLiveBusy(null))
  }, [projectRoot])

  const checkpointMemory = useCallback((): void => {
    const api = window.smartide.maya
    setLiveBusy('checkpoint')
    void api
      .memoryCheckpoint(projectRoot ?? undefined)
      .catch(() => undefined)
      .finally(() => setLiveBusy(null))
  }, [projectRoot])

  useEffect(() => {
    const api = window.smartide.browser
    const off = api.onEvent((event) => {
      if (event.type === 'state') setBrowserState(summarizeBrowserSnapshot(event.snapshot))
    })
    void api
      .snapshot()
      .then((snap) => setBrowserState(summarizeBrowserSnapshot(snap)))
      .catch(() => undefined)
    return off
  }, [])

  useEffect(() => {
    let timer: number | undefined
    let explicitBusy = false
    const offBusy = window.smartide.onDesignBusy((busy) => {
      explicitBusy = busy
      if (busy && timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
      setDesignStreaming(busy)
    })
    const offDelta = window.smartide.onDesignReviseDelta(() => {
      if (explicitBusy) return
      setDesignStreaming(true)
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!explicitBusy) setDesignStreaming(false)
      }, 1800)
    })
    return () => {
      offBusy()
      offDelta()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const offMemory = window.smartide.sessionMemory.onChanged((enabled) => {
      if (!cancelled) setMemoryOn(enabled !== false)
    })
    const offInterview = window.smartide.interviewAssistant.onChanged((enabled) => {
      if (!cancelled) setInterviewOn(enabled !== false)
    })
    void window.smartide.sessionMemory
      .get()
      .then((enabled) => {
        if (!cancelled) setMemoryOn(enabled !== false)
      })
      .catch(() => undefined)
    void window.smartide.interviewAssistant
      .get()
      .then((enabled) => {
        if (!cancelled) setInterviewOn(enabled !== false)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      offMemory()
      offInterview()
    }
  }, [])

  useEffect(() => {
    if (!(memoryOn && interviewOn)) setTab('agent')
  }, [memoryOn, interviewOn])

  useEffect(() => {
    const off = window.smartide.eval.onInterviewProgress((progress) => {
      setEvalProgress(progress)
    })
    return off
  }, [])

  const toggleMemory = (): void => {
    const next = !memoryOn
    setMemoryOn(next)
    void window.smartide.sessionMemory
      .set(next)
      .then((saved) => setMemoryOn(saved === true))
      .catch(() => setMemoryOn(!next))
  }

  const toggleInterview = (): void => {
    const next = !interviewOn
    setInterviewOn(next)
    void window.smartide.interviewAssistant
      .set(next)
      .then((saved) => setInterviewOn(saved === true))
      .catch(() => setInterviewOn(!next))
  }

  const runEval = async (): Promise<void> => {
    if (evalRunning) return
    if (!projectRoot) {
      setEvalError('Open a project folder to run the interview eval.')
      return
    }
    setEvalRunning(true)
    setEvalError(null)
    setEvalNotice(null)
    setEvalProgress(null)
    try {
      const report = await window.smartide.eval.runInterview(undefined, projectRoot)
      setEvalReport(report)
      if (report.reportPath) setEvalNotice(`Report saved to ${report.reportPath}`)
    } catch (error) {
      setEvalError(cleanError(error))
    } finally {
      setEvalRunning(false)
      setEvalProgress(null)
    }
  }

  const stopEval = (): void => {
    void window.smartide.eval.cancelInterview()
  }

  useEffect(() => {
    const offs = [
      window.smartide.chat.onDelta(() => setChatStreaming(true)),
      window.smartide.chat.onTool(() => setChatStreaming(true)),
      window.smartide.chat.onApproval((request) => {
        setChatStreaming(true)
        setChatApprovalCommand(request.command)
      }),
      window.smartide.chat.onDone(({ aborted }) => {
        setChatStreaming(false)
        setChatApprovalCommand(null)
        setOutcome(
          aborted
            ? null
            : { kind: 'success', message: 'The assistant finished its reply.', at: Date.now() }
        )
      }),
      window.smartide.chat.onError((message) => {
        setChatStreaming(false)
        setChatApprovalCommand(null)
        setOutcome({
          kind: 'error',
          message: `Assistant error: ${reportText(message)}`,
          at: Date.now()
        })
      }),
      window.smartide.maya.onDelta((delta) => {
        const id = askIdRef.current
        if (id === null || !delta) return
        setItems((previous) =>
          previous.map((item) =>
            item.id === id && item.kind === 'maya'
              ? { ...item, text: item.text + delta }
              : item
          )
        )
      })
    ]
    const onBusy = (event: Event): void => {
      setChatStreaming(Boolean((event as CustomEvent<boolean>).detail))
    }
    window.addEventListener('smartide:chat-busy', onBusy)
    return () => {
      for (const off of offs) off()
      window.removeEventListener('smartide:chat-busy', onBusy)
    }
  }, [])

  useEffect(() => {
    const refresh = (): void =>
      setPlanPromptChars(projectRoot ? readPlanPrompt(projectRoot).length : 0)
    window.addEventListener('smartide:plan-prompt-changed', refresh)
    window.addEventListener('smartide:plan-prompt', refresh)
    window.addEventListener('storage', refresh)
    return () => {
      window.removeEventListener('smartide:plan-prompt-changed', refresh)
      window.removeEventListener('smartide:plan-prompt', refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [projectRoot])

  useEffect(() => {
    if (!projectRoot) {
      setRuns([])
      return
    }
    let cancelled = false
    const inScope = (root: string | null | undefined): boolean =>
      sameProjectRoot(root, projectRoot)
    const applyRun = (run: RunInfo): void => {
      setRuns((previous) => {
        const index = previous.findIndex((item) => item.id === run.id)
        if (index < 0) return [...previous, run]
        const next = [...previous]
        next[index] = run
        return next
      })
    }
    void window.smartide.runs
      .list()
      .then((list) => {
        if (!cancelled) setRuns(list.filter((run) => inScope(run.root)))
      })
      .catch(() => undefined)
    const off = window.smartide.runs.onEvent((event) => {
      if (event.type === 'status' || event.type === 'done') {
        if (!inScope(event.run.root)) return
        applyRun(event.run)
      } else if (event.type === 'removed') {
        setRuns((previous) => previous.filter((run) => run.id !== event.runId))
      } else if (event.type === 'error') {
        setRuns((previous) =>
          previous.map((run) =>
            run.id === event.runId ? { ...run, error: run.error ?? event.message } : run
          )
        )
      }
    })
    return () => {
      cancelled = true
      off()
    }
  }, [projectRoot])

  useEffect(() => {
    if (!projectRoot) {
      setPlans([])
      return
    }
    let cancelled = false
    const inScope = (root: string | null | undefined): boolean =>
      sameProjectRoot(root, projectRoot)
    void window.smartide.plans
      .list()
      .then((list) => {
        if (!cancelled) setPlans(list.filter((plan) => inScope(plan.root)))
      })
      .catch(() => undefined)
    const off = window.smartide.plans.onEvent((event) => {
      if (event.type === 'plan') {
        if (!inScope(event.plan.root)) return
        setPlans((previous) => {
          const index = previous.findIndex((plan) => plan.id === event.plan.id)
          if (index < 0) return [...previous, event.plan]
          const next = [...previous]
          next[index] = event.plan
          return next
        })
      } else {
        setPlans((previous) => previous.filter((plan) => plan.id !== event.planId))
      }
    })
    return () => {
      cancelled = true
      off()
    }
  }, [projectRoot])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    refreshDesign()
    setPlanPromptChars(projectRoot ? readPlanPrompt(projectRoot).length : 0)
    if (!projectRoot) {
      setRuns([])
      setPlans([])
      return
    }
    const inScope = (root: string | null | undefined): boolean =>
      sameProjectRoot(root, projectRoot)
    void window.smartide.runs
      .list()
      .then((list) => {
        if (!cancelled) setRuns(list.filter((run) => inScope(run.root)))
      })
      .catch(() => undefined)
    void window.smartide.plans
      .list()
      .then((list) => {
        if (!cancelled) setPlans(list.filter((plan) => inScope(plan.root)))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, refreshDesign, projectRoot])

  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [items, busy])

  const say = (text: string, error = false): void => {
    pushItem({ id: newId(), kind: 'maya', text, error })
  }

  const sayStatus = (): void => {
    say(statusReportText(statusRef.current))
  }

  const addProposal = (title: string, detail: string, action: ProposalAction): void => {
    pushItem({ id: newId(), kind: 'proposal', title, detail, action, status: 'pending' })
  }

  const proposePause = (): void => {
    const runtime = runtimeRef.current
    const runIds = runtime.runs
      .filter((run) => run.status === 'running' || run.status === 'waiting')
      .map((run) => run.id)
    const stopChat = runtime.chatStreaming
    const stopDesign = runtime.designStreaming
    if (!stopChat && !stopDesign && !runIds.length) {
      say('Nothing is running right now, so there is nothing to pause.')
      return
    }
    const parts: string[] = []
    if (stopChat) parts.push('stop the current assistant reply')
    if (stopDesign) parts.push('stop the design document rewrite')
    if (runIds.length) {
      parts.push(`pause ${runIds.length} running agent${runIds.length === 1 ? '' : 's'}`)
    }
    addProposal(
      'Pause active work?',
      `Maya will ${parts.join(', ')}. Approval rules for commands stay as they are.`,
      { type: 'pause', stopChat, stopDesign, runIds }
    )
  }

  const proposeResume = (): void => {
    const runIds = runtimeRef.current.runs
      .filter((run) => run.status === 'paused')
      .map((run) => run.id)
    if (!runIds.length) {
      say('No paused runs to resume.')
      return
    }
    addProposal(
      'Resume paused runs?',
      `Maya will resume ${runIds.length} paused agent${runIds.length === 1 ? '' : 's'} from where they stopped.`,
      { type: 'resume', runIds }
    )
  }

  const startGapCheck = async (): Promise<void> => {
    if (busyRef.current) return
    setBusy('gaps')
    const id = newId()
    pushItem({
      id,
      kind: 'maya',
      text: '',
      placeholder: 'Checking the plan, attached sources and design document for gaps…',
      streaming: true
    })
    try {
      const result = await window.smartide.maya.checkGaps({
        planPrompt: projectRoot ? readPlanPrompt(projectRoot) : '',
        root: projectRoot
      })
      if (result.ok && result.report) {
        const report = result.report
        setItems((previous) =>
          previous.map((item): MayaItem =>
            item.id === id
              ? {
                  id,
                  kind: 'gaps',
                  summary: report.summary,
                  gaps: report.gaps.slice(0, 24),
                  reportId: `report-${id}`
                }
              : item
          )
        )
      } else {
        setItems((previous) =>
          previous.map((item): MayaItem =>
            item.id === id
              ? {
                  id,
                  kind: 'maya',
                  text: result.canceled
                    ? 'Stopped the gap check.'
                    : (result.error ?? 'Maya could not check the documents.'),
                  error: !result.canceled
                }
              : item
          )
        )
      }
    } catch (error) {
      setItems((previous) =>
        previous.map((item): MayaItem =>
          item.id === id ? { id, kind: 'maya', text: cleanError(error), error: true } : item
        )
      )
    } finally {
      setBusy(null)
    }
  }

  const askMaya = async (question: string): Promise<void> => {
    if (busyRef.current) return
    setBusy('ask')
    const id = newId()
    pushItem({
      id,
      kind: 'maya',
      text: '',
      placeholder: 'Thinking…',
      streaming: true
    })
    askIdRef.current = id
    try {
      const result = await window.smartide.maya.ask({
        question,
        context: buildMayaContext(statusRef.current),
        root: projectRoot
      })
      if (result.ok && result.text) {
        setItems((previous) =>
          previous.map((item): MayaItem =>
            item.id === id && item.kind === 'maya'
              ? { ...item, text: result.text as string, streaming: false, placeholder: undefined }
              : item
          )
        )
      } else {
        setItems((previous) =>
          previous.map((item): MayaItem =>
            item.id === id && item.kind === 'maya'
              ? {
                  ...item,
                  text: result.canceled
                    ? item.text
                      ? `${item.text}\n\n[stopped]`
                      : 'Stopped.'
                    : (result.error ?? 'Maya could not answer.'),
                  streaming: false,
                  placeholder: undefined,
                  error: !result.canceled
                }
              : item
          )
        )
      }
    } catch (error) {
      setItems((previous) =>
        previous.map((item): MayaItem =>
          item.id === id && item.kind === 'maya'
            ? { ...item, text: cleanError(error), streaming: false, placeholder: undefined, error: true }
            : item
        )
      )
    } finally {
      askIdRef.current = null
      setBusy(null)
    }
  }

  const submit = (raw: string): void => {
    const text = raw.trim()
    if (!text || busyRef.current) return
    setDraft('')
    pushItem({ id: newId(), kind: 'user', text })
    const work = sessionId && workRequest(text)
    if (work) {
      onWork(work)
      say('I opened a local draft. Review it before sending anything.')
      return
    }
    const intent = interpretMayaMessage(text)
    if (intent === 'status') {
      sayStatus()
      return
    }
    if (intent === 'help') {
      say(MAYA_HELP_TEXT)
      return
    }
    if (intent === 'gaps') {
      void startGapCheck()
      return
    }
    if (intent === 'pause') {
      proposePause()
      return
    }
    if (intent === 'resume') {
      proposeResume()
      return
    }
    void askMaya(text)
  }

  const stopMaya = (): void => {
    const current = busyRef.current
    if (current === 'action') void window.smartide.designReviseCancel()
    if (current === 'ask' || current === 'gaps' || current === 'action') {
      void window.smartide.maya.cancel()
    }
  }

  const approveProposal = async (itemId: number, action: ProposalAction): Promise<void> => {
    if (busyRef.current) return
    setItems((previous) =>
      previous.map((item) =>
        item.id === itemId && item.kind === 'proposal' ? { ...item, status: 'running' } : item
      )
    )
    if (action.type === 'fix-design') setBusy('action')
    try {
      let resultText = ''
      if (action.type === 'pause') {
        const done: string[] = []
        if (action.stopChat) {
          await window.smartide.chat.cancel()
          setChatStreaming(false)
          done.push('Stopped the current assistant reply.')
        }
        if (action.stopDesign) {
          await window.smartide.designReviseCancel()
          setDesignStreaming(false)
          refreshDesign()
          done.push('Stopped the design document rewrite.')
        }
        for (const id of action.runIds) {
          try {
            await window.smartide.runs.pause(id)
            done.push('Paused an active run.')
          } catch (error) {
            done.push(`Could not pause one run: ${cleanError(error)}`)
          }
        }
        resultText = done.join(' ') || 'Nothing was active.'
        setRuns(await window.smartide.runs.list().catch(() => runtimeRef.current.runs))
      } else if (action.type === 'resume') {
        const done: string[] = []
        for (const id of action.runIds) {
          try {
            await window.smartide.runs.resume(id)
            done.push('Resumed a paused run.')
          } catch (error) {
            done.push(`Could not resume one run: ${cleanError(error)}`)
          }
        }
        resultText = done.join(' ') || 'No paused runs were found.'
        setRuns(await window.smartide.runs.list().catch(() => runtimeRef.current.runs))
      } else if (action.type === 'fix-design') {
        const gap = action.gap
        const doc = await window.smartide.designDoc(projectRoot ?? undefined)
        const revise = await window.smartide.designRevise({
          instruction: gapFixInstruction(gap),
          doc: doc.text,
          root: projectRoot
        })
        if (revise.ok && revise.doc) {
          const saved = await window.smartide.designSave(revise.doc, projectRoot ?? undefined)
          setDesignChars(saved.text.length)
          resultText = `Saved into the design document: ${revise.summary || gap.title}`
        } else if (revise.canceled) {
          resultText = 'Stopped the design fix. Nothing was changed.'
        } else {
          throw new Error(revise.error ?? 'The design document was not changed.')
        }
      } else if (action.type === 'append-plan') {
        const gap = action.gap
        const appended = appendPlanRequirement(
          projectRoot ? readPlanPrompt(projectRoot) : '',
          planRequirementLine(gap)
        )
        if (!appended.ok) throw new Error(appended.error)
        writePlanPrompt(appended.text, projectRoot)
        window.dispatchEvent(new Event('smartide:plan-prompt'))
        setPlanPromptChars(appended.text.length)
        resultText = 'Added to the plan prompt in Design > Plan.'
      }
      setItems((previous) =>
        previous.map((item) =>
          item.id === itemId && item.kind === 'proposal'
            ? { ...item, status: 'done', result: resultText }
            : item
        )
      )
    } catch (error) {
      setItems((previous) =>
        previous.map((item) =>
          item.id === itemId && item.kind === 'proposal'
            ? { ...item, status: 'error', result: cleanError(error) }
            : item
        )
      )
    } finally {
      if (busyRef.current === 'action') setBusy(null)
    }
  }

  const denyProposal = (itemId: number): void => {
    setItems((previous) =>
      previous.map((item) =>
        item.id === itemId && item.kind === 'proposal' && item.status === 'pending'
          ? { ...item, status: 'denied', result: 'Declined. Nothing was changed.' }
          : item
      )
    )
  }

  const gapProposal = (gap: MayaGap, kind: 'append-plan' | 'fix-design'): void => {
    if (busyRef.current) return
    if (kind === 'append-plan') {
      addProposal(
        `Add "${gap.title}" to the plan prompt?`,
        'Maya will append this requirement as a bullet in Design > Plan. The plan prompt is not regenerated automatically.',
        { type: 'append-plan', gap }
      )
    } else {
      addProposal(
        `Fix "${gap.title}" in the design document?`,
        'Maya will rewrite the design document with the model to cover this gap. Nothing changes unless the rewrite succeeds.',
        { type: 'fix-design', gap }
      )
    }
  }

  const onAvatarPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const pointerId = event.pointerId
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: posRef.current.x,
      originY: posRef.current.y,
      panelStart: panelRectRef.current,
      moved: false,
      pointerId
    }
    const onMove = (moveEvent: PointerEvent): void => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== pointerId) return
      const dx = moveEvent.clientX - drag.startX
      const dy = moveEvent.clientY - drag.startY
      if (!drag.moved && Math.hypot(dx, dy) < 5) return
      drag.moved = true
      setDragging(true)
      const nextPos = clampPos({ x: drag.originX + dx, y: drag.originY + dy })
      dragRef.current = { ...drag, moved: true }
      setPos(nextPos)
      if (drag.panelStart) {
        const movedX = nextPos.x - drag.originX
        const movedY = nextPos.y - drag.originY
        setPanelRect(
          clampPanelRect(
            {
              ...drag.panelStart,
              x: drag.panelStart.x + movedX,
              y: drag.panelStart.y + movedY
            },
            window.innerWidth,
            window.innerHeight
          )
        )
      }
    }
    const finish = (finishEvent: PointerEvent): void => {
      if (finishEvent.pointerId !== pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      const drag = dragRef.current
      dragRef.current = null
      setDragging(false)
      if (drag?.moved) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  const onAvatarClick = (): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (open) {
      setOpen(false)
      setPanelRect(null)
      return
    }
    const rect = defaultPanelRect(
      posRef.current,
      panelSizeRef.current,
      window.innerWidth,
      window.innerHeight
    )
    setPanelRect(rect)
    setOpen(true)
  }

  const startPanelResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    dir: ResizeDir
  ): void => {
    if (event.button !== 0) return
    const start = panelRectRef.current
    if (!start) return
    event.preventDefault()
    event.stopPropagation()
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    document.body.classList.add('maya-resizing')
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const width = window.innerWidth
      const height = window.innerHeight
      const maxW = Math.max(200, width - 16)
      const maxH = Math.max(200, height - 16)
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY
      let left = start.x
      let top = start.y
      let right = start.x + start.w
      let bottom = start.y + start.h
      if (dir.includes('e')) {
        right = Math.min(Math.max(start.x + MIN_PANEL_W, right + dx), Math.min(start.x + maxW, width - 8))
      }
      if (dir.includes('s')) {
        bottom = Math.min(Math.max(start.y + MIN_PANEL_H, bottom + dy), Math.min(start.y + maxH, height - 8))
      }
      if (dir.includes('w')) {
        left = Math.max(Math.min(start.x + start.w - MIN_PANEL_W, left + dx), 8)
      }
      if (dir.includes('n')) {
        top = Math.max(Math.min(start.y + start.h - MIN_PANEL_H, top + dy), 8)
      }
      const next = {
        x: left,
        y: top,
        w: right - left,
        h: bottom - top
      }
      setPanelRect(next)
      setPanelSize({ w: next.w, h: next.h })
    }
    const finish = (finishEvent: PointerEvent): void => {
      if (finishEvent.pointerId !== pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.classList.remove('maya-resizing')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  const closePanel = (): void => {
    setOpen(false)
    setPanelRect(null)
  }

  const onComposeKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit(draft)
    }
  }

  const fallbackRect = defaultPanelRect(pos, panelSize, viewport.w, viewport.h)
  const panel = panelRect
    ? clampPanelRect(panelRect, viewport.w, viewport.h)
    : fallbackRect
  const panelLeft = panel.x
  const panelTop = panel.y
  const panelW = panel.w
  const panelH = panel.h

  const renderItem = (item: MayaItem): ReactElement => {
    if (item.kind === 'user') {
      return (
        <div key={item.id} className="maya-item maya-user">
          {item.text}
        </div>
      )
    }
    if (item.kind === 'maya') {
      const body = item.text || item.placeholder || ''
      return (
        <div
          key={item.id}
          className={`maya-item maya-say${item.error ? ' maya-error' : ''}${item.streaming ? ' maya-streaming' : ''}`}
        >
          {item.error || item.streaming ? body : <MarkdownLite text={body} />}
          {item.streaming && <span className="maya-caret" aria-hidden="true" />}
        </div>
      )
    }
    if (item.kind === 'gaps') {
      return (
        <div key={item.id} className="maya-item maya-gaps">
          <p className="maya-gaps-summary">{item.summary}</p>
          {item.gaps.map((gap, index) => (
            <div
              key={index}
              className={`maya-gap maya-gap-${gap.severity}`}
              data-severity={gap.severity}
            >
              <div className="maya-gap-head">
                <span className={`maya-gap-sev maya-gap-sev-${gap.severity}`}>{gap.severity}</span>
                <span className="maya-gap-area">
                  {gap.area === 'both' ? 'plan + design' : gap.area}
                </span>
                <strong>{gap.title}</strong>
              </div>
              {gap.detail && <p className="maya-gap-detail">{gap.detail}</p>}
              {gap.fix && <p className="maya-gap-fix">Fix: {gap.fix}</p>}
              <div className="maya-gap-actions">
                {gap.area !== 'design' && (
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy !== null}
                    onClick={() => gapProposal(gap, 'append-plan')}
                  >
                    Add to plan
                  </button>
                )}
                {gap.area !== 'plan' && (
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy !== null}
                    onClick={() => gapProposal(gap, 'fix-design')}
                  >
                    Fix in design
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )
    }
    return (
      <div
        key={item.id}
        className={`maya-item maya-proposal maya-proposal-${item.status}`}
        data-proposal-status={item.status}
      >
        <strong>{item.title}</strong>
        <p>{item.detail}</p>
        {item.status === 'pending' && (
          <div className="maya-proposal-actions">
            <button
              type="button"
              className="maya-approve"
              disabled={busy !== null}
              onClick={() => void approveProposal(item.id, item.action)}
            >
              Approve
            </button>
            <button
              type="button"
              className="ghost maya-deny"
              disabled={busy !== null}
              onClick={() => denyProposal(item.id)}
            >
              Deny
            </button>
          </div>
        )}
        {item.status === 'running' && <p className="maya-proposal-result">Working on it…</p>}
        {item.result && <p className="maya-proposal-result">{item.result}</p>}
      </div>
    )
  }

  if (hidden) return <></>

  const viewsAvailable = memoryOn && interviewOn
  const needsChoice = Boolean(session && !sessionId)
  const headline = !projectRoot ? 'No project open' : needsChoice ? 'Choose a session to start monitoring' : status.headline
  const badge = needsChoice ? '?' : palette.badge
  const surfaceSignals = status.signals.filter((signal) => signal.source === 'surface')
  const findings = live?.architect.findings.filter((finding) => finding.status === 'open') ?? []
  return (
    <>
      <button
        type="button"
        className={`maya-avatar-button mood-${status.mood}${dragging ? ' dragging' : ''}${open ? ' on' : ''}`}
        style={{ left: pos.x, top: pos.y }}
        data-mood={status.mood}
        aria-label="Maya assistant"
        aria-expanded={open}
        title={`Maya: ${headline}`}
        onPointerDown={onAvatarPointerDown}
        onDragStart={(event) => event.preventDefault()}
        onClick={onAvatarClick}
      >
        <span className="maya-avatar-frame">
          <MayaGirl mood={status.mood} size={52} />
        </span>
        {badge && (
          <span className="maya-badge" aria-hidden="true">
            {badge}
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <aside
            className="maya-panel"
            role="dialog"
            aria-label="Maya"
            data-mood={status.mood}
            style={{
              left: panelLeft,
              top: panelTop,
              width: panelW,
              height: panelH,
              minWidth: MIN_PANEL_W,
              minHeight: MIN_PANEL_H
            }}
          >
            <header className="maya-head">
              <span className={`maya-head-avatar mood-${status.mood}`}>
                <MayaGirl mood={status.mood} size={40} />
              </span>
              <div className="maya-heading">
                <strong>Maya</strong>
                <span className="maya-headline">{headline}</span>
              </div>
              <button
                type="button"
                className="ghost maya-close"
                onClick={closePanel}
                aria-label="Close Maya"
              >
                Close
              </button>
              <button
                type="button"
                className="ghost maya-close"
                onClick={() => {
                  closePanel()
                  setHidden(true)
                }}
                aria-label="Hide Maya avatar"
                title="Go invisible — keeps listening and recording in the background (restore from the tray)"
              >
                I
              </button>
            </header>
            <div className="maya-modes" role="group" aria-label="Maya modes">
              <button
                type="button"
                className={interviewOn ? 'maya-mode on' : 'maya-mode'}
                aria-pressed={interviewOn}
                aria-label={interviewOn ? 'Turn interview assistant off' : 'Turn interview assistant on'}
                onClick={toggleInterview}
              >
                {interviewOn ? 'Interview ON' : 'Interview OFF'}
              </button>
              <button
                type="button"
                className={memoryOn ? 'maya-mode on' : 'maya-mode'}
                aria-pressed={memoryOn}
                aria-label={memoryOn ? 'Turn session memory off' : 'Turn session memory on'}
                onClick={toggleMemory}
              >
                {memoryOn ? 'Memory ON' : 'Memory OFF'}
              </button>
            </div>
            {viewsAvailable && (
              <div className="maya-view-tabs" role="tablist" aria-label="Maya assistant view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'agent'}
                  className={tab === 'agent' ? 'maya-view-tab on' : 'maya-view-tab'}
                  onClick={() => setTab('agent')}
                >
                  Agent
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'chat'}
                  className={tab === 'chat' ? 'maya-view-tab on' : 'maya-view-tab'}
                  onClick={() => setTab('chat')}
                >
                  Chat
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'eval'}
                  className={tab === 'eval' ? 'maya-view-tab on' : 'maya-view-tab'}
                  onClick={() => setTab('eval')}
                >
                  Eval
                </button>
              </div>
            )}
            {viewsAvailable && (
              <>
                <div
                  className="maya-panel-view maya-panel-chat"
                  hidden={tab !== 'chat'}
                >
                  {projectRoot && !sessionId ? (
                    <p className="maya-empty">Open a session in the Agent tab to start chatting.</p>
                  ) : chatPanel(sessionId ?? undefined)}
                </div>
                <div className="maya-panel-view maya-panel-eval" hidden={tab !== 'eval'}>
                  <EvalPanel
                    report={evalReport}
                    running={evalRunning}
                    progress={evalProgress}
                    error={evalError}
                    notice={evalNotice}
                    onRun={() => void runEval()}
                    onStop={stopEval}
                  />
                </div>
              </>
            )}
            <div className="maya-agent-view" hidden={viewsAvailable && tab !== 'agent'}>
              <div className="maya-monitor" role="region" aria-label="Maya monitor" tabIndex={0}>
                <p className="maya-speech" aria-live="polite">
                  {!projectRoot ? 'No project open. Open a folder to start a Maya session.'
                    : sessionError ? 'Maya could not open this session. Reopen the project to retry.'
                    : !session ? 'Opening workspace…'
                    : !sessionId ? 'Resume a previous session or start fresh. Saved history will be kept.'
                    : status.speech}
                </p>
                {session && !sessionId && (
                  <section className="maya-architect" aria-label="Maya session">
                    <h2 className="maya-arch-title">Previous session</h2>
                    {session.history.length > 1 ? (
                      <select
                        aria-label="Saved Maya sessions"
                        value={priorId || session.history[0].sessionId}
                        onChange={(event) => setPriorId(event.target.value)}
                        disabled={choosing}
                      >
                        {session.history.map(({ sessionId: id, savedAt }) => (
                          <option key={id} value={id}>{new Date(savedAt).toLocaleString()}</option>
                        ))}
                      </select>
                    ) : <p className="maya-arch-summary">{new Date(session.history[0].savedAt).toLocaleString()}</p>}
                    <div className="maya-arch-actions">
                      <button type="button" className="ghost" disabled={choosing}
                        onClick={() => void chooseSession(priorId || session.history[0].sessionId)}>
                        Resume previous session
                      </button>
                      <button type="button" className="ghost" disabled={choosing}
                        onClick={() => void chooseSession('fresh')}>
                        Start fresh
                      </button>
                    </div>
                  </section>
                )}
                {sessionId && <div className="maya-arch-actions">
                  <button type="button" className="ghost" onClick={() => onWork({ intent: 'Explore', goal: draft })}>Project guide</button>
                  <button type="button" className="ghost" onClick={() => onWork({ intent: 'Review changes', goal: draft })}>Review changes</button>
                  <button type="button" className="ghost" onClick={() => onWork({ intent: 'Add a feature', goal: draft, tracker: 'links' })}>Tickets &amp; pages</button>
                </div>}
                {sessionId && <section className="maya-see" aria-label="What Maya sees">
                  <h2 className="maya-see-title">What I see</h2>
                  <SignalList signals={status.signals.filter((signal) => !signal.source)} />
                  {live?.surface && surfaceSignals.length > 0 && (
                    <SurfaceSummary surface={live.surface} signals={surfaceSignals} />
                  )}
                </section>}
                {sessionId && <section className="maya-architect" aria-label="Tech architect review">
                  <div className="maya-arch-head">
                    <h2 className="maya-arch-title">Tech architect</h2>
                    <span className={`maya-arch-verdict verdict-${live?.architect.verdict ?? 'idle'}`}>
                      {live?.architect.verdict ?? 'checking'}
                    </span>
                  </div>
                  <p className="maya-arch-summary">
                    {live?.architect.summary ?? 'Watching the build and auditing it as it changes.'}
                  </p>
                  {findings.length > 0 && (
                    <ul className="maya-arch-findings">
                      {findings.map((finding) => (
                        <li key={finding.id} className={`maya-arch-finding sev-${finding.severity}`}>
                          <div className="maya-finding-flags">
                            <span className={`maya-sev sev-${finding.severity}`}>{finding.severity}</span>
                            {finding.mandatory && <span className="maya-flag">Mandatory</span>}
                            {finding.compliance && <span className="maya-flag">Compliance logged</span>}
                          </div>
                          <strong>{finding.title}</strong>
                          <span className="maya-arch-detail">{finding.detail}</span>
                          {finding.recommendation && <em>Fix: {finding.recommendation}</em>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {live && (
                    <div className="maya-arch-memory">
                      DuckDB memory: {live.memory.episodes} episodes · {live.memory.semantic}{' '}
                      semantic · {live.memory.checkpoints} checkpoints · last checkpoint{' '}
                      {formatClock(live.memory.lastCheckpointAt)} · {live.memory.journey} journey events ·{' '}
                      {live.memory.compliance} compliance entries
                      {archive === 'postgres' && ' · PostgreSQL archive on close'}
                      {archive === 'offline' && ' · PostgreSQL unavailable, saved locally'}
                    </div>
                  )}
                  <div className="maya-arch-actions">
                    <button
                      type="button"
                      className="ghost"
                      disabled={liveBusy !== null}
                      onClick={auditArchitect}
                    >
                      {liveBusy === 'audit' ? 'Auditing…' : 'Audit now'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      disabled={liveBusy !== null}
                      onClick={checkpointMemory}
                    >
                      {liveBusy === 'checkpoint' ? 'Saving…' : 'Checkpoint memory'}
                    </button>
                  </div>
                  {live && live.recent.length > 0 && (
                    <ul className="maya-arch-recent" aria-label="Recent memory events">
                      {live.recent.slice(0, 4).map((episode) => (
                        <li key={episode.id} className={`sev-${episode.severity}`}>
                          {formatClock(episode.createdAt)} · {episode.title}
                        </li>
                      ))}
                    </ul>
                  )}
                  {live && (
                    <>
                      <HistoryList label="Journey timeline" entries={live.journey} />
                      <HistoryList label="Compliance log" entries={live.compliance} />
                    </>
                  )}
                </section>}
              </div>
            <div className="maya-quick" hidden={!sessionId}>
              <button
                type="button"
                className="ghost"
                disabled={busy !== null}
                onClick={() => void startGapCheck()}
              >
                Check plan &amp; design
              </button>
              <button type="button" className="ghost" onClick={sayStatus}>
                What&apos;s running?
              </button>
              {canPause && (
                <button
                  type="button"
                  className="ghost"
                  disabled={busy !== null}
                  onClick={proposePause}
                >
                  Pause everything
                </button>
              )}
              {pausedRunIds.length > 0 && (
                <button
                  type="button"
                  className="ghost"
                  disabled={busy !== null}
                  onClick={proposeResume}
                >
                  Resume runs
                </button>
              )}
            </div>
            <div className="maya-log" ref={logRef}>
              {items.length === 0 ? (
                <p className="maya-empty">
                  Ask me what is running, whether the plan and design are missing anything, or tell
                  me to pause. I always ask for approval before changing anything.
                </p>
              ) : (
                items.map(renderItem)
              )}
            </div>
            <form
              className="maya-compose"
              onSubmit={(event) => {
                event.preventDefault()
                submit(draft)
              }}
            >
              <textarea
                aria-label="Ask Maya"
                disabled={Boolean(projectRoot && !sessionId)}
                placeholder={projectRoot && !sessionId ? 'Open a session to ask Maya' : "Ask Maya: what's missing? what's running?"}
                value={draft}
                rows={2}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onComposeKeyDown}
              />
              {busy ? (
                <button type="button" className="maya-send maya-stop" onClick={stopMaya}>
                  Stop
                </button>
              ) : (
                <button type="submit" className="maya-send" disabled={!draft.trim()}>
                  Send
                </button>
              )}
            </form>
            </div>
            {RESIZE_DIRS.map((dir) => (
              <div
                key={dir}
                className={`maya-resize maya-resize-${dir}`}
                data-resize={dir}
                aria-hidden="true"
                onPointerDown={(event) => startPanelResize(event, dir)}
              />
            ))}
          </aside>,
          document.body
        )}
    </>
  )
}
