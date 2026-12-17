import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { IPC } from '../shared/ipc'
import type { Provider, RunInfo } from '../shared/types'
import {
  validateWorkflowInput,
  type WorkflowDef,
  type WorkflowRunState,
  type WorkflowRunStep,
  type WorkflowSaveInput,
  type WorkflowStep,
  type WorkflowsSnapshot
} from '../shared/workflowCore'
import { logError, logLine } from './log'
import { RUN_DIRECTIVE, type RunManager } from './runs'

const MAX_WORKFLOW_RUNS = 20
const WORKFLOW_RUN_ITERATIONS = 24

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type StoredWorkflowInput = WorkflowSaveInput

export class WorkflowManager {
  private readonly workflows = new Map<string, WorkflowDef>()
  private readonly runs = new Map<string, WorkflowRunState>()
  private readonly runIndex = new Map<string, { workflowRunId: string; stepId: string }>()
  private readonly scheduling = new Set<string>()
  private readonly reschedule = new Set<string>()
  private readonly unsubscribe: () => void
  private saveTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly runManager: RunManager,
    private readonly send: (channel: string, ...args: unknown[]) => void
  ) {
    this.load()
    this.unsubscribe = runManager.subscribe((run) => this.onRun(run))
  }

  dispose(): void {
    this.unsubscribe()
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
  }

  private storePath(): string {
    return join(app.getPath('userData'), 'workflows.json')
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.storePath(), 'utf8')) as unknown
      if (!Array.isArray(parsed)) return
      for (const item of parsed) {
        try {
          const raw = item as StoredWorkflowInput & { createdAt?: unknown }
          const valid = validateWorkflowInput(raw)
          const id = typeof raw.id === 'string' && raw.id ? raw.id : `wf${Date.now().toString(36)}`
          const now = Date.now()
          this.workflows.set(id, {
            id,
            ...valid,
            createdAt: Number(raw.createdAt) || now,
            updatedAt: now
          })
        } catch {
          /* skip broken workflow */
        }
      }
      logLine('workflows', `loaded ${this.workflows.size} workflow(s)`)
    } catch {
      /* first run */
    }
  }

  private persist(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      try {
        const file = this.storePath()
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify([...this.workflows.values()], null, 2), 'utf8')
      } catch (error) {
        logError('workflows', error)
      }
    }, 200)
    this.saveTimer.unref?.()
  }

  snapshot(): WorkflowsSnapshot {
    return {
      workflows: [...this.workflows.values()]
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((workflow) => ({ ...workflow, steps: workflow.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn] })) })),
      runs: [...this.runs.values()]
        .sort((left, right) => right.startedAt - left.startedAt)
        .map((run) => ({ ...run, steps: run.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn] })) }))
    }
  }

  private broadcast(): void {
    this.send(IPC.workflowsEvent, this.snapshot())
  }

  save(input: StoredWorkflowInput): WorkflowsSnapshot {
    const valid = validateWorkflowInput(input)
    const requestedId = typeof input?.id === 'string' ? input.id.trim() : ''
    const existing = requestedId ? this.workflows.get(requestedId) : undefined
    const now = Date.now()
    if (existing) {
      Object.assign(existing, valid, { updatedAt: now })
    } else {
      const id = `wf${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
      this.workflows.set(id, { id, ...valid, createdAt: now, updatedAt: now })
    }
    logLine('workflows', `saved "${valid.name}" steps=${valid.steps.length}`)
    this.persist()
    this.broadcast()
    return this.snapshot()
  }

  remove(id: unknown): WorkflowsSnapshot {
    const clean = String(id ?? '').trim()
    this.workflows.delete(clean)
    this.persist()
    this.broadcast()
    return this.snapshot()
  }

  run(id: unknown): WorkflowsSnapshot {
    const workflow = this.workflows.get(String(id ?? '').trim())
    if (!workflow) throw new Error('Workflow not found.')
    if ([...this.runs.values()].some((run) => run.workflowId === workflow.id && run.status === 'running')) {
      throw new Error('This workflow is already running.')
    }
    const now = Date.now()
    const state: WorkflowRunState = {
      id: `wr${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      workflowId: workflow.id,
      name: workflow.name,
      root: workflow.root,
      status: 'running',
      steps: workflow.steps.map((step) => ({
        id: step.id,
        title: step.title,
        task: step.task,
        subagent: step.subagent,
        provider: step.provider,
        model: step.model,
        dependsOn: [...step.dependsOn],
        status: 'pending',
        runId: null,
        branch: null,
        error: null
      })),
      startedAt: now,
      finishedAt: null,
      error: null
    }
    this.runs.set(state.id, state)
    const ordered = [...this.runs.values()].sort((left, right) => right.startedAt - left.startedAt)
    for (const stale of ordered.slice(MAX_WORKFLOW_RUNS)) {
      if (stale.status === 'running') continue
      this.runs.delete(stale.id)
    }
    logLine('workflows', `run ${state.id} workflow=${workflow.id} steps=${state.steps.length}`)
    this.broadcast()
    void this.schedule(state, workflow)
    return this.snapshot()
  }

  cancelRun(id: unknown): WorkflowsSnapshot {
    const state = this.runs.get(String(id ?? '').trim())
    if (!state) throw new Error('Workflow run not found.')
    if (state.status !== 'running') return this.snapshot()
    state.status = 'cancelled'
    state.finishedAt = Date.now()
    for (const step of state.steps) {
      if (step.status === 'pending') {
        step.status = 'cancelled'
      } else if (step.status === 'running' && step.runId) {
        try {
          this.runManager.cancel(step.runId)
        } catch {
          /* run already finished */
        }
        step.status = 'cancelled'
      }
    }
    logLine('workflows', `cancelled ${state.id}`)
    this.broadcast()
    return this.snapshot()
  }

  private async schedule(state: WorkflowRunState, workflow: WorkflowDef): Promise<void> {
    if (state.status !== 'running') return
    if (this.scheduling.has(state.id)) {
      this.reschedule.add(state.id)
      return
    }
    this.scheduling.add(state.id)
    try {
      do {
        this.reschedule.delete(state.id)
        if (state.status !== 'running') break
        for (const step of state.steps) {
          if (step.status !== 'pending' || step.runId) continue
          const deps = step.dependsOn
            .map((depId) => state.steps.find((candidate) => candidate.id === depId))
            .filter((dep): dep is WorkflowRunStep => Boolean(dep))
          const broken = deps.find((dep) => dep.status === 'failed' || dep.status === 'cancelled' || dep.status === 'blocked')
          if (broken) {
            step.status = 'blocked'
            step.error = `Prerequisite step "${broken.title}" did not finish.`
            continue
          }
          if (!deps.every((dep) => dep.status === 'done')) continue
          const branches = deps.map((dep) => dep.branch).filter((branch): branch is string => Boolean(branch))
          try {
            const run = await this.runManager.create({
              task: step.task,
              root: state.root,
              title: step.title,
              base: branches[0],
              merge: branches.slice(1),
              label: workflow.name.slice(0, 16),
              autoApprove: workflow.autoApprove,
              maxIterations: WORKFLOW_RUN_ITERATIONS,
              directive: buildStepDirective(state, step, deps),
              verify: false,
              subagent: step.subagent ?? undefined,
              provider: step.provider ?? undefined,
              model: step.model ?? undefined
            })
            step.runId = run.id
            step.branch = run.branch
            step.status = 'running'
            this.runIndex.set(run.id, { workflowRunId: state.id, stepId: step.id })
            logLine('workflows', `step ${state.id}/${step.id} started run=${run.id}`)
          } catch (error) {
            step.status = 'failed'
            step.error = messageOf(error)
            logError('workflows', error)
          }
        }
        this.settle(state)
        this.broadcast()
      } while (this.reschedule.has(state.id) && state.status === 'running')
    } finally {
      this.reschedule.delete(state.id)
      this.scheduling.delete(state.id)
    }
  }

  private settle(state: WorkflowRunState): void {
    if (state.status !== 'running') return
    const active = state.steps.some((step) => step.status === 'pending' || step.status === 'running')
    if (active) return
    const failed = state.steps.filter((step) => step.status === 'failed' || step.status === 'blocked')
    state.finishedAt = Date.now()
    if (failed.length) {
      state.status = 'failed'
      state.error = failed
        .map((step) => `${step.title}: ${step.error ?? 'failed'}`)
        .join('; ')
        .slice(0, 2000)
    } else {
      state.status = 'done'
    }
    logLine('workflows', `finished ${state.id} status=${state.status}`)
  }

  private onRun(run: RunInfo): void {
    const mapping = this.runIndex.get(run.id)
    if (!mapping) return
    const state = this.runs.get(mapping.workflowRunId)
    if (!state) return
    const step = state.steps.find((candidate) => candidate.id === mapping.stepId)
    if (!step) return
    let changed = false
    if (state.status === 'running') {
      if (run.status === 'done') {
        step.status = 'done'
        step.branch = run.branch
        step.error = null
        changed = true
      } else if (run.status === 'failed' || run.status === 'cancelled') {
        step.status = run.status === 'failed' ? 'failed' : 'cancelled'
        step.error = run.error ?? (run.status === 'cancelled' ? 'Run cancelled.' : 'Run failed.')
        changed = true
      } else if (step.status === 'pending') {
        step.status = 'running'
        changed = true
      }
    }
    if (!changed) return
    if (run.status === 'done' || run.status === 'failed' || run.status === 'cancelled') {
      const workflow = this.workflows.get(state.workflowId)
      if (workflow) {
        void this.schedule(state, workflow)
      } else {
        this.settle(state)
        this.broadcast()
      }
    } else {
      this.broadcast()
    }
  }
}

function buildStepDirective(state: WorkflowRunState, step: WorkflowRunStep, deps: WorkflowRunStep[]): string {
  return [
    RUN_DIRECTIVE,
    'You are running as one step of a SmartIDE workflow. Other steps may run in parallel in separate worktrees; stay within your step task and do not edit unrelated files.',
    `Workflow: ${state.name} (${state.steps.length} steps)`,
    `Your step: ${step.title} (${step.id})`,
    step.subagent ? `Act in the "${step.subagent}" subagent role for this step.` : '',
    deps.length
      ? `Completed prerequisite steps (their branches are merged into your worktree): ${deps
          .map((dep) => `${dep.title} (${dep.id})`)
          .join('; ')}.`
      : 'This step has no prerequisites.',
    ''
  ]
    .filter(Boolean)
    .join('\n')
}

export function workflowStepSummary(step: WorkflowStep): string {
  return `${step.title}${step.subagent ? ` (${step.subagent})` : ''}`
}
