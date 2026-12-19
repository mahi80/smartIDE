import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement
} from 'react'
import { createPortal } from 'react-dom'
import type { MayaGap, PlanInfo, RunInfo } from '../../shared/types'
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
const MAX_GAP_PROPOSALS_PER_ITEM = 2

interface Pos {
  x: number
  y: number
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

function cleanError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function reportText(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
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

export function Maya({ projectRoot }: { projectRoot: string | null }): ReactElement {
  const [open, setOpen] = useState(false)
  const [hidden, setHidden] = useState(false)
  const [pos, setPos] = useState<Pos>(readPos)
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
  const runtimeRef = useRef<MayaRuntime>({ chatStreaming, designStreaming, runs })
  runtimeRef.current = { chatStreaming, designStreaming, runs }
  const dragRef = useRef<{
    startX: number
    startY: number
    originX: number
    originY: number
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
    void window.smartide
      .designDoc(projectRoot ?? undefined)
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
        browser: browserState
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
      browserState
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
    const onResize = (): void => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
      setPos((previous) => clampPos(previous))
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
    return window.smartide.onDesignChanged((event) => setDesignChars(event.chars))
  }, [refreshDesign])

  useEffect(() => window.smartide.maya.onShow(() => setHidden(false)), [])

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
    const off = window.smartide.onDesignReviseDelta(() => {
      setDesignStreaming(true)
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => setDesignStreaming(false), 1800)
    })
    return () => {
      off()
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [])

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
          doc: doc.text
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
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: pos.x,
      originY: pos.y,
      moved: false,
      pointerId: event.pointerId
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onAvatarPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) < 5) return
    drag.moved = true
    if (!dragging) setDragging(true)
    setPos(clampPos({ x: drag.originX + dx, y: drag.originY + dy }))
  }

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (drag.moved) suppressClickRef.current = true
  }

  const onAvatarClick = (): void => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    setOpen((value) => !value)
  }

  const onComposeKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit(draft)
    }
  }

  const panelW = Math.min(368, viewport.w - 24)
  const panelH = Math.min(520, viewport.h - 24)
  let panelLeft = pos.x - panelW - 12
  if (panelLeft < 12) panelLeft = pos.x + AVATAR_SIZE + 12
  panelLeft = Math.min(Math.max(12, panelLeft), Math.max(12, viewport.w - panelW - 12))
  const panelTop = Math.min(
    Math.max(12, pos.y + AVATAR_SIZE - panelH),
    Math.max(12, viewport.h - panelH - 12)
  )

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

  return (
    <>
      <button
        type="button"
        className={`maya-avatar-button mood-${status.mood}${dragging ? ' dragging' : ''}${open ? ' on' : ''}`}
        style={{ left: pos.x, top: pos.y }}
        data-mood={status.mood}
        aria-label="Maya assistant"
        aria-expanded={open}
        title={`Maya: ${status.headline}`}
        onPointerDown={onAvatarPointerDown}
        onPointerMove={onAvatarPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={onAvatarClick}
      >
        <span className="maya-avatar-frame">
          <MayaGirl mood={status.mood} size={52} />
        </span>
        {palette.badge && (
          <span className="maya-badge" aria-hidden="true">
            {palette.badge}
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
            style={{ left: panelLeft, top: panelTop, width: panelW, height: panelH }}
          >
            <header className="maya-head">
              <span className={`maya-head-avatar mood-${status.mood}`}>
                <MayaGirl mood={status.mood} size={40} />
              </span>
              <div className="maya-heading">
                <strong>Maya</strong>
                <span className="maya-headline">{status.headline}</span>
              </div>
              <button
                type="button"
                className="ghost maya-close"
                onClick={() => setOpen(false)}
                aria-label="Close Maya"
              >
                Close
              </button>
              <button
                type="button"
                className="ghost maya-close"
                onClick={() => {
                  setOpen(false)
                  setHidden(true)
                }}
                aria-label="Hide Maya avatar"
                title="Go invisible — keeps listening and recording in the background (restore from the tray)"
              >
                I
              </button>
            </header>
            <p className="maya-speech" aria-live="polite">
              {status.speech}
            </p>
            <section className="maya-see" aria-label="What Maya sees">
              <div className="maya-see-title">What I see</div>
              <SignalList signals={status.signals} />
            </section>
            <div className="maya-quick">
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
                placeholder="Ask Maya: what's missing? what's running?"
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
          </aside>,
          document.body
        )}
    </>
  )
}
