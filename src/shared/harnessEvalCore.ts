export interface HarnessCheck {
  kind: 'file_exists' | 'file_missing' | 'file_contains' | 'file_not_contains' | 'file_equals'
  path: string
  value?: string
}

export interface HarnessTask {
  id: string
  prompt: string
  setup: Record<string, string>
  checks: HarnessCheck[]
  maxTurns: number
}

export interface HarnessTaskInput {
  id?: unknown
  prompt?: unknown
  setup?: unknown
  checks?: unknown
  maxTurns?: unknown
}

export interface HarnessCheckResult {
  check: HarnessCheck
  passed: boolean
  detail?: string
}

export interface HarnessTaskResult {
  id: string
  passed: boolean
  checks: HarnessCheckResult[]
  turns: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  estimatedCostUsd: number | null
  durationMs: number
  finalText: string
  error?: string
}

export interface HarnessSummary {
  provider: string
  model: string
  total: number
  passed: number
  passRate: number
  totalToolCalls: number
  totalInputTokens: number
  totalOutputTokens: number
  totalCostUsd: number | null
  avgDurationMs: number
  results: HarnessTaskResult[]
}

const CHECK_KINDS = new Set<HarnessCheck['kind']>([
  'file_exists',
  'file_missing',
  'file_contains',
  'file_not_contains',
  'file_equals'
])

export function isSafeRelativePath(raw: string): boolean {
  const path = String(raw ?? '').trim().replace(/\\/g, '/')
  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path) || path.includes('\0')) return false
  return !path.split('/').some((part) => part === '..')
}

function normalizeCheck(raw: unknown): HarnessCheck | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const kind = typeof record.kind === 'string' ? record.kind : ''
  if (!CHECK_KINDS.has(kind as HarnessCheck['kind'])) return null
  const path = typeof record.path === 'string' ? record.path.trim() : ''
  if (!path || !isSafeRelativePath(path)) return null
  const value = typeof record.value === 'string' ? record.value : undefined
  if (kind !== 'file_exists' && kind !== 'file_missing' && value === undefined) return null
  return { kind: kind as HarnessCheck['kind'], path, value }
}

export function normalizeHarnessTasks(input: unknown): HarnessTask[] {
  if (!Array.isArray(input)) return []
  const tasks: HarnessTask[] = []
  const seen = new Set<string>()
  for (let index = 0; index < input.length; index += 1) {
    const raw = input[index]
    if (!raw || typeof raw !== 'object') continue
    const record = raw as HarnessTaskInput & Record<string, unknown>
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
    if (prompt.length < 8) continue
    let id = typeof record.id === 'string' && record.id.trim() ? record.id.trim().slice(0, 60) : `task-${index + 1}`
    id = id.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
    if (!id) id = `task-${index + 1}`
    while (seen.has(id)) id = `${id}-x`
    seen.add(id)
    const setup: Record<string, string> = {}
    const rawSetup = record.setup && typeof record.setup === 'object' && !Array.isArray(record.setup)
      ? (record.setup as Record<string, unknown>)
      : {}
    for (const [path, content] of Object.entries(rawSetup)) {
      if (typeof content === 'string' && isSafeRelativePath(path)) setup[path] = content
    }
    const checks = Array.isArray(record.checks)
      ? record.checks.map(normalizeCheck).filter((check): check is HarnessCheck => Boolean(check))
      : []
    if (!checks.length) continue
    const turns = Math.floor(Number(record.maxTurns))
    tasks.push({
      id,
      prompt: prompt.slice(0, 8_000),
      setup,
      checks,
      maxTurns: Number.isFinite(turns) && turns > 0 ? Math.min(40, Math.max(1, turns)) : 16
    })
  }
  return tasks
}

export function evaluateHarnessChecks(
  checks: ReadonlyArray<HarnessCheck>,
  readFile: (path: string) => string | null
): HarnessCheckResult[] {
  return checks.map((check) => {
    const content = readFile(check.path)
    if (check.kind === 'file_exists') {
      return { check, passed: content !== null, detail: content === null ? 'missing' : undefined }
    }
    if (check.kind === 'file_missing') {
      return { check, passed: content === null, detail: content === null ? undefined : 'still exists' }
    }
    if (content === null) return { check, passed: false, detail: 'missing' }
    if (check.kind === 'file_contains') {
      const passed = content.includes(check.value ?? '')
      return { check, passed, detail: passed ? undefined : `does not contain ${JSON.stringify(check.value)}` }
    }
    if (check.kind === 'file_not_contains') {
      const passed = !content.includes(check.value ?? '')
      return { check, passed, detail: passed ? undefined : `still contains ${JSON.stringify(check.value)}` }
    }
    const normalized = content.replace(/\r\n/g, '\n')
    const expected = (check.value ?? '').replace(/\r\n/g, '\n')
    const passed = normalized === expected
    return { check, passed, detail: passed ? undefined : 'content differs' }
  })
}

const MODEL_PRICES_PER_MTOK: Array<[string, number, number]> = [
  ['gpt-4o-mini', 0.15, 0.6],
  ['gpt-4o', 2.5, 10],
  ['gpt-4.1-mini', 0.4, 1.6],
  ['gpt-4.1-nano', 0.1, 0.4],
  ['gpt-4.1', 2, 8],
  ['o4-mini', 1.1, 4.4],
  ['claude-haiku-4', 1, 5],
  ['claude-sonnet-4', 3, 15],
  ['claude-opus-4', 15, 75],
  ['gemini-2.5-flash', 0.3, 2.5],
  ['gemini-2.5-pro', 1.25, 10],
  ['gemini-2.0-flash', 0.1, 0.4]
]

