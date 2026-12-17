import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILTIN_HARNESS_TASKS,
  buildHarnessSummary,
  estimateHarnessCostUsd,
  evaluateHarnessChecks,
  formatHarnessSummary,
  isSafeRelativePath,
  normalizeHarnessTasks,
  type HarnessTaskResult
} from '../src/shared/harnessEvalCore.ts'

test('isSafeRelativePath rejects traversal and absolute paths', () => {
  assert.equal(isSafeRelativePath('src/greet.js'), true)
  assert.equal(isSafeRelativePath('notes\\todo.md'), true)
  assert.equal(isSafeRelativePath('../secret.txt'), false)
  assert.equal(isSafeRelativePath('a/../../b'), false)
  assert.equal(isSafeRelativePath('/etc/passwd'), false)
  assert.equal(isSafeRelativePath('C:/Windows/win.ini'), false)
  assert.equal(isSafeRelativePath('   '), false)
})

test('normalizeHarnessTasks drops bad tasks and unsafe checks', () => {
  const tasks = normalizeHarnessTasks([
    {
      id: ' Good Task ',
      prompt: 'Fix the greeting in src/greet.js',
      setup: { 'src/greet.js': 'x', '../escape.js': 'no' },
      checks: [
        { kind: 'file_exists', path: 'NOTES.md' },
        { kind: 'file_contains', path: '../secret', value: 'x' },
        { kind: 'file_contains', path: 'a.js' },
        { kind: 'bogus', path: 'a.js' }
      ],
      maxTurns: 500
    },
    { id: 'short', prompt: 'tiny', checks: [{ kind: 'file_exists', path: 'x' }] },
    { id: 'no-checks', prompt: 'This has a prompt but no checks', checks: [] },
    { id: 'good-task', prompt: 'Duplicate id gets a suffix', checks: [{ kind: 'file_exists', path: 'b' }] }
  ])
  assert.equal(tasks.length, 2)
  assert.equal(tasks[0].id, 'good-task')
  assert.equal(tasks[0].maxTurns, 40)
  assert.deepEqual(tasks[0].setup, { 'src/greet.js': 'x' })
  assert.deepEqual(tasks[0].checks, [{ kind: 'file_exists', path: 'NOTES.md', value: undefined }])
  assert.equal(tasks[1].id, 'good-task-x')
  assert.equal(tasks[1].maxTurns, 16)
  assert.equal(normalizeHarnessTasks('nope').length, 0)
})

test('evaluateHarnessChecks handles all check kinds', () => {
  const files: Record<string, string> = {
    'src/a.txt': 'hello world\r\nsecond',
    'gone.txt': 'still here'
  }
  const results = evaluateHarnessChecks(
    [
      { kind: 'file_exists', path: 'src/a.txt' },
      { kind: 'file_exists', path: 'missing.txt' },
      { kind: 'file_missing', path: 'missing.txt' },
      { kind: 'file_missing', path: 'gone.txt' },
      { kind: 'file_contains', path: 'src/a.txt', value: 'world' },
      { kind: 'file_contains', path: 'src/a.txt', value: 'nope' },
      { kind: 'file_not_contains', path: 'src/a.txt', value: 'nope' },
      { kind: 'file_not_contains', path: 'src/a.txt', value: 'hello' },
      { kind: 'file_equals', path: 'src/a.txt', value: 'hello world\nsecond' },
      { kind: 'file_equals', path: 'src/a.txt', value: 'different' },
      { kind: 'file_contains', path: 'missing.txt', value: 'x' }
    ],
    (path) => files[path] ?? null
  )
  assert.deepEqual(
    results.map((result) => result.passed),
    [true, false, true, false, true, false, true, false, true, false, false]
  )
  assert.equal(results[1].detail, 'missing')
  assert.equal(results[10].detail, 'missing')
})

test('estimateHarnessCostUsd prices known models and returns null otherwise', () => {
  assert.equal(estimateHarnessCostUsd('unknown-model', 1000, 1000), null)
  const cost = estimateHarnessCostUsd('gpt-4o-mini', 1_000_000, 1_000_000)
  assert.ok(cost !== null && Math.abs(cost - 0.75) < 1e-9)
  const flash = estimateHarnessCostUsd('models/gemini-2.5-flash', 2_000_000, 0)
  assert.ok(flash !== null && Math.abs(flash - 0.6) < 1e-9)
  assert.equal(estimateHarnessCostUsd('', 10, 10), null)
})

test('buildHarnessSummary aggregates results and formats a report', () => {
  const base = {
    checks: [],
    finalText: ''
  }
  const results: HarnessTaskResult[] = [
    { ...base, id: 'one', passed: true, turns: 2, toolCalls: 3, inputTokens: 1000, outputTokens: 200, estimatedCostUsd: 0.001, durationMs: 1000 },
    {
      ...base,
      id: 'two',
      passed: false,
      turns: 4,
      toolCalls: 1,
      inputTokens: 500,
      outputTokens: 100,
      estimatedCostUsd: null,
      durationMs: 3000,
      error: 'timed out',
      checks: [{ check: { kind: 'file_exists', path: 'NOTES.md' }, passed: false, detail: 'missing' }]
    }
  ]
  const summary = buildHarnessSummary({ provider: 'openai', model: 'gpt-4o-mini', results })
  assert.equal(summary.total, 2)
  assert.equal(summary.passed, 1)
  assert.equal(summary.passRate, 0.5)
  assert.equal(summary.totalToolCalls, 4)
  assert.equal(summary.totalInputTokens, 1500)
  assert.equal(summary.totalOutputTokens, 300)
  assert.ok(summary.totalCostUsd !== null && Math.abs(summary.totalCostUsd - 0.001) < 1e-9)
  assert.equal(summary.avgDurationMs, 2000)
  const text = formatHarnessSummary(summary)
  assert.match(text, /Harness eval: 1\/2 passed \(50%\)/)
  assert.match(text, /Provider: openai · Model: gpt-4o-mini/)
  assert.match(text, /PASS one/)
  assert.match(text, /FAIL two — 4 turns, 1 tools, 3000 ms — timed out/)
  assert.match(text, /file_exists NOTES\.md: missing/)
  const empty = buildHarnessSummary({ provider: 'x', model: 'y', results: [] })
  assert.equal(empty.totalCostUsd, null)
  assert.equal(empty.passRate, 0)
})

test('built-in harness tasks are normalized and self-consistent', () => {
  assert.equal(BUILTIN_HARNESS_TASKS.length, 4)
  for (const task of BUILTIN_HARNESS_TASKS) {
    assert.ok(task.prompt.length >= 8)
    assert.ok(task.checks.length > 0)
    for (const check of task.checks) assert.equal(isSafeRelativePath(check.path), true)
  }
})
