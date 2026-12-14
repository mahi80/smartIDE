import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PlanStepInfo, PlanStepStatus } from '../src/shared/types.ts'
import {
  derivePlanStatus,
  MAX_PLAN_STEPS,
  parsePlanText,
  planLayers,
  planProgress
} from '../src/shared/plan.ts'

function step(id: string, status: PlanStepStatus): PlanStepInfo {
  return {
    id,
    title: id,
    task: id,
    dependsOn: [],
    status,
    runId: null,
    worktree: null,
    branch: null,
    baseSha: null
  }
}

test('parsePlanText reads fenced JSON and normalizes ids and deps', () => {
  const text = [
    'Here is the plan:',
    '```json',
    JSON.stringify({
      title: 'Add export flow',
      steps: [
        { id: 'Step 1!', title: 'Scaffold export module', task: 'Create the file', dependsOn: [] },
        { id: 's2', title: 'Wire it up', task: 'Call the module', dependsOn: ['step1'] }
      ]
    }),
    '```'
  ].join('\n')
  const plan = parsePlanText(text, 'fallback')
  assert.equal(plan.title, 'Add export flow')
  assert.deepEqual(
    plan.steps.map((item) => item.id),
    ['step1', 's2']
  )
  assert.deepEqual(plan.steps[1].dependsOn, ['step1'])
})

test('parsePlanText drops forward deps, dedupes ids and caps steps', () => {
  const many = Array.from({ length: MAX_PLAN_STEPS + 3 }, (_, index) => ({
    id: 'dup',
    title: `Step ${index}`,
    task: `Do ${index}`
  }))
  many[0] = { ...many[0], id: 'first', title: 'First', task: 'Do first' }
  const text = JSON.stringify({
    steps: [
      { id: 'a', title: 'A', task: 'do a', dependsOn: ['b'] },
      { id: 'a', title: 'B', task: 'do b', dependsOn: [] },
      ...many
    ]
  })
  const plan = parsePlanText(text, 'fallback')
  assert.deepEqual(plan.steps[0].dependsOn, [])
  assert.equal(plan.steps[1].id, 's2')
  assert.equal(plan.steps.length, MAX_PLAN_STEPS)
  assert.equal(new Set(plan.steps.map((item) => item.id)).size, plan.steps.length)
})

test('parsePlanText rejects responses with fewer than two usable steps', () => {
  assert.throws(() => parsePlanText('{"steps":[{"id":"a","title":"A","task":"do a"}]}', 'x'))
  assert.throws(() => parsePlanText('no json here', 'x'))
})

test('parsePlanText falls back to the supplied title', () => {
  const plan = parsePlanText(
    '{"steps":[{"id":"a","title":"A","task":"do a"},{"id":"b","title":"B","task":"do b"}]}',
    'my title'
  )
  assert.equal(plan.title, 'my title')
})

test('planLayers groups independent steps and stops on cycles', () => {
  assert.deepEqual(
    planLayers([
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['a'] }
    ]),
    [['a'], ['b', 'c']]
  )
  assert.deepEqual(
    planLayers([
      { id: 'a', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['a'] }
    ]),
    []
  )
})

test('derivePlanStatus follows the lifecycle', () => {
  const statuses = (...list: PlanStepStatus[]) => list.map((status, index) => step(`s${index}`, status))
  assert.equal(derivePlanStatus(statuses('pending', 'pending'), false), 'draft')
  assert.equal(derivePlanStatus(statuses('done', 'running'), true), 'running')
  assert.equal(derivePlanStatus(statuses('done', 'interrupted'), true), 'interrupted')
  assert.equal(derivePlanStatus(statuses('done', 'done'), true), 'done')
  assert.equal(derivePlanStatus(statuses('done', 'failed'), true), 'failed')
  assert.equal(derivePlanStatus(statuses('cancelled', 'cancelled'), true), 'cancelled')
  assert.equal(derivePlanStatus(statuses('done', 'pending'), true), 'running')
})

test('planProgress counts completed steps', () => {
  assert.deepEqual(
    planProgress([step('a', 'done'), step('b', 'failed'), step('c', 'done')]),
    { done: 2, total: 3 }
  )
})
