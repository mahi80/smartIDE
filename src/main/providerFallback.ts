import type { Provider } from '../shared/types'

export const DEFAULT_FIRST_RESPONSE_TIMEOUT_MS = 30_000
export const DESIGN_FIRST_RESPONSE_TIMEOUT_MS = 45_000
// Live interview answers swap providers fast so a stalled model does not eat the answer time.
export const INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS = 6_000
// CLI providers spend several seconds starting their agent process before the first token.
export const CLI_FIRST_RESPONSE_TIMEOUT_MS = 30_000
const DEFAULT_PROVIDER_COOLDOWN_MS = 120_000
const MAX_PROVIDER_COOLDOWN_MS = 600_000

interface ProviderHealth {
  consecutiveTimeouts: number
  skippedUntil: number
  cooldownMs: number
}

// A provider that just timed out on its first response is skipped (when a later
// provider exists) until its cooldown passes, so dead upstreams cost no wait.
const providerHealth = new Map<string, ProviderHealth>()

export function resetProviderHealth(): void {
  providerHealth.clear()
}

function providerCooldownMs(): number {
  const raw = process.env.SMARTIDE_FALLBACK_COOLDOWN_MS?.trim()
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : DEFAULT_PROVIDER_COOLDOWN_MS
}

function isProviderSkipped(label: string, now: number): boolean {
  const state = providerHealth.get(label)
  return state != null && state.skippedUntil > now
}

function recordProviderTimeout(label: string, now: number): void {
  const previous = providerHealth.get(label)
  const cooldownMs = previous
    ? Math.min(MAX_PROVIDER_COOLDOWN_MS, previous.cooldownMs * 2)
    : providerCooldownMs()
  providerHealth.set(label, {
    consecutiveTimeouts: (previous?.consecutiveTimeouts ?? 0) + 1,
    skippedUntil: now + cooldownMs,
    cooldownMs
  })
}

export type AnswerProviderSlot =
  | 'configured'
  | 'anthropic'
  | 'claude-cli'
  | 'qoder'
  | 'openrouter'

export interface AnswerProviderAvailability {
  provider: Provider
  hasAnthropicKey: boolean
  hasClaudeCli: boolean
  hasQoderCli: boolean
  hasOpenRouterKey: boolean
}

/**
 * Claude answers first and Qoder backs it up. A provider the user explicitly
 * picked outside those two (OpenCode, Gemini, Bedrock and so on) still runs first.
 */
export function answerProviderOrder(input: AnswerProviderAvailability): AnswerProviderSlot[] {
  const slots: AnswerProviderSlot[] = []
  const add = (slot: AnswerProviderSlot): void => {
    if (!slots.includes(slot)) slots.push(slot)
  }
  const claudeSelected = input.provider === 'anthropic' || input.provider === 'claude-cli'
  if (!claudeSelected && input.provider !== 'qoder') add('configured')
  if (input.provider === 'claude-cli') {
    if (input.hasClaudeCli) add('claude-cli')
    if (input.hasAnthropicKey) add('anthropic')
  } else {
    if (input.hasAnthropicKey) add('anthropic')
    if (input.provider !== 'anthropic' && input.hasClaudeCli) add('claude-cli')
  }
  if (input.hasQoderCli) add('qoder')
  if (input.hasOpenRouterKey) add('openrouter')
  return slots
}

function positiveTimeoutMs(raw: string | undefined): number | null {
  const parsed = raw?.trim() ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null
}

export function firstResponseTimeoutMs(): number {
  return positiveTimeoutMs(process.env.SMARTIDE_FALLBACK_TIMEOUT_MS) ?? DEFAULT_FIRST_RESPONSE_TIMEOUT_MS
}

export function designFirstResponseTimeoutMs(): number {
  return (
    positiveTimeoutMs(process.env.SMARTIDE_DESIGN_FALLBACK_TIMEOUT_MS) ??
    DESIGN_FIRST_RESPONSE_TIMEOUT_MS
  )
}

export function interviewFirstResponseTimeoutMs(): number {
  return (
    positiveTimeoutMs(process.env.SMARTIDE_INTERVIEW_FALLBACK_TIMEOUT_MS) ??
    INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS
  )
}

export class FirstResponseTimeoutError extends Error {
  readonly label: string
  readonly timeoutMs: number

  constructor(label: string, timeoutMs: number) {
    super(`${label} did not respond within ${Math.max(1, Math.round(timeoutMs / 1000))}s.`)
    this.name = 'FirstResponseTimeoutError'
    this.label = label
    this.timeoutMs = timeoutMs
  }
}

export interface AttemptGuard {
  signal: AbortSignal
  responded(): void
  hasResponded(): boolean
  onAbort(handler: () => void): () => void
}

export interface FallbackAttempt<T> {
  label: string
  timeoutMs?: number
  run: (guard: AttemptGuard) => Promise<T>
}

export interface FailedAttempt {
  label: string
  error: unknown
}

export class ProviderFallbackError extends Error {
  readonly attempts: FailedAttempt[]

  constructor(attempts: FailedAttempt[]) {
    super(
      attempts
        .map((attempt) => `${attempt.label}: ${messageOf(attempt.error)}`)
        .join(' | ')
    )
    this.name = 'ProviderFallbackError'
    this.attempts = attempts
  }
}

