import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_FIRST_RESPONSE_TIMEOUT_MS,
  FirstResponseTimeoutError,
  ProviderFallbackError,
  answerProviderOrder,
  firstResponseTimeoutMs,
  runAttempt,
  runWithFallback,
  type FallbackAttempt
} from '../src/main/providerFallback.ts'

function hanging(attempts: unknown[]): FallbackAttempt<string> {
  return {
    label: 'Hanging',
    run: (guard) =>
      new Promise<string>((_, reject) => {
        attempts.push('started')
        guard.onAbort(() => reject(new Error('cancelled')))
      })
  }
}

test('firstResponseTimeoutMs defaults and honors the env override', () => {
  const previous = process.env.SMARTIDE_FALLBACK_TIMEOUT_MS
  try {
    delete process.env.SMARTIDE_FALLBACK_TIMEOUT_MS
    assert.equal(firstResponseTimeoutMs(), DEFAULT_FIRST_RESPONSE_TIMEOUT_MS)
    process.env.SMARTIDE_FALLBACK_TIMEOUT_MS = '2500'
    assert.equal(firstResponseTimeoutMs(), 2500)
    process.env.SMARTIDE_FALLBACK_TIMEOUT_MS = 'not-a-number'
    assert.equal(firstResponseTimeoutMs(), DEFAULT_FIRST_RESPONSE_TIMEOUT_MS)
  } finally {
    if (previous === undefined) delete process.env.SMARTIDE_FALLBACK_TIMEOUT_MS
    else process.env.SMARTIDE_FALLBACK_TIMEOUT_MS = previous
  }
})

test('falls back as soon as the first provider does not respond', async () => {
  const started: string[] = []
  const controller = new AbortController()
  const transitions: string[] = []
  const startedAt = Date.now()
  const result = await runWithFallback(
    [
      { label: 'Qoder', run: hanging(started).run },
      {
        label: 'OpenRouter',
        run: async (guard) => {
          started.push('openrouter')
          guard.responded()
          return 'fallback answer'
        }
      }
    ],
    {
      timeoutMs: 40,
      signal: controller.signal,
      onFallback: (from, to) => transitions.push(`${from}->${to}`)
    }
  )
  assert.equal(result.value, 'fallback answer')
  assert.equal(result.label, 'OpenRouter')
  assert.equal(result.fallback, true)
  assert.deepEqual(started, ['started', 'openrouter'])
  assert.deepEqual(transitions, ['Qoder->OpenRouter'])
  assert.ok(Date.now() - startedAt < 2000)
})

test('falls back immediately on an error before any output', async () => {
  const controller = new AbortController()
  const result = await runWithFallback(
    [
      {
        label: 'Claude',
        run: async () => {
          throw Object.assign(new Error('rate limited'), { status: 429 })
        }
      },
      {
        label: 'OpenRouter',
        run: async (guard) => {
          guard.responded()
          return 'from openrouter'
        }
      }
    ],
    { timeoutMs: 50, signal: controller.signal }
  )
  assert.equal(result.value, 'from openrouter')
  assert.equal(result.fallback, true)
})

test('does not mix providers after partial output was already streamed', async () => {
  const controller = new AbortController()
  let fallbackRan = false
  await assert.rejects(
    runWithFallback(
      [
        {
          label: 'Qoder',
          run: async (guard) => {
            guard.responded()
            throw new Error('stream broke midway')
          }
        },
        {
          label: 'OpenRouter',
          run: async (guard) => {
            fallbackRan = true
            guard.responded()
            return 'duplicate'
          }
        }
      ],
      { timeoutMs: 50, signal: controller.signal }
    ),
    /stream broke midway/
  )
  assert.equal(fallbackRan, false)
})

test('treats an empty response as a failed attempt and falls back', async () => {
  const controller = new AbortController()
  const result = await runWithFallback(
    [
      { label: 'Qoder', run: async (guard) => { guard.responded(); return '   ' } },
      { label: 'OpenRouter', run: async (guard) => { guard.responded(); return 'real answer' } }
    ],
    { timeoutMs: 50, signal: controller.signal, isEmpty: (value) => !value.trim() }
  )
  assert.equal(result.value, 'real answer')
})

