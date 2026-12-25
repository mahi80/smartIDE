import { randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { app } from 'electron'
import { IPC } from '../shared/ipc'
import { isOverrideProvider } from '../shared/modelSpec'
import type {
  ChatApprovalRequest,
  ChatContext,
  ChatToolEvent,
  RunCreateRequest,
  RunDiff,
  RunEvent,
  RunInfo,
  RunStatus,
  VerifyReport
} from '../shared/types'
import {
  gitAddWorktree,
  gitCommitWorktree,
  gitCurrentBranch,
  gitDeleteBranch,
  gitHasCommits,
  gitHasTrackedChanges,
  gitIsRepo,
  gitMergeBranchIntoHead,
  gitMergeInto,
  gitRemoveWorktree,
  gitResolveRef,
  gitWorktreeChanges
} from './git'
import { IdeChatAgent, type ChatSink } from './ideChat'
import {
  buildLeadReviewTask,
  LEAD_REVIEW_DIRECTIVE,
  leadRunTitle,
  shouldAutoLeadReview
} from './leadCore'
import { logError, logLine } from './log'
import { runBranchName, runTitle, truncateText } from './runCore'
import {
  errorVerifyReport,
  formatVerifyFeedback,
  runningVerifyReport,
  skippedVerifyReport,
  VERIFY_REPAIR_LIMIT
} from './verifyCore'

const MAX_CONCURRENT = 10
const MAX_OUTPUT = 200_000
const DIFF_CAP = 200_000

export const RUN_DIRECTIVE = `Mode for this request: autonomous coding run inside an isolated Git worktree.
- Work only inside this worktree. Inspect the code before editing. After editing, run the relevant lint, tests, build or typecheck with run_command and fix failures until they pass.
- Keep dependency and cache folders out of Git: make sure .gitignore excludes .venv, venv, node_modules, __pycache__, test/lint caches and build outputs before installing dependencies; never commit virtualenvs, dependency folders or secrets such as .env.
- Keep commands single and focused. When auto-approve is on, scaffold and dependency commands (npm/pnpm/yarn install, ci or add, pip install, python -m pip install, python -m venv, uv/poetry/pipenv/pdm installs), mkdir, touch, chmod, read-only git commands, tests, lint, typecheck, format/build tools (pytest, ruff, pylint, mypy, flake8, black, eslint, prettier, tsc, vitest, jest, also through python -m, uv/poetry/pipenv/pdm run or npx), npm/pnpm/yarn test/lint/build/typecheck/format scripts (including test:* and lint:* variants), safe cd ... && ... chains, output pipes and docker build run without asking: run those directly and do not pause for approval. Any other command still needs my approval; keep it focused and say briefly what it verifies.
- Do not ask questions or wait for clarification. Make reasonable assumptions and state them at the end.
Review tail (applies to every run): before finishing, inspect your final diff and confirm every hunk is directly required by the task. Keep the change minimal and relevant: no speculative abstractions, no unrequested comments, docs or scaffolding, no verbose or dead code, and no scratch files. Cut anything bloated or unrelated, then rerun the relevant check.
- Finish with a short summary: files changed, commands or tests run and their results, and anything still open.`

export type RunSend = (channel: string, ...args: unknown[]) => void

export interface RunVerifier {
  verify(job: {
    id: string
    root: string
    dir: string
    signal?: AbortSignal
  }): Promise<VerifyReport | null>
  imageDataUrl(id: string, name: string): Promise<string | null>
}

interface RunRecord {
  guided?: 'worker' | 'review'
  info: RunInfo
  agent: IdeChatAgent | null
  finished: boolean
  output: string
  directive: string | null
  autoApprove: boolean
  maxIterations: number | null
  provider: RunCreateRequest['provider'] | null
  model: string | null
  subagent: string | null
  verify: boolean
  verifying: boolean
  verifyAbort: AbortController | null
}

function assertOwnWorktree(dir: string): void {
  const base = resolve(app.getPath('userData'), 'runs')
  const target = resolve(dir)
  if (target !== base && !target.startsWith(`${base}${sep}`)) {
    throw new Error('Only SmartIDE run worktrees can be resumed.')
  }
}

export class RunManager {
  private readonly records = new Map<string, RunRecord>()
  private readonly listeners = new Set<(run: RunInfo) => void>()
  private queue: string[] = []
  private creation: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly send: RunSend,
    private readonly verifier?: RunVerifier,
    private readonly leadEnabled?: () => boolean
  ) {}

  subscribe(listener: (run: RunInfo) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  info(id: string): RunInfo | null {
    const record = this.records.get(id)
    return record ? this.snapshot(record) : null
  }

  list(): RunInfo[] {
    return [...this.records.values()]
      .map((record) => this.snapshot(record))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async create(request: RunCreateRequest): Promise<RunInfo> {
    const task = String(request?.task ?? '').replace(/\r\n/g, '\n').trim()
    const root = String(request?.root ?? '').trim()
    if (task.length < 4) throw new Error('Describe the task first.')
    if (task.length > 20_000) throw new Error('Keep the task under 20,000 characters.')
    if (!root) throw new Error('Choose a project folder.')
    if (!(await gitIsRepo(root))) {
      throw new Error('Runs need a Git repository so each one gets an isolated worktree.')
    }
    if (!(await gitHasCommits(root))) {
      throw new Error('Make an initial commit first; runs branch from HEAD.')
    }

    const id = `r${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
    const reviveDir = typeof request?.worktree === 'string' ? request.worktree.trim() : ''
    let worktree: string
    let branch: string | null
    let baseSha: string | null = null
    if (reviveDir) {
      assertOwnWorktree(reviveDir)
      if (!existsSync(reviveDir) || !statSync(reviveDir).isDirectory()) {
        throw new Error('The checkpointed worktree is missing on disk.')
      }
      worktree = reviveDir
      branch = String(request?.branch ?? '').trim() || null
      baseSha =
        String(request?.baseSha ?? '').trim() || (await gitResolveRef(worktree, 'HEAD').catch(() => null))
    } else {
      branch = runBranchName(id)
      worktree = join(app.getPath('userData'), 'runs', id, basename(root) || 'repo')
      await mkdir(join(app.getPath('userData'), 'runs', id), { recursive: true })
      const base = String(request?.base ?? '').trim() || 'HEAD'
      const extra = Array.isArray(request?.merge)
        ? request.merge
            .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
            .map((item) => item.trim())
            .slice(0, 10)
        : []
      await this.serialize(async () => {
        await gitAddWorktree(root, worktree, branch as string, base)
        for (const target of extra) await gitMergeInto(worktree, target)
      }).catch((error) => {
        throw new Error(`Could not create the isolated worktree: ${messageOf(error)}`)
      })
      baseSha = await gitResolveRef(worktree, 'HEAD').catch(() => null)
    }

    const requestedTitle = String(request?.title ?? '').trim()
    const info: RunInfo = {
      id,
      title: requestedTitle ? runTitle(requestedTitle) : runTitle(task),
      task,
      root,
      worktree,
      branch,
      status: 'queued',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      error: null,
      changedFiles: [],
      summary: null,
      baseSha,
      planId: String(request?.planId ?? '').trim() || null,
      stepId: String(request?.stepId ?? '').trim() || null,
      label: String(request?.label ?? '').trim().slice(0, 16) || null,
      lastSteer: null,
      pendingApproval: null,
      merged: false,
      leadReview: request?.leadReview === true,
      reviewOf: String(request?.reviewOf ?? '').trim() || null,
      verify: request?.verify === true,
      verification: null,
      repairAttempts: 0
    }
    const record: RunRecord = {
      info,
      agent: null,
      finished: false,
      output: '',
      guided: request?.guided ? (request.stepId === 'qa' || request.leadReview ? 'review' : 'worker') : undefined,
      directive: typeof request?.directive === 'string' ? request.directive.slice(0, 20_000) : null,
      autoApprove: request?.autoApprove === true,
      maxIterations:
        typeof request?.maxIterations === 'number' && Number.isFinite(request.maxIterations)
          ? Math.floor(request.maxIterations)
          : null,
      provider: isOverrideProvider(request?.provider) ? request.provider : null,
      model: typeof request?.model === 'string' && request.model.trim() ? request.model.trim().slice(0, 120) : null,
      subagent:
        typeof request?.subagent === 'string' && request.subagent.trim() ? request.subagent.trim().slice(0, 60) : null,
      verify: request?.verify === true,
      verifying: false,
      verifyAbort: null
    }
    this.records.set(id, record)
    this.queue.push(id)
    logLine('runs', `created ${id} root=${root} branch=${branch ?? '-'} revive=${Boolean(reviveDir)}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    this.pump()
    return this.snapshot(record)
  }

  cancel(id: string): void {
    const record = this.records.get(id)
    if (!record || record.finished) return
    if (record.info.status === 'queued') {
      record.finished = true
      record.info.status = 'cancelled'
      record.info.finishedAt = Date.now()
      this.queue = this.queue.filter((queued) => queued !== id)
      this.emit({ type: 'status', run: this.snapshot(record) })
      this.emit({ type: 'done', run: this.snapshot(record) })
      this.pump()
      return
    }
    if (record.verifying) {
      record.verifyAbort?.abort()
      void this.finish(record, 'cancelled')
      return
    }
    record.agent?.cancel()
  }

  pause(id: string): void {
    const record = this.records.get(id)
    if (!record || record.finished) return
    if (record.info.status !== 'running' && record.info.status !== 'waiting') return
    if (!record.agent?.pause()) return
    record.info.status = 'paused'
    logLine('runs', `paused ${id}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    this.pump()
  }

  resume(id: string): void {
    const record = this.records.get(id)
    if (!record || record.finished) return
    if (record.info.status !== 'paused') return
    record.info.status = record.info.pendingApproval ? 'waiting' : 'running'
    record.agent?.resume()
    logLine('runs', `resumed ${id}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
  }

  steer(id: string, text: string): RunInfo {
    const record = this.records.get(id)
    if (!record) throw new Error('Run not found.')
    if (record.guided) throw new Error('Use Final plan → Change the goal with Maya to review a change to this approved assignment.')
    const note = String(text ?? '')
      .replace(/\r\n/g, '\n')
      .trim()
    if (!note) throw new Error('Describe what the agent should change.')
    if (note.length > 4_000) throw new Error('Keep the steer note under 4,000 characters.')
    const name = record.info.label ? `Agent ${record.info.label}` : 'The agent'
    if (record.finished) {
      throw new Error(`${name} has finished and cannot take new instructions.`)
    }
    if (!record.agent) {
      throw new Error(`${name} has not started yet; try again once it is running.`)
    }
    if (!record.agent.steer(note)) {
      throw new Error(`${name} is not accepting instructions right now.`)
    }
    record.info.lastSteer = note
    record.output = `${record.output}\n\n[steer] ${note}\n\n`.slice(-MAX_OUTPUT)
    logLine('runs', `steer ${id} label=${record.info.label ?? '-'} chars=${note.length}`)
    this.emit({ type: 'steer', runId: id, text: note })
    this.emit({ type: 'status', run: this.snapshot(record) })
    return this.snapshot(record)
  }

  approve(id: string, approvalId: string, allow: boolean): void {
    const record = this.records.get(id)
    if (!record || record.finished) return
    if (record.info.pendingApproval?.id === approvalId) record.info.pendingApproval = null
    if (record.info.status !== 'paused') record.info.status = 'running'
    this.emit({ type: 'status', run: this.snapshot(record) })
    record.agent?.approve(approvalId, allow)
  }

  async diff(id: string): Promise<RunDiff> {
    const record = this.records.get(id)
    const worktree = record?.info.worktree
    if (!worktree) {
      return { files: [], diff: '', truncated: false, error: 'This run has no worktree.' }
    }
    try {
      const changes = await gitWorktreeChanges(worktree, record.info.baseSha)
      const cut = truncateText(changes.diff, DIFF_CAP)
      return { files: changes.files, diff: cut.text, truncated: cut.truncated }
    } catch (error) {
      return { files: [], diff: '', truncated: false, error: messageOf(error) }
    }
  }

  async merge(id: string): Promise<RunInfo> {
    const record = this.records.get(id)
    if (!record) throw new Error('Run not found.')
    if (record.info.leadReview && record.info.reviewOf) {
      throw new Error(
        'This is the team lead review. Merge the reviewed run — the lead fixes are part of it.'
      )
    }
    const lead = this.leadFor(id)
    if (lead && !lead.finished) {
      throw new Error('The team lead review is still running. Wait for it to finish, then merge.')
    }
    if (!record.finished || record.info.status !== 'done') {
      throw new Error('Only finished runs can be merged.')
    }
    if (record.info.merged) throw new Error('This run is already merged.')
    if (record.info.planId) {
      throw new Error('This run belongs to a plan. Merge the plan instead.')
    }
    const { root, branch, worktree } = record.info
    if (!branch || !worktree) throw new Error('This run has no worktree to merge.')
    if (!existsSync(worktree)) throw new Error('The run worktree is missing on disk.')
    if (await gitHasTrackedChanges(root)) {
      throw new Error('Commit or stash changes in the project first — merging needs a clean working tree.')
    }
    const target = await gitCurrentBranch(root)
    // Standalone runs leave their edits uncommitted in the worktree; checkpoint them first.
    await gitCommitWorktree(worktree, `smartide run ${id}: ${record.info.title}`)
    await gitMergeBranchIntoHead(root, branch, `smartide: merge run "${record.info.title}" into ${target}`)
    await gitRemoveWorktree(root, worktree).catch((error) => logError('runs', error))
    record.info.worktree = null
    await gitDeleteBranch(root, branch)
    record.info.merged = true
    for (const child of this.leadReviewsOf(id)) {
      child.info.merged = true
      child.info.worktree = null
      this.emit({ type: 'status', run: this.snapshot(child) })
    }
    logLine('runs', `merged ${id} branch=${branch} into ${target}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    return this.snapshot(record)
  }

  async verify(id: string): Promise<RunInfo> {
    const record = this.records.get(id)
    if (!record) throw new Error('Run not found.')
    if (!this.verifier) throw new Error('App verification is not available.')
    if (!record.finished) throw new Error('Stop or finish the run before verifying it.')
    if (record.info.merged || !record.info.worktree) {
      throw new Error('This run has no worktree left to verify.')
    }
    if (!existsSync(record.info.worktree)) {
      throw new Error('The run worktree is missing on disk.')
    }
    if (record.verifying) throw new Error('Verification is already running for this run.')
    record.verifying = true
    const abort = new AbortController()
    record.verifyAbort = abort
    const startedAt = Date.now()
    record.info.verification = runningVerifyReport(id, startedAt)
    logLine('runs', `verify ${id} manual`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    let report: VerifyReport | null = null
    try {
      report = await this.verifier.verify({
        id,
        root: record.info.root,
        dir: record.info.worktree,
        signal: abort.signal
      })
    } catch (error) {
      if (!abort.signal.aborted) {
        report = errorVerifyReport(id, startedAt, messageOf(error))
      }
    } finally {
      record.verifying = false
      record.verifyAbort = null
    }
    if (abort.signal.aborted) return this.snapshot(record)
    record.info.verification =
      report ?? skippedVerifyReport(id, 'No runnable app recipe was detected, so the smoke check was skipped.')
    logLine('runs', `verify ${id} manual status=${record.info.verification.status}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    return this.snapshot(record)
  }

  async verifyImage(id: string, name: string): Promise<string | null> {
    if (!this.verifier) return null
    return this.verifier.imageDataUrl(id, name)
  }

  async followUp(id: string, text: string): Promise<RunInfo> {
    const record = this.records.get(id)
    if (!record) throw new Error('Run not found.')
    if (!record.finished || record.info.status !== 'done') {
      throw new Error('Only finished runs can take a follow-up task.')
    }
    if (record.verifying) throw new Error('The run is busy being verified.')
    const worktree = record.info.worktree
    if (!worktree || !existsSync(worktree)) {
      throw new Error('The run worktree is missing on disk.')
    }
    const prompt = String(text ?? '').replace(/\r\n/g, '\n').trim()
    if (!prompt) throw new Error('Describe the follow-up work first.')
    record.finished = false
    record.info.status = 'running'
    record.info.finishedAt = null
    record.info.error = null
    record.info.summary = null
    record.info.pendingApproval = null
    record.output = `${record.output}\n\n[follow-up]\n${prompt}\n`.slice(-MAX_OUTPUT)
    logLine('runs', `followUp ${id} chars=${prompt.length}`)
    this.emit({ type: 'status', run: this.snapshot(record) })
    const agent = new IdeChatAgent(this.send)
    record.agent = agent
    const context: ChatContext = {
      roots: [worktree],
      activePath: null,
      activeName: null,
      dirty: false,
      snapshot: null,
      directive: record.directive ?? RUN_DIRECTIVE
    }
    const sink: ChatSink = (channel, ...args) => this.onAgentEvent(record, channel, args)
    void agent
      .sendMessage(prompt, context, sink, {
        allowPlan: false,
        autoApprove: record.autoApprove,
        maxIterations: Math.min(record.maxIterations ?? 20, 20),
        provider: record.provider,
        model: record.model,
        guided: record.guided,
        subagent: record.subagent
      })
      .catch((error) => {
        void this.finish(record, 'failed', messageOf(error))
      })
    return this.snapshot(record)
  }

  markMerged(id: string | null): void {
    if (!id) return
    const record = this.records.get(id)
    if (!record || record.info.merged) return
    record.info.merged = true
    record.info.worktree = null
    this.emit({ type: 'status', run: this.snapshot(record) })
  }

  async discard(id: string): Promise<void> {
    const record = this.records.get(id)
    if (!record) return
    if (record.info.leadReview && record.info.reviewOf) {
      throw new Error('This is the team lead review. Dismiss the reviewed run instead.')
    }
    const lead = this.leadFor(id)
    if (lead && !lead.finished) {
      throw new Error('The team lead review is still running. Stop or wait for it first.')
    }
    if (!record.finished) throw new Error('Stop the run before discarding it.')
    if (record.info.planId) {
      throw new Error('This run belongs to a plan. Dismiss the plan instead of its steps.')
    }
    const { root, worktree, branch } = record.info
    if (worktree) {
      await gitRemoveWorktree(root, worktree).catch((error) => {
        throw new Error(`Could not remove the worktree: ${messageOf(error)}`)
      })
    }
    if (branch) await gitDeleteBranch(root, branch)
    this.dropLeadReviews(id)
    this.records.delete(id)
    logLine('runs', `discarded ${id}`)
    this.emit({ type: 'removed', runId: id })
  }

  remove(id: string): void {
    const record = this.records.get(id)
    if (!record) return
    if (!record.finished) throw new Error('Stop the run before dismissing it.')
    this.dropLeadReviews(id)
    this.records.delete(id)
    this.emit({ type: 'removed', runId: id })
  }

  dispose(): void {
    for (const record of this.records.values()) {
      if (!record.finished) record.agent?.cancel()
    }
  }

  private start(record: RunRecord): void {
    const worktree = record.info.worktree
    if (!worktree) {
      void this.finish(record, 'failed', 'The run has no worktree.')
      return
    }
    record.info.status = 'running'
    record.info.startedAt = Date.now()
    this.emit({ type: 'status', run: this.snapshot(record) })

    const agent = new IdeChatAgent(this.send)
    record.agent = agent
    const context: ChatContext = {
      roots: [worktree],
      activePath: null,
      activeName: null,
      dirty: false,
      snapshot: null,
      directive: record.directive ?? RUN_DIRECTIVE
    }
    const sink: ChatSink = (channel, ...args) => this.onAgentEvent(record, channel, args)
    void agent
      .sendMessage(record.info.task, context, sink, {
        allowPlan: false,
        autoApprove: record.autoApprove,
        maxIterations: record.maxIterations ?? undefined,
        provider: record.provider,
        model: record.model,
        guided: record.guided,
        subagent: record.subagent
      })
      .catch((error) => {
        void this.finish(record, 'failed', messageOf(error))
      })
  }

  private onAgentEvent(record: RunRecord, channel: string, args: unknown[]): void {
    if (record.finished) return
    switch (channel) {
      case IPC.chatDelta: {
        const text = String(args[0] ?? '')
        if (!text) return
        record.output = (record.output + text).slice(-MAX_OUTPUT)
        this.markRunning(record)
        this.emit({ type: 'delta', runId: record.info.id, text })
        return
      }
      case IPC.chatTool:
        this.markRunning(record)
        this.emit({ type: 'tool', runId: record.info.id, event: args[0] as ChatToolEvent })
        return
      case IPC.chatApproval: {
        const request = args[0] as ChatApprovalRequest
        record.info.pendingApproval = request
        if (record.info.status !== 'paused') record.info.status = 'waiting'
        this.emit({ type: 'approval', runId: record.info.id, request })
        this.emit({ type: 'status', run: this.snapshot(record) })
        return
      }
      case IPC.chatDone: {
        const aborted = Boolean((args[0] as { aborted?: boolean } | undefined)?.aborted)
        if (aborted) {
          void this.finish(record, 'cancelled')
          return
        }
        void this.completeRun(record)
        return
      }
      case IPC.chatError:
        void this.finish(record, 'failed', String(args[0] ?? 'The run failed.'))
        return
      default:
        return
    }
  }

  private markRunning(record: RunRecord): void {
    if (record.info.status !== 'waiting') return
    record.info.status = 'running'
    this.emit({ type: 'status', run: this.snapshot(record) })
  }

  private async completeRun(record: RunRecord): Promise<void> {
    if (record.finished || record.verifying) return
    const worktree = record.info.worktree
    if (!record.verify || !this.verifier || !worktree) {
      await this.finish(record, 'done')
      return
    }
    const id = record.info.id
    const startedAt = Date.now()
    record.verifying = true
    const abort = new AbortController()
    record.verifyAbort = abort
    record.info.verification = runningVerifyReport(id, startedAt)
    logLine('runs', `verify ${id} start`)
    this.emit({ type: 'status', run: this.snapshot(record) })

    let report: VerifyReport | null = null
    let failure: string | null = null
    try {
      report = await this.verifier.verify({
        id,
        root: record.info.root,
        dir: worktree,
        signal: abort.signal
      })
    } catch (error) {
      if (!abort.signal.aborted) failure = messageOf(error)
    } finally {
      record.verifying = false
      record.verifyAbort = null
    }
    if (record.finished || abort.signal.aborted) return
    if (failure) report = errorVerifyReport(id, startedAt, failure)
    if (!report) {
      report = skippedVerifyReport(
        id,
        'No runnable app recipe was detected, so the smoke check was skipped.'
      )
    }
    record.info.verification = report
    logLine('runs', `verify ${id} status=${report.status}`)
    if (report.status === 'passed' || report.status === 'skipped') {
      await this.finish(record, 'done')
      return
    }
    const attempts = record.info.repairAttempts ?? 0
    if (record.agent && attempts < VERIFY_REPAIR_LIMIT) {
      record.info.repairAttempts = attempts + 1
      const context: ChatContext = {
        roots: [worktree],
        activePath: null,
        activeName: null,
        dirty: false,
        snapshot: null,
        directive: record.directive ?? RUN_DIRECTIVE
      }
      const sink: ChatSink = (channel, ...args) => this.onAgentEvent(record, channel, args)
      const prompt = formatVerifyFeedback(report, record.info.label ?? '')
      record.output = `${record.output}\n\n[verify repair]\n${prompt}\n`.slice(-MAX_OUTPUT)
      logLine('runs', `verify ${id} repair attempt=${record.info.repairAttempts}`)
      this.emit({ type: 'status', run: this.snapshot(record) })
      void record.agent
        .sendMessage(prompt, context, sink, {
          allowPlan: false,
          autoApprove: record.autoApprove,
          maxIterations: Math.max(record.maxIterations ?? 12, 12),
          provider: record.provider,
          model: record.model,
          guided: record.guided,
          subagent: record.subagent
        })
        .catch((error) => {
          void this.finish(record, 'failed', messageOf(error))
        })
      return
    }
    await this.finish(record, 'failed', `Verification ${report.status}: ${report.summary}`)
  }

  private async finish(record: RunRecord, status: RunStatus, error?: string): Promise<void> {
    if (record.finished) return
    record.finished = true
    record.verifyAbort?.abort()
    record.verifyAbort = null
    record.verifying = false
    record.agent = null
    record.info.status = status
    record.info.pendingApproval = null
    record.info.finishedAt = Date.now()
    if (error) record.info.error = error
    record.info.summary = record.output.trim().slice(-4_000) || null
    const worktree = record.info.worktree
    if (worktree) {
      try {
        const changes = await gitWorktreeChanges(worktree, record.info.baseSha)
        record.info.changedFiles = changes.files
      } catch (failure) {
        logError('runs', failure)
        if (record.guided === 'review' && status === 'done') {
          record.info.status = 'failed'
          record.info.error = 'Could not verify that the reviewer left the files unchanged.'
        }
      }
    }
    logLine(
      'runs',
      `finished ${record.info.id} status=${record.info.status} files=${record.info.changedFiles.length}`
    )
    this.emit({ type: 'status', run: this.snapshot(record) })
    this.emit({ type: 'done', run: this.snapshot(record) })
    this.queue = this.queue.filter((queued) => queued !== record.info.id)
    if (record.info.status === 'done' && this.leadEnabled?.() && shouldAutoLeadReview(record.info)) {
      void this.spawnLead(record).catch((error) => logError('runs', error))
    }
    this.pump()
  }

  private async spawnLead(parent: RunRecord): Promise<void> {
    const info = parent.info
    if (this.leadFor(info.id)) return
    const { worktree, branch } = info
    if (!worktree || !branch || !existsSync(worktree)) return
    logLine('runs', `team lead review queued for ${info.id}`)
    try {
      const lead = await this.create({
        task: buildLeadReviewTask({
          title: info.title,
          task: info.task,
          changedFiles: info.changedFiles.map((change) => change.path)
        }),
        root: info.root,
        title: leadRunTitle(info.title),
        worktree,
        branch,
        baseSha: info.baseSha ?? undefined,
        leadReview: true,
        reviewOf: info.id,
        autoApprove: parent.autoApprove,
        maxIterations: 24,
        directive: LEAD_REVIEW_DIRECTIVE,
        verify: false
      })
      if (!this.records.has(info.id)) this.cancel(lead.id)
    } catch (error) {
      logError('runs', error)
    }
  }

  private leadFor(parentId: string): RunRecord | null {
    for (const record of this.records.values()) {
      if (record.info.reviewOf === parentId) return record
    }
    return null
  }

  private leadReviewsOf(parentId: string): RunRecord[] {
    return [...this.records.values()].filter((record) => record.info.reviewOf === parentId)
  }

  private dropLeadReviews(parentId: string): void {
    for (const child of this.leadReviewsOf(parentId)) {
      this.records.delete(child.info.id)
      this.emit({ type: 'removed', runId: child.info.id })
    }
  }

  private runningCount(): number {
    let count = 0
    for (const record of this.records.values()) {
      if (record.info.status === 'running' || record.info.status === 'waiting') count += 1
    }
    return count
  }

  private pump(): void {
    while (this.runningCount() < MAX_CONCURRENT && this.queue.length) {
      const id = this.queue.shift()
      if (!id) break
      const record = this.records.get(id)
      if (!record || record.finished) continue
      this.start(record)
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.creation.then(work, work)
    this.creation = next.catch(() => undefined)
    return next
  }

  private snapshot(record: RunRecord): RunInfo {
    const verification = record.info.verification
    return {
      ...record.info,
      changedFiles: [...record.info.changedFiles],
      verification: verification
        ? {
            ...verification,
            checks: verification.checks.map((check) => ({ ...check })),
            consoleErrors: [...verification.consoleErrors],
            failedRequests: [...verification.failedRequests],
            screenshots: [...verification.screenshots]
          }
        : verification ?? null
    }
  }

  private emit(event: RunEvent): void {
    this.send(IPC.runsEvent, event)
    if (event.type !== 'status') return
    for (const listener of this.listeners) {
      try {
        listener({ ...event.run, changedFiles: [...event.run.changedFiles] })
      } catch (error) {
        logError('runs', error)
      }
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
