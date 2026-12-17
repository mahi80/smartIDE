import type { HookDef, HookEvent } from './types.ts'

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000
export const MIN_HOOK_TIMEOUT_MS = 500
export const MAX_HOOK_TIMEOUT_MS = 60_000
const VALID_EVENTS: HookEvent[] = ['preToolUse', 'postToolUse']

export interface ParsedHooks {
  ok: boolean
  hooks: HookDef[]
  error?: string
}

function normalizeHook(raw: unknown, index: number): { hook?: HookDef; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: `Hook ${index + 1} must be an object.` }
  }
  const record = raw as Record<string, unknown>
  const event = typeof record.event === 'string' ? record.event.trim() : ''
  if (!VALID_EVENTS.includes(event as HookEvent)) {
    return { error: `Hook ${index + 1} needs event "preToolUse" or "postToolUse".` }
  }
  const command = typeof record.command === 'string' ? record.command.trim() : ''
  if (!command) return { error: `Hook ${index + 1} needs a command.` }
  if (command.length > 4_000) return { error: `Hook ${index + 1} command is too long.` }
  const matcher =
    typeof record.matcher === 'string' && record.matcher.trim() ? record.matcher.trim().slice(0, 200) : '*'
  const requestedTimeout = Number(record.timeoutMs)
  const timeoutMs = Number.isFinite(requestedTimeout)
    ? Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.floor(requestedTimeout)))
    : DEFAULT_HOOK_TIMEOUT_MS
  const id =
    typeof record.id === 'string' && record.id.trim()
      ? record.id.trim().slice(0, 60)
      : `hook-${index + 1}`
  return {
    hook: {
      id,
      event: event as HookEvent,
      matcher,
      command,
      timeoutMs,
      enabled: record.enabled !== false
    }
  }
}

export function parseHooksValue(value: unknown): ParsedHooks {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { hooks?: unknown }).hooks)
      ? ((value as { hooks: unknown[] }).hooks)
      : null
  if (!list) return { ok: false, hooks: [], error: 'Hooks must be a JSON array or an object with a "hooks" array.' }
  if (list.length > 100) return { ok: false, hooks: [], error: 'Keep hooks to 100 entries or fewer.' }
  const hooks: HookDef[] = []
  for (let index = 0; index < list.length; index += 1) {
    const parsed = normalizeHook(list[index], index)
    if (parsed.error || !parsed.hook) return { ok: false, hooks: [], error: parsed.error }
    hooks.push(parsed.hook)
  }
  return { ok: true, hooks }
}

export function parseHooksJson(raw: string): ParsedHooks {
  const text = String(raw ?? '').trim()
  if (!text) return { ok: true, hooks: [] }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return { ok: false, hooks: [], error: `Hooks JSON is invalid: ${error instanceof Error ? error.message : String(error)}` }
  }
  return parseHooksValue(value)
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`)
}

export function matchHookTool(matcher: string, toolName: string): boolean {
  const patterns = String(matcher ?? '*')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (!patterns.length || patterns.includes('*')) return true
  return patterns.some((pattern) => wildcardToRegex(pattern).test(toolName))
}

export function hooksForEvent(
  hooks: ReadonlyArray<HookDef>,
  event: HookEvent,
  toolName: string
): HookDef[] {
  return hooks.filter(
    (hook) => hook.enabled && hook.event === event && matchHookTool(hook.matcher, toolName)
  )
}

export interface HookExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function nestedRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export interface PreHookOutcome {
  blocked: boolean
  reason: string
  notes: string[]
}

export function decidePreHook(results: ReadonlyArray<HookExecResult>): PreHookOutcome {
  const notes: string[] = []
  for (const result of results) {
    if (result.timedOut) {
      notes.push('A pre-tool hook timed out.')
      continue
    }
    const json = parseJsonObject(result.stdout)
    const specific = nestedRecord(json?.hookSpecificOutput)
    const decision = typeof json?.decision === 'string' ? json.decision.toLowerCase() : ''
    const permission =
      typeof specific.permissionDecision === 'string'
        ? specific.permissionDecision.toLowerCase()
        : typeof json?.permissionDecision === 'string'
          ? json.permissionDecision.toLowerCase()
          : ''
    const reason =
      (typeof json?.reason === 'string' && json.reason.trim()) ||
      result.stderr.trim() ||
      result.stdout.trim() ||
      'Blocked by a pre-tool hook.'
    if (decision === 'block' || decision === 'deny' || permission === 'deny') {
      return { blocked: true, reason: reason.slice(0, 1_000), notes }
    }
    if (result.exitCode === 2) {
      return { blocked: true, reason: reason.slice(0, 1_000), notes }
    }
    const context =
      (typeof specific.additionalContext === 'string' && specific.additionalContext.trim()) ||
      (typeof json?.systemMessage === 'string' && json.systemMessage.trim()) ||
      ''
    if (context) notes.push(context.slice(0, 1_000))
  }
  return { blocked: false, reason: '', notes }
}

export interface PostHookOutcome {
  notes: string[]
  feedback: string | null
}

export function decidePostHook(results: ReadonlyArray<HookExecResult>): PostHookOutcome {
  const notes: string[] = []
  let feedback: string | null = null
  for (const result of results) {
    if (result.timedOut) continue
    const json = parseJsonObject(result.stdout)
    const specific = nestedRecord(json?.hookSpecificOutput)
    const context =
      (typeof specific.additionalContext === 'string' && specific.additionalContext.trim()) ||
      (typeof json?.systemMessage === 'string' && json.systemMessage.trim()) ||
      ''
    if (context) notes.push(context.slice(0, 1_000))
    if (result.exitCode === 2) {
      const message = result.stderr.trim() || result.stdout.trim()
      if (message) feedback = message.slice(0, 1_000)
    }
  }
  return { notes, feedback }
}

export function serializeHooks(hooks: ReadonlyArray<HookDef>): string {
  return `${JSON.stringify({ hooks }, null, 2)}\n`
}