// Approximate public list prices in USD per million tokens; unknown models return null.
export function estimateHarnessCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number
): number | null {
  const id = String(model ?? '').toLowerCase()
  if (!id) return null
  const match = MODEL_PRICES_PER_MTOK.find(([name]) => id.includes(name))
  if (!match) return null
  const safeIn = Number.isFinite(inputTokens) && inputTokens > 0 ? inputTokens : 0
  const safeOut = Number.isFinite(outputTokens) && outputTokens > 0 ? outputTokens : 0
  return (safeIn / 1_000_000) * match[1] + (safeOut / 1_000_000) * match[2]
}

export function buildHarnessSummary(input: {
  provider: string
  model: string
  results: HarnessTaskResult[]
}): HarnessSummary {
  const results = input.results
  const total = results.length
  const passed = results.filter((result) => result.passed).length
  const totalToolCalls = results.reduce((sum, result) => sum + result.toolCalls, 0)
  const totalInputTokens = results.reduce((sum, result) => sum + result.inputTokens, 0)
  const totalOutputTokens = results.reduce((sum, result) => sum + result.outputTokens, 0)
  let totalCostUsd: number | null = null
  for (const cost of results.map((result) => result.estimatedCostUsd)) {
    if (cost !== null) totalCostUsd = (totalCostUsd ?? 0) + cost
  }
  const avgDurationMs = total
    ? Math.round(results.reduce((sum, result) => sum + result.durationMs, 0) / total)
    : 0
  return {
    provider: input.provider,
    model: input.model,
    total,
    passed,
    passRate: total ? passed / total : 0,
    totalToolCalls,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
    avgDurationMs,
    results
  }
}

export function formatHarnessSummary(summary: HarnessSummary): string {
  const lines = [
    `Harness eval: ${summary.passed}/${summary.total} passed (${Math.round(summary.passRate * 100)}%)`,
    `Provider: ${summary.provider} · Model: ${summary.model}`,
    `Tools calls: ${summary.totalToolCalls} · Tokens: ${summary.totalInputTokens} in / ${summary.totalOutputTokens} out · Avg ${summary.avgDurationMs} ms` +
      (summary.totalCostUsd !== null ? ` · Est. $${summary.totalCostUsd.toFixed(4)}` : ''),
    ''
  ]
  for (const result of summary.results) {
    lines.push(
      `${result.passed ? 'PASS' : 'FAIL'} ${result.id} — ${result.turns} turns, ${result.toolCalls} tools, ${result.durationMs} ms` +
        (result.error ? ` — ${result.error}` : '')
    )
    for (const check of result.checks) {
      if (!check.passed) lines.push(`  - ${check.check.kind} ${check.check.path}: ${check.detail ?? 'failed'}`)
    }
  }
  return lines.join('\n')
}

export const BUILTIN_HARNESS_TASKS: HarnessTask[] = normalizeHarnessTasks([
  {
    id: 'fix-greeting-typo',
    prompt:
      "src/greet.js has a typo in the greeting. Fix it so greet('Ada') returns 'hello Ada', keep the function name and signature, and do not change any other file.",
    setup: {
      'src/greet.js': "export function greet(name) {\n  return 'helo ' + name\n}\n"
    },
    checks: [
      { kind: 'file_contains', path: 'src/greet.js', value: "return 'hello ' + name" }
    ]
  },
  {
    id: 'create-notes-file',
    prompt:
      "Create NOTES.md at the project root with two lines: the first line is '# Harness' and the second line is 'status: ok'. Do not create or change any other file.",
    checks: [
      { kind: 'file_exists', path: 'NOTES.md' },
      { kind: 'file_contains', path: 'NOTES.md', value: '# Harness' },
      { kind: 'file_contains', path: 'NOTES.md', value: 'status: ok' }
    ]
  },
  {
    id: 'fix-json-config',
    prompt:
      "In config/app.json change the port value to the number 3000 and the retries value to 3. Keep the file valid JSON, leave the name field unchanged, and do not touch other files.",
    setup: {
      'config/app.json': '{\n  "name": "demo",\n  "port": "3000",\n  "retries": 1\n}\n'
    },
    checks: [
      { kind: 'file_contains', path: 'config/app.json', value: '"port": 3000' },
      { kind: 'file_contains', path: 'config/app.json', value: '"retries": 3' },
      { kind: 'file_contains', path: 'config/app.json', value: '"name": "demo"' }
    ]
  },
  {
    id: 'add-node-test',
    prompt:
      'Create test/sum.test.js that uses node:test to import sum from ../src/sum.js and asserts sum(2, 3) === 5. Do not modify src/sum.js or other existing files.',
    setup: {
      'src/sum.js': 'export function sum(a, b) {\n  return a + b\n}\n'
    },
    checks: [
      { kind: 'file_exists', path: 'test/sum.test.js' },
      { kind: 'file_contains', path: 'test/sum.test.js', value: 'node:test' },
      { kind: 'file_contains', path: 'test/sum.test.js', value: 'sum(2, 3)' },
      {
        kind: 'file_equals',
        path: 'src/sum.js',
        value: 'export function sum(a, b) {\n  return a + b\n}\n'
      }
    ]
  }
])
