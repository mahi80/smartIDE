import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_FIRST_RESPONSE_TIMEOUT_MS,
  DESIGN_FIRST_RESPONSE_TIMEOUT_MS,
  FirstResponseTimeoutError,
  INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS,
  ProviderFallbackError,
  answerProviderOrder,
  designFirstResponseTimeoutMs,
  firstResponseTimeoutMs,
  interviewFirstResponseTimeoutMs,
  resetProviderHealth,
  runAttempt,
  runWithFallback,
  type FallbackAttempt
} from '../src/main/providerFallback.ts'

beforeEach(() => {
  resetProviderHealth()
})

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

test('only live interview answers keep the short 6s provider swap', () => {
  assert.equal(interviewFirstResponseTimeoutMs(), INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS)
  assert.equal(INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS, 6_000)
  assert.equal(designFirstResponseTimeoutMs(), DESIGN_FIRST_RESPONSE_TIMEOUT_MS)
  assert.ok(DESIGN_FIRST_RESPONSE_TIMEOUT_MS > INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS)
  assert.ok(firstResponseTimeoutMs() > INTERVIEW_FIRST_RESPONSE_TIMEOUT_MS)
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

test('maxAttemptTimeoutMs caps a longer provider-specific timeout', async () => {
  const startedAt = Date.now()
  const result = await runWithFallback(
    [
      { label: 'Claude Code', timeoutMs: 5_000, run: hanging([]).run },
      {
        label: 'OpenRouter',
        run: async (guard) => {
          guard.responded()
          return 'quick fallback'
        }
      }
    ],
    {
      timeoutMs: 1_000,
      maxAttemptTimeoutMs: 50,
      signal: new AbortController().signal
    }
  )
  assert.equal(result.value, 'quick fallback')
  assert.equal(result.label, 'OpenRouter')
  assert.ok(Date.now() - startedAt < 1_000)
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
  assert.deepEqual(
    answerProviderOrder({
      provider: 'anthropic',
      hasAnthropicKey: true,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['anthropic', 'qoder']
  )
  assert.deepEqual(
    answerProviderOrder({
      provider: 'anthropic',
      hasAnthropicKey: false,
      hasClaudeCli: true,
      hasQoderCli: true,
      hasOpenRouterKey: false
    }),
    ['qoder']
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

test('skips a provider that just timed out instead of waiting on it again', async () => {
  const primaryStarts: string[] = []
  const chain = (): FallbackAttempt<string>[] => [
    { label: 'Claude', run: hanging(primaryStarts).run },
    {
      label: 'Claude Code',
      run: async (guard) => {
        guard.responded()
        return 'backup answer'
      }
    }
  ]
  const first = await runWithFallback(chain(), {
    timeoutMs: 30,
    signal: new AbortController().signal
  })
  assert.equal(first.label, 'Claude Code')
  assert.deepEqual(primaryStarts, ['started'])

  const startedAt = Date.now()
  const second = await runWithFallback(chain(), {
    timeoutMs: 30,
    signal: new AbortController().signal
  })
  assert.equal(second.label, 'Claude Code')
  assert.deepEqual(primaryStarts, ['started'])
  assert.ok(Date.now() - startedAt < 25)
})

test('retries a skipped provider after its cooldown and never skips the last attempt', async () => {
  const previous = process.env.SMARTIDE_FALLBACK_COOLDOWN_MS
  process.env.SMARTIDE_FALLBACK_COOLDOWN_MS = '25'
  try {
    const primaryStarts: string[] = []
    const chain = (): FallbackAttempt<string>[] => [
      {
        label: 'Claude',
        run: async (guard) => {
          primaryStarts.push('started')
          guard.responded()
          return 'primary answer'
        }
      },
      {
        label: 'Claude Code',
        run: async (guard) => {
          guard.responded()
          return 'backup answer'
        }
      }
    ]
    await runWithFallback(
      [
        { label: 'Claude', run: hanging([]).run },
        chain()[1]
      ],
      { timeoutMs: 25, signal: new AbortController().signal }
    )
    await new Promise((resolve) => setTimeout(resolve, 45))
    const recovered = await runWithFallback(chain(), {
      timeoutMs: 25,
      signal: new AbortController().signal
    })
    assert.equal(recovered.label, 'Claude')
    assert.deepEqual(primaryStarts, ['started'])
  } finally {
    if (previous === undefined) delete process.env.SMARTIDE_FALLBACK_COOLDOWN_MS
    else process.env.SMARTIDE_FALLBACK_COOLDOWN_MS = previous
  }
})
