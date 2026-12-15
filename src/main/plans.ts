import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { app } from 'electron'
import { IPC } from '../shared/ipc'
import {
  derivePlanStatus,
  designSectionExcerpt,
  looksLikeTemplateDesignDoc,
  stepLabel,
  trimDesignDoc
} from '../shared/plan'
import type {
  PlanInfo,
  PlanStepInfo,
  PlanStoreStatus,
  PlanEvent,
  RunInfo
} from '../shared/types'
import {
  gitBranchIsMerged,
  gitCommitWorktree,
  gitCurrentBranch,
  gitDeleteBranch,
  gitHasTrackedChanges,
  gitMergeBranchIntoHead,
  gitRemoveWorktree
} from './git'
import { logError, logLine } from './log'
import { requestPlan } from './planner'
import { createCheckpointStore, type CheckpointStore } from './planStore'
import { readDesignDoc } from './prep'
import { RUN_DIRECTIVE, type RunManager, type RunSend } from './runs'
import { resolvePgUrl } from './settings'

const MAX_PLANS = 30
const PLAN_RUN_ITERATIONS = 40
const DESIGN_DOC_CAP = 20_000

export class PlanManager {
  private readonly records = new Map<string, PlanInfo>()
  private readonly completing = new Set<string>()
  private readonly scheduling = new Set<string>()
  private readonly reschedule = new Set<string>()
  private store: CheckpointStore | null = null
  private storeError: string | undefined
  private readonly ready: Promise<void>
  private readonly unsubscribeRuns: () => void

  constructor(
    private readonly send: RunSend,
    private readonly runs: RunManager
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
    const doc = await readDesignDoc().catch(() => ({ path: '', text: '' }))
    const savedDesign = looksLikeTemplateDesignDoc(doc.text)
      ? trimDesignDoc(doc.text, DESIGN_DOC_CAP)
      : ''
    const draft = await requestPlan(text, project, savedDesign)
    const plan: PlanInfo = {
      id: `p${Date.now().toString(36)}${randomBytes(2).toString('hex')}`,
      title: draft.title,
      goal: text,
      root: project,
      status: 'draft',
      steps: draft.steps.map((step) => ({
        id: step.id,
        label: step.label,
        title: step.title,
        task: step.task,
        designRef: step.designRef,
        owns: [...step.owns],
        dependsOn: step.dependsOn,
        status: 'pending',
        runId: null,
        worktree: null,
        branch: null,
        baseSha: null
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: 1,
      checkpoint: this.store?.kind ?? 'file',
      autoApprove: autoApprove !== false,
      error: null,
      merged: false
    }
    this.records.set(plan.id, plan)
    await this.persist(plan)
    logLine('plans', `created ${plan.id} steps=${plan.steps.length}`)
    this.emit(plan)
    return clonePlan(plan)
  }

  async approve(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (plan.status !== 'draft') throw new Error('This plan has already been started.')
    plan.status = 'running'
    plan.error = null
    await this.schedule(plan)
    return clonePlan(plan)
  }

  async resume(id: string): Promise<PlanInfo> {
    await this.ready
    const plan = this.require(id)
    if (plan.status !== 'interrupted') {
      throw new Error('Only interrupted plans can be resumed.')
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
          baseSha: step.baseSha ?? undefined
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
    const branches = plan.steps.filter((step) => step.status === 'done' && step.branch)
    if (branches.length === 0) throw new Error('This plan has no completed branches to merge.')
    if (await gitHasTrackedChanges(plan.root)) {
      throw new Error('Commit or stash changes in the project first — merging needs a clean working tree.')
    }
    const target = await gitCurrentBranch(plan.root)
    const merged: string[] = []
    for (const step of branches) {
      const branch = step.branch as string
      // A dependent step's branch already contains its prerequisites' commits.
      if (await gitBranchIsMerged(plan.root, branch)) continue
      try {
        await gitMergeBranchIntoHead(
          plan.root,
          branch,
          `smartide plan ${plan.id}: merge step ${step.id} — ${step.title} into ${target}`
        )
        merged.push(branch)
      } catch (error) {
        throw new Error(
          `${messageOf(error)}${merged.length ? ` Merged before the failure: ${merged.join(', ')}.` : ''} Failed at step ${step.id}; earlier merges stay on ${target}.`
        )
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
    logLine('plans', `merged ${id} into ${target} branches=${merged.length}`)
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
        plan.autoApprove = plan.autoApprove === true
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
              directive: await this.directive(plan, step, deps, false)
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

  private async completeStep(
    plan: PlanInfo,
    step: PlanStepInfo,
    run: RunInfo
  ): Promise<void> {
    const key = `${plan.id}:${step.id}`
    if (this.completing.has(key) || step.status === 'done' || plan.status === 'cancelled') return
    this.completing.add(key)
    try {
      if (run.worktree) {
        try {
          await gitCommitWorktree(
            run.worktree,
            `smartide plan ${plan.id} step ${step.id}: ${run.title}`
          )
        } catch (error) {
          step.status = 'failed'
          plan.status = 'failed'
          plan.error = `Could not checkpoint step ${step.id}: ${messageOf(error)}`
          await this.refresh(plan)
          return
        }
      }
      step.status = 'done'
      await this.refresh(plan)
      await this.schedule(plan)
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
    const doc = await readDesignDoc().catch(() => ({ path: '', text: '' }))
    const excerpt = doc.text
      ? designSectionExcerpt(doc.text, step.designRef, `${step.title} ${step.task}`)
      : ''
    const lines = [
      RUN_DIRECTIVE,
      '',
      `You are agent ${label} (#agent${number}) of ${plan.steps.length}.`,
      `You own: ${owns}.`,
      'Other numbered agents are working in parallel on other parts — do not edit their files; keep interfaces from the design doc. Adopt any user update that arrives mid-run.',
      '',
      `Plan: ${plan.title}`,
      `Overall goal: ${plan.goal}`,
      `Your step (${step.id}): ${step.title}`,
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
  return {
    ...step,
    label: step.label || stepLabel(index),
    designRef: typeof step.designRef === 'string' ? step.designRef : '',
    owns: Array.isArray(step.owns)
      ? step.owns.filter((item): item is string => typeof item === 'string')
      : []
  }
}

function clonePlan(plan: PlanInfo): PlanInfo {
  return {
    ...plan,
    autoApprove: plan.autoApprove === true,
    steps: plan.steps.map((step, index) => {
      const normalized = normalizeStep(step, index)
      return { ...normalized, dependsOn: [...normalized.dependsOn], owns: [...normalized.owns] }
    })
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
