export type AutomationSchedule =
  | { kind: 'interval'; everyMinutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'once'; at: number }

export interface AutomationScheduleInput {
  kind?: unknown
  everyMinutes?: unknown
  time?: unknown
  at?: unknown
}

const MIN_INTERVAL = 1
const MAX_INTERVAL = 7 * 24 * 60

export function normalizeSchedule(input: AutomationScheduleInput | null | undefined): AutomationSchedule {
  if (!input || typeof input !== 'object') throw new Error('Choose a schedule.')
  if (input.kind === 'interval') {
    const everyMinutes = Math.floor(Number(input.everyMinutes))
    if (!Number.isFinite(everyMinutes) || everyMinutes < MIN_INTERVAL || everyMinutes > MAX_INTERVAL) {
      throw new Error(`Interval must be between ${MIN_INTERVAL} and ${MAX_INTERVAL} minutes.`)
    }
    return { kind: 'interval', everyMinutes }
  }
  if (input.kind === 'daily') {
    const time = String(input.time ?? '').trim()
    const match = time.match(/^(\d{1,2}):(\d{2})$/)
    if (!match) throw new Error('Daily time must use HH:MM (24-hour).')
    const hours = Number(match[1])
    const minutes = Number(match[2])
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      throw new Error('Daily time must be a valid 24-hour time.')
    }
    return { kind: 'daily', time: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}` }
  }
  if (input.kind === 'once') {
    const at = Math.floor(Number(input.at))
    if (!Number.isFinite(at) || at <= 0) throw new Error('Pick a date and time for a one-off automation.')
    return { kind: 'once', at }
  }
  throw new Error('Schedule kind must be interval, daily or once.')
}

function dailyAt(now: number, time: string, dayOffset: number): number {
  const [hours, minutes] = time.split(':').map(Number)
  const date = new Date(now)
  date.setDate(date.getDate() + dayOffset)
  date.setHours(hours, minutes, 0, 0)
  return date.getTime()
}

export function computeNextRun(
  schedule: AutomationSchedule,
  now: number,
  lastRunAt: number | null = null
): number | null {
  if (schedule.kind === 'once') {
    if (lastRunAt !== null && lastRunAt >= schedule.at) return null
    return schedule.at
  }
  if (schedule.kind === 'interval') {
    const step = schedule.everyMinutes * 60_000
    if (lastRunAt === null) return now + step
    let next = lastRunAt + step
    if (next > now) return next
    const missed = Math.ceil((now - lastRunAt) / step)
    next = lastRunAt + missed * step
    if (next <= now) next += step
    return next
  }
  let next = dailyAt(now, schedule.time, 0)
  if (next <= now) next = dailyAt(now, schedule.time, 1)
  if (lastRunAt !== null) {
    // After a run that fired in this window, schedule tomorrow.
    const today = dailyAt(lastRunAt, schedule.time, 0)
    if (Math.abs(lastRunAt - today) < 60_000 && next === today) {
      next = dailyAt(now, schedule.time, 1)
    }
  }
  return next
}

export function describeSchedule(schedule: AutomationSchedule): string {
  if (schedule.kind === 'once') {
    return `Once at ${new Date(schedule.at).toLocaleString()}`
  }
  if (schedule.kind === 'daily') return `Daily at ${schedule.time}`
  const every = schedule.everyMinutes
  if (every % 1440 === 0) return `Every ${every / 1440} day${every === 1440 ? '' : 's'}`
  if (every % 60 === 0) return `Every ${every / 60} hour${every === 60 ? '' : 's'}`
  return `Every ${every} min`
}

export interface AutomationInput {
  name?: unknown
  prompt?: unknown
  root?: unknown
  schedule?: AutomationScheduleInput
  enabled?: unknown
  subagent?: unknown
  model?: unknown
}

export interface ValidAutomationInput {
  name: string
  prompt: string
  root: string
  schedule: AutomationSchedule
  enabled: boolean
  subagent: string | null
  model: string | null
}

export function validateAutomationInput(input: AutomationInput | null | undefined): ValidAutomationInput {
  if (!input || typeof input !== 'object') throw new Error('Describe the automation.')
  const name = String(input.name ?? '').trim().slice(0, 80)
  const prompt = String(input.prompt ?? '').replace(/\r\n/g, '\n').trim()
  const root = String(input.root ?? '').trim()
  if (name.length < 2) throw new Error('Name the automation (2-80 characters).')
  if (prompt.length < 8) throw new Error('Describe what the automation should do in at least 8 characters.')
  if (prompt.length > 20_000) throw new Error('Keep the prompt under 20,000 characters.')
  if (!root) throw new Error('Choose a project folder for the automation.')
  const subagent = typeof input.subagent === 'string' && input.subagent.trim() ? input.subagent.trim().slice(0, 60) : null
  const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim().slice(0, 120) : null
  return {
    name,
    prompt,
    root,
    schedule: normalizeSchedule(input.schedule),
    enabled: input.enabled !== false,
    subagent,
    model
  }
}

export interface AutomationRecord {
  id: string
  name: string
  prompt: string
  root: string
  schedule: AutomationSchedule
  enabled: boolean
  subagent: string | null
  model: string | null
  createdAt: number
  updatedAt: number
  lastRunAt: number | null
  nextRunAt: number | null
  lastStatus: 'idle' | 'running' | 'ok' | 'error' | 'skipped'
  lastError: string | null
  lastResult: string | null
  runCount: number
}
