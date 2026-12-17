import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeNextRun,
  describeSchedule,
  normalizeSchedule,
  validateAutomationInput
} from '../src/shared/automationCore.ts'

test('normalizeSchedule validates each schedule kind', () => {
  assert.deepEqual(normalizeSchedule({ kind: 'interval', everyMinutes: 15 }), { kind: 'interval', everyMinutes: 15 })
  assert.deepEqual(normalizeSchedule({ kind: 'daily', time: '9:05' }), { kind: 'daily', time: '09:05' })
  assert.deepEqual(normalizeSchedule({ kind: 'once', at: 5000 }), { kind: 'once', at: 5000 })
  assert.throws(() => normalizeSchedule({ kind: 'interval', everyMinutes: 0 }), /Interval/)
  assert.throws(() => normalizeSchedule({ kind: 'interval', everyMinutes: 999999 }), /Interval/)
  assert.throws(() => normalizeSchedule({ kind: 'daily', time: '25:00' }), /24-hour/)
  assert.throws(() => normalizeSchedule({ kind: 'daily', time: 'noon' }), /HH:MM/)
  assert.throws(() => normalizeSchedule({ kind: 'once', at: 0 }), /date and time/)
  assert.throws(() => normalizeSchedule({ kind: 'weekly' }), /interval, daily or once/)
})

test('computeNextRun handles interval catch-up and once', () => {
  const schedule = { kind: 'interval', everyMinutes: 10 } as const
  const now = 1_000_000
  assert.equal(computeNextRun(schedule, now, null), now + 600_000)
  assert.equal(computeNextRun(schedule, now, now - 120_000), now + 480_000)
  // Last run long ago: next slot must still be in the future and aligned to the interval.
  const next = computeNextRun(schedule, now, now - 3_600_000) as number
  assert.ok(next > now)
  assert.equal((next - (now - 3_600_000)) % 600_000, 0)
  assert.equal(computeNextRun({ kind: 'once', at: now + 5000 }, now, null), now + 5000)
  assert.equal(computeNextRun({ kind: 'once', at: now - 5000 }, now, null), now - 5000)
  assert.equal(computeNextRun({ kind: 'once', at: now - 5000 }, now, now - 1000), null)
})

test('computeNextRun handles daily times in local time', () => {
  const schedule = { kind: 'daily', time: '09:30' } as const
  const morning = new Date(2026, 0, 5, 8, 0, 0).getTime()
  const expectedToday = new Date(2026, 0, 5, 9, 30, 0).getTime()
  assert.equal(computeNextRun(schedule, morning, null), expectedToday)
  const evening = new Date(2026, 0, 5, 20, 0, 0).getTime()
  assert.equal(computeNextRun(schedule, evening, null), new Date(2026, 0, 6, 9, 30, 0).getTime())
  const ranToday = new Date(2026, 0, 5, 9, 30, 5).getTime()
  assert.equal(computeNextRun(schedule, ranToday, ranToday), new Date(2026, 0, 6, 9, 30, 0).getTime())
  assert.match(describeSchedule(schedule), /Daily at 09:30/)
})

test('describeSchedule formats intervals', () => {
  assert.equal(describeSchedule({ kind: 'interval', everyMinutes: 30 }), 'Every 30 min')
  assert.equal(describeSchedule({ kind: 'interval', everyMinutes: 60 }), 'Every 1 hour')
  assert.equal(describeSchedule({ kind: 'interval', everyMinutes: 120 }), 'Every 2 hours')
  assert.equal(describeSchedule({ kind: 'interval', everyMinutes: 2880 }), 'Every 2 days')
  assert.match(describeSchedule({ kind: 'once', at: Date.now() }), /^Once at /)
})

test('validateAutomationInput trims and validates fields', () => {
  const valid = validateAutomationInput({
    name: '  Nightly tests ',
    prompt: 'Run the test suite and summarize failures in one paragraph.',
    root: '/repo',
    schedule: { kind: 'interval', everyMinutes: 60 },
    subagent: ' reviewer ',
    model: 'anthropic:claude-x'
  })
  assert.equal(valid.name, 'Nightly tests')
  assert.equal(valid.enabled, true)
  assert.equal(valid.subagent, 'reviewer')
  assert.equal(valid.model, 'anthropic:claude-x')
  assert.throws(() => validateAutomationInput({ name: 'x', prompt: 'long enough prompt', root: '/r', schedule: { kind: 'interval', everyMinutes: 5 } }), /Name/)
  assert.throws(() => validateAutomationInput({ name: 'Nightly', prompt: 'short', root: '/r', schedule: { kind: 'interval', everyMinutes: 5 } }), /at least 8/)
  assert.throws(() => validateAutomationInput({ name: 'Nightly', prompt: 'long enough prompt', root: '', schedule: { kind: 'interval', everyMinutes: 5 } }), /project folder/)
})
