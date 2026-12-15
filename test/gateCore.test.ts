import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  detectGateCommands,
  formatGateFeedback,
  gateFailureSummary,
  initialGate,
  normalizeGate
} from '../src/main/gateCore.ts'

test('detectGateCommands builds npm commands and skips the placeholder test script', () => {
  const packageJson = JSON.stringify({
    scripts: {
      typecheck: 'tsc --noEmit',
      test: 'echo "Error: no test specified" && exit 1',
      build: 'vite build',
      lint: 'eslint .'
    }
  })
  assert.deepEqual(
    detectGateCommands({ topLevel: ['package.json'], packageJson }).map((spec) => spec.command),
    ['npm run typecheck', 'npm run build']
  )
})

test('detectGateCommands picks pnpm and yarn from lockfiles', () => {
  const packageJson = JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } })
  assert.deepEqual(
    detectGateCommands({ topLevel: ['package.json', 'pnpm-lock.yaml'], packageJson }).map(
      (spec) => spec.command
    ),
    ['pnpm run test', 'pnpm run build']
  )
  assert.deepEqual(
    detectGateCommands({ topLevel: ['package.json', 'yarn.lock'], packageJson }).map(
      (spec) => spec.command
    ),
    ['yarn run test', 'yarn run build']
  )
})

test('detectGateCommands detects python lint, types and tests', () => {
  const commands = detectGateCommands({
    topLevel: ['pyproject.toml', 'tests/', 'main.py'],
    pyproject: '[tool.ruff]\nline-length = 100\n[tool.mypy]\nstrict = true\n'
  })
  assert.deepEqual(
    commands.map((spec) => spec.command),
    ['python -m ruff check .', 'python -m mypy .', 'python -m pytest -q']
  )
  assert.deepEqual(
    detectGateCommands({
      topLevel: ['requirements.txt', 'test_app.py'],
      pyproject: ''
    }).map((spec) => spec.command),
    ['python -m pytest -q']
  )
  assert.deepEqual(detectGateCommands({ topLevel: ['README.md'] }), [])
})

test('normalizeGate marks legacy plans without gates as passed', () => {
  const legacy = normalizeGate(undefined)
  assert.equal(legacy.status, 'passed')
  assert.equal(legacy.checks[0].status, 'skipped')
  const partial = normalizeGate({ status: 'failed', checks: [], attempts: 2, error: 'boom' })
  assert.equal(partial.error, 'boom')
  assert.equal(initialGate().status, 'pending')
})

test('gate helpers summarize failures and build repair feedback', () => {
  const checks = [
    { name: 'test', command: 'npm run test', status: 'failed' as const, detail: '1 failing test' },
    { name: 'build', command: 'npm run build', status: 'skipped' as const, detail: 'Skipped.' },
    { name: 'verify', status: 'failed' as const, detail: 'Console error: TypeError' }
  ]
  assert.match(gateFailureSummary({ checks, error: null }), /test: 1 failing test \| verify: Console error/)
  assert.equal(gateFailureSummary({ checks: [], error: 'custom error' }), 'custom error')
  const feedback = formatGateFeedback({ label: '#2', title: 'API', checks })
  assert.match(feedback, /^The automated gate for step #2 \(API\) failed/)
  assert.match(feedback, /- test \(npm run test\): 1 failing test/)
  assert.match(feedback, /- verify: Console error: TypeError/)
  assert.match(feedback, /Skipped checks: build/)
})