test('keeps the single attempt unchanged and does not time it out', async () => {
  const controller = new AbortController()
  const result = await runWithFallback(
    [
      {
        label: 'Qoder',
        timeoutMs: 5,
        run: async (guard) => {
          await new Promise((resolve) => setTimeout(resolve, 30))
          guard.responded()
          return 'slow but only option'
        }
      }
    ],
    { timeoutMs: 5, signal: controller.signal }
  )
  assert.equal(result.value, 'slow but only option')

  const failure = new Error('provider exploded')
  await assert.rejects(
    runWithFallback([{ label: 'Qoder', run: async () => { throw failure } }], {
      timeoutMs: 5,
      signal: controller.signal
    }),
    (error) => error === failure
  )
})

test('the first-response timer is cleared once output starts', async () => {
  const controller = new AbortController()
  const result = await runWithFallback(
    [
      {
        label: 'Qoder',
        run: async (guard) => {
          guard.responded()
          await new Promise((resolve) => setTimeout(resolve, 40))
          return 'finished after first response'
        }
      },
      { label: 'OpenRouter', run: async () => 'should not run' }
    ],
    { timeoutMs: 10, signal: controller.signal }
  )
  assert.equal(result.value, 'finished after first response')
  assert.equal(result.fallback, false)
})

test('user cancellation stops the chain without trying the next provider', async () => {
  const controller = new AbortController()
  let fallbackRan = false
  const pending = runWithFallback(
    [
      {
        label: 'Qoder',
        run: (guard) =>
          new Promise<string>((_, reject) => {
            guard.onAbort(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
          })
      },
      {
        label: 'OpenRouter',
        run: async () => {
          fallbackRan = true
          return 'nope'
        }
      }
    ],
    { timeoutMs: 500, signal: controller.signal }
  )
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending, (error: Error) => error.name === 'AbortError')
  assert.equal(fallbackRan, false)
})

test('all failed attempts are reported together', async () => {
  const controller = new AbortController()
  await assert.rejects(
    runWithFallback(
      [
        { label: 'Qoder', run: async () => { throw new FirstResponseTimeoutError('Qoder', 6000) } },
        { label: 'OpenRouter', run: async () => { throw new Error('no credit') } }
      ],
      { timeoutMs: 50, signal: controller.signal }
    ),
    (error) => {
      assert.ok(error instanceof ProviderFallbackError)
      assert.deepEqual(
        error.attempts.map((attempt) => attempt.label),
        ['Qoder', 'OpenRouter']
      )
      assert.match(error.message, /Qoder did not respond within 6s/)
      assert.match(error.message, /OpenRouter: no credit/)
      return true
    }
  )
})

test('runAttempt reports a timeout and aborts the attempt signal', async () => {
  let aborted = false
  await assert.rejects(
    runAttempt(
      'OpenRouter',
      15,
      new AbortController().signal,
      (guard) =>
        new Promise<string>((_, reject) => {
          guard.onAbort(() => {
            aborted = true
            reject(new Error('stopped'))
          })
        })
    ),
    (error) => error instanceof FirstResponseTimeoutError && error.label === 'OpenRouter'
  )
  assert.equal(aborted, true)
})

test('answerProviderOrder puts Claude first and Qoder right behind it', () => {
  assert.deepEqual(
    answerProviderOrder({
      provider: 'qoder',
      hasAnthropicKey: true,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: true
    }),
    ['anthropic', 'claude-cli', 'qoder', 'openrouter']
  )
  assert.deepEqual(
    answerProviderOrder({
      provider: 'qoder',
      hasAnthropicKey: false,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['claude-cli', 'qoder']
  )
  assert.deepEqual(
    answerProviderOrder({
      provider: 'claude-cli',
      hasAnthropicKey: true,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['claude-cli', 'anthropic', 'qoder']
  )
  assert.deepEqual(
    answerProviderOrder({
      provider: 'anthropic',
      hasAnthropicKey: true,
      hasClaudeCli: false,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['anthropic', 'qoder']
  )
})

test('answerProviderOrder keeps an explicitly chosen non-Claude provider first', () => {
  assert.deepEqual(
    answerProviderOrder({
      provider: 'gemini',
      hasAnthropicKey: false,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['configured', 'claude-cli', 'qoder']
  )
})
