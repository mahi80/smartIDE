import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseNameStatus,
  parseWorktreeStatus,
  runBranchName,
  runTitle,
  sanitizeRunId,
  truncateText
} from '../src/main/runCore.ts'

test('run ids are sanitized into safe branch names', () => {
  assert.equal(sanitizeRunId('AB_12-x!'), 'ab12x')
  assert.equal(runBranchName('ab12'), 'smartide/run-ab12')
})

test('run titles collapse whitespace and cap with an ellipsis', () => {
  assert.equal(runTitle('  add   tests\nfor the sweeper '), 'add tests for the sweeper')
  const long = runTitle('a'.repeat(80), 20)
  assert.equal(long.length, 20)
  assert.ok(long.endsWith('…'))
})

test('porcelain status maps to readable change kinds', () => {
  const changes = parseWorktreeStatus(
    [' M src/a.ts', '?? notes/new.md', 'A  added.ts', 'R  old.ts -> renamed.ts', ' D gone.ts'].join(
      '\n'
    )
  )
  assert.deepEqual(
    changes.map((change) => [change.path, change.status, change.staged]),
    [
      ['src/a.ts', 'modified', false],
      ['notes/new.md', 'new', false],
      ['added.ts', 'added', true],
      ['renamed.ts', 'renamed', true],
      ['gone.ts', 'deleted', false]
    ]
  )
})

test('porcelain input is capped', () => {
  const lines = Array.from({ length: 10 }, (_, index) => ` M file${index}.ts`).join('\n')
  assert.equal(parseWorktreeStatus(lines, 4).length, 4)
})

test('diff name-status maps rename targets and marks changes staged', () => {
  const changes = parseNameStatus(
    ['M\tsrc/a.ts', 'A\tnew.ts', 'R100\told.ts\trenamed.ts', 'D\tgone.ts', 'T\tlink'].join('\n')
  )
  assert.deepEqual(
    changes.map((change) => [change.path, change.status, change.staged]),
    [
      ['src/a.ts', 'modified', true],
      ['new.ts', 'added', true],
      ['renamed.ts', 'renamed', true],
      ['gone.ts', 'deleted', true],
      ['link', 'typechange', true]
    ]
  )
  assert.equal(parseNameStatus('M\ta\nM\tb\nM\tc', 2).length, 2)
})

test('large output truncates with a marker', () => {
  assert.deepEqual(truncateText('short', 10), { text: 'short', truncated: false })
  const long = truncateText('x'.repeat(20), 10)
  assert.equal(long.truncated, true)
  assert.ok(long.text.startsWith('x'.repeat(10)))
  assert.ok(long.text.includes('truncated'))
})
