import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  computeNextRun,
  normalizeSchedule,
  validateAutomationInput,
  type AutomationRecord,
  type AutomationSchedule,
  type AutomationScheduleInput
} from '../shared/automationCore'
import { IPC } from '../shared/ipc'
import { parseModelSpec } from '../shared/modelSpec'
import type { ChatContext } from '../shared/types'
import { IdeChatAgent, type ChatSink } from './ideChat'
import { isLicenseBlocked } from './license'
import { logError, logLine } from './log'

const AUTOMATION_DIRECTIVE = `Mode for this scheduled automation: run unattended in the background.
- Work only inside the open project folder; you may read, search and run read-only inspection.
- Do not ask questions: nobody is watching. Approvals are denied automatically, so prefer read-only tools; if a command or MCP call is denied, continue with what you can inspect.
- Finish with a concise, self-contained report of findings, risks and recommended next actions (plain text or short markdown).`

export interface AutomationInput {
  id?: unknown
  name?: unknown
  prompt?: unknown
  root?: unknown
  schedule?: AutomationScheduleInput
  enabled?: unknown
  subagent?: unknown
  model?: unknown
}

const MAX_HISTORY_OUTPUT = 8000
const TICK_MS = 20_000

export class AutomationManager {
  private readonly records = new Map<string, AutomationRecord>()
  private readonly running = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(private readonly send: (channel: string, ...args: unknown[]) => void) {
    this.load()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.timer = null
    this.saveTimer = null
  }

  private storePath(): string {
    return join(app.getPath('userData'), 'automations.json')
  }

