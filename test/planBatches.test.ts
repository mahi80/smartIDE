import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandPlanTasks, requestOutline } from '../src/main/planBatches.ts'

const steps = ['web', 'data', 'docs', 'qa'].map((id, index) => ({
  id, title: id, task: `Outline ${id}`, owns: [`${id}/`], requirements: [`FR-${index + 1}`],
  dependsOn: index ? ['web'] : []
}))
const contracts = [{ path: 'api.txt', summary: 'Report', content: 'GET /report' }]
const response = (value: unknown) => ({ text: JSON.stringify(value), truncated: false })
const cutoff = { text: '', truncated: true }
const outline = () => requestOutline(async () => response({ steps, contracts }), 'Reports')

test('a cut-off batch splits into single tasks and merges by ID without rewriting the outline', async () => {
  const draft = await outline()
  const calls: string[][] = []
  const result = await expandPlanTasks(draft, async (_, data) => {
    const ids = JSON.parse(data!.split('Requested IDs: ')[1]) as string[]
    calls.push(ids)
    if (ids.length > 1) return cutoff
    return response({ steps: [{ id: ids[0], task: `Implement ${ids[0]}`, owns: ['wrong'], dependsOn: [] }] })
  })
  assert.deepEqual(calls, [['web', 'data', 'docs'], ['web'], ['data'], ['docs'], ['qa']])
  assert.deepEqual(result.contracts, contracts)
  assert.deepEqual(result.steps, draft.steps.map((step) => ({ ...step, task: `Implement ${step.id}` })))
  assert.equal(draft.steps[0].task, 'Outline web')
})

test('rejects ambiguous outlines and stops after two outline cutoffs', async () => {
  for (const bad of [{ ...steps[0], id: 'data' }, { ...steps[0], dependsOn: ['qa'] }, { ...steps[0], task: '' }]) {
    await assert.rejects(requestOutline(async () => response({ steps: [bad, ...steps.slice(1)] }), 'Reports'), /outline/)
  }
  let calls = 0
  await assert.rejects(requestOutline(async () => { calls++; return cutoff }, 'Reports'), /output limit/)
  assert.equal(calls, 2)
})

test('never accepts missing, duplicate, unknown, empty or oversized details, or a cut-off final task', async () => {
  const draft = await outline()
  for (const bad of [[], [steps[0]], [steps[3]], [{ id: 'docs', task: ' ' }], [{ id: 'docs', task: 'a'.repeat(4001) }]]) {
    await assert.rejects(expandPlanTasks(draft, async () => response({ steps: [...steps.slice(0, 2), ...bad] })), /assignment/)
  }
  let calls = 0
  await assert.rejects(expandPlanTasks(draft, async () => ++calls === 1 ? response({ steps: steps.slice(0, 3) }) : cutoff), /output limit/)
  assert.equal(calls, 2)
})
