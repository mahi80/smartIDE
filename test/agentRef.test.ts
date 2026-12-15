import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isAgentAction,
  parseAgentRef,
  resolveAgentRuns,
  type LabeledRun
} from '../src/shared/agentRef.ts'

test('parseAgentRef accepts labels, agent forms, ranges and all', () => {
  assert.deepEqual(parseAgentRef('#3'), { all: false, labels: ['#3'] })
  assert.deepEqual(parseAgentRef('#agent3'), { all: false, labels: ['#3'] })
  assert.deepEqual(parseAgentRef('agent 3'), { all: false, labels: ['#3'] })
  assert.deepEqual(parseAgentRef('  Agent   #10 '), { all: false, labels: ['#10'] })
  assert.deepEqual(parseAgentRef('agent1'), { all: false, labels: ['#1'] })
  assert.deepEqual(parseAgentRef('4'), { all: false, labels: ['#4'] })
  assert.deepEqual(parseAgentRef('#2-4'), { all: false, labels: ['#2', '#3', '#4'] })
  assert.deepEqual(parseAgentRef('#agent2 – 3'), { all: false, labels: ['#2', '#3'] })
  assert.deepEqual(parseAgentRef('#2'), { all: false, labels: ['#2'] })
  assert.deepEqual(parseAgentRef('all'), { all: true, labels: [] })
  assert.deepEqual(parseAgentRef('ALL'), { all: true, labels: [] })
})

test('parseAgentRef rejects empty, unknown and out-of-range references', () => {
  for (const bad of ['', '   ', 'everyone', 'agent', '#0', '#11', 'agent 12', '#2-12', '#4-2', '#2-', '#x', '#2 foo']) {
    assert.equal(parseAgentRef(bad), null, `expected null for ${JSON.stringify(bad)}`)
  }
})

test('isAgentAction guards the control actions', () => {
  for (const action of ['steer', 'pause', 'resume', 'cancel', 'status']) {
    assert.equal(isAgentAction(action), true)
  }
  assert.equal(isAgentAction('stop'), false)
  assert.equal(isAgentAction(null), false)
  assert.equal(isAgentAction(3), false)
})

test('resolveAgentRuns maps labels to runs, preferring the plan and active runs', () => {
  const runs: LabeledRun[] = [
    { id: 'r3', label: '#3', planId: 'old', status: 'done' },
    { id: 'r2', label: '#2', planId: 'new', status: 'running' },
    { id: 'r1', label: '#1', planId: 'new', status: 'done' },
    { id: 'r4', label: '#1', planId: 'new', status: 'running' },
    { id: 'r5', label: null, planId: 'new', status: 'running' }
  ]
  const single = resolveAgentRuns(parseAgentRef('#1')!, runs, 'new')
  assert.deepEqual(
    single.targets.map((run) => run.id),
    ['r4']
  )
  assert.deepEqual(single.missing, [])

  const range = resolveAgentRuns(parseAgentRef('#1-3')!, runs, 'new')
  assert.deepEqual(
    range.targets.map((run) => run.id),
    ['r4', 'r2']
  )
  assert.deepEqual(range.missing, ['#3'])

  const all = resolveAgentRuns(parseAgentRef('all')!, runs, 'new')
  assert.deepEqual(
    all.targets.map((run) => run.id),
    ['r2', 'r4', 'r1']
  )

  const unscoped = resolveAgentRuns(parseAgentRef('#3')!, runs, null)
  assert.deepEqual(
    unscoped.targets.map((run) => run.id),
    ['r3']
  )
})