  private load(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.storePath(), 'utf8')) as unknown
      if (!Array.isArray(parsed)) return
      const now = Date.now()
      for (const item of parsed) {
        const raw = item as Partial<AutomationRecord>
        if (!raw || typeof raw.id !== 'string' || typeof raw.name !== 'string') continue
        try {
          const schedule = normalizeSchedule(raw.schedule as AutomationScheduleInput)
          const record: AutomationRecord = {
            id: raw.id,
            name: raw.name.slice(0, 80),
            prompt: String(raw.prompt ?? '').slice(0, 20_000),
            root: String(raw.root ?? ''),
            schedule,
            enabled: raw.enabled !== false,
            subagent: typeof raw.subagent === 'string' && raw.subagent ? raw.subagent : null,
            model: typeof raw.model === 'string' && raw.model ? raw.model : null,
            createdAt: Number(raw.createdAt) || now,
            updatedAt: Number(raw.updatedAt) || now,
            lastRunAt: typeof raw.lastRunAt === 'number' ? raw.lastRunAt : null,
            nextRunAt: null,
            lastStatus: raw.lastStatus === 'running' ? 'idle' : raw.lastStatus ?? 'idle',
            lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
            lastResult: typeof raw.lastResult === 'string' ? raw.lastResult : null,
            runCount: Number(raw.runCount) || 0
          }
          if (record.prompt.length < 8 || !record.root) continue
          record.nextRunAt = record.enabled
            ? computeNextRun(schedule, now, record.lastRunAt)
            : null
          this.records.set(record.id, record)
        } catch {
          /* skip broken record */
        }
      }
      logLine('automations', `loaded ${this.records.size} automation(s)`)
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
        writeFileSync(
          file,
          JSON.stringify(
            [...this.records.values()].map((record) => ({ ...record, nextRunAt: null })),
            null,
            2
          ),
          'utf8'
        )
      } catch (error) {
        logError('automations', error)
      }
    }, 200)
    this.saveTimer.unref?.()
  }

  private snapshot(record: AutomationRecord): AutomationRecord {
    return { ...record, schedule: { ...record.schedule } }
  }

  private broadcast(): void {
    if (this.disposed) return
    const list = [...this.records.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((record) => this.snapshot(record))
    this.send(IPC.automationsEvent, list)
  }

  list(): AutomationRecord[] {
    return [...this.records.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((record) => this.snapshot(record))
  }

  save(input: AutomationInput): AutomationRecord[] {
    const valid = validateAutomationInput(input)
    const requestedId = typeof input?.id === 'string' ? input.id.trim() : ''
    const existing = requestedId ? this.records.get(requestedId) : undefined
    const now = Date.now()
    if (existing) {
      if (this.running.has(existing.id)) throw new Error('Wait for the current run to finish before changing this automation.')
      Object.assign(existing, valid, { updatedAt: now })
      existing.nextRunAt = existing.enabled
        ? computeNextRun(existing.schedule, now, existing.lastRunAt)
        : null
    } else {
      const id = `a${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
      const record: AutomationRecord = {
        id,
        ...valid,
        createdAt: now,
        updatedAt: now,
        lastRunAt: null,
        nextRunAt: valid.enabled ? computeNextRun(valid.schedule, now, null) : null,
        lastStatus: 'idle',
        lastError: null,
        lastResult: null,
        runCount: 0
      }
      this.records.set(id, record)
    }
    logLine('automations', `saved ${existing ? existing.id : 'new'} name="${valid.name}" kind=${valid.schedule.kind}`)
    this.persist()
    this.broadcast()
    return this.list()
  }

  remove(id: unknown): AutomationRecord[] {
    const clean = String(id ?? '').trim()
    if (this.running.has(clean)) throw new Error('Stop the running automation before removing it.')
    this.records.delete(clean)
    this.persist()
    this.broadcast()
    return this.list()
  }

  setEnabled(id: unknown, enabled: unknown): AutomationRecord[] {
    const record = this.records.get(String(id ?? '').trim())
    if (!record) throw new Error('Automation not found.')
    record.enabled = enabled !== false
    record.updatedAt = Date.now()
    record.nextRunAt = record.enabled
      ? computeNextRun(record.schedule, Date.now(), record.lastRunAt)
      : null
    this.persist()
    this.broadcast()
    return this.list()
  }

  runNow(id: unknown): AutomationRecord[] {
    const record = this.records.get(String(id ?? '').trim())
    if (!record) throw new Error('Automation not found.')
    if (this.running.has(record.id)) throw new Error('This automation is already running.')
    void this.execute(record, false)
    return this.list()
  }

  private async tick(): Promise<void> {
    if (this.disposed) return
    const now = Date.now()
    for (const record of this.records.values()) {
      if (!record.enabled || this.running.has(record.id)) continue
      if (record.nextRunAt === null) {
        record.nextRunAt = computeNextRun(record.schedule, now, record.lastRunAt)
        continue
      }
      if (record.nextRunAt > now) continue
      await this.execute(record, true)
    }
  }

  private async execute(record: AutomationRecord, scheduled: boolean): Promise<void> {
    if (this.running.has(record.id)) return
    const startedAt = Date.now()
    if (isLicenseBlocked()) {
      record.lastStatus = 'skipped'
      record.lastError = 'The SmartIDE trial has ended. Enter a licence key to run automations.'
      record.nextRunAt = scheduled
        ? computeNextRun(record.schedule, startedAt, startedAt)
        : record.nextRunAt
      if (record.schedule.kind === 'once' && scheduled) {
        record.enabled = false
        record.nextRunAt = null
      }
      this.persist()
      this.broadcast()
      return
    }
    const folder = record.root
    const folderOk = (() => {
      try {
        return existsSync(folder) && statSync(folder).isDirectory()
      } catch {
        return false
      }
    })()
    if (!folderOk) {
      record.lastStatus = 'skipped'
      record.lastError = `Project folder is not available: ${folder}`
      record.nextRunAt = scheduled ? computeNextRun(record.schedule, startedAt, startedAt) : record.nextRunAt
      if (record.schedule.kind === 'once' && scheduled) {
        record.enabled = false
        record.nextRunAt = null
      }
      this.persist()
      this.broadcast()
      return
    }
    this.running.add(record.id)
    record.lastStatus = 'running'
    record.lastError = null
    record.nextRunAt = scheduled
      ? record.schedule.kind === 'once'
        ? null
        : computeNextRun(record.schedule, startedAt, startedAt)
      : record.nextRunAt
    if (scheduled && record.schedule.kind === 'once') {
      record.enabled = false
      record.nextRunAt = null
    }
    this.broadcast()
    logLine('automations', `run ${record.id} name="${record.name}" scheduled=${scheduled}`)

    let output = ''
    let agent: IdeChatAgent | null = null
    const sink: ChatSink = (channel, ...args) => {
      if (channel === IPC.chatDelta) {
        output = (output + String(args[0] ?? '')).slice(-40_000)
        return
      }
      if (channel === IPC.chatApproval) {
        const request = args[0] as { id?: string } | undefined
        if (request?.id && agent) agent.approve(request.id, false)
        output = `${output}\n[blocked: approval required for ${String(request?.id ?? 'tool')} — denied in background]`.trim()
        return
      }
      if (channel === IPC.chatError) {
        output = `${output}\n${String(args[0] ?? 'Chat error')}`.trim()
      }
    }
    let failure: string | null = null
    try {
      agent = new IdeChatAgent(() => undefined)
      const context: ChatContext = {
        roots: [folder],
        activePath: null,
        activeName: null,
        dirty: false,
        snapshot: null,
        directive: AUTOMATION_DIRECTIVE
      }
      const spec = parseModelSpec(record.model)
      await agent.sendMessage(record.prompt, context, sink, {
        allowPlan: false,
        autoApprove: false,
        maxIterations: 6,
        provider: spec.provider,
        model: spec.model,
        subagent: record.subagent
      })
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    } finally {
      this.running.delete(record.id)
    }
    if (this.disposed) return
    record.lastRunAt = Date.now()
    record.runCount += 1
    record.updatedAt = record.lastRunAt
    record.lastResult = output.trim().slice(-MAX_HISTORY_OUTPUT) || null
    record.lastStatus = failure ? 'error' : 'ok'
    record.lastError = failure
    if (!scheduled && record.enabled) {
      record.nextRunAt = computeNextRun(record.schedule, Date.now(), record.lastRunAt)
    }
    logLine('automations', `done ${record.id} status=${record.lastStatus} chars=${record.lastResult?.length ?? 0}`)
    this.persist()
    this.broadcast()
  }
}
