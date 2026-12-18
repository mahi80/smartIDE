import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DecisionReuseCache,
  formatDecisionReuseStats,
  isDecisionReuseEnabled,
  isReusableTool
} from '../src/main/decisionReuse.ts'

const readResult = { text: 'File: a.ts\nhello', summary: '2 lines' }
const guard = { path: 'C:/repo/a.ts', mtimeMs: 100, size: 5 }

test('decision reuse returns identical read-only results for equivalent input', () => {
  const cache = new DecisionReuseCache(true)
  assert.equal(cache.lookup('read_file', { path: 'a.ts', start_line: 1 }, guard), null)
  cache.store('read_file', { path: 'a.ts', start_line: 1 }, readResult, guard)
  const hit = cache.lookup('read_file', { start_line: 1, path: 'a.ts' }, { ...guard })
  assert.deepEqual(hit, readResult)
  assert.equal(cache.stats().hits, 1)
  assert.equal(cache.stats().misses, 1)
  assert.equal(cache.stats().estimatedTokensSaved, Math.ceil(readResult.text.length / 4))
  assert.equal(cache.stats().hitsByTool.read_file, 1)
})

test('decision reuse misses on different inputs and does not store errors', () => {
  const cache = new DecisionReuseCache(true)
  cache.store('read_file', { path: 'a.ts' }, readResult, guard)
  assert.equal(cache.lookup('read_file', { path: 'b.ts' }, guard), null)
  cache.store(
    'read_file',
    { path: 'missing.ts' },
    { text: 'No such file', summary: 'failed', isError: true },
    guard
  )
  assert.equal(cache.lookup('read_file', { path: 'missing.ts' }, guard), null)
  assert.equal(cache.stats().hits, 0)
})

test('decision reuse taints the cache after a side-effecting tool and later refills', () => {
  const cache = new DecisionReuseCache(true)
  cache.store('list_files', { depth: 2 }, { text: 'a.ts\nb.ts', summary: '2 files' })
  assert.ok(cache.lookup('list_files', { depth: 2 }))
  const before = cache.currentEpoch
  cache.taint()
  assert.equal(cache.currentEpoch, before + 1)
  assert.equal(cache.lookup('list_files', { depth: 2 }), null)
  assert.equal(cache.stats().invalidations, 1)
  cache.store('list_files', { depth: 2 }, { text: 'a.ts', summary: '1 file' })
  assert.equal(cache.lookup('list_files', { depth: 2 })?.text, 'a.ts')
})

test('decision reuse falls back when a file guard changes', () => {
  const cache = new DecisionReuseCache(true)
  cache.store('read_file', { path: 'a.ts' }, readResult, guard)
  assert.equal(cache.lookup('read_file', { path: 'a.ts' }, { ...guard, mtimeMs: 200 }), null)
  assert.equal(cache.stats().guardFailures, 1)
  assert.equal(cache.stats().hits, 0)
  assert.equal(cache.lookup('read_file', { path: 'a.ts' }, guard), null)
  cache.store('read_file', { path: 'a.ts' }, { text: 'changed', summary: '1 line' }, {
    ...guard,
    mtimeMs: 200
  })
  assert.equal(cache.lookup('read_file', { path: 'a.ts' }, { ...guard, mtimeMs: 200 })?.text, 'changed')
})

test('decision reuse excludes non-read-only tools and respects the env toggle', () => {
  assert.equal(isReusableTool('read_file'), true)
  assert.equal(isReusableTool('write_file'), false)
  assert.equal(isReusableTool('run_command'), false)
  assert.equal(isReusableTool('mcp__server__tool'), false)
  const cache = new DecisionReuseCache(true)
  assert.equal(cache.lookup('run_command', { command: 'ls' }), null)
  cache.store('run_command', { command: 'ls' }, { text: 'a.ts', summary: 'ran' })
  assert.equal(cache.lookup('run_command', { command: 'ls' }), null)
  assert.equal(isDecisionReuseEnabled({}), true)
  assert.equal(isDecisionReuseEnabled({ SMARTIDE_DECISION_REUSE: '0' }), false)
  assert.equal(isDecisionReuseEnabled({ SMARTIDE_DECISION_REUSE: 'off' }), false)
  assert.equal(isDecisionReuseEnabled({ SMARTIDE_DECISION_REUSE: '1' }), true)
  const disabled = new DecisionReuseCache(false)
  disabled.store('read_file', { path: 'a.ts' }, readResult, guard)
  assert.equal(disabled.lookup('read_file', { path: 'a.ts' }, guard), null)
  assert.equal(disabled.stats().hits, 0)
})

test('decision reuse formats run stats', () => {
  const cache = new DecisionReuseCache(true)
  cache.store('read_file', { path: 'a.ts' }, readResult, guard)
  cache.lookup('read_file', { path: 'a.ts' }, guard)
  cache.lookup('read_file', { path: 'b.ts' }, guard)
  const line = formatDecisionReuseStats(cache.stats())
  assert.match(line, /1\/2 hits \(50%\)/)
  assert.match(line, /0 invalidations/)
  assert.match(line, /tokens saved/)
  assert.match(line, /read_file=1/)
})
