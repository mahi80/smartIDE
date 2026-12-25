import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ChatApprovalRequest,
  ChatToolEvent,
  PlanInfo,
  PlanStepInfo,
  PlanStoreStatus,
  PlanValidation,
  ProjectTree,
  Provider,
  RunDiff,
  RunEvent,
  RunInfo,
  SubagentDef,
  VerifyReport,
  VerifyStatus
} from '../../shared/types'
import { planLayers, planProgress } from '../../shared/plan'
import { OVERRIDE_PROVIDERS } from '../../shared/modelSpec'
import { DemoPanel } from './DemoPanel'
import { MarkdownLite } from './MarkdownLite'
import { sameProjectRoot } from './designScope'

interface Props {
  open: boolean
  expanded: boolean
  projects: ProjectTree[]
  onToggleExpand: () => void
  onClose: () => void
  onActiveCount: (count: number) => void
  focusRun?: { id: string; at: number } | null
}

type RunEntry =
  | { kind: 'task'; id: number; text: string }
  | { kind: 'assistant'; id: number; text: string; streaming: boolean; error?: boolean }
  | { kind: 'tool'; id: string; event: ChatToolEvent }
  | { kind: 'approval'; id: string; request: ChatApprovalRequest; decision?: 'allowed' | 'denied' }
  | { kind: 'note'; id: number; text: string }

