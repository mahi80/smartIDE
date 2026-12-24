import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SLASH_COMMANDS,
  parseRollbackRequest,
  parseScheduleArgs,
  parseSlashCommand
} from '../src/shared/slashCore.ts'

test('parseSlashCommand recognises supported commands and trims args', () => {
  assert.deepEqual(parseSlashCommand('  /goal ship the release  '), {
    name: 'goal',
    args: 'ship the release',
    raw: '/goal ship the release'
  })
  const grill = parseSlashCommand('/GRILL-ME what is this')
  assert.equal(grill?.name, 'grill-me')
  assert.equal(grill?.args, 'what is this')
  assert.equal(parseSlashCommand('/schedule')?.args, '')
  assert.equal(parseSlashCommand('/btw quick question')?.name, 'btw')
  assert.equal(parseSlashCommand('/browser open docs')?.name, 'browser')
})

test('parseSlashCommand ignores unknown commands and plain text', () => {
  assert.equal(parseSlashCommand('/deploy now'), null)
  assert.equal(parseSlashCommand('goal ship it'), null)
  assert.equal(parseSlashCommand(''), null)
  assert.equal(parseSlashCommand('/goalline things'), null)
})

test('SLASH_COMMANDS exposes all five commands with usage', () => {
  assert.deepEqual(
    SLASH_COMMANDS.map((command) => command.name),
    ['goal', 'grill-me', 'schedule', 'browser', 'btw']
  )
  for (const command of SLASH_COMMANDS) {
    assert.match(command.usage, new RegExp(`^/${command.name}`))
    assert.ok(command.summary.length > 10)
  }
})

test('parseRollbackRequest recognises conversational rollback requests only', () => {
  for (const phrase of [
    'rollback one',
    'Roll back one please.',
    'rollback 1',
    'rollback one change',
    'rollback the last edit',
    'revert last assistant change',
    'undo latest checkpoint',
    'can you rollback one?',
    '/rollback',
    '/rollback one'
  ]) {
    assert.equal(parseRollbackRequest(phrase), true, phrase)
  }
  for (const phrase of [
    '',
    'rollback one test file',
    'rollback the migration',
    'undo everything',
    'explain rollback one'
  ]) {
    assert.equal(parseRollbackRequest(phrase), false, phrase)
  }
})

test('parseScheduleArgs parses interval, daily and once schedules', () => {
  const every = parseScheduleArgs('every 30m run the tests', 1_000)
  assert.equal(every.ok, true)
  assert.deepEqual(every.schedule, { kind: 'interval', everyMinutes: 30 })
  assert.equal(every.prompt, 'run the tests')
  assert.equal(every.title, 'run the tests')

  const hours = parseScheduleArgs('every 2h check open PRs')
  assert.deepEqual(hours.schedule, { kind: 'interval', everyMinutes: 120 })

  const daily = parseScheduleArgs('daily 9:05 send standup notes')
  assert.deepEqual(daily.schedule, { kind: 'daily', time: '09:05' })
  assert.equal(daily.prompt, 'send standup notes')

  const once = parseScheduleArgs('in 2h review the queue', 1_000)
  assert.deepEqual(once.schedule, { kind: 'once', at: 1_000 + 120 * 60_000 })

  const at = parseScheduleArgs('at 2026-12-20T09:00 audit deps')
  assert.equal(at.ok, true)
  assert.equal(at.schedule?.kind, 'once')
  assert.equal((at.schedule as { at: number }).at, Date.parse('2026-12-20T09:00'))
})

test('parseScheduleArgs rejects bad durations, times and short prompts', () => {
  assert.equal(parseScheduleArgs('').ok, false)
  assert.equal(parseScheduleArgs('just do it soon').ok, false)
  assert.equal(parseScheduleArgs('every 0m x').ok, false)
  assert.equal(parseScheduleArgs('every 8d run the tests').ok, false)
  assert.equal(parseScheduleArgs('daily 25:00 send notes').ok, false)
  assert.equal(parseScheduleArgs('every 30m short').ok, false)
  assert.equal(parseScheduleArgs('at not-a-date do things').ok, false)
})

test('parseScheduleArgs truncates long titles', () => {
  const parsed = parseScheduleArgs(`every 1h ${'inspect logs '.repeat(10)}`)
  assert.equal(parsed.ok, true)
  assert.ok((parsed.title ?? '').length <= 52)
  assert.ok((parsed.title ?? '').endsWith('...'))
})
