import { app } from 'electron'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { HookDef, HooksSaveResult } from '../shared/types'
import { cleanChildEnv } from './childEnv'
import { killProcessTree } from './processTree'
import {
  decidePostHook,
  decidePreHook,
  hooksForEvent,
  parseHooksJson,
  parseHooksValue,
  serializeHooks,
  type HookExecResult,
  type PostHookOutcome,
  type PreHookOutcome
} from '../shared/hooksCore'

const MAX_HOOK_OUTPUT = 8_000

function hooksPath(): string {
  const override = process.env.SMARTIDE_HOOKS_FILE?.trim()
  if (override) return override
  return join(app.getPath('userData'), 'hooks.json')
}

export function loadHooks(): HookDef[] {
  try {
    const raw = readFileSync(hooksPath(), 'utf8')
    const parsed = parseHooksJson(raw)
    return parsed.ok ? parsed.hooks : []
  } catch {
    return []
  }
}

export function saveHooksJson(raw: string): HooksSaveResult {
  const parsed = parseHooksJson(raw)
  if (!parsed.ok) return { ok: false, hooks: loadHooks(), error: parsed.error }
  try {
    const file = hooksPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, serializeHooks(parsed.hooks), { encoding: 'utf8', mode: 0o600 })
    return { ok: true, hooks: parsed.hooks }
  } catch (error) {
    return {
      ok: false,
      hooks: loadHooks(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function runHookCommand(hook: HookDef, payload: unknown, cwd: string): Promise<HookExecResult> {
  return new Promise((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let child: ReturnType<typeof spawn>
    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({
        exitCode,
        stdout: stdout.slice(0, MAX_HOOK_OUTPUT),
        stderr: stderr.slice(0, MAX_HOOK_OUTPUT),
        timedOut
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      if (child) killProcessTree(child)
      finish(null)
    }, hook.timeoutMs)
    timer.unref?.()
    try {
      child = spawn(hook.command, {
        cwd,
        shell: true,
        windowsHide: true,
        env: cleanChildEnv(process.env, {
          SMARTIDE_HOOK_EVENT: hook.event,
          SMARTIDE_HOOK_ID: hook.id,
          SMARTIDE_HOOK_TOOL: typeof (payload as { tool_name?: unknown })?.tool_name === 'string'
            ? String((payload as { tool_name?: string }).tool_name)
            : ''
        })
      })
    } catch (error) {
      stderr = error instanceof Error ? error.message : String(error)
      finish(null)
      return
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_HOOK_OUTPUT) stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_HOOK_OUTPUT) stderr += chunk.toString()
    })
    child.on('error', (error) => {
      stderr = error.message
      finish(null)
    })
    child.on('close', (code) => finish(typeof code === 'number' ? code : null))
    child.stdin?.on('error', () => undefined)
    try {
      child.stdin?.end(JSON.stringify(payload ?? {}))
    } catch {
      /* hook may exit before reading stdin */
    }
  })
}

export async function runPreToolHooks(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  hooks: HookDef[] = loadHooks()
): Promise<PreHookOutcome> {
  const matches = hooksForEvent(hooks, 'preToolUse', toolName)
  if (!matches.length) return { blocked: false, reason: '', notes: [] }
  const payload = { hook_event_name: 'preToolUse', tool_name: toolName, tool_input: input, cwd }
  const results = await Promise.all(matches.map((hook) => runHookCommand(hook, payload, cwd)))
  return decidePreHook(results)
}

export async function runPostToolHooks(
  toolName: string,
  input: Record<string, unknown>,
  outcome: { summary: string; text: string; isError?: boolean },
  cwd: string,
  hooks: HookDef[] = loadHooks()
): Promise<PostHookOutcome> {
  const matches = hooksForEvent(hooks, 'postToolUse', toolName)
  if (!matches.length) return { notes: [], feedback: null }
  const payload = {
    hook_event_name: 'postToolUse',
    tool_name: toolName,
    tool_input: input,
    tool_response: {
      summary: outcome.summary,
      text: outcome.text.slice(0, 4_000),
      is_error: outcome.isError === true
    },
    cwd
  }
  const results = await Promise.all(matches.map((hook) => runHookCommand(hook, payload, cwd)))
  return decidePostHook(results)
}

export { parseHooksValue }
