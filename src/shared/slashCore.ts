import type { AutomationScheduleInput } from './automationCore.ts'

export type SlashCommandName = 'goal' | 'grill-me' | 'schedule' | 'browser' | 'btw'

export interface SlashCommandInfo {
  name: SlashCommandName
  usage: string
  summary: string
}

export const SLASH_COMMANDS: SlashCommandInfo[] = [
  {
    name: 'goal',
    usage: '/goal <objective>',
    summary: 'Work autonomously until the objective is done and verified.'
  },
  {
    name: 'grill-me',
    usage: '/grill-me <task>',
    summary: 'Ask clarifying questions before implementing anything.'
  },
  {
    name: 'schedule',
    usage: '/schedule every 30m | daily 09:00 | in 2h <task>',
    summary: 'Create a background automation for the open project.'
  },
  {
    name: 'browser',
    usage: '/browser <task>',
    summary: 'Use the browser panel to open a page and inspect it while working.'
  },
  {
    name: 'btw',
    usage: '/btw <question>',
    summary: 'Ask a quick side question without changing the main chat.'
  }
]

export interface ParsedSlashCommand {
  name: SlashCommandName
  args: string
  raw: string
}

const SLASH_NAMES = new Set<string>(SLASH_COMMANDS.map((command) => command.name))

export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = String(text ?? '').trim()
  const match = trimmed.match(/^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/i)
  if (!match) return null
  const name = match[1].toLowerCase()
  if (!SLASH_NAMES.has(name)) return null
  return { name: name as SlashCommandName, args: (match[2] ?? '').trim(), raw: trimmed }
}

export function parseRollbackRequest(text: string): boolean {
  const trimmed = String(text ?? '').trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ')
  if (!trimmed) return false
  let body = trimmed
  if (trimmed.startsWith('/')) {
    if (/^\/rollback(?:-one|-last)?$/.test(trimmed)) return true
    if (!trimmed.startsWith('/rollback ')) return false
    body = `rollback ${trimmed.slice('/rollback '.length)}`
  } else {
    body = body
      .replace(/^(?:please\s+|(?:can|could|would)\s+you\s+(?:please\s+)?)/, '')
      .replace(/\s+please$/, '')
  }
  const noun = '(?:assistant )?(?:change|edit|turn|step|checkpoint)'
  const target = `(?:(?:one|1)(?: ${noun})?|(?:last|latest|recent|current)(?: one| ${noun})?|${noun})`
  return new RegExp(`^(?:roll ?back|revert|undo) (?:the )?${target}(?: one)?$`).test(body)
}

export interface ParsedScheduleCommand {
  ok: boolean
  error?: string
  schedule?: AutomationScheduleInput
  prompt?: string
  title?: string
}

const MAX_INTERVAL_MINUTES = 7 * 24 * 60

function parseDurationMinutes(token: string): number | null {
  const match = token.trim().match(/^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days?)$/i)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = match[2].toLowerCase()
  const factor = unit.startsWith('d') ? 1440 : unit.startsWith('h') ? 60 : 1
  const minutes = amount * factor
  return minutes > 0 && minutes <= MAX_INTERVAL_MINUTES ? minutes : null
}

function titleFromPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim()
  return clean.length > 52 ? `${clean.slice(0, 49)}...` : clean || 'Scheduled task'
}

const SCHEDULE_USAGE =
  'Use /schedule every <30m|2h|1d> <task>, /schedule daily <HH:MM> <task>, or /schedule in <30m|2h> <task>.'

export function parseScheduleArgs(args: string, now: number = Date.now()): ParsedScheduleCommand {
  const text = String(args ?? '').trim()
  if (!text) return { ok: false, error: SCHEDULE_USAGE }

  const every = text.match(/^every\s+daily\s+(\d{1,2}:\d{2})\s+([\s\S]+)$/i)
  if (every) return finish({ kind: 'daily', time: every[1] }, every[2])

  const daily = text.match(/^daily\s+(\d{1,2}:\d{2})\s+([\s\S]+)$/i)
  if (daily) return finish({ kind: 'daily', time: daily[1] }, daily[2])

  const interval = text.match(/^every\s+(\S+)\s+([\s\S]+)$/i)
  if (interval) {
    const minutes = parseDurationMinutes(interval[1])
    if (minutes === null) {
      return { ok: false, error: `"${interval[1]}" is not a duration between 1 minute and 7 days. ${SCHEDULE_USAGE}` }
    }
    return finish({ kind: 'interval', everyMinutes: minutes }, interval[2])
  }

  const once = text.match(/^(?:in|after)\s+(\S+)\s+([\s\S]+)$/i)
  if (once) {
    const minutes = parseDurationMinutes(once[1])
    if (minutes === null) {
      return { ok: false, error: `"${once[1]}" is not a duration between 1 minute and 7 days. ${SCHEDULE_USAGE}` }
    }
    return finish({ kind: 'once', at: now + minutes * 60_000 }, once[2])
  }

  const at = text.match(/^at\s+(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)\s+([\s\S]+)$/i)
  if (at) {
    const parsed = Date.parse(at[1].includes(' ') && !at[1].includes('T') ? at[1].replace(' ', 'T') : at[1])
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: 'That date could not be read. Use ISO time such as 2026-12-20T09:00.' }
    }
    return finish({ kind: 'once', at: parsed }, at[2])
  }

  return { ok: false, error: SCHEDULE_USAGE }
}

function finish(schedule: AutomationScheduleInput, rawPrompt: string): ParsedScheduleCommand {
  if (schedule.kind === 'daily') {
    const match = String(schedule.time ?? '').match(/^(\d{1,2}):(\d{2})$/)
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) {
      return { ok: false, error: 'Daily time must be HH:MM in 24-hour time.' }
    }
    schedule = { kind: 'daily', time: `${String(Number(match[1])).padStart(2, '0')}:${match[2]}` }
  }
  const prompt = rawPrompt.replace(/\s+/g, ' ').trim()
  if (prompt.length < 8) {
    return { ok: false, error: 'Describe the scheduled task in at least 8 characters.' }
  }
  return { ok: true, schedule, prompt, title: titleFromPrompt(prompt) }
}
