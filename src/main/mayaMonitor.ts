import { randomBytes } from 'node:crypto'
import type {
  AcceptanceWalkthrough,
  MayaArchitectState,
  MayaEpisode,
  MayaLiveState,
  MayaMemoryStats,
  PlanEvent,
  PlanInfo,
  RunEvent,
  RunInfo
} from '../shared/types'
import { IPC } from '../shared/ipc.ts'
import { parseDesignRequirements } from './acceptanceCore.ts'
import {
  auditWorkspace,
  emptyArchitectState,
  sanitizeMemoryText,
  summarizeArchitect,
  type MayaAuditBrowser
} from './mayaArchitect.ts'
import type { MayaEpisodeInput, MayaMemoryStore, MayaSemanticDraft } from './mayaMemory.ts'

export interface MayaMonitorDeps {
  memory: MayaMemoryStore
  getRoot: () => string | null
  getDesign: (root: string) => Promise<string> | string
  getPlans: (root: string) => PlanInfo[] | Promise<PlanInfo[]>
  getRuns: (root: string) => RunInfo[] | Promise<RunInfo[]>
  getWalkthroughs?: (root: string) => AcceptanceWalkthrough[]
  getBrowser?: () => MayaAuditBrowser | null
  emit: (state: MayaLiveState) => void
  intervalMs?: number
  autoCheckpointMs?: number
  now?: () => number
  sessionId?: string
}

const ZERO_STATS: MayaMemoryStats = {
  episodes: 0,
  semantic: 0,
  openFindings: 0,
  checkpoints: 0,
  lastEpisodeAt: null,
  lastCheckpointAt: null,
  lastCheckpointLabel: null
}