export interface FallbackOptions<T> {
  timeoutMs: number
  /** Upper bound for provider-specific timeouts (used by the short live-answer timer). */
  maxAttemptTimeoutMs?: number
  signal: AbortSignal
  isEmpty?: (value: T) => boolean
  onFallback?: (from: string, to: string, error: unknown) => void
}

export function isFirstResponseTimeout(error: unknown): error is FirstResponseTimeoutError {
  return error instanceof FirstResponseTimeoutError
}

function abortError(): Error {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Runs one provider attempt with a timer that fires only if the provider has not
 * produced a first response (`guard.responded()`) before `timeoutMs`. Passing
 * `timeoutMs <= 0` disables the timer (used when there is no fallback to switch to).
 */
export async function runAttempt<T>(
  label: string,
  timeoutMs: number,
  parent: AbortSignal,
  run: (guard: AttemptGuard) => Promise<T>
): Promise<T> {
  if (parent.aborted) throw abortError()
  const controller = new AbortController()
  const abortHandlers = new Set<() => void>()
  let responded = false
  let timedOut = false
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let rejectRace: (error: unknown) => void = () => undefined

  const notifyAbort = (): void => {
    controller.abort()
    for (const handler of [...abortHandlers]) {
      try {
        handler()
      } catch {
        // abort handlers must not throw
      }
    }
  }
  const onParentAbort = (): void => {
    if (settled) return
    notifyAbort()
    rejectRace(abortError())
  }
  parent.addEventListener('abort', onParentAbort, { once: true })

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      if (settled || responded) return
      timedOut = true
      notifyAbort()
      rejectRace(new FirstResponseTimeoutError(label, timeoutMs))
    }, timeoutMs)
  }

  const guard: AttemptGuard = {
    signal: controller.signal,
    responded() {
      if (responded) return
      responded = true
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    },
    hasResponded: () => responded,
    onAbort(handler) {
      abortHandlers.add(handler)
      if (controller.signal.aborted) {
        try {
          handler()
        } catch {
          // ignore
        }
      }
      return () => {
        abortHandlers.delete(handler)
      }
    }
  }

  const attempt = new Promise<T>((resolve, reject) => {
    rejectRace = reject
    if (controller.signal.aborted) {
      reject(abortError())
      return
    }
    void Promise.resolve()
      .then(() => run(guard))
      .then(resolve, reject)
  })
  // The attempt may keep rejecting after the timeout/abort race has already settled.
  attempt.catch(() => undefined)

  try {
    return await attempt
  } catch (error) {
    if (timedOut) throw new FirstResponseTimeoutError(label, timeoutMs)
    throw error
  } finally {
    settled = true
    if (timer) clearTimeout(timer)
    parent.removeEventListener('abort', onParentAbort)
  }
}

/**
 * Tries each provider attempt in order. A failed attempt falls back to the next
 * only when it produced no output yet, so streamed text is never mixed. If there
 * is just one attempt its error is thrown unchanged (and no timer is applied).
 */
export async function runWithFallback<T>(
  attempts: ReadonlyArray<FallbackAttempt<T>>,
  options: FallbackOptions<T>
): Promise<{ value: T; label: string; fallback: boolean }> {
  if (!attempts.length) {
    throw new Error('No model provider is available. Add an API key in Settings.')
  }
  const failures: FailedAttempt[] = []
  const canFallBack = attempts.length > 1
  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index]
    let produced = false
    if (index < attempts.length - 1 && isProviderSkipped(attempt.label, Date.now())) {
      options.onFallback?.(
        attempt.label,
        attempts[index + 1].label,
        new Error('skipped after recent first-response timeouts.')
      )
      continue
    }
    const recordFailure = (error: unknown): void => {
      failures.push({ label: attempt.label, error })
      if (index === attempts.length - 1) {
        if (failures.length === 1) throw failures[0].error
        throw new ProviderFallbackError(failures)
      }
      options.onFallback?.(attempt.label, attempts[index + 1].label, error)
    }
    let value: T
    try {
      const providerTimeoutMs = attempt.timeoutMs ?? options.timeoutMs
      const attemptTimeoutMs =
        options.maxAttemptTimeoutMs != null
          ? Math.min(providerTimeoutMs, options.maxAttemptTimeoutMs)
          : providerTimeoutMs
      value = await runAttempt(
        attempt.label,
        canFallBack ? attemptTimeoutMs : 0,
        options.signal,
        (guard) =>
          attempt.run({
            signal: guard.signal,
            responded() {
              produced = true
              guard.responded()
            },
            hasResponded: () => produced || guard.hasResponded(),
            onAbort: (handler) => guard.onAbort(handler)
          })
      )
    } catch (error) {
      if (options.signal.aborted) throw error
      if (produced) throw error
      if (error instanceof FirstResponseTimeoutError) {
        recordProviderTimeout(attempt.label, Date.now())
      }
      recordFailure(error)
      continue
    }
    if (options.isEmpty?.(value)) {
      recordFailure(new Error(`${attempt.label} returned an empty response.`))
      continue
    }
    providerHealth.delete(attempt.label)
    return { value, label: attempt.label, fallback: index > 0 }
  }
  throw new ProviderFallbackError(failures)
}
