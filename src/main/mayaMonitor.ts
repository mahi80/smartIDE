import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import type {
  AcceptanceWalkthrough,
  DesignAskItem,
  MayaArchitectState,
  MayaEpisode,
  MayaLiveState,
  MayaMemoryStats,
  MayaJourneyStage,
  MayaSurfaceSnapshot,
  MayaSurfaceState,
  PlanEvent,
  PlanInfo,
  QaEvent,
  RunEvent,
  RunInfo
} from '../shared/types'
import { IPC } from '../shared/ipc.ts'
import { MAYA_TEAM_CHECKPOINT_PREFIX } from '../shared/mayaCore.ts'
import { parseDesignRequirements } from './acceptanceCore.ts'
import {
  auditWorkspace,
  emptyArchitectState,
  sanitizeMemoryText,
  summarizeArchitect,
  surfaceCheckUnknown,
  TEAM_CHECKPOINT_ACTION,
  teamCheckpointState,
  type MayaAuditBrowser
} from './mayaArchitect.ts'
import type { MayaEpisodeInput, MayaJourneyInput, MayaMemoryStore, MayaSemanticDraft } from './mayaMemory.ts'
import { rootKey, sameRoot } from './projectScope.ts'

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
  journey: 0,
  compliance: 0,
  lastEpisodeAt: null,
  lastCheckpointAt: null,
  lastCheckpointLabel: null,
  lastJourneyAt: null,
  lastComplianceAt: null
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function stageFor(kind: string): MayaJourneyStage {
  switch (kind) {
    case 'design': case 'acceptance': case 'plan': case 'run': case 'chat': case 'review': return kind
    case 'approval': return 'run'
    case 'question': case 'maya': case 'request': return 'chat'
    case 'gaps': case 'coverage': case 'second-opinion': case 'architect': case 'qa': return 'review'
    default: return 'ide'
  }
}

function summarizeAsk({ text, source, covered }: DesignAskItem): DesignAskItem {
  // Evidence may quote the whole document and changes as the user types.
  return { text: sanitizeMemoryText(text, 600), source: sanitizeMemoryText(source, 100), covered, evidence: '' }
}

function surfaceState(snapshot: MayaSurfaceSnapshot | null, saved: string, attachedAt: number | null): MayaSurfaceState {
  const draft = snapshot?.designDraft ?? saved
  const requirements = parseDesignRequirements(draft)
  const prompt = snapshot?.planPrompt ?? ''
  const coverage = snapshot?.askCoverage
  const asks = [...(coverage?.keyRequirements ?? []), ...(coverage?.requiredBehaviors ?? [])]
  const missing = asks.filter((ask) => !ask.covered)
  const acceptance = snapshot?.acceptance
  return {
    attachedAt,
    updatedAt: snapshot?.at ?? null,
    designSavedChars: snapshot?.designSavedChars ?? saved.length,
    designDraftChars: draft.length,
    designDirty: snapshot?.designDirty ?? (draft !== saved),
    designRequirements: requirements.length,
    designRequirementIds: requirements.map(({ id }) => id).slice(0, 100),
    planPromptChars: prompt.length,
    planPromptLines: prompt ? prompt.split(/\r?\n/).length : 0,
    askCompletedAt: coverage ? snapshot?.at ?? null : null,
    askSources: (coverage?.sources ?? []).slice(0, 16).map((source) => sanitizeMemoryText(source, 100)),
    askKeyRequirements: coverage?.keyRequirements.length ?? 0,
    askRequiredBehaviors: coverage?.requiredBehaviors.length ?? 0,
    askCovered: asks.length - missing.length,
    askTotal: asks.length,
    askMissing: missing.length,
    askMissingItems: missing.slice(0, 12).map((ask) => sanitizeMemoryText(ask.text, 160)),
    acceptanceAt: acceptance?.at ?? null,
    acceptanceBaseValid: acceptance?.baseValid ?? false,
    acceptanceTotal: acceptance?.total ?? 0,
    acceptanceCovered: acceptance?.covered ?? 0,
    acceptanceVerified: acceptance?.verified ?? 0,
    acceptanceUncovered: acceptance?.uncovered ?? 0,
    acceptanceFailed: acceptance?.failed ?? 0,
    acceptanceOrphan: acceptance?.orphan ?? 0,
    activeView: sanitizeMemoryText(snapshot?.activeView, 80) || null
  }
}