function severityForVerdict(verdict: MayaArchitectState['verdict']): MayaEpisode['severity'] {
  if (verdict === 'critical') return 'critical'
  if (verdict === 'concern') return 'error'
  if (verdict === 'watch') return 'warn'
  return 'ok'
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

export class MayaMonitor {
  private readonly memory: MayaMemoryStore
  private readonly deps: MayaMonitorDeps
  private readonly sessionId: string
  private readonly intervalMs: number
  private readonly autoCheckpointMs: number
  private readonly clock: () => number
  private readonly lastAutoCheckpointByRoot = new Map<string, number>()
  private readonly lastDesignSignatureByRoot = new Map<string, string>()
  private readonly runStatusById = new Map<string, string>()
  private readonly runInfoById = new Map<string, RunInfo>()
  private readonly planStatusById = new Map<string, string>()
  private state: MayaLiveState
  private lastVerdict: MayaArchitectState['verdict'] | null = null
  private lastRoot: string | null = null
  private interval: ReturnType<typeof setInterval> | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<MayaLiveState> | null = null
  private pending: { root: string; reason: string } | null = null
  private disposed = false

  constructor(deps: MayaMonitorDeps) {
    this.deps = deps
    this.memory = deps.memory
    this.sessionId = deps.sessionId ?? `sess_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
    this.intervalMs = Math.max(2_000, deps.intervalMs ?? 15_000)
    this.autoCheckpointMs = Math.max(5_000, deps.autoCheckpointMs ?? 300_000)
    this.clock = deps.now ?? (() => Date.now())
    this.state = this.emptyState(null)
  }

  private emptyState(root: string | null): MayaLiveState {
    return {
      root,
      sessionId: this.sessionId,
      architect: emptyArchitectState(),
      memory: { ...ZERO_STATS },
      recent: [],
      updatedAt: this.clock()
    }
  }

  start(): void {
    if (this.disposed || this.interval) return
    void this.refresh('startup').catch(() => undefined)
    this.interval = setInterval(() => {
      void this.refresh('interval').catch(() => undefined)
    }, this.intervalMs)
    ;(this.interval as { unref?: () => void }).unref?.()
  }

  dispose(): void {
    this.disposed = true
    if (this.interval) clearInterval(this.interval)
    this.interval = null
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
  }

  currentState(): MayaLiveState {
    return this.state
  }

  private resolveRoot(rootOverride?: string | null): string {
    const raw = rootOverride !== undefined && rootOverride !== null ? rootOverride : this.deps.getRoot()
    return String(raw ?? '').trim()
  }

  private safeEmit(state: MayaLiveState): void {
    try {
      this.deps.emit(state)
    } catch {
      // renderer closed or not ready
    }
  }

  scheduleRefresh(reason: string, delayMs = 700, rootOverride?: string | null): void {
    if (this.disposed) return
    const root = this.resolveRoot(rootOverride)
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = null
      void this.refresh(reason, root || undefined).catch(() => undefined)
    }, Math.max(50, delayMs))
    ;(this.debounce as { unref?: () => void }).unref?.()
  }

  async refresh(reason = 'manual', rootOverride?: string | null): Promise<MayaLiveState> {
    if (this.disposed) return this.state
    const root = this.resolveRoot(rootOverride)
    if (this.inFlight) {
      this.pending = { root, reason }
      return this.inFlight.catch(() => this.state)
    }
    const run = this.runRefresh(root, reason)
    this.inFlight = run
    try {
      return await run
    } finally {
      if (this.inFlight === run) this.inFlight = null
      if (this.pending && !this.disposed) {
        const next = this.pending
        this.pending = null
        void this.refresh(next.reason, next.root || undefined).catch(() => undefined)
      }
    }
  }

  private async runRefresh(root: string, reason: string): Promise<MayaLiveState> {
    try {
      return await this.doRefresh(root, reason)
    } catch {
      return this.state
    }
  }

  private async doRefresh(root: string, reason: string): Promise<MayaLiveState> {
    const now = this.clock()
    if (!root) {
      const memory = await this.memory.stats(null).catch(() => ({ ...ZERO_STATS }))
      const next: MayaLiveState = {
        root: null,
        sessionId: this.sessionId,
        architect: emptyArchitectState(),
        memory,
        recent: [],
        updatedAt: now
      }
      this.state = next
      this.safeEmit(next)
      return next
    }

    let designText = ''
    let plans: PlanInfo[] = []
    let runs: RunInfo[] = []
    let walkthroughs: AcceptanceWalkthrough[] = []
    let browser: MayaAuditBrowser | null = null
    try {
      designText = String((await this.deps.getDesign(root)) ?? '')
    } catch {
      designText = ''
    }
    try {
      plans = (await this.deps.getPlans(root)) ?? []
    } catch {
      plans = []
    }
    try {
      runs = (await this.deps.getRuns(root)) ?? []
    } catch {
      runs = []
    }
    if (this.deps.getWalkthroughs) {
      try {
        walkthroughs = this.deps.getWalkthroughs(root) ?? []
      } catch {
        walkthroughs = []
      }
    }
    if (this.deps.getBrowser) {
      try {
        browser = this.deps.getBrowser()
      } catch {
        browser = null
      }
    }

    const drafts = auditWorkspace({ root, now, designText, plans, runs, walkthroughs, browser })
    const upsert = await this.memory.upsertFindings(root, drafts, now)
    const architect = summarizeArchitect(upsert.findings, now)
    const firstAudit = this.lastVerdict === null || this.lastRoot !== root
    const verdictChanged = !firstAudit && this.lastVerdict !== architect.verdict
    const requirements = designText.trim() ? parseDesignRequirements(designText) : []
    const designSignature = `${designText.length}:${requirements.map((requirement) => requirement.id).join(',')}`
    const designChanged = this.lastDesignSignatureByRoot.get(root) !== designSignature

    if (firstAudit || verdictChanged) {
      await this.memory
        .rememberSemantic({
          root,
          category: 'architecture',
          key: 'verdict',
          text: `${architect.verdict}: ${architect.summary}`,
          confidence: 0.85
        })
        .catch(() => undefined)
    }
    if (designChanged) {
      const designFact = requirements.length
        ? `Design defines ${plural(requirements.length, 'requirement')}: ${requirements
            .slice(0, 24)
            .map((requirement) => requirement.id)
            .join(', ')}${requirements.length > 24 ? ', …' : ''}`
        : designText.trim()
          ? 'Design document saved but has no traceable numbered requirements yet.'
          : 'Design document is empty.'
      await this.memory
        .rememberSemantic({
          root,
          category: 'design',
          key: 'requirements',
          text: designFact,
          confidence: 0.8
        })
        .catch(() => undefined)
      this.lastDesignSignatureByRoot.set(root, designSignature)
    }

    const draftByKey = new Map(drafts.map((draft) => [draft.checkKey, draft]))
    if (upsert.opened.length || upsert.resolved.length) {
      const openedTitles = upsert.opened.map((key) => draftByKey.get(key)?.title ?? key)
      const resolvedTitles = [...upsert.resolved]
      const openedCritical = upsert.opened.some((key) => draftByKey.get(key)?.severity === 'critical')
      const openedHigh = upsert.opened.some((key) => draftByKey.get(key)?.severity === 'high')
      const severity: MayaEpisode['severity'] =
        upsert.opened.length === 0
          ? 'ok'
          : openedCritical
            ? 'critical'
            : openedHigh
              ? 'error'
              : 'warn'
      const parts: string[] = []
      if (upsert.opened.length) parts.push(`New: ${openedTitles.join('; ')}`)
      if (upsert.resolved.length) parts.push(`Resolved: ${resolvedTitles.join('; ')}`)
      const title =
        upsert.opened.length && upsert.resolved.length
          ? `Tech architect: ${upsert.opened.length} new, ${upsert.resolved.length} resolved`
          : upsert.opened.length
            ? `Tech architect: ${plural(upsert.opened.length, 'new finding')}`
            : `Tech architect: ${plural(upsert.resolved.length, 'finding')} resolved`
      const semantic: MayaSemanticDraft[] = upsert.opened.flatMap((key) => {
        const draft = draftByKey.get(key)
        if (!draft) return []
        return [
          {
            category: 'risk',
            key: `architect:${key}`,
            text: `${draft.severity}: ${draft.title}${draft.detail ? ` — ${draft.detail}` : ''}`,
            confidence: 0.8
          }
        ]
      })
      await this.recordStoredEpisode({
        root,
        kind: 'architect',
        title,
        detail: parts.join(' | '),
        severity,
        semantic
      })
    } else if (upsert.changed || firstAudit || verdictChanged) {
      const countText = `${plural(plans.length, 'plan')}, ${plural(runs.length, 'run')}`
      await this.recordStoredEpisode({
        root,
        kind: 'architect',
        title: `Tech architect audit: ${architect.verdict}`,
        detail: `${architect.summary} (${countText})`,
        severity: severityForVerdict(architect.verdict)
      })
    }

    const lastAuto = this.lastAutoCheckpointByRoot.get(root) ?? 0
    const dueInterval = now - lastAuto >= this.autoCheckpointMs
    if (upsert.changed || dueInterval) {
      await this.memory
        .saveCheckpoint({
          root,
          sessionId: this.sessionId,
          label: 'Auto memory checkpoint',
          reason: upsert.changed ? `architect findings changed (${reason})` : `periodic (${reason})`,
          now
        })
        .then(() => this.lastAutoCheckpointByRoot.set(root, now))
        .catch(() => undefined)
    }

    const [memory, recent] = await Promise.all([
      this.memory.stats(root).catch(() => ({ ...ZERO_STATS })),
      this.memory.recentEpisodes(root, 8).catch(() => [] as MayaEpisode[])
    ])
    const next: MayaLiveState = {
      root,
      sessionId: this.sessionId,
      architect,
      memory,
      recent,
      updatedAt: now
    }
    this.lastVerdict = architect.verdict
    this.lastRoot = root
    this.state = next
    this.safeEmit(next)
    return next
  }

  private async recordStoredEpisode(input: MayaEpisodeInput): Promise<MayaEpisode | null> {
    if (!input.root) return null
    try {
      return await this.memory.recordEpisode({ ...input, sessionId: this.sessionId })
    } catch {
      return null
    }
  }

  async recordRequest(
    text: string,
    rootOverride?: string | null,
    title = 'Request',
    kind = 'request'
  ): Promise<void> {
    const root = this.resolveRoot(rootOverride)
    const clean = sanitizeMemoryText(text, 400)
    if (!root || !clean) return
    await this.recordStoredEpisode({
      root,
      kind,
      title,
      detail: clean,
      severity: 'info'
    })
    this.scheduleRefresh('request', 900, root)
  }

  async recordEpisode(input: {
    root?: string | null
    kind: string
    title: string
    detail: string
    severity: MayaEpisode['severity']
    refId?: string | null
  }): Promise<void> {
    const root = this.resolveRoot(input.root)
    if (!root) return
    await this.recordStoredEpisode({
      root,
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      severity: input.severity,
      refId: input.refId ?? null
    })
    this.scheduleRefresh(`episode:${input.kind}`, 800, root)
  }

  async checkpoint(reason = 'manual', rootOverride?: string | null): Promise<MayaLiveState> {
    const root = this.resolveRoot(rootOverride)
    if (!root) return this.state
    const now = this.clock()
    const label =
      reason === 'manual'
        ? 'Manual memory checkpoint'
        : `Memory checkpoint (${sanitizeMemoryText(reason, 60) || 'auto'})`
    try {
      await this.memory.saveCheckpoint({
        root,
        sessionId: this.sessionId,
        label,
        reason,
        now
      })
      this.lastAutoCheckpointByRoot.set(root, now)
    } catch {
      // leave state unchanged when the checkpoint cannot be written
    }
    return this.refresh(`checkpoint:${reason}`, root)
  }

  async context(rootOverride?: string | null, maxChars = 3_200): Promise<string> {
    const root = this.resolveRoot(rootOverride)
    try {
      return await this.memory.buildContext(root || null, maxChars)
    } catch {
      return ''
    }
  }

  observeIdeEvent(channel: string, args: unknown[]): void {
    if (this.disposed) return
    if (channel === IPC.chatDone) {
      const payload = (args[0] ?? {}) as { aborted?: boolean }
      const root = this.resolveRoot()
      if (!root) return
      const aborted = payload.aborted === true
      void this.recordEpisode({
        root,
        kind: 'chat',
        title: aborted ? 'Assistant reply stopped' : 'Assistant reply finished',
        detail: aborted
          ? 'The request was stopped before completion.'
          : 'The assistant completed a reply.',
        severity: aborted ? 'warn' : 'ok'
      })
      return
    }
    if (channel === IPC.chatError) {
      const root = this.resolveRoot()
      if (!root) return
      const message =
        typeof args[0] === 'string' ? args[0] : args[0] ? String(args[0]) : 'Assistant request failed'
      void this.recordEpisode({
        root,
        kind: 'chat',
        title: 'Assistant request failed',
        detail: sanitizeMemoryText(message, 400),
        severity: 'error'
      })
      return
    }
    if (channel === IPC.runsEvent) {
      const event = args[0] as RunEvent | undefined
      if (event) void this.onRunEvent(event)
      return
    }
    if (channel === IPC.plansEvent) {
      const event = args[0] as PlanEvent | undefined
      if (event) void this.onPlanEvent(event)
      return
    }
    if (channel === IPC.designChanged) {
      const payload = (args[0] ?? {}) as { chars?: number; at?: number }
      const root = this.resolveRoot()
      if (root) {
        void this.recordEpisode({
          root,
          kind: 'design',
          title: 'Design document saved',
          detail: `${Number(payload.chars ?? 0).toLocaleString('en-US')} characters`,
          severity: 'info'
        })
      } else {
        this.scheduleRefresh('design-changed', 800)
      }
    }
  }

  private async onRunEvent(event: RunEvent): Promise<void> {
    try {
      if (event.type === 'removed') {
        this.runStatusById.delete(event.runId)
        this.runInfoById.delete(event.runId)
        return
      }
      if (event.type === 'status' || event.type === 'done') {
        const run = event.run
        this.runInfoById.set(run.id, run)
        const previous = this.runStatusById.get(run.id)
        if (previous === run.status) return
        this.runStatusById.set(run.id, run.status)
        const root = String(run.root ?? '').trim() || this.resolveRoot()
        if (!root) return
        if (run.status === 'failed') {
          await this.recordEpisode({
            root,
            kind: 'run',
            title: `Run "${sanitizeMemoryText(run.title, 80)}" failed`,
            detail: sanitizeMemoryText(run.error || run.summary || 'Run ended in a failed state.', 400),
            severity: 'error',
            refId: run.id
          })
        } else if (run.status === 'done') {
          const verifyStatus = run.verification?.status
          const verifyFailed = verifyStatus === 'failed' || verifyStatus === 'error'
          await this.recordEpisode({
            root,
            kind: 'run',
            title: verifyFailed
              ? `Run "${sanitizeMemoryText(run.title, 80)}" finished but verification ${verifyStatus}`
              : `Run "${sanitizeMemoryText(run.title, 80)}" finished${run.merged ? ' and merged' : ''}`,
            detail: verifyFailed
              ? sanitizeMemoryText(
                  run.verification?.summary || run.verification?.error || 'Demo verification failed.',
                  400
                )
              : `${plural(run.changedFiles?.length ?? 0, 'changed file')}${run.merged ? ', merged' : ''}.`,
            severity: verifyFailed ? 'error' : 'ok',
            refId: run.id
          })
          if (!verifyFailed) {
            await this.memory
              .rememberSemantic({
                root,
                category: 'work',
                key: `run:${run.id}`,
                text: `Run "${sanitizeMemoryText(run.title, 80)}" finished${run.merged ? ' and merged' : ''} after changing ${plural(run.changedFiles?.length ?? 0, 'file')}.`,
                confidence: 0.8
              })
              .catch(() => undefined)
          }
        } else if (run.status === 'cancelled') {
          await this.recordEpisode({
            root,
            kind: 'run',
            title: `Run "${sanitizeMemoryText(run.title, 80)}" cancelled`,
            detail: 'The run was cancelled before completing.',
            severity: 'info',
            refId: run.id
          })
        }
        return
      }
      if (event.type === 'approval') {
        const run = this.runInfoById.get(event.runId)
        const root = String(run?.root ?? '').trim() || this.resolveRoot()
        if (!root) return
        await this.recordEpisode({
          root,
          kind: 'approval',
          title: 'Run approval needed',
          detail: sanitizeMemoryText(event.request?.command || 'A run is waiting for approval.', 400),
          severity: 'warn',
          refId: event.runId
        })
      }
    } catch {
      // never let monitoring break IDE events
    }
  }

  private async onPlanEvent(event: PlanEvent): Promise<void> {
    try {
      if (event.type === 'removed') {
        this.planStatusById.delete(event.planId)
        return
      }
      if (event.type !== 'plan') return
      const plan = event.plan
      const previous = this.planStatusById.get(plan.id)
      if (previous === plan.status) return
      this.planStatusById.set(plan.id, plan.status)
      const root = String(plan.root ?? '').trim() || this.resolveRoot()
      if (!root) return
      const title = sanitizeMemoryText(plan.title || plan.id, 80)
      if (plan.status === 'failed') {
        await this.recordEpisode({
          root,
          kind: 'plan',
          title: `Plan "${title}" failed`,
          detail: sanitizeMemoryText(plan.error || 'Plan ended in a failed state.', 400),
          severity: 'error',
          refId: plan.id
        })
      } else if (plan.status === 'interrupted') {
        await this.recordEpisode({
          root,
          kind: 'plan',
          title: `Plan "${title}" interrupted`,
          detail: 'The plan stopped before completing every step.',
          severity: 'warn',
          refId: plan.id
        })
      } else if (plan.status === 'done') {
        await this.recordEpisode({
          root,
          kind: 'plan',
          title: `Plan "${title}" finished`,
          detail: `${plural(plan.steps?.length ?? 0, 'step')} completed.`,
          severity: 'ok',
          refId: plan.id
        })
        await this.memory
          .rememberSemantic({
            root,
            category: 'work',
            key: `plan:${plan.id}`,
            text: `Plan "${title}" finished with ${plural(plan.steps?.length ?? 0, 'step')}.`,
            confidence: 0.8
          })
          .catch(() => undefined)
      }
    } catch {
      // never let monitoring break IDE events
    }
  }
}