let nextEntryId = 1

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function upsertRun(list: RunInfo[], run: RunInfo): RunInfo[] {
  const index = list.findIndex((entry) => entry.id === run.id)
  if (index < 0) return [...list, run]
  const next = [...list]
  next[index] = run
  return next
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function agentLabel(label: string | null | undefined): string {
  if (!label) return ''
  if (label.startsWith('#agent')) return label
  if (label.startsWith('#')) return `#agent${label.slice(1)}`
  return label
}

function upsertPlan(list: PlanInfo[], plan: PlanInfo): PlanInfo[] {
  const next = [plan, ...list.filter((item) => item.id !== plan.id)]
  return next.sort((a, b) => b.createdAt - a.createdAt)
}

function verifyLabel(status: VerifyStatus): string {
  switch (status) {
    case 'passed':
      return 'verified'
    case 'failed':
      return 'verify failed'
    case 'skipped':
      return 'verify skipped'
    case 'error':
      return 'verify error'
    default:
      return 'verifying…'
  }
}

function VerifyReportView({
  runId,
  report
}: {
  runId: string
  report: VerifyReport
}): ReactElement {
  const [images, setImages] = useState<Record<string, string | null>>({})
  const shotKey = report.screenshots.join('|')
  useEffect(() => {
    let alive = true
    for (const name of report.screenshots) {
      void window.smartide.runs
        .verifyImage(runId, name)
        .then((url) => {
          if (alive) setImages((previous) => ({ ...previous, [name]: url }))
        })
        .catch(() => undefined)
    }
    return () => {
      alive = false
    }
    // shotKey identifies the screenshot list; runId scopes the fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, shotKey])
  return (
    <div className={`runs-verify ${report.status}`}>
      <div className="runs-verify-head">
        <span className={`runs-verify-badge ${report.status}`}>{verifyLabel(report.status)}</span>
        <span className="runs-verify-summary">{report.summary}</span>
        {report.url && (
          <span className="runs-verify-url" title={report.recipe ?? ''}>
            {report.url}
          </span>
        )}
      </div>
      {report.checks.length > 0 && (
        <ul className="runs-verify-checks">
          {report.checks.map((check) => (
            <li key={check.name} className={check.status}>
              <span className="runs-verify-check-name">{check.name}</span>
              <span className="runs-verify-check-detail">{check.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {report.consoleErrors.length > 0 && (
        <div className="runs-verify-errors">
          <div className="runs-verify-label">Console errors</div>
          <pre>{report.consoleErrors.slice(0, 8).join('\n')}</pre>
        </div>
      )}
      {report.failedRequests.length > 0 && (
        <div className="runs-verify-errors">
          <div className="runs-verify-label">Failed requests</div>
          <pre>{report.failedRequests.slice(0, 8).join('\n')}</pre>
        </div>
      )}
      {report.screenshots.length > 0 && (
        <div className="runs-verify-shots">
          {report.screenshots.map((name) => (
            <figure key={name}>
              {images[name] ? (
                <img src={images[name] as string} alt={name} />
              ) : (
                <span className="runs-verify-shot-missing">{name}</span>
              )}
              <figcaption>{name}</figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  )
}

export function RunsPanel({
  open,
  expanded,
  projects,
  onToggleExpand,
  onClose,
  onActiveCount,
  focusRun
}: Props): ReactElement {
  const [runs, setRuns] = useState<RunInfo[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [entries, setEntries] = useState<Record<string, RunEntry[]>>({})
  const [diffs, setDiffs] = useState<Record<string, RunDiff>>({})
  const [task, setTask] = useState('')
  const [root, setRoot] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [diffBusy, setDiffBusy] = useState<string | null>(null)
  const [mergeBusy, setMergeBusy] = useState<string | null>(null)
  const [plans, setPlans] = useState<PlanInfo[]>([])
  const [planId, setPlanId] = useState<string | null>(null)
  const [planStore, setPlanStore] = useState<PlanStoreStatus | null>(null)
  const [planBusy, setPlanBusy] = useState(false)
  const [validation, setValidation] = useState<PlanValidation | null>(null)
  const [validationNonce, setValidationNonce] = useState(0)
  const [stepModelsOpen, setStepModelsOpen] = useState(false)
  const [stepDrafts, setStepDrafts] = useState<
    Record<string, { provider: string; model: string; subagent: string }>
  >({})
  const [stepOptionsBusy, setStepOptionsBusy] = useState<string | null>(null)
  const [subagents, setSubagents] = useState<SubagentDef[]>([])
  const [composeMode, setComposeMode] = useState<'run' | 'plan'>('run')
  const [verifyOn, setVerifyOn] = useState(false)
  const [verifyBusy, setVerifyBusy] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  const append = (runId: string, add: (list: RunEntry[]) => RunEntry[]): void => {
    setEntries((previous) => ({
      ...previous,
      [runId]: add(previous[runId] ?? [])
    }))
  }

  const handleEvent = (event: RunEvent): void => {
    if (event.type === 'status' || event.type === 'done') {
      const run = event.run
      setRuns((previous) => upsertRun(previous, run))
      setSelected((previous) => previous ?? run.id)
      setEntries((previous) => {
        const base =
          previous[run.id] ?? [{ kind: 'task' as const, id: nextEntryId++, text: run.task }]
        const pending = run.pendingApproval
        const kept = base.filter(
          (entry) =>
            entry.kind !== 'approval' ||
            entry.decision !== undefined ||
            (pending !== null && entry.id === pending.id)
        )
        const existing =
          pending && !kept.some((entry) => entry.kind === 'approval' && entry.id === pending.id)
            ? [...kept, { kind: 'approval' as const, id: pending.id, request: pending }]
            : kept
        if (previous[run.id] && existing === kept && kept.length === base.length) return previous
        return { ...previous, [run.id]: existing }
      })
      if (event.type === 'done') {
        setEntries((previous) => {
          const list = previous[run.id]
          if (!list) return previous
          const next = list.map((entry) =>
            entry.kind === 'assistant' && entry.streaming
              ? { ...entry, streaming: false }
              : entry
          )
          if (run.error) {
            next.push({ kind: 'note', id: nextEntryId++, text: `Run ended: ${run.error}` })
          }
          return { ...previous, [run.id]: next }
        })
      }
      return
    }
    if (event.type === 'delta') {
      append(event.runId, (list) => {
        const next = [...list]
        const last = next[next.length - 1]
        if (last && last.kind === 'assistant' && last.streaming) {
          next[next.length - 1] = { ...last, text: last.text + event.text }
        } else {
          next.push({ kind: 'assistant', id: nextEntryId++, text: event.text, streaming: true })
        }
        return next
      })
      return
    }
    if (event.type === 'tool') {
      append(event.runId, (list) => {
        const index = list.findIndex(
          (entry) => entry.kind === 'tool' && entry.id === event.event.id
        )
        const next = [...list]
        if (index < 0) next.push({ kind: 'tool', id: event.event.id, event: event.event })
        else next[index] = { kind: 'tool', id: event.event.id, event: event.event }
        return next
      })
      return
    }
    if (event.type === 'approval') {
      append(event.runId, (list) => {
        if (list.some((entry) => entry.kind === 'approval' && entry.id === event.request.id)) {
          return list
        }
        return [...list, { kind: 'approval', id: event.request.id, request: event.request }]
      })
      return
    }
    if (event.type === 'steer') {
      setRuns((previous) =>
        previous.map((run) => (run.id === event.runId ? { ...run, lastSteer: event.text } : run))
      )
      append(event.runId, (list) => [
        ...list,
        { kind: 'note', id: nextEntryId++, text: `Steer note: ${event.text}` }
      ])
      return
    }
    if (event.type === 'error') {
      append(event.runId, (list) => [
        ...list,
        { kind: 'note', id: nextEntryId++, text: event.message }
      ])
      return
    }
    if (event.type === 'removed') {
      setRuns((previous) => previous.filter((run) => run.id !== event.runId))
      setEntries((previous) => {
        const next = { ...previous }
        delete next[event.runId]
        return next
      })
      setDiffs((previous) => {
        const next = { ...previous }
        delete next[event.runId]
        return next
      })
      setSelected((previous) => (previous === event.runId ? null : previous))
    }
  }

  useEffect(() => {
    let cancelled = false
    void window.smartide.runs
      .list()
      .then((list) => {
        if (cancelled) return
        setRuns(list)
        setSelected((previous) => previous ?? list[0]?.id ?? null)
        setEntries((previous) => {
          const next = { ...previous }
          for (const run of list) {
            const entries = [
              ...(next[run.id] ?? [{ kind: 'task' as const, id: nextEntryId++, text: run.task }])
            ]
            const pending = run.pendingApproval
            if (pending && !entries.some((entry) => entry.kind === 'approval' && entry.id === pending.id)) {
              entries.push({ kind: 'approval', id: pending.id, request: pending })
            }
            next[run.id] = entries
          }
          return next
        })
      })
      .catch(() => undefined)
    const off = window.smartide.runs.onEvent(handleEvent)
    return () => {
      cancelled = true
      off()
    }
    // handleEvent reads only setters and refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.smartide.plans
      .status()
      .then((status) => {
        if (!cancelled) setPlanStore(status)
      })
      .catch(() => undefined)
    void window.smartide.plans
      .list()
      .then((list) => {
        if (cancelled) return
        setPlans(list)
        setPlanId((previous) => previous ?? list[0]?.id ?? null)
      })
      .catch(() => undefined)
    const off = window.smartide.plans.onEvent((event) => {
      if (event.type === 'removed') {
        setPlans((previous) => previous.filter((plan) => plan.id !== event.planId))
        setPlanId((previous) => (previous === event.planId ? null : previous))
        return
      }
      const plan = event.plan
      setPlans((previous) => upsertPlan(previous, plan))
      setPlanId((previous) => (plan.status === 'draft' || !previous ? plan.id : previous))
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  const scopedRuns = useMemo(
    () => (root ? runs.filter((entry) => sameProjectRoot(entry.root, root)) : []),
    [runs, root]
  )
  const scopedPlans = useMemo(
    () => (root ? plans.filter((entry) => sameProjectRoot(entry.root, root)) : []),
    [plans, root]
  )

  useEffect(() => {
    const active = scopedRuns.filter((run) =>
      ['queued', 'running', 'waiting', 'paused'].includes(run.status)
    ).length
    onActiveCount(active)
  }, [scopedRuns, onActiveCount])

  useEffect(() => {
    if (!projects.length) {
      setRoot('')
      return
    }
    setRoot((previous) =>
      projects.some((project) => project.root === previous) ? previous : projects[0].root
    )
  }, [projects])

  useEffect(() => {
    setSelected((previous) =>
      scopedRuns.some((run) => run.id === previous) ? previous : (scopedRuns[0]?.id ?? null)
    )
  }, [scopedRuns])

  useEffect(() => {
    setPlanId((previous) =>
      scopedPlans.some((plan) => plan.id === previous) ? previous : (scopedPlans[0]?.id ?? null)
    )
  }, [scopedPlans])

  const current = scopedRuns.find((run) => run.id === selected) ?? scopedRuns[0] ?? null
  const currentEntries = current ? entries[current.id] ?? [] : []
  const currentDiff = current ? diffs[current.id] : undefined
  const currentPlan = scopedPlans.find((plan) => plan.id === planId) ?? scopedPlans[0] ?? null
  const progress = currentPlan ? planProgress(currentPlan.steps) : { done: 0, total: 0 }
  const layers = currentPlan ? planLayers(currentPlan.steps) : []
  const planLabel = (id: string): string =>
    currentPlan?.steps.find((step) => step.id === id)?.label || id
  const pendingSteps = currentPlan && !currentPlan.delivery
    ? currentPlan.steps.filter((step) => step.status === 'pending' && !step.runId)
    : []

  useEffect(() => {
    void window.smartide.subagents
      .list()
      .then(setSubagents)
      .catch(() => undefined)
  }, [])

  const stepDraftFor = (
    step: PlanStepInfo
  ): { provider: string; model: string; subagent: string } =>
    stepDrafts[step.id] ?? {
      provider: step.provider ?? '',
      model: step.model ?? '',
      subagent: step.subagent ?? ''
    }

  const saveStepOptions = async (step: PlanStepInfo): Promise<void> => {
    if (!currentPlan) return
    const draft = stepDraftFor(step)
    setStepOptionsBusy(step.id)
    setNotice(null)
    try {
      const next = await window.smartide.plans.setStepOptions({
        planId: currentPlan.id,
        stepId: step.id,
        provider: draft.provider ? (draft.provider as Provider) : null,
        model: draft.model.trim() || null,
        subagent: draft.subagent || null
      })
      setPlans((previous) => upsertPlan(previous, next))
      setStepDrafts((previous) => {
        const copy = { ...previous }
        delete copy[step.id]
        return copy
      })
      setNotice(`Step ${step.label || step.id} options saved.`)
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setStepOptionsBusy(null)
    }
  }

  useEffect(() => {
    if (!currentPlan?.id) {
      setValidation(null)
      return
    }
    let alive = true
    void window.smartide.plans
      .validate(currentPlan.id)
      .then((result) => {
        if (alive) setValidation(result)
      })
      .catch(() => {
        if (alive) setValidation(null)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPlan?.id, validationNonce])

  useEffect(() => {
    const scroll = scrollRef.current
    if (scroll) scroll.scrollTop = scroll.scrollHeight
  }, [currentEntries.length, current?.status, selected])

  useEffect(() => {
    if (focusRun) setSelected(focusRun.id)
  }, [focusRun])

  const startRun = async (): Promise<void> => {
    const text = task.trim()
    if (!text || busy) return
    setBusy(true)
    setNotice(null)
    try {
      const info = await window.smartide.runs.create({ task: text, root, verify: verifyOn })
      setTask('')
      setSelected(info.id)
      setRuns((previous) => upsertRun(previous, info))
      setEntries((previous) => ({
        ...previous,
        [info.id]: previous[info.id] ?? [{ kind: 'task', id: nextEntryId++, text: info.task }]
      }))
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  const createPlan = async (): Promise<void> => {
    const text = task.trim()
    if (!text || planBusy) return
    setPlanBusy(true)
    setNotice(null)
    try {
      const plan = await window.smartide.plans.create({ goal: text, root })
      setPlans((previous) => upsertPlan(previous, plan))
      setPlanId(plan.id)
      setTask('')
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setPlanBusy(false)
    }
  }

  const submit = (): void => {
    if (composeMode === 'plan') void createPlan()
    else void startRun()
  }

  const planAction = async (
    kind: 'approve' | 'resume' | 'cancel' | 'merge' | 'remove'
  ): Promise<void> => {
    const plan = scopedPlans.find((entry) => entry.id === planId) ?? scopedPlans[0]
    if (!plan || planBusy) return
    if (kind === 'remove' && !window.confirm('Dismiss this plan? Its run worktrees stay on disk.')) {
      return
    }
    if (
      kind === 'merge' &&
      !window.confirm(
        'Merge the finished step branches into the current branch and remove their worktrees?'
      )
    ) {
      return
    }
    setPlanBusy(true)
    setNotice(null)
    try {
      if (kind === 'remove') {
        await window.smartide.plans.remove(plan.id)
        setPlans((previous) => previous.filter((entry) => entry.id !== plan.id))
        setPlanId(null)
      } else {
        const next = await window.smartide.plans[kind](plan.id)
        setPlans((previous) => upsertPlan(previous, next))
        if (kind === 'merge') setNotice('Plan merged into the current branch; worktrees removed.')
      }
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setPlanBusy(false)
    }
  }

  const verifyRun = async (run: RunInfo): Promise<void> => {
    if (verifyBusy) return
    setVerifyBusy(run.id)
    setNotice(null)
    try {
      const info = await window.smartide.runs.verify(run.id)
      setRuns((previous) => upsertRun(previous, info))
      if (info.verification) {
        setNotice(`Verification ${info.verification.status}: ${info.verification.summary}`)
      }
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setVerifyBusy(null)
    }
  }

  const mergeRun = async (run: RunInfo): Promise<void> => {
    if (mergeBusy) return
    setMergeBusy(run.id)
    setNotice(null)
    try {
      const info = await window.smartide.runs.merge(run.id)
      setRuns((previous) => upsertRun(previous, info))
      setNotice('Run merged into the current branch; its worktree was removed.')
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setMergeBusy(null)
    }
  }

  const decide = (runId: string, approvalId: string, allow: boolean): void => {
    setEntries((previous) => ({
      ...previous,
      [runId]: (previous[runId] ?? []).map((entry) =>
        entry.kind === 'approval' && entry.id === approvalId
          ? { ...entry, decision: allow ? 'allowed' : 'denied' }
          : entry
      )
    }))
    void window.smartide.runs.approve(runId, approvalId, allow)
  }

  const loadDiff = async (runId: string): Promise<void> => {
    if (diffBusy) return
    setDiffBusy(runId)
    try {
      const diff = await window.smartide.runs.diff(runId)
      setDiffs((previous) => ({ ...previous, [runId]: diff }))
    } catch (error) {
      setNotice(cleanError(error))
    } finally {
      setDiffBusy(null)
    }
  }

  const discard = async (run: RunInfo): Promise<void> => {
    if (!window.confirm('Delete this run\'s worktree and branch? Unmerged changes are lost.')) {
      return
    }
    try {
      await window.smartide.runs.discard(run.id)
    } catch (error) {
      setNotice(cleanError(error))
    }
  }

  const dismiss = (run: RunInfo): void => {
    void window.smartide.runs.remove(run.id).catch((error) => setNotice(cleanError(error)))
  }

  const stop = (run: RunInfo): void => {
    void window.smartide.runs.cancel(run.id)
  }

  return (
    <section className={`ide-runs ${open ? '' : 'closed'} ${expanded ? 'expanded' : ''}`}>
      <div className="runs-head">
        <span className="runs-title">Runs</span>
        <span className="runs-count">
          {scopedRuns.filter((run) => ['queued', 'running', 'waiting', 'paused'].includes(run.status)).length}{' '}
          active
          · max 10
        </span>
        <button
          className="ide-mini"
          onClick={() => void window.smartide.showRunsMonitor()}
          title="Open the floating runs monitor (Ctrl+Alt+R)"
          aria-label="Open the floating runs monitor"
        >
          ⧉
        </button>
        <button
          className="ide-mini"
          onClick={onToggleExpand}
          title={expanded ? 'Restore the editor' : 'Expand runs to the full window'}
        >
          {expanded ? '⤡' : '⤢'}
        </button>
        <button className="ide-mini" onClick={onClose} title="Hide runs" aria-label="Hide runs">
          ×
        </button>
      </div>

      <div className="runs-tabs">
        {scopedRuns.length === 0 && <span className="runs-tab-empty">No runs yet</span>}
        {scopedRuns.map((run) => (
          <button
            key={run.id}
            className={`runs-tab ${current?.id === run.id ? 'on' : ''}`}
            onClick={() => setSelected(run.id)}
            title={`${run.title}\n${run.status}${run.branch ? ` · ${run.branch}` : ''}`}
          >
            <span className={`runs-dot ${run.status}`} />
            <span className="runs-tab-title">
              {run.leadReview && <span className="runs-lead-badge">lead</span>}
              {run.label ? `${run.label} ` : ''}
              {run.title}
            </span>
          </button>
        ))}
      </div>

      {currentPlan && (
        <div className="runs-plan">
          <div className="runs-plan-head">
            <span className="runs-plan-name" title={currentPlan.goal}>
              {currentPlan.title}
            </span>
            <span className={`runs-status ${currentPlan.status}`}>{currentPlan.status}</span>
            <span className="runs-plan-progress">
              {progress.done}/{progress.total}
            </span>
            <span
              className="runs-plan-store"
              title={
                planStore?.error
                  ? `Postgres unavailable: ${planStore.error}`
                  : currentPlan.checkpoint === 'postgres'
                    ? 'Plan checkpoints are stored in PostgreSQL'
                    : 'Plan checkpoints are stored in a local file (configure PostgreSQL in Settings)'
              }
            >
              {currentPlan.checkpoint === 'postgres' ? 'PG' : 'file'}
            </span>
            {currentPlan.contracts && currentPlan.contracts.length > 0 && (
              <span
                className="runs-files"
                title={currentPlan.contracts
                  .map(
                    (contract) =>
                      `.smartide/contracts/${contract.path}${
                        contract.summary ? ` — ${contract.summary}` : ''
                      }`
                  )
                  .join('\n')}
              >
                {currentPlan.contracts.length} contract(s)
                {currentPlan.contractsSha ? ` @ ${currentPlan.contractsSha.slice(0, 7)}` : ''}
              </span>
            )}
            {validation && (
              <span
                className={`runs-validation-badge ${validation.ok ? 'ok' : 'warn'}`}
                title={
                  validation.issues.length
                    ? validation.issues.map((issue) => issue.message).join('\n')
                    : `All ${validation.covered.length} design requirements covered; no validation issues.`
                }
              >
                {validation.catalog.length
                  ? `${validation.covered.length}/${validation.catalog.length} reqs`
                  : 'no req IDs'}
                {validation.issues.length ? ` · ${validation.issues.length} warn` : ' · ok'}
              </span>
            )}
            {scopedPlans.length > 1 && (
              <select
                className="runs-plan-select"
                value={currentPlan.id}
                onChange={(event) => setPlanId(event.target.value)}
                aria-label="Select plan"
              >
                {scopedPlans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.title}
                  </option>
                ))}
              </select>
            )}
            <div className="runs-plan-actions">
              {currentPlan.status === 'draft' && (
                <button
                  className="ide-mini"
                  onClick={() => void planAction('approve')}
                  disabled={planBusy}
                  title="Create one run per step and honor the dependency graph"
                >
                  {planBusy ? 'Starting…' : 'Run plan'}
                </button>
              )}
              {currentPlan.status === 'interrupted' && (
                <button
                  className="ide-mini"
                  onClick={() => void planAction('resume')}
                  disabled={planBusy}
                  title="Continue from the checkpointed worktrees"
                >
                  {planBusy ? 'Resuming…' : 'Resume'}
                </button>
              )}
              {currentPlan.delivery && (
                <span className="runs-files" title={currentPlan.delivery.branch}>
                  {currentPlan.delivery.candidateSha ? `Candidate ${currentPlan.delivery.candidateSha.slice(0, 8)}` : 'Manage in Final plan'}
                </span>
              )}
              {currentPlan.status === 'done' && !currentPlan.merged && !currentPlan.delivery && (
                <button
                  className="ide-mini primary"
                  onClick={() => void planAction('merge')}
                  disabled={planBusy}
                  title="Merge the finished step branches into the repo's current branch and remove their worktrees"
                >
                  {planBusy ? 'Merging…' : 'Merge to main'}
                </button>
              )}
              {currentPlan.merged && (
                <span
                  className="runs-files"
                  title={
                    currentPlan.mergeSummary
                      ? `Merged into ${currentPlan.mergeSummary.target}: ${currentPlan.mergeSummary.order.join(', ')}${
                          currentPlan.mergeSummary.rebased.length
                            ? ` · rebased and re-verified: ${currentPlan.mergeSummary.rebased.join(', ')}`
                            : ' · merged cleanly on the first attempt'
                        }`
                      : 'Step branches are merged into the current branch'
                  }
                >
                  {currentPlan.mergeSummary
                    ? currentPlan.mergeSummary.cleanFirstAttempt
                      ? 'merged · clean first attempt'
                      : `merged · rebased ${currentPlan.mergeSummary.rebased.length}`
                    : 'merged'}
                </span>
              )}
              {['draft', 'running', 'interrupted'].includes(currentPlan.status) && (
                <button
                  className="ide-mini"
                  onClick={() => void planAction('cancel')}
                  disabled={planBusy}
                  title="Stop queued and running steps"
                >
                  Cancel plan
                </button>
              )}
              {['done', 'failed', 'cancelled'].includes(currentPlan.status) && (
                <button
                  className="ide-mini"
                  onClick={() => void planAction('remove')}
                  disabled={planBusy}
                  title="Remove the plan from the dock; worktrees stay on disk"
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
          {currentPlan.error && <div className="runs-plan-warn">{currentPlan.error}</div>}
          {currentPlan.autoApprove && (
            <div className="runs-plan-auto">
              Auto-approve on: scaffold and dependency installs, mkdir/touch/chmod, read-only git,
              tests, ruff/lint/typecheck/format/build tools (pytest, ruff, mypy, flake8, eslint,
              prettier, tsc, vitest, jest — including uv/poetry run and npx), npm/pnpm/yarn
              test/lint/build scripts, read-only pipes and docker build run without asking; every
              other command still asks.
            </div>
          )}
          {planStore?.error && (
            <div className="runs-plan-warn">
              PostgreSQL unavailable ({planStore.error}). Using file checkpoints.
            </div>
          )}
          {validation && (
            <div className={`runs-validation ${validation.ok ? 'ok' : 'warn'}`}>
              <div className="runs-validation-head">
                <span className="runs-validation-title">Plan validation</span>
                <span className="runs-validation-summary">
                  {validation.catalog.length
                    ? `${validation.covered.length}/${validation.catalog.length} requirements covered`
                    : 'No requirement IDs in saved design'}
                  {' · '}
                  {validation.issues.length
                    ? `${validation.issues.length} issue${validation.issues.length === 1 ? '' : 's'}`
                    : 'no issues'}
                </span>
                <button
                  className="ide-mini"
                  onClick={() => setValidationNonce((value) => value + 1)}
                  title="Re-check this draft against the saved design document"
                >
                  Recheck
                </button>
              </div>
              {validation.issues.length > 0 && (
                <ul className="runs-validation-issues">
                  {validation.issues.map((issue, index) => (
                    <li key={index} className={issue.severity}>
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {pendingSteps.length > 0 && (
            <div className="plan-step-models">
              <div className="plan-step-models-head">
                <button
                  className="ide-mini"
                  onClick={() => setStepModelsOpen((value) => !value)}
                  title="Override provider, model or subagent per pending step"
                >
                  {stepModelsOpen ? 'Hide step models' : `Step models (${pendingSteps.length})`}
                </button>
                <span className="hint">
                  Per-step provider, model and subagent for pending steps
                </span>
              </div>
              {stepModelsOpen &&
                pendingSteps.map((step) => {
                  const draft = stepDraftFor(step)
                  return (
                    <div className="plan-step-model-row" key={step.id}>
                      <span className="plan-step-model-name">{step.label || step.id}</span>
                      <select
                        value={draft.provider}
                        aria-label={`Provider for ${step.label || step.id}`}
                        onChange={(event) =>
                          setStepDrafts((previous) => ({
                            ...previous,
                            [step.id]: { ...draft, provider: event.target.value }
                          }))
                        }
                      >
                        <option value="">Default provider</option>
                        {OVERRIDE_PROVIDERS.map((provider) => (
                          <option key={provider} value={provider}>
                            {provider}
                          </option>
                        ))}
                      </select>
                      <input
                        value={draft.model}
                        placeholder="model (optional)"
                        aria-label={`Model for ${step.label || step.id}`}
                        onChange={(event) =>
                          setStepDrafts((previous) => ({
                            ...previous,
                            [step.id]: { ...draft, model: event.target.value }
                          }))
                        }
                      />
                      <select
                        value={draft.subagent}
                        aria-label={`Subagent for ${step.label || step.id}`}
                        onChange={(event) =>
                          setStepDrafts((previous) => ({
                            ...previous,
                            [step.id]: { ...draft, subagent: event.target.value }
                          }))
                        }
                      >
                        <option value="">No subagent</option>
                        {subagents.map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agent.name}
                          </option>
                        ))}
                      </select>
                      <button
                        className="ide-mini"
                        disabled={stepOptionsBusy === step.id}
                        onClick={() => void saveStepOptions(step)}
                      >
                        {stepOptionsBusy === step.id ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                  )
                })}
            </div>
          )}
          <div className="plan-layers">
            {layers.map((layer, index) => (
              <div className="plan-layer" key={index}>
                {layer.map((stepId) => {
                  const step = currentPlan.steps.find((entry) => entry.id === stepId)
                  if (!step) return null
                  return (
                    <button
                      key={step.id}
                      className={`plan-card ${step.status} ${
                        step.runId && step.runId === selected ? 'on' : ''
                      }`}
                      onClick={() => {
                        if (step.runId) setSelected(step.runId)
                      }}
                      title={[
                        step.task,
                        step.gate
                          ? `Gate: ${step.gate.status} (attempt ${step.gate.attempts})${
                              step.gate.checks.length
                                ? ` — ${step.gate.checks
                                    .map((check) => `${check.name}: ${check.status}`)
                                    .join(', ')}`
                                : ''
                            }${step.gate.error ? `\n${step.gate.error}` : ''}`
                          : ''
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    >
                      <span className="plan-card-top">
                        <span className={`runs-dot ${step.status}`} />
                        <span className="plan-card-id" title={`Step ${step.id}`}>
                          {step.label || step.id}
                        </span>
                        {step.gate && step.gate.status !== 'pending' && (
                          <span className={`plan-card-gate ${step.gate.status}`}>
                            {step.gate.status === 'running'
                              ? 'gate…'
                              : step.gate.status === 'passed'
                                ? 'gate ✓'
                                : 'gate ✗'}
                          </span>
                        )}
                        <span className="plan-card-status">{step.status}</span>
                      </span>
                      <span className="plan-card-title">{step.title}</span>
                      {step.owns.length > 0 && (
                        <span className="plan-card-owns" title={step.owns.join(', ')}>
                          owns {step.owns.join(', ')}
                        </span>
                      )}
                      {step.dependsOn.length > 0 && (
                        <span className="plan-card-deps">
                          after {step.dependsOn.map(planLabel).join(', ')}
                        </span>
                      )}
                      {step.requirements && step.requirements.length > 0 && (
                        <span
                          className="plan-card-reqs"
                          title={`Design requirements: ${step.requirements.join(', ')}`}
                        >
                          {step.requirements.join(' · ')}
                        </span>
                      )}
                      {step.designRef && (
                        <span className="plan-card-design" title={`Design section: ${step.designRef}`}>
                          § {step.designRef}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          {currentPlan.status === 'done' && (
            <DemoPanel
              root={currentPlan.root}
              planId={currentPlan.id}
              planStatus={currentPlan.status}
              planMerged={currentPlan.merged}
            />
          )}
        </div>
      )}

      <div className="runs-main">
        {current ? (
          <>
            <div className="runs-run-head">
              <div className="runs-run-meta">
                <span className={`runs-status ${current.status}`}>{current.status}</span>
                {current.branch && <code className="runs-branch">{current.branch}</code>}
                {current.changedFiles.length > 0 && (
                  <span className="runs-files">{current.changedFiles.length} file(s)</span>
                )}
                {current.planId && (
                  <span className="runs-files" title="This run is a step of a plan">
                    plan {agentLabel(current.label) || current.stepId || ''}
                  </span>
                )}
                {current.merged && (
                  <span className="runs-files" title="This run's branch is merged into the current branch">
                    merged
                  </span>
                )}
                {current.verification && (
                  <span
                    className={`runs-verify-badge ${current.verification.status}`}
                    title={current.verification.summary}
                  >
                    {verifyLabel(current.verification.status)}
                  </span>
                )}
              </div>
              <div className="runs-run-actions">
                {current.status === 'done' && !current.planId && !current.merged && (
                  <button
                    className="ide-mini primary"
                    onClick={() => void mergeRun(current)}
                    disabled={mergeBusy === current.id}
                    title="Merge this run's branch into the repo's current branch and remove its worktree"
                  >
                    {mergeBusy === current.id ? 'Merging…' : 'Merge to main'}
                  </button>
                )}
                {['running', 'waiting'].includes(current.status) && (
                  <button
                    className="ide-mini"
                    onClick={() => void window.smartide.runs.pause(current.id)}
                    title="Pause before the next model step or tool call"
                  >
                    Pause
                  </button>
                )}
                {current.status === 'paused' && (
                  <button
                    className="ide-mini"
                    onClick={() => void window.smartide.runs.resume(current.id)}
                    title="Continue this step"
                  >
                    Resume
                  </button>
                )}
                {['queued', 'running', 'waiting', 'paused'].includes(current.status) && (
                  <button className="ide-mini" onClick={() => stop(current)}>
                    Stop
                  </button>
                )}
                <button
                  className="ide-mini"
                  onClick={() => void loadDiff(current.id)}
                  disabled={diffBusy === current.id}
                >
                  {diffBusy === current.id ? 'Diff…' : 'Diff'}
                </button>
                {!['queued', 'running', 'waiting', 'paused'].includes(current.status) &&
                  current.worktree &&
                  !current.merged && (
                    <button
                      className="ide-mini"
                      onClick={() => void verifyRun(current)}
                      disabled={
                        verifyBusy === current.id || current.verification?.status === 'running'
                      }
                      title="Boot the app in a headless browser, click the primary flow, capture a screenshot, console errors and failed requests"
                    >
                      {verifyBusy === current.id || current.verification?.status === 'running'
                        ? 'Verifying…'
                        : current.verification
                          ? 'Verify again'
                          : 'Verify'}
                    </button>
                  )}
                {!['queued', 'running', 'waiting', 'paused'].includes(current.status) && (
                  <>
                    {!current.planId && (
                      <button className="ide-mini danger" onClick={() => void discard(current)}>
                        Discard
                      </button>
                    )}
                    <button className="ide-mini" onClick={() => dismiss(current)}>
                      Dismiss
                    </button>
                  </>
                )}
              </div>
            </div>
            {current.worktree && (
              <div className="runs-path" title={current.worktree}>
                {current.worktree}
              </div>
            )}
            {current.lastSteer && (
              <div className="runs-steer" title={current.lastSteer}>
                Last steer: {current.lastSteer}
              </div>
            )}
            {current.verification && (
              <VerifyReportView runId={current.id} report={current.verification} />
            )}
            <div className="runs-scroll" ref={scrollRef}>
              {currentEntries.map((entry, index) => {
                if (entry.kind === 'task') {
                  return (
                    <div key={`task-${entry.id}`} className="runs-entry task">
                      {entry.text}
                    </div>
                  )
                }
                if (entry.kind === 'assistant') {
                  return (
                    <div
                      key={`a-${entry.id}-${index}`}
                      className={`runs-entry assistant ${entry.error ? 'error' : ''}`}
                    >
                      <MarkdownLite
                        text={entry.text}
                        onEdit={(code) => void window.smartide.openInIde(code)}
                      />
                      {entry.streaming && <span className="caret" />}
                    </div>
                  )
                }
                if (entry.kind === 'tool') {
                  return (
                    <div key={`t-${entry.id}`} className={`chat-tool ${entry.event.status}`}>
                      <span className="chat-tool-dot" />
                      <span className="chat-tool-label" title={entry.event.label}>
                        {entry.event.label}
                      </span>
                      {entry.event.detail && (
                        <span className="chat-tool-detail">{entry.event.detail}</span>
                      )}
                    </div>
                  )
                }
                if (entry.kind === 'approval') {
                  return (
                    <div key={`c-${entry.id}`} className="chat-approval">
                      <div className="chat-approval-title">Run this command?</div>
                      <code className="chat-approval-command">{entry.request.command}</code>
                      <span className="chat-approval-cwd">{entry.request.cwd}</span>
                      {entry.decision ? (
                        <span className={`chat-approval-decision ${entry.decision}`}>
                          {entry.decision === 'allowed' ? 'Allowed' : 'Denied'}
                        </span>
                      ) : (
                        <div className="chat-approval-actions">
                          <button
                            className="primary"
                            onClick={() => current && decide(current.id, entry.id, true)}
                          >
                            Allow
                          </button>
                          <button
                            className="danger"
                            onClick={() => current && decide(current.id, entry.id, false)}
                          >
                            Deny
                          </button>
                        </div>
                      )}
                    </div>
                  )
                }
                return (
                  <div key={`n-${entry.id}`} className="chat-note">
                    {entry.text}
                  </div>
                )
              })}
            </div>
            {currentDiff && (
              <div className="runs-diff">
                <div className="runs-diff-head">
                  <span>
                    {currentDiff.files.length} changed file(s)
                    {currentDiff.truncated ? ' · truncated' : ''}
                  </span>
                  <button
                    className="ide-mini"
                    onClick={() =>
                      setDiffs((previous) => {
                        const next = { ...previous }
                        delete next[current.id]
                        return next
                      })
                    }
                  >
                    Close diff
                  </button>
                </div>
                {currentDiff.error ? (
                  <div className="runs-diff-error">{currentDiff.error}</div>
                ) : (
                  <>
                    <ul className="runs-diff-files">
                      {currentDiff.files.map((file) => (
                        <li key={file.path}>
                          <span className={`runs-file-status ${file.status}`}>{file.status}</span>
                          {file.path}
                        </li>
                      ))}
                    </ul>
                    <pre className="runs-diff-text">{currentDiff.diff || 'No changes.'}</pre>
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="runs-empty">
            <p>
              Start a run and the agent works in its own Git worktree — your working tree stays
              untouched. Ten runs run at once; the rest queue.
            </p>
            <p className="hint">
              Runs need a project that is a Git repository with at least one commit. Runs
              auto-approve tests, lint, typecheck, builds and installs; every other command still
              asks for approval.
            </p>
          </div>
        )}
      </div>

      {notice && <div className="runs-notice">{notice}</div>}

      <div className="runs-compose">
        <select
          value={root}
          onChange={(event) => setRoot(event.target.value)}
          disabled={busy || projects.length === 0}
          title="Project for the run"
          aria-label="Project for the run"
        >
          {projects.length === 0 && <option value="">No projects open</option>}
          {projects.map((project) => (
            <option key={project.root} value={project.root}>
              {project.name}
            </option>
          ))}
        </select>
        <textarea
          value={task}
          onChange={(event) => setTask(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              submit()
            }
          }}
          rows={2}
          spellCheck={false}
          placeholder={
            composeMode === 'plan'
              ? 'Describe a goal — the planner splits it into a dependency graph of steps'
              : 'Describe a task for a background agent, e.g. add tests for the pairing token sweep'
          }
        />
        <div className="runs-compose-side">
          <div className="runs-mode" role="group" aria-label="Composer mode">
            <button
              className={composeMode === 'run' ? 'on' : ''}
              onClick={() => setComposeMode('run')}
              title="Start one background run"
            >
              Run
            </button>
            <button
              className={composeMode === 'plan' ? 'on' : ''}
              onClick={() => setComposeMode('plan')}
              title="Plan the goal as a DAG of agent runs"
            >
              Plan
            </button>
          </div>
          <button
            className={`ide-mini runs-verify-toggle ${verifyOn ? 'on' : ''}`}
            onClick={() => setVerifyOn((previous) => !previous)}
            aria-pressed={verifyOn}
            title="After the run edits code, boot the app in a hidden browser, click the primary flow and attach the screenshot, console errors and failed requests to the run. One self-repair attempt is automatic."
          >
            {verifyOn ? 'Verify: on' : 'Verify: off'}
          </button>
          <button
            className="primary"
            onClick={submit}
            disabled={busy || planBusy || !task.trim() || !root}
          >
            {planBusy ? 'Planning…' : composeMode === 'plan' ? 'Make plan' : 'Start run'}
          </button>
        </div>
      </div>
    </section>
  )
}
