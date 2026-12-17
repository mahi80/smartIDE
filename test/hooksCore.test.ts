import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decidePostHook,
  decidePreHook,
  hooksForEvent,
  matchHookTool,
  parseHooksJson,
  parseHooksValue,
  serializeHooks
} from '../src/shared/hooksCore.ts'

test('parseHooksJson accepts an empty array and normalizes defaults', () => {
  assert.deepEqual(parseHooksJson(''), { ok: true, hooks: [] })
  const parsed = parseHooksJson(
    JSON.stringify([
      { event: 'preToolUse', command: '  node guard.js  ' },
      { event: 'postToolUse', matcher: 'write_file,edit_file', command: 'node fmt.js', timeoutMs: 100, enabled: false }
    ])
  )
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.hooks, [
    { id: 'hook-1', event: 'preToolUse', matcher: '*', command: 'node guard.js', timeoutMs: 10_000, enabled: true },
    { id: 'hook-2', event: 'postToolUse', matcher: 'write_file,edit_file', command: 'node fmt.js', timeoutMs: 500, enabled: false }
  ])
  assert.deepEqual(parseHooksValue({ hooks: [{ event: 'preToolUse', command: 'x' }] }).hooks.length, 1)
})

test('parseHooksJson reports invalid JSON and invalid entries', () => {
  assert.equal(parseHooksJson('{nope').ok, false)
  assert.equal(parseHooksValue({ hooks: 'no' }).ok, false)
  assert.equal(parseHooksValue([{ event: 'onSave', command: 'x' }]).ok, false)
  assert.equal(parseHooksValue([{ event: 'preToolUse', command: '   ' }]).ok, false)
  assert.equal(parseHooksValue([{ event: 'PreToolUse', command: 'x' }]).ok, false)
})

test('matchHookTool supports wildcards and comma lists', () => {
  assert.equal(matchHookTool('*', 'bash'), true)
  assert.equal(matchHookTool('bash, read_file', 'read_file'), true)
  assert.equal(matchHookTool('bash', 'bash'), true)
  assert.equal(matchHookTool('bash*', 'bash_async'), true)
  assert.equal(matchHookTool('bash', 'bash_async'), false)
  assert.equal(matchHookTool('write_*', 'read_file'), false)
  assert.equal(matchHookTool('', 'anything'), true)
})

test('hooksForEvent filters by event, enabled flag and matcher', () => {
  const hooks = parseHooksValue([
    { event: 'preToolUse', matcher: 'bash*', command: 'a' },
    { event: 'preToolUse', matcher: 'bash', command: 'b', enabled: false },
    { event: 'postToolUse', matcher: '*', command: 'c' }
  ]).hooks
  assert.deepEqual(
    hooksForEvent(hooks, 'preToolUse', 'bash').map((hook) => hook.command),
    ['a']
  )
  assert.deepEqual(
    hooksForEvent(hooks, 'postToolUse', 'read_file').map((hook) => hook.command),
    ['c']
  )
})

test('decidePreHook blocks on exit code 2 with stderr or stdout as reason', () => {
  const outcome = decidePreHook([{ exitCode: 2, stdout: '', stderr: 'rm -rf is not allowed', timedOut: false }])
  assert.equal(outcome.blocked, true)
  assert.equal(outcome.reason, 'rm -rf is not allowed')
})

test('decidePreHook honours JSON decisions and collects additional context', () => {
  const blocked = decidePreHook([
    {
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'block', reason: 'protected file' }),
      stderr: '',
      timedOut: false
    }
  ])
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.reason, 'protected file')

  const denied = decidePreHook([
    {
      exitCode: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', additionalContext: 'nope' } }),
      stderr: '',
      timedOut: false
    }
  ])
  assert.equal(denied.blocked, true)

  const allowed = decidePreHook([
    {
      exitCode: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'remember to format' } }),
      stderr: '',
      timedOut: false
    },
    { exitCode: 0, stdout: JSON.stringify({ systemMessage: 'second note' }), stderr: '', timedOut: false },
    { exitCode: 1, stdout: '', stderr: '', timedOut: true }
  ])
  assert.equal(allowed.blocked, false)
  assert.deepEqual(allowed.notes, ['remember to format', 'second note', 'A pre-tool hook timed out.'])
})

test('decidePostHook collects notes and turns exit code 2 into feedback', () => {
  const outcome = decidePostHook([
    {
      exitCode: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'tests updated' } }),
      stderr: '',
      timedOut: false
    },
    { exitCode: 2, stdout: '', stderr: 'lint failed', timedOut: false },
    { exitCode: 2, stdout: 'ignored', stderr: '', timedOut: true }
  ])
  assert.deepEqual(outcome.notes, ['tests updated'])
  assert.equal(outcome.feedback, 'lint failed')
})

test('serializeHooks round-trips through parseHooksJson', () => {
  const hooks = parseHooksValue([{ event: 'postToolUse', command: 'node x.js' }]).hooks
  const parsed = parseHooksJson(serializeHooks(hooks))
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.hooks, hooks)
})