type JourneyChange = Omit<MayaJourneyInput, 'root'>
type RowSummary = { text: string; status: string }

// Only keep fingerprints and status metadata for comparisons, never edit history.
interface SurfaceDiff {
  root?: string
  lastAt?: number
  dirty?: boolean
  draft?: string
  prompt?: string
  coverage?: string
  askCompletedAt?: number | null
  rows?: Map<string, RowSummary>
  view?: string | null
}

function diffSurface(snapshot: MayaSurfaceSnapshot, state: MayaSurfaceState, last: SurfaceDiff): JourneyChange[] {
  const changes: JourneyChange[] = []
  if (snapshot.designDraft !== undefined) {
    const draft = digest(snapshot.designDraft)
    if ((last.draft !== draft || !last.dirty) && state.designDirty) {
      changes.push({ stage: 'design', action: 'draft-edited', title: 'Design draft edited',
        detail: `${plural(state.designRequirements, 'requirement')} in the unsaved design.` })
    } else if (last.dirty && !state.designDirty) {
      changes.push({ stage: 'design', action: 'draft-synced', title: 'Design draft matches saved design' })
    }
    last.dirty = state.designDirty
    last.draft = draft
  }
  if (snapshot.planPrompt !== undefined) {
    const prompt = digest(snapshot.planPrompt)
    if (last.prompt !== prompt && (last.prompt || state.planPromptChars)) {
      changes.push({ stage: 'plan', action: 'prompt-edited', title: state.planPromptChars ? 'Plan prompt updated' : 'Plan prompt cleared',
        detail: plural(state.planPromptLines, 'line') })
    }
    last.prompt = prompt
  }
  if (snapshot.askCoverage) {
    const coverage = digest(JSON.stringify(snapshot.askCoverage))
    if (coverage !== last.coverage) {
      changes.push({ stage: 'design', action: 'ask-coverage', title: 'Design coverage checked',
        detail: `${state.askCovered}/${state.askTotal} asks covered, ${state.askMissing} missing.`,
        severity: state.askMissing ? 'warn' : 'ok' })
      last.coverage = coverage
      last.askCompletedAt = state.askCompletedAt
    } else state.askCompletedAt = last.askCompletedAt ?? null
  }
  if (snapshot.acceptance?.baseValid) {
    const rows = new Map<string, RowSummary>()
    const edits: string[] = []
    for (const row of snapshot.acceptance.rows) {
      const id = row.requirementId
      const before = last.rows?.get(id)
      const text = digest(`${row.kind}:${row.text}`)
      const status = `${row.status}${row.orphan ? ' (orphan)' : row.covered ? ' (covered)' : ''}`
      rows.set(id, { text, status })
      if (!before) edits.push(`${id} added: ${status}`)
      else {
        if (text !== before.text) edits.push(`${id} edited`)
        if (status !== before.status) edits.push(`${id}: ${before.status} → ${status}`)
      }
    }
    for (const id of last.rows?.keys() ?? []) if (!rows.has(id)) edits.push(`${id} removed`)
    if (edits.length) {
      changes.push({ stage: 'acceptance', action: last.rows ? 'rows-changed' : 'matrix',
        title: last.rows ? 'Acceptance criteria changed' : 'Acceptance matrix loaded',
        detail: `${state.acceptanceCovered}/${state.acceptanceTotal} covered, ${state.acceptanceVerified} verified, ${state.acceptanceFailed} failed. ${last.rows ? edits.slice(0, 10).join('; ') : ''}`,
        severity: state.acceptanceFailed ? 'error' : state.acceptanceUncovered || state.acceptanceOrphan ? 'warn' : 'info' })
    }
    last.rows = rows
  }
  if (snapshot.activeView !== undefined && last.view !== state.activeView) {
    if (state.activeView) changes.push({ stage: 'ide', action: 'view', title: `Active view: ${state.activeView}` })
    last.view = state.activeView
  }
  return changes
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
  private readonly runById = new Map<string, { root: string; status: string; files: string; verification: string; merged: boolean }>()
  private readonly planById = new Map<string, {
    root: string; status: string; definition: string; steps: Map<string, { status: string; gate: string }>
    lead?: string; integration?: string; candidate?: string; checks?: string; hold?: boolean; reviews: number; error: string | null
  }>()
  private readonly teamCheckpoints = new Map<string, { revision: number; state: ReturnType<typeof teamCheckpointState> }>()
  private readonly checkById = new Map<string, string>()
  private readonly lastVerdict = new Map<string, MayaArchitectState['verdict']>()
  private surface: MayaSurfaceSnapshot | null = null
  private surfaceSignature = ''
  private surfaceDiff: SurfaceDiff = {}
  private attachedAt: number | null = null
  private state: MayaLiveState
  private interval: ReturnType<typeof setInterval> | null = null
  private debounce: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<MayaLiveState> | null = null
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
      journey: [],
      compliance: [],
      surface: surfaceState(null, '', null),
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

  async dispose(): Promise<void> {
    this.disposed = true
    if (this.interval) clearInterval(this.interval)
    this.interval = null
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
    this.detachSurface()
    await this.inFlight
    await this.memory.flush()
  }

  private detachSurface(): void {
    this.surface = null
    this.surfaceSignature = ''
    this.surfaceDiff = {}
    this.attachedAt = null
  }

  observeSurface(snapshot: MayaSurfaceSnapshot): void {
    const root = this.resolveRoot()
    if (this.disposed || !snapshot || !root || !sameRoot(snapshot.root, root)) return
    if (!sameRoot(this.surfaceDiff.root, root)) this.detachSurface()
    this.surfaceDiff.root = root
    if (typeof snapshot.at === 'number' && Number.isFinite(snapshot.at)) {
      if (snapshot.at < (this.surfaceDiff.lastAt ?? 0)) return
      this.surfaceDiff.lastAt = snapshot.at
    }
    if (snapshot.ready === false || snapshot.busy) {
      // A busy renderer can publish a partial or streaming draft. Discard it,
      // but keep the last diff baseline so reattaching won't replay the journey.
      this.surface = null
      this.surfaceSignature = ''
      this.attachedAt = null
      return
    }
    const coverage = snapshot.askCoverage
    const acceptance = snapshot.acceptance
    const at = Number.isFinite(snapshot.at) ? snapshot.at! : this.clock()
    // Keep just the latest snapshot for local auditing. Timestamps and renderer
    // re-renders are not edits. Diff only at refresh, coalescing typing bursts.
    const next: MayaSurfaceSnapshot = {
      root, at,
      designSavedChars: typeof snapshot.designSavedChars === 'number' ? snapshot.designSavedChars : undefined,
      designDraft: typeof snapshot.designDraft === 'string' ? snapshot.designDraft : undefined,
      designDirty: typeof snapshot.designDirty === 'boolean' ? snapshot.designDirty : undefined,
      planPrompt: typeof snapshot.planPrompt === 'string' ? snapshot.planPrompt : undefined,
      activeView: typeof snapshot.activeView === 'string' ? sanitizeMemoryText(snapshot.activeView, 80) : snapshot.activeView,
      askCoverage: coverage && Array.isArray(coverage.keyRequirements) && Array.isArray(coverage.requiredBehaviors) &&
        Array.isArray(coverage.sources) && [...coverage.keyRequirements, ...coverage.requiredBehaviors].every((item) => typeof item?.covered === 'boolean')
        ? {
            sources: coverage.sources.map((source) => sanitizeMemoryText(source, 100)),
            keyRequirements: coverage.keyRequirements.map(summarizeAsk),
            requiredBehaviors: coverage.requiredBehaviors.map(summarizeAsk)
          }
        : null,
      acceptance: acceptance && Array.isArray(acceptance.rows) && acceptance.rows.every((row) => row?.requirementId)
        ? { ...acceptance, rows: acceptance.rows.map((row) => ({ ...row })) } : null
    }
    const signature = digest(JSON.stringify({ ...next, at: undefined,
      acceptance: next.acceptance && { ...next.acceptance, at: undefined } }))
    if (signature === this.surfaceSignature) return
    this.attachedAt ??= at
    this.surfaceSignature = signature
    this.surface = next
    this.scheduleRefresh('surface')
  }

  currentState(): MayaLiveState {
    const root = this.resolveRoot()
    return sameRoot(root, this.state.root) ? this.state : this.emptyState(root || null)
  }

  private resolveRoot(rootOverride?: string | null): string {
    const raw = rootOverride === undefined ? this.deps.getRoot() : rootOverride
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
    if (!sameRoot(root, this.resolveRoot())) return
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = null
      if (sameRoot(root, this.resolveRoot())) void this.refresh(reason).catch(() => undefined)
    }, Math.max(50, delayMs))
    ;(this.debounce as { unref?: () => void }).unref?.()
  }

  async refresh(reason = 'manual', rootOverride?: string | null): Promise<MayaLiveState> {
    const root = this.resolveRoot(rootOverride)
    if (this.disposed || (root && !sameRoot(root, this.resolveRoot()))) return this.emptyState(root || null)
    if (this.surfaceDiff.root && !sameRoot(root, this.surfaceDiff.root)) this.detachSurface()
    if (this.debounce) clearTimeout(this.debounce)
    this.debounce = null
    // A caller switching workspaces must never get the preceding root's promise.
    const previous = this.inFlight
    const run = (async () => {
      if (previous) await previous
      if (this.disposed || (root && !sameRoot(root, this.resolveRoot()))) return this.emptyState(root || null)
      try {
        return await this.doRefresh(root, reason)
      } catch {
        return sameRoot(this.state.root, root) ? this.state : this.emptyState(root || null)
      }
    })()
    this.inFlight = run
    try {
      const result = await run
      if (this.disposed || (root && !sameRoot(root, this.resolveRoot()))) return this.emptyState(null)
      return result
    } finally {
      if (this.inFlight === run) this.inFlight = null
    }
  }

  private async doRefresh(root: string, reason: string): Promise<MayaLiveState> {
    const now = this.clock()
    if (!root) {
      const next = this.emptyState(null)
      this.state = next
      this.safeEmit(next)
      return next
    }

    // Failed reads are unknown, not deletions. Abort this pass rather than
    // resolving alerts against an invented empty workspace.
    const [designText, allPlans, allRuns, existing] = await Promise.all([
      this.deps.getDesign(root), this.deps.getPlans(root), this.deps.getRuns(root),
      this.memory.listFindings(root, true)
    ])
    if (this.disposed || !sameRoot(root, this.resolveRoot())) return this.emptyState(root)
    const key = rootKey(root)!
    const plans = allPlans.filter((plan) => sameRoot(plan.root, root))
    const runs = allRuns.filter((run) => sameRoot(run.root, root))
    let walkthroughs: AcceptanceWalkthrough[] = []
    let browser: MayaAuditBrowser | null = null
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

    const snapshot = this.surface
    const surface = surfaceState(snapshot, designText, this.attachedAt)
    const drafts = auditWorkspace({ root, now, designText, plans, runs, walkthroughs, browser, surface: snapshot })
    const previous = new Map(existing.map((finding) => [finding.checkKey, finding]))
    for (const finding of existing) {
      if (finding.status === 'open' && surfaceCheckUnknown(finding.checkKey, snapshot)) drafts.push(finding)
    }
    const firstAudit = !this.lastVerdict.has(key)
    for (const plan of plans) {
      const wasOpen = previous.get(MAYA_TEAM_CHECKPOINT_PREFIX + plan.id)?.status === 'open'
      const change = this.teamCheckpointChange(plan, { firstAudit, wasOpen })
      if (change) await this.journey(root, change)
    }
    const upsert = await this.memory.upsertFindings(root, drafts, now)
    const architect = summarizeArchitect(upsert.findings, now)
    const verdictChanged = !firstAudit && this.lastVerdict.get(key) !== architect.verdict
    const requirements = designText.trim() ? parseDesignRequirements(designText) : []
    const designSignature = digest(designText)
    const designChanged = this.lastDesignSignatureByRoot.get(key) !== designSignature
    if (snapshot && snapshot === this.surface) {
      for (const change of diffSurface(snapshot, surface, this.surfaceDiff)) await this.journey(root, change)
    }
    if (reason === 'manual-audit') {
      await this.journey(root, { stage: 'review', action: 'audit', title: 'Architect check',
        detail: architect.summary, severity: severityForVerdict(architect.verdict) })
    }

    if (firstAudit || verdictChanged || upsert.changed) {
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
      if (!firstAudit) {
        await this.recordStoredEpisode({ root, kind: 'design', title: 'Design document saved', detail: designFact })
      }
      if (!firstAudit || designText.trim()) {
        await this.journey(root, { stage: 'design', action: firstAudit ? 'loaded' : 'saved',
          title: firstAudit ? 'Saved design loaded' : 'Saved design changed', detail: designFact })
      }
      this.lastDesignSignatureByRoot.set(key, designSignature)
    }

    const draftByKey = new Map(drafts.map((draft) => [draft.checkKey, draft]))
    const semantic: MayaSemanticDraft[] = []
    for (const checkKey of [...upsert.opened, ...upsert.changedKeys, ...upsert.resolved]) {
      const before = previous.get(checkKey)
      const current = draftByKey.get(checkKey)
      const finding = current ?? before
      if (!finding) continue
      const action = !current ? 'resolved' : !before ? 'opened' : before.status === 'resolved' ? 'reopened' : 'updated'
      semantic.push({
        category: 'risk', key: `architect:${checkKey}`, confidence: 0.8,
        text: current ? `${current.severity}: ${current.title} — ${current.detail}` : `Resolved: ${finding.title}`
      })
      // Checkpoint transitions already have a dedicated, decision-specific journey entry.
      if (checkKey.startsWith(MAYA_TEAM_CHECKPOINT_PREFIX)) continue
      await this.journey(root, {
        stage: finding.compliance || before?.compliance ? 'compliance' : 'review',
        action: `finding-${action}`, refId: checkKey,
        title: `${finding.mandatory ? 'Mandatory finding' : 'Finding'} ${action}: ${finding.title}`,
        detail: current?.detail,
        severity: !current ? 'ok' : finding.severity === 'critical' ? 'critical' : finding.severity === 'high' ? 'error' : 'warn'
      })
    }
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
        severity: severityForVerdict(architect.verdict),
        semantic
      })
    }

    const lastAuto = this.lastAutoCheckpointByRoot.get(key) ?? 0
    const dueInterval = now - lastAuto >= this.autoCheckpointMs
    if (!reason.startsWith('checkpoint:') && (upsert.changed || dueInterval)) {
      await this.memory
        .saveCheckpoint({
          root,
          sessionId: this.sessionId,
          label: 'Auto memory checkpoint',
          reason: upsert.changed ? `architect findings changed (${reason})` : `periodic (${reason})`,
          now
        })
        .then((checkpoint) => {
          this.lastAutoCheckpointByRoot.set(key, now)
          return this.journey(root, { stage: 'memory', action: 'checkpoint', title: checkpoint.label,
            detail: checkpoint.reason, refId: checkpoint.id })
        })
        .catch(() => undefined)
    }

    const [memory, recent, journey, compliance] = await Promise.all([
      this.memory.stats(root).catch(() => ({ ...ZERO_STATS })),
      this.memory.recentEpisodes(root, 8).catch(() => []),
      this.memory.listJourney(root).catch(() => []),
      this.memory.listCompliance(root).catch(() => [])
    ])
    const next: MayaLiveState = {
      root, sessionId: this.sessionId, architect, memory, recent, journey, compliance, surface, updatedAt: now
    }
    this.lastVerdict.set(key, architect.verdict)
    if (!this.disposed && sameRoot(root, this.resolveRoot())) {
      this.state = next
      this.safeEmit(next)
    }
    return next
  }

  // Internal audit writes must never schedule another audit.
  private async journey(root: string, change: JourneyChange): Promise<void> {
    if (this.disposed || !sameRoot(root, this.resolveRoot())) return
    await this.memory.recordJourney({ root, createdAt: this.clock(), ...change }).catch(() => undefined)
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
    if (this.disposed || !root || !clean) return
    await this.recordEpisode({ root, kind, title, detail: clean, severity: 'info' }, 'request')
  }

  async recordEpisode(input: {
    root?: string | null
    kind: string
    title: string
    detail: string
    severity: MayaEpisode['severity']
    refId?: string | null
  }, action = input.kind): Promise<void> {
    const root = this.resolveRoot(input.root)
    if (this.disposed || !sameRoot(root, this.resolveRoot())) return
    const { kind, title, detail, severity, refId } = input
    this.scheduleRefresh(`episode:${kind}`, 800, root)
    await Promise.all([
      this.recordStoredEpisode({ root, kind, title, detail, severity, refId }),
      this.journey(root, { stage: stageFor(kind), action, title, detail, severity, refId })
    ])
  }

  async checkpoint(reason = 'manual', rootOverride?: string | null): Promise<MayaLiveState> {
    const root = this.resolveRoot(rootOverride)
    if (this.disposed || !root || !sameRoot(root, this.resolveRoot())) return this.emptyState(root || null)
    const now = this.clock()
    const label =
      reason === 'manual'
        ? 'Manual memory checkpoint'
        : `Memory checkpoint (${sanitizeMemoryText(reason, 60) || 'auto'})`
    try {
      const checkpoint = await this.memory.saveCheckpoint({ root, sessionId: this.sessionId, label, reason, now })
      this.lastAutoCheckpointByRoot.set(rootKey(root)!, now)
      await this.journey(root, { stage: 'memory', action: 'checkpoint', title: label,
        detail: checkpoint.reason, refId: checkpoint.id })
    } catch {
      // leave state unchanged when the checkpoint cannot be written
    }
    return this.refresh(`checkpoint:${reason}`, root)
  }

  async context(rootOverride?: string | null, maxChars = 3_200): Promise<string> {
    const root = this.resolveRoot(rootOverride)
    try {
      if (this.disposed || !sameRoot(root, this.resolveRoot())) return ''
      const context = await this.memory.buildContext(root, maxChars)
      return !this.disposed && sameRoot(root, this.resolveRoot()) ? context : ''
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
      // The saved document fingerprint, not the editor notification, determines changes.
      this.scheduleRefresh('design-changed')
    } else if (channel === IPC.editorFileChanged) {
      const file = args[0] as { path?: string; live?: boolean } | undefined
      const root = this.resolveRoot()
      if (!root || file?.live || !file?.path) return
      const path = relative(root, resolve(root, file.path))
      if (!path || isAbsolute(path) || /^\.\.(?:[\\/]|$)/.test(path)) return
      this.track(root, { stage: 'ide', action: 'file-changed', title: 'Workspace file changed', detail: path })
    } else if (channel === IPC.qaEvent) {
      const event = args[0] as QaEvent | undefined
      if (event?.type !== 'status') return
      const { root, id, status, checks } = event.run
      const key = `${rootKey(root)}:${id}`
      const signature = JSON.stringify([status, checks.map((check) => [check.id, check.status])])
      if (this.checkById.get(key) === signature) return
      this.checkById.set(key, signature)
      this.track(root, { stage: 'review', action: 'qa', refId: id, title: `QA ${status}`,
        detail: `${checks.filter((check) => check.status === 'passed').length}/${checks.length} checks passed.`,
        severity: status === 'failed' || status === 'error' ? 'error' : status === 'passed' ? 'ok' : 'info' })
    } else if (channel === IPC.chatApproval) {
      this.track(this.resolveRoot(), { stage: 'chat', action: 'approval', title: 'Assistant approval needed', severity: 'warn' })
    }
  }

  private track(root: string, change: JourneyChange): void {
    if (!root) return
    void this.journey(root, change)
    this.scheduleRefresh(change.action, 700, root)
  }

  private async onRunEvent(event: RunEvent): Promise<void> {
    try {
      if (event.type === 'status' || event.type === 'done') {
        const run = event.run
        const root = this.resolveRoot(run.root)
        if (!sameRoot(root, this.resolveRoot())) return
        const last = this.runById.get(run.id)
        const previous = sameRoot(last?.root, root) ? last : undefined
        const files = (run.changedFiles ?? []).map((file) => `${file.status}: ${file.path}`).sort()
        const fileSignature = digest(JSON.stringify(files))
        const report = run.verification
        const verification = report ? JSON.stringify([report.id, report.status, report.checks.map((check) => [check.name, check.status])]) : ''
        this.runById.set(run.id, { root, status: run.status, files: fileSignature, verification, merged: run.merged })
        const title = `Run "${sanitizeMemoryText(run.title, 80)}"`
        if (previous?.files !== fileSignature && (previous || files.length)) {
          this.track(root, { stage: 'run', action: 'files-changed', title: `${title}: ${plural(files.length, 'changed file')}`,
            detail: files.slice(0, 8).join('; '), refId: run.id })
        }
        if (report && verification !== previous?.verification) {
          this.track(root, { stage: 'review', action: 'verification', title: `${title} verification ${report.status}`,
            detail: report.checks.map((check) => `${check.name}: ${check.status}`).join('; '), refId: run.id,
            severity: report.status === 'failed' || report.status === 'error' ? 'error' : report.status === 'passed' ? 'ok' : 'info' })
        }
        if (previous?.status === run.status) {
          if (run.merged && !previous.merged) this.track(root, { stage: 'run', action: 'merged', title: `${title} merged`, refId: run.id, severity: 'ok' })
          return
        }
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
            title: `${title} cancelled`,
            detail: 'The run was cancelled before completing.',
            severity: 'info',
            refId: run.id
          })
        } else {
          this.track(root, { stage: 'run', action: 'status', title: `${title} ${run.status}`, refId: run.id,
            detail: [run.planId, run.stepId].filter(Boolean).join(' / ') })
        }
        return
      }
      if (event.type === 'delta' || event.type === 'note') return
      const root = this.runById.get(event.runId)?.root
      if (!root) return
      if (event.type === 'approval') {
        await this.recordEpisode({ root, kind: 'approval', title: 'Run approval needed',
          detail: 'A command is waiting for approval.', severity: 'warn', refId: event.runId })
      } else if (event.type === 'removed') {
        this.runById.delete(event.runId)
        this.track(root, { stage: 'run', action: 'removed', title: 'Run removed', refId: event.runId })
      } else if (event.type === 'steer') {
        this.track(root, { stage: 'run', action: 'steer', title: 'Run guidance changed', refId: event.runId })
      } else if (event.type === 'error' || (event.type === 'tool' && event.event.status === 'error')) {
        this.track(root, { stage: 'run', action: 'error', title: event.type === 'tool' ? 'Run tool failed' : 'Run error',
          refId: event.runId, severity: 'error' })
      }
    } catch {
      // never let monitoring break IDE events
    }
  }

  // IPC can see both transitions between audits. Share the baseline with polling
  // so a later snapshot (or a hold toggle) doesn't replay either one.
  private teamCheckpointChange(plan: PlanInfo, audit?: { firstAudit: boolean; wasOpen: boolean }): JourneyChange | undefined {
    const key = `${rootKey(plan.root)}:${plan.id}`
    const previous = this.teamCheckpoints.get(key)
    const state = teamCheckpointState(plan)
    if (!state && !previous) return
    if (previous && previous.revision > plan.revision) return
    this.teamCheckpoints.set(key, { revision: plan.revision, state })
    if (previous?.state === state) return
    // On startup only report a new wait or a decision that closed a persisted wait.
    if (!previous && audit?.firstAudit) {
      const waiting = state === 'waiting'
      if (waiting === audit.wasOpen) return
    }
    if (!state) {
      if (!audit) this.scheduleRefresh('team-checkpoint-closed', 700, plan.root)
      return
    }
    const build = `Build ${plan.delivery!.buildNumber}`
    return {
      stage: 'review', action: `team-checkpoint-${state}`, refId: plan.id,
      title: state === 'waiting' ? `${build} checkpoint waiting for your approval`
        : state === 'approved' ? `${build} checkpoint approved` : `${build} checkpoint: changes requested`,
      detail: state === 'waiting' ? TEAM_CHECKPOINT_ACTION : undefined,
      severity: state === 'approved' ? 'ok' : 'warn'
    }
  }

  private async onPlanEvent(event: PlanEvent): Promise<void> {
    try {
      if (event.type === 'removed') {
        const root = this.planById.get(event.planId)?.root
        if (!root) return
        this.planById.delete(event.planId)
        this.teamCheckpoints.delete(`${rootKey(root)}:${event.planId}`)
        this.track(root, { stage: 'plan', action: 'removed', title: 'Plan removed', refId: event.planId })
        return
      }
      const plan = event.plan
      const root = this.resolveRoot(plan.root)
      if (!sameRoot(root, this.resolveRoot())) return
      const last = this.planById.get(plan.id)
      const previous = sameRoot(last?.root, root) ? last : undefined
      const checkpoint = this.teamCheckpointChange(plan)
      if (checkpoint) this.track(root, checkpoint)
      const delivery = plan.delivery
      const title = sanitizeMemoryText(plan.title || plan.id, 100)
      const checksSummary = delivery?.integrationChecks?.map((check) => `${check.name}: ${check.status}`).join('; ')
      const reviews = delivery?.uxReviews ?? []
      if (delivery) {
        const note = (action: string, label: string, detail: string, severity: MayaEpisode['severity'] = 'info') =>
          this.track(root, { stage: 'review', action, title: `${label} · ${title}`, detail, refId: plan.id, severity })
        if (!!previous?.hold !== !!delivery.hold) {
          note('scheduling', delivery.hold ? 'New workers paused' : 'Scheduling resumed', delivery.branch)
        }
        if (delivery.leadSha && delivery.leadSha !== previous?.lead) note('lead-review', 'Lead review complete', delivery.leadSha, 'ok')
        if (delivery.integrationSha && delivery.integrationSha !== previous?.integration) {
          note('integration', 'Worker changes integrated', `${delivery.branch} · ${delivery.integrationSha}`)
        }
        if (checksSummary !== undefined && previous?.checks !== checksSummary) {
          note('integration-checks', 'Integration checks', checksSummary || 'No checks reported',
            delivery.integrationChecks?.some((check) => check.status === 'failed') ? 'error' : 'info')
        }
        if (delivery.candidateSha && delivery.candidateSha !== previous?.candidate) {
          note('candidate', 'Candidate ready for review', `${delivery.branch} · ${delivery.candidateSha}`, 'ok')
        }
        if (plan.error && plan.error !== previous?.error && plan.status === 'done') note('delivery-error', 'Delivery blocked', plan.error, 'error')
        for (const review of reviews.slice(previous?.reviews ?? 0)) {
          note('ux-review', review.approved ? 'UX approved' : 'UX changes requested', `${review.reviewer} · ${review.sha}`, review.approved ? 'ok' : 'warn')
        }
      }
      const definition = digest(JSON.stringify([title, plan.goal, plan.merged, plan.steps.map((step) =>
        [step.id, step.title, step.task, step.requirements, step.owns, step.dependsOn, step.designRef])]))
      const steps = new Map<string, { status: string; gate: string }>()
      for (const step of plan.steps) {
        const before = previous?.steps.get(step.id)
        const label = sanitizeMemoryText(step.label || step.title || step.id, 80)
        const checks = step.gate?.checks.map((check) => `${check.name}: ${check.status}`) ?? []
        const gate = step.gate ? JSON.stringify([step.gate.status, step.gate.attempts, checks]) : ''
        steps.set(step.id, { status: step.status, gate })
        if (before?.status !== step.status && (before || step.status !== 'pending')) {
          this.track(root, { stage: 'plan', action: 'step-status', title: `Step "${label}" ${step.status}`,
            refId: step.id, detail: `Plan: ${title}. ${(step.requirements ?? []).join(', ')}`,
            severity: step.status === 'failed' ? 'error' : step.status === 'done' ? 'ok' : 'info' })
        }
        if (step.gate && gate !== before?.gate && (before || step.gate.status !== 'pending')) {
          this.track(root, { stage: 'review', action: 'step-gate', title: `Gate ${step.gate.status}: ${label}`,
            refId: step.id, detail: `Attempt ${step.gate.attempts}. ${checks.join('; ')}`,
            severity: step.gate.status === 'failed' ? 'error' : step.gate.status === 'passed' ? 'ok' : 'info' })
        }
      }
      this.planById.set(plan.id, { root, status: plan.status, definition, steps, error: plan.error,
        lead: delivery?.leadSha, integration: delivery?.integrationSha, candidate: delivery?.candidateSha,
        checks: checksSummary, hold: delivery?.hold, reviews: reviews.length })
      if (previous?.status === plan.status) {
        if (previous.definition !== definition) {
          this.track(root, { stage: 'plan', action: 'updated', title: `Plan "${title}" ${plan.merged ? 'merged' : 'updated'}`,
            detail: plural(plan.steps.length, 'step'), refId: plan.id })
        }
        return
      }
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
      } else {
        this.track(root, { stage: 'plan', action: 'status', title: `Plan "${title}" ${plan.status}`,
          detail: plural(plan.steps.length, 'step'), refId: plan.id })
      }
    } catch {
      // never let monitoring break IDE events
    }
  }
}
