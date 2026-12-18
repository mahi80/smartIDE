import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { IPC } from '../shared/ipc'
import {
  contractsExcerpt,
  derivePlanStatus,
  designSectionExcerpt,
  normalizeContractPath,
  normalizeRequirementIds,
  planOrder,
  stepLabel,
  trimDesignDoc
} from '../shared/plan'
import type {
  PlanInfo,
  PlanStepInfo,
  PlanStoreStatus,
  PlanValidation,
  PlanEvent,
  RunInfo
} from '../shared/types'
import { validatePlanDraft } from '../shared/planValidation'
import { normalizeModelOption } from '../shared/modelSpec'
import { parseDesignRequirements } from './acceptanceCore'
import {
  gateFailureSummary,
  formatGateFeedback,
  initialGate,
  normalizeGate
} from './gateCore'
import { GateRunner, type GateReport } from './gate'
import {
  gitBranchIsMerged,
  gitCommitPaths,
  gitCommitWorktree,
  gitCurrentBranch,
  gitDeleteBranch,
  gitHasCommits,
  gitHasTrackedChanges,
  gitHeadSha,
  gitIsRepo,
  gitMergeBranchIntoHead,
  gitRebaseOnto,
  gitRemoveWorktree
} from './git'
import { buildLeadReviewTask, LEAD_REVIEW_DIRECTIVE, leadRunTitle } from './leadCore'
import { logError, logLine } from './log'
import { requestPlan } from './planner'
import { createCheckpointStore, type CheckpointStore } from './planStore'
import { readDesignDoc } from './prep'
import { RUN_DIRECTIVE, type RunManager, type RunSend } from './runs'
import { resolvePgUrl } from './settings'

const MAX_PLANS = 30
const PLAN_RUN_ITERATIONS = 40
const DESIGN_DOC_CAP = 20_000
const MAX_GATE_REPAIRS = 1
const CONTRACTS_DIR = '.smartide/contracts'

export class PlanManager {
  private readonly records = new Map<string, PlanInfo>()
  private readonly completing = new Set<string>()
  private readonly scheduling = new Set<string>()
  private readonly reschedule = new Set<string>()
  private readonly leadSpawning = new Set<string>()
  private store: CheckpointStore | null = null
  private storeError: string | undefined
  private readonly ready: Promise<void>
  private readonly unsubscribeRuns: () => void

  constructor(
    private readonly send: RunSend,
    private readonly runs: RunManager,
    private readonly gates: GateRunner = new GateRunner(),
    private readonly leadEnabled?: () => boolean
  ) {
    this.unsubscribeRuns = runs.subscribe((run) => this.onRun(run))
    this.ready = this.init()
  }

  async status(): Promise<PlanStoreStatus> {
    await this.ready
    return {
      kind: this.store?.kind ?? 'file',
      postgresConfigured: Boolean(resolvePgUrl()),
      error: this.storeError
    }
  }

  async list(): Promise<PlanInfo[]> {
    await this.ready
    return [...this.records.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((plan) => clonePlan(plan))
  }

  async create(goal: string, root: string, autoApprove = true): Promise<PlanInfo> {
    const text = String(goal ?? '').replace(/\r\n/g, '\n').trim()
    const project = String(root ?? '').trim()
    if (text.length < 8) throw new Error('Describe the goal in a sentence first.')
    if (text.length > 20_000) throw new Error('Keep the goal under 20,000 characters.')
    if (!project) throw new Error('Choose a project folder.')
    await this.ready
    if (this.records.size >= MAX_PLANS) {
      throw new Error('Too many plans. Dismiss an old plan first.')
    }
    const doc = await readDesignDoc(project).catch(() => ({ path: '', text: '' }))
    const savedDesign = doc.text.trim() ? trimDesignDoc(doc.text, DESIGN_DOC_CAP) : ''
    const draft = await requestPlan(text, project, savedDesign, doc.text)
    const plan: PlanInfo = {
      id: `p${Date.now().toString(36)}${randomBytes(2).toString('hex')}`,
      title: draft.title,
      goal: text,
      root: project,
      status: 'draft',
      contracts: draft.contracts.map((contract) => ({ ...contract })),
      contractsSha: null,
      mergeSummary: null,
      steps: draft.steps.map((step) => ({
        id: step.id,
        label: step.label,
        title: step.title,
        task: step.task,
        designRef: step.designRef,
        requirements: [...step.requirements],
        owns: [...step.owns],
        dependsOn: step.dependsOn,
        provider: step.provider ?? null,
        model: step.model ?? null,
        subagent: step.subagent ?? null,
        status: 'pending',
        runId: null,
        worktree: null,
        branch: null,
        baseSha: null,
        gate: initialGate()
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: 1,
      checkpoint: this.store?.kind ?? 'file',
      autoApprove: autoApprove !== false,
      error: null,
      merged: false,
      leadRunId: null
    }
    this.records.set(plan.id, plan)
    await this.persist(plan)
    logLine('plans', `created ${plan.id} steps=${plan.steps.length} contracts=${plan.contracts?.length ?? 0}`)
    this.emit(plan)
    return clonePlan(plan)
  }

  async validate(id: string): Promise<PlanValidation> {
    await this.ready
    const plan = this.require(id)
    const doc = await readDesignDoc(plan.root).catch(() => ({ path: '', text: '' }))
    const catalog = parseDesignRequirements(doc.text).map((requirement) => requirement.id)
    return validatePlanDraft(clonePlan(plan), doc.text, catalog)
  }

  async approve(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (plan.status !== 'draft') throw new Error('This plan has already been started.')
    try {
      await this.assertRunnableRoot(plan.root)
    } catch (error) {
      plan.error = messageOf(error)
      await this.refresh(plan)
      throw new Error(plan.error)
    }
    plan.status = 'running'
    plan.error = null
    try {
      await this.pinContracts(plan)
    } catch (error) {
      plan.status = 'draft'
      plan.error = `Could not pin shared contracts: ${messageOf(error)}`
      await this.refresh(plan)
      throw new Error(plan.error)
    }
    await this.schedule(plan)
    return clonePlan(plan)
  }

  async resume(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (plan.status !== 'interrupted') {
      throw new Error('Only interrupted plans can be resumed.')
    }
    try {
      await this.assertRunnableRoot(plan.root)
    } catch (error) {
      plan.error = messageOf(error)
      await this.refresh(plan)
      throw new Error(plan.error)
    }
    try {
      await this.pinContracts(plan)
    } catch (error) {
      plan.error = `Could not pin shared contracts: ${messageOf(error)}`
      await this.refresh(plan)
      throw new Error(plan.error)
    }
    plan.status = 'running'
    plan.error = null
    for (const step of plan.steps) {
      if (step.status !== 'interrupted' && step.status !== 'running') continue
      const deps = this.deps(plan, step)
      if (!step.worktree || !step.branch) {
        step.status = 'pending'
        step.runId = null
        continue
      }
      try {
        const run = await this.runs.create({
          task: step.task,
          root: plan.root,
          title: step.title,
          planId: plan.id,
          stepId: step.id,
          label: step.label,
          autoApprove: plan.autoApprove,
          maxIterations: PLAN_RUN_ITERATIONS,
          directive: await this.directive(plan, step, deps, true),
          worktree: step.worktree,
          branch: step.branch,
          baseSha: step.baseSha ?? undefined,
          verify: true,
          provider: step.provider ?? undefined,
          model: step.model ?? undefined,
          subagent: step.subagent ?? undefined
        })
        step.runId = run.id
        step.worktree = run.worktree
        step.branch = run.branch
        step.baseSha = run.baseSha
        step.status = 'running'
      } catch (error) {
        step.status = 'failed'
        plan.status = 'failed'
        plan.error = `Could not resume step ${step.id}: ${messageOf(error)}`
        break
      }
    }
    await this.schedule(plan)
    if (plan.status !== 'running') await this.refresh(plan)
    return clonePlan(plan)
  }

  async cancel(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (!['draft', 'running', 'interrupted'].includes(plan.status)) {
      throw new Error('Only draft, running or interrupted plans can be cancelled.')
    }
    plan.status = 'cancelled'
    for (const step of plan.steps) {
      if (step.status === 'done' || step.status === 'failed') continue
      if (step.status === 'running' && step.runId) this.runs.cancel(step.runId)
      step.status = 'cancelled'
    }
    await this.persist(plan)
    this.emit(plan)
    return clonePlan(plan)
  }

  async merge(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (plan.status !== 'done') throw new Error('Only completed plans can be merged.')
    if (plan.merged) throw new Error('This plan is already merged.')
    const lead = plan.leadRunId ? this.runs.info(plan.leadRunId) : null
    if (
      this.leadSpawning.has(id) ||
      (lead &&
        !lead.merged &&
        ['queued', 'running', 'waiting', 'paused'].includes(lead.status))
    ) {
      throw new Error(
        'The team lead review is still running. Wait for it to finish, then merge the plan.'
      )
    }
    const completed = plan.steps.filter((step) => step.status === 'done' && step.branch)
    if (completed.length === 0) throw new Error('This plan has no completed branches to merge.')
    const ungated = completed.find((step) => normalizeGate(step.gate).status !== 'passed')
    if (ungated) {
      plan.error = `Step ${ungated.id} (${ungated.label || ungated.id}) has not passed its gate.`
      await this.refresh(plan)
      throw new Error(plan.error)
    }
    if (await gitHasTrackedChanges(plan.root)) {
      throw new Error('Commit or stash changes in the project first — merging needs a clean working tree.')
    }
    const order = planOrder(plan.steps)
    const rank = (step: PlanStepInfo): number => {
      const index = order.indexOf(step.id)
      return index < 0 ? Number.MAX_SAFE_INTEGER : index
    }
    const ordered = [...completed].sort((a, b) => rank(a) - rank(b))
    const target = await gitCurrentBranch(plan.root)
    const merged: string[] = []
    const rebased: string[] = []
    const verified: string[] = []

    for (const step of ordered) {
      const branch = step.branch as string
      // A dependent step's branch already contains its prerequisites' commits.
      if (await gitBranchIsMerged(plan.root, branch)) continue
      const message = `smartide plan ${plan.id}: merge step ${step.id} — ${step.title} into ${target}`
      let mergedThisStep = false
      try {
        await gitMergeBranchIntoHead(plan.root, branch, message)
        mergedThisStep = true
      } catch (firstError) {
        const detail = messageOf(firstError)
        if (!/conflict/i.test(detail) || !step.worktree) {
          throw new Error(
            `${detail}${merged.length ? ` Merged before the failure: ${merged.join(', ')}.` : ''} Failed at step ${step.id}; earlier merges stay on ${target}.`
          )
        }
        try {
          await gitRebaseOnto(step.worktree, target)
          const gate = normalizeGate(step.gate)
          gate.attempts += 1
          gate.status = 'running'
          gate.error = null
          step.gate = gate
          const report: GateReport = await this.gates.run(step.worktree, {
            verify: true,
            reuseVerification: null,
            artifactKey: `${plan.id}-${step.id}-rebase`
          })
          const errorText =
            report.status === 'failed'
              ? gateFailureSummary({ checks: report.checks, error: null })
              : null
          step.gate = {
            status: report.status,
            checks: report.checks,
            attempts: gate.attempts,
            error: errorText
          }
          if (report.status === 'failed') {
            throw new Error(
              `Gate failed after rebasing step ${step.id} onto ${target}: ${errorText ?? 'unknown failure'}`
            )
          }
          await gitMergeBranchIntoHead(plan.root, branch, message)
          mergedThisStep = true
          rebased.push(step.id)
          verified.push(step.id)
        } catch (error) {
          throw new Error(
            `${messageOf(error)}${merged.length ? ` Merged before the failure: ${merged.join(', ')}.` : ''} Failed at step ${step.id}; earlier merges stay on ${target}.`
          )
        }
      }
      if (!mergedThisStep) continue
      merged.push(step.id)
      logLine('plans', `merged step ${step.id} into ${target}`)
      const post = await this.gates.run(plan.root, {
        verify: true,
        reuseVerification: null,
        artifactKey: `${plan.id}-${step.id}-merge`
      })
      if (post.status === 'failed') {
        const detail = gateFailureSummary({ checks: post.checks, error: null })
        plan.error = `Gate failed on ${target} after merging step ${step.id} (${step.label || step.id}): ${detail}`
        await this.refresh(plan)
        throw new Error(plan.error)
      }
    }
    if (lead && !lead.merged && lead.status === 'done' && lead.worktree && lead.branch) {
      try {
        await gitCommitWorktree(lead.worktree, `smartide plan ${plan.id}: team lead review fixes`)
        await gitMergeBranchIntoHead(
          plan.root,
          lead.branch,
          `smartide plan ${plan.id}: merge team lead review into ${target}`
        )
      } catch (error) {
        throw new Error(`Could not merge the team lead review: ${messageOf(error)}`)
      }
      await gitRemoveWorktree(plan.root, lead.worktree).catch((error) => logError('plans', error))
      await gitDeleteBranch(plan.root, lead.branch)
      this.runs.markMerged(lead.id)
      logLine('plans', `merged team lead review run ${lead.id} into ${target}`)
      const leadGate = await this.gates.run(plan.root, {
        verify: true,
        reuseVerification: null,
        artifactKey: `${plan.id}-lead`
      })
      if (leadGate.status === 'failed') {
        const detail = gateFailureSummary({ checks: leadGate.checks, error: null })
        plan.error = `Gate failed on ${target} after merging the team lead review: ${detail}`
        await this.refresh(plan)
        throw new Error(plan.error)
      }
    }
    for (const step of plan.steps) {
      if (step.worktree) {
        await gitRemoveWorktree(plan.root, step.worktree).catch((error) => logError('plans', error))
        step.worktree = null
      }
      if (step.branch) await gitDeleteBranch(plan.root, step.branch)
      if (step.runId) this.runs.markMerged(step.runId)
    }
    plan.merged = true
    plan.error = null
    plan.mergeSummary = {
      target,
      mergedAt: Date.now(),
      cleanFirstAttempt: rebased.length === 0,
      order: merged,
      rebased,
      verified
    }
    logLine(
      'plans',
      `merged ${id} into ${target} steps=${merged.length} rebased=${rebased.length} cleanFirstAttempt=${rebased.length === 0}`
    )
    await this.refresh(plan)
    return clonePlan(plan)
  }

  async remove(id: string): Promise<void> {
    await this.ready
    const plan = this.records.get(id)
    if (!plan) return
    if (plan.status === 'running') throw new Error('Cancel the plan before dismissing it.')
    this.records.delete(id)
    try {
      await this.store?.delete(id)
    } catch (error) {
      this.storeError = messageOf(error)
      logError('plans', error)
    }
    this.emitRemoved(id)
  }

  async dispose(): Promise<void> {
    this.unsubscribeRuns()
    await this.store?.close()
  }

  private async init(): Promise<void> {
    const dir = join(app.getPath('userData'), 'checkpoints')
    const resolved = await createCheckpointStore(dir, resolvePgUrl())
    this.store = resolved.store
    this.storeError = resolved.error
    try {
      const plans = await this.store.loadAll()
      for (const plan of plans) {
        plan.checkpoint = this.store.kind
        plan.merged = plan.merged === true
        plan.autoApprove = plan.autoApprove !== false
        plan.contracts = Array.isArray(plan.contracts)
          ? plan.contracts
              .filter((contract) => contract && typeof contract.content === 'string')
              .map((contract, index) => ({
                path: normalizeContractPath(contract.path, index),
                summary: typeof contract.summary === 'string' ? contract.summary : '',
                content: contract.content
              }))
          : []
        plan.contractsSha = typeof plan.contractsSha === 'string' && plan.contractsSha ? plan.contractsSha : null
        plan.mergeSummary = plan.mergeSummary ?? null
        plan.leadRunId = typeof plan.leadRunId === 'string' && plan.leadRunId ? plan.leadRunId : null
        plan.steps = plan.steps.map((step, index) => normalizeStep(step, index))
        if (plan.status === 'running') {
          plan.status = 'interrupted'
          for (const step of plan.steps) {
            if (step.status === 'running') step.status = 'interrupted'
          }
          plan.updatedAt = Date.now()
          plan.revision += 1
          await this.store.save(plan).catch((error) => {
            logError('plans', error)
          })
        }
        this.records.set(plan.id, plan)
      }
      logLine('plans', `loaded ${plans.length} checkpointed plan(s) via ${this.store.kind}`)
    } catch (error) {
      this.storeError = messageOf(error)
      logError('plans', error)
    }
  }

  async setStepOptions(
    id: string,
    stepId: string,
    options: { provider?: unknown; model?: unknown; subagent?: unknown }
  ): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    const step = plan.steps.find((candidate) => candidate.id === stepId)
    if (!step) throw new Error('Plan step not found.')
    if (step.status !== 'pending' || step.runId) {
      throw new Error('Model and subagent can only be changed for steps that have not started.')
    }
    const normalized = normalizeModelOption(options?.provider, options?.model)
    step.provider = normalized.provider
    step.model = normalized.model
    const subagent = typeof options?.subagent === 'string' ? options.subagent.trim().slice(0, 60) : ''
    step.subagent = subagent || null
    plan.updatedAt = Date.now()
    plan.revision += 1
    await this.persist(plan)
    logLine('plans', `step options ${plan.id}/${step.id} provider=${step.provider ?? '-'} model=${step.model ?? '-'} subagent=${step.subagent ?? '-'}`)
    this.emit(plan)
    return clonePlan(plan)
  }

  private require(id: string): PlanInfo {
    const plan = this.records.get(id)
    if (!plan) throw new Error('Plan not found.')
    return plan
  }

  private deps(plan: PlanInfo, step: PlanStepInfo): PlanStepInfo[] {
    return step.dependsOn
      .map((dep) => plan.steps.find((candidate) => candidate.id === dep))
      .filter((dep): dep is PlanStepInfo => Boolean(dep))
  }

  private blockedReason(deps: PlanStepInfo[]): string | null {
    if (deps.some((dep) => dep.status === 'failed')) return 'a prerequisite step failed'
    if (deps.some((dep) => dep.status === 'cancelled')) return 'a prerequisite step was cancelled'
    if (deps.some((dep) => dep.status === 'interrupted')) return 'a prerequisite step is interrupted'
    return null
  }

  private async schedule(plan: PlanInfo): Promise<void> {
    if (plan.status !== 'running') return
    if (this.scheduling.has(plan.id)) {
      // A step finished while this pass was in flight: run another pass after it.
      this.reschedule.add(plan.id)
      return
    }
    this.scheduling.add(plan.id)
    try {
      do {
        this.reschedule.delete(plan.id)
        for (const step of plan.steps) {
          if (step.status !== 'pending' || step.runId) continue
          const deps = this.deps(plan, step)
          const blocked = this.blockedReason(deps)
          if (blocked) {
            step.status = 'failed'
            plan.status = 'failed'
            plan.error = `Step ${step.id} cannot run: ${blocked}.`
            continue
          }
          if (!deps.every((dep) => dep.status === 'done')) continue
          try {
            const run = await this.runs.create({
              task: step.task,
              root: plan.root,
              title: step.title,
              base: deps[0]?.branch ?? undefined,
              merge: deps
                .slice(1)
                .map((dep) => dep.branch)
                .filter((branch): branch is string => Boolean(branch)),
              planId: plan.id,
              stepId: step.id,
              label: step.label,
              autoApprove: plan.autoApprove,
              maxIterations: PLAN_RUN_ITERATIONS,
              directive: await this.directive(plan, step, deps, false),
              verify: true,
              provider: step.provider ?? undefined,
              model: step.model ?? undefined,
              subagent: step.subagent ?? undefined
            })
            step.runId = run.id
            step.worktree = run.worktree
            step.branch = run.branch
            step.baseSha = run.baseSha
            step.status = 'running'
          } catch (error) {
            step.status = 'failed'
            plan.status = 'failed'
            plan.error = `Could not start step ${step.id}: ${messageOf(error)}`
          }
        }
        await this.refresh(plan)
      } while (this.reschedule.has(plan.id) && plan.status === 'running')
    } finally {
      this.reschedule.delete(plan.id)
      this.scheduling.delete(plan.id)
    }
  }

  private onRun(run: RunInfo): void {
    if (!run.planId || !run.stepId) return
    const plan = this.records.get(run.planId)
    if (!plan || plan.status === 'cancelled') return
    const step = plan.steps.find((candidate) => candidate.id === run.stepId)
    if (!step) return
    step.runId = run.id
    step.worktree = run.worktree
    step.branch = run.branch
    step.baseSha = run.baseSha
    if (run.status === 'done') {
      void this.completeStep(plan, step, run)
      return
    }
    if (run.status === 'failed' || run.status === 'cancelled') {
      step.status = run.status === 'failed' ? 'failed' : 'cancelled'
      if (run.error) plan.error = run.error
      if (run.status === 'failed') plan.status = 'failed'
      void this.refresh(plan)
      return
    }
    if (step.status === 'pending' || step.status === 'interrupted') {
      step.status = 'running'
    }
    void this.refresh(plan)
  }

  private async assertRunnableRoot(root: string): Promise<void> {
    if (!(await gitIsRepo(root))) {
      throw new Error(
        'Plans need a Git repository so each step gets an isolated worktree. Run `git init` in this folder and commit, or pick another project.'
      )
    }
    if (!(await gitHasCommits(root))) {
      throw new Error('Make an initial commit first; plan steps branch from HEAD.')
    }
  }

  private async pinContracts(plan: PlanInfo): Promise<void> {
    const contracts = plan.contracts ?? []
    if (!contracts.length || plan.contractsSha) return
    const written: string[] = []
    for (let index = 0; index < contracts.length; index += 1) {
      const contract = contracts[index]
      const rel = normalizeContractPath(contract.path, index)
      contract.path = rel
      const target = join(plan.root, '.smartide', 'contracts', ...rel.split('/'))
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, `${contract.content.trim()}\n`, 'utf8')
      written.push(`${CONTRACTS_DIR}/${rel}`)
    }
    const markerRel = `${CONTRACTS_DIR}/_plan.md`
    const marker = [
      '# SmartIDE shared plan contracts',
      '',
      `Plan: ${plan.title} (${plan.id})`,
      '',
      ...contracts.map(
        (contract) =>
          `- ${CONTRACTS_DIR}/${contract.path}: ${contract.summary || 'shared contract'}`
      ),
      ''
    ].join('\n')
    await mkdir(join(plan.root, '.smartide', 'contracts'), { recursive: true })
    await writeFile(join(plan.root, '.smartide', 'contracts', '_plan.md'), marker, 'utf8')
    written.push(markerRel)
    await gitCommitPaths(
      plan.root,
      written,
      `smartide plan ${plan.id}: pin shared contracts`
    )
    plan.contractsSha = await gitHeadSha(plan.root)
    logLine(
      'plans',
      `pinned contracts ${plan.id} files=${contracts.length} sha=${plan.contractsSha.slice(0, 8)}`
    )
    await this.persist(plan)
  }

  private async completeStep(
    plan: PlanInfo,
    step: PlanStepInfo,
    run: RunInfo
  ): Promise<void> {
    const key = `${plan.id}:${step.id}`
    if (this.completing.has(key) || step.status === 'done' || plan.status === 'cancelled') return
    const planCancelled = (): boolean => String(plan.status) === 'cancelled'
    this.completing.add(key)
    try {
      if (run.worktree) {
        try {
          const requirementNote = step.requirements?.length
            ? ` (${step.requirements.join(', ')})`
            : ''
          await gitCommitWorktree(
            run.worktree,
            `smartide plan ${plan.id} step ${step.id}: ${run.title}${requirementNote}`
          )
        } catch (error) {
          step.status = 'failed'
          plan.status = 'failed'
          plan.error = `Could not checkpoint step ${step.id}: ${messageOf(error)}`
          await this.refresh(plan)
          return
        }
      }
      if (planCancelled()) return
      const gate = normalizeGate(step.gate)
      gate.attempts += 1
      gate.status = 'running'
      gate.error = null
      step.gate = gate
      await this.refresh(plan)
      const dir = run.worktree || step.worktree || plan.root
      let report: GateReport
      try {
        report = await this.gates.run(dir, {
          verify: true,
          reuseVerification: run.verification ?? null,
          artifactKey: `${plan.id}-${step.id}-${run.id}`
        })
      } catch (error) {
        report = {
          status: 'failed',
          checks: [{ name: 'gate', status: 'failed', detail: messageOf(error) }]
        }
      }
      if (planCancelled()) return
      const errorText =
        report.status === 'failed'
          ? gateFailureSummary({ checks: report.checks, error: null })
          : null
      step.gate = {
        status: report.status,
        checks: report.checks,
        attempts: gate.attempts,
        error: errorText
      }
      if (report.status === 'passed') {
        step.status = 'done'
        logLine('plans', `gate passed ${plan.id}/${step.id} attempts=${gate.attempts}`)
        await this.refresh(plan)
        await this.schedule(plan)
        return
      }
      if (gate.attempts <= MAX_GATE_REPAIRS) {
        logLine('plans', `gate failed ${plan.id}/${step.id} attempt=${gate.attempts}: repair`)
        await this.refresh(plan)
        try {
          await this.runs.followUp(
            run.id,
            formatGateFeedback({
              label: step.label || step.id,
              title: step.title,
              checks: report.checks
            })
          )
          return
        } catch (error) {
          logError('plans', error)
        }
      }
      step.status = 'failed'
      plan.status = 'failed'
      plan.error = `Gate failed for step ${step.id} (${step.label || step.id}): ${errorText ?? 'unknown failure'}`
      logLine('plans', `gate failed ${plan.id}/${step.id} attempts=${gate.attempts}`)
      await this.refresh(plan)
    } finally {
      this.completing.delete(key)
    }
  }

  private async refresh(plan: PlanInfo): Promise<void> {
    if (plan.status !== 'cancelled' && plan.status !== 'failed') {
      plan.status = derivePlanStatus(plan.steps, plan.status !== 'draft')
    }
    await this.persist(plan)
    this.emit(plan)
    if (
      plan.status === 'done' &&
      !plan.merged &&
      !plan.leadRunId &&
      this.leadEnabled?.()
    ) {
      void this.spawnLead(plan).catch((error) => logError('plans', error))
    }
  }

  private async spawnLead(plan: PlanInfo): Promise<void> {
    if (this.leadSpawning.has(plan.id)) return
    if (plan.merged || plan.leadRunId || plan.status !== 'done') return
    const branches = plan.steps
      .filter((step) => step.status === 'done' && step.branch)
      .map((step) => step.branch as string)
      .slice(0, 8)
    if (!branches.length) return
    this.leadSpawning.add(plan.id)
    try {
      const steps = plan.steps.map((step) => `${step.label || step.id} — ${step.title}`)
      const run = await this.runs.create({
        task: buildLeadReviewTask({ title: plan.title, goal: plan.goal, steps }),
        root: plan.root,
        title: leadRunTitle(plan.title),
        merge: branches,
        leadReview: true,
        autoApprove: plan.autoApprove,
        maxIterations: 24,
        directive: LEAD_REVIEW_DIRECTIVE,
        verify: false
      })
      if (plan.status !== 'done' || plan.merged) {
        this.runs.cancel(run.id)
        return
      }
      plan.leadRunId = run.id
      logLine('plans', `team lead review queued ${plan.id} run=${run.id}`)
      await this.persist(plan)
      this.emit(plan)
    } catch (error) {
      logError('plans', error)
    } finally {
      this.leadSpawning.delete(plan.id)
    }
  }

  private async persist(plan: PlanInfo): Promise<void> {
    plan.updatedAt = Date.now()
    plan.revision += 1
    plan.checkpoint = this.store?.kind ?? 'file'
    try {
      await this.store?.save(plan)
    } catch (error) {
      this.storeError = messageOf(error)
      logError('plans', error)
    }
  }

  private async directive(
    plan: PlanInfo,
    step: PlanStepInfo,
    deps: PlanStepInfo[],
    resuming: boolean
  ): Promise<string> {
    const index = Math.max(
      0,
      plan.steps.findIndex((candidate) => candidate.id === step.id)
    )
    const label = step.label || stepLabel(index)
    const number = label.replace(/^#/, '')
    const owns = step.owns.length ? step.owns.join(', ') : 'the files your task requires'
    const doc = await readDesignDoc(plan.root).catch(() => ({ path: '', text: '' }))
    const excerpt = doc.text
      ? designSectionExcerpt(doc.text, step.designRef, `${step.title} ${step.task}`)
      : ''
    const lines = [
      RUN_DIRECTIVE,
      plan.autoApprove
        ? 'Auto-approve is on for this step: scaffold/dependency installs (npm/pnpm/yarn install/ci/add, pip, python -m venv, uv/poetry/pipenv/pdm), mkdir/touch/chmod, read-only git, tests, lint, typecheck, format/build tools (pytest, ruff, pylint, mypy, flake8, black, eslint, prettier, tsc, vitest, jest, also through python -m, uv/poetry/pipenv/pdm run or npx), npm/pnpm/yarn test/lint/build/typecheck/format scripts (including test:* and lint:*), safe cd ... && ... chains, output pipes and docker build run without asking. Use those forms directly instead of pausing for approval.'
        : 'Auto-approve is off for this plan: every command needs my approval.',
      '',
      `You are agent ${label} (#agent${number}) of ${plan.steps.length}.`,
      `You own: ${owns}.`,
      'Other numbered agents are working in parallel on other parts — do not edit their files; keep interfaces from the design doc. Adopt any user update that arrives mid-run.',
      '',
      `Plan: ${plan.title}`,
      `Overall goal: ${plan.goal}`,
      `Your step (${step.id}): ${step.title}`,
      step.requirements?.length
        ? `Design requirements this step satisfies: ${step.requirements.join(', ')}. Make sure each one is implemented and covered by tests.`
        : '',
      deps.length
        ? `Completed prerequisite steps (their committed changes are already in your worktree): ${deps
            .map((dep) => `${dep.label || dep.id} (${dep.id}) — ${dep.title}`)
            .join('; ')}.`
        : 'This step has no prerequisites.',
      resuming
        ? 'You are resuming a step that was interrupted by an app restart. Inspect the worktree for partial edits and continue; do not redo finished work.'
        : '',
      label === '#10' || step.owns.some((item) => /RUN\.md|docker-compose|scripts/i.test(item))
        ? 'Demo delivery: also write docker-compose.yml, .env.example (no real secrets), an executable scripts/dev.sh, and a short RUN.md with exact steps to clone the repo, copy .env.example and run it with docker compose, locally, or in WSL on another laptop.'
        : '',
      step.designRef ? `Design section you implement: ${step.designRef}` : '',
      plan.contracts?.length
        ? `Shared contracts were pinned before any agent started at ${CONTRACTS_DIR}/${
            plan.contractsSha ? ` (commit ${plan.contractsSha.slice(0, 12)})` : ''
          }. Your worktree already contains them; conform exactly to these interfaces and never edit files under ${CONTRACTS_DIR}/.\n${contractsExcerpt(plan.contracts, 6_000)}`
        : '',
      excerpt
        ? `Design document excerpt (authoritative for interfaces and requirements):\n${excerpt}`
        : ''
    ]
    return lines.filter(Boolean).join('\n')
  }

  private emit(plan: PlanInfo): void {
    const event: PlanEvent = { type: 'plan', plan: clonePlan(plan) }
    this.send(IPC.plansEvent, event)
  }

  private emitRemoved(planId: string): void {
    const event: PlanEvent = { type: 'removed', planId }
    this.send(IPC.plansEvent, event)
  }
}

function normalizeStep(step: PlanStepInfo, index: number): PlanStepInfo {
  const modelOptions = normalizeModelOption(step.provider, step.model)
  return {
    ...step,
    provider: modelOptions.provider,
    model: modelOptions.model,
    subagent: typeof step.subagent === 'string' && step.subagent.trim() ? step.subagent.trim().slice(0, 60) : null,
    status: step.status ?? 'pending',
    runId: step.runId ?? null,
    worktree: step.worktree ?? null,
    branch: step.branch ?? null,
    baseSha: step.baseSha ?? null,
    label: step.label || stepLabel(index),
    designRef: typeof step.designRef === 'string' ? step.designRef : '',
    requirements: normalizeRequirementIds(step.requirements),
    owns: Array.isArray(step.owns)
      ? step.owns.filter((item): item is string => typeof item === 'string')
      : [],
    dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [],
    gate: normalizeGate(step.gate)
  }
}

function clonePlan(plan: PlanInfo): PlanInfo {
  return {
    ...plan,
    autoApprove: plan.autoApprove !== false,
    leadRunId: plan.leadRunId ?? null,
    contracts: (plan.contracts ?? []).map((contract) => ({ ...contract })),
    mergeSummary: plan.mergeSummary
      ? {
          ...plan.mergeSummary,
          order: [...plan.mergeSummary.order],
          rebased: [...plan.mergeSummary.rebased],
          verified: [...plan.mergeSummary.verified]
        }
      : plan.mergeSummary ?? null,
    steps: plan.steps.map((step, index) => {
      const normalized = normalizeStep(step, index)
      return {
        ...normalized,
        dependsOn: [...normalized.dependsOn],
        requirements: [...(normalized.requirements ?? [])],
        owns: [...normalized.owns],
        gate: normalized.gate
          ? { ...normalized.gate, checks: normalized.gate.checks.map((check) => ({ ...check })) }
          : normalized.gate
      }
    })
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
