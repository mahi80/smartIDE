import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRunMemory } from '../src/main/designBriefCore.ts'
import type { PlanInfo, PlanStepInfo, RunInfo } from '../src/shared/types.ts'

function step(overrides: Partial<PlanStepInfo>): PlanStepInfo {
  return {
    id: 'step-1',
    label: '#1',
    title: 'Add notes API',
    task: 'Add notes API with search',
    designRef: '3. Requirements',
    owns: ['notes.py'],
    dependsOn: [],
    status: 'done',
    runId: 'run-1',
    worktree: null,
    branch: null,
    baseSha: null,
    ...overrides
  }
}

function run(overrides: Partial<RunInfo>): RunInfo {
  return {
    id: 'run-1',
    title: 'Add notes API with search',
    task: 'Add notes API with search',
    root: 'C:/work/notes',
    worktree: 'C:/data/runs/run-1/notes',
    branch: 'smartide/run-1',
    status: 'done',
    createdAt: 1,
    startedAt: 1,
    finishedAt: 2,
    error: null,
    changedFiles: [{ path: 'notes.py', status: 'M', staged: false }],
    summary: 'Step complete.',
    baseSha: null,
    planId: 'plan-1',
    stepId: 'step-1',
    label: '#1',
    lastSteer: null,
    pendingApproval: null,
    merged: false,
    leadReview: false,
    reviewOf: null,
    ...overrides
  }
}

test('buildRunMemory summarizes plans, step runs, files and approvals', () => {
  const plan: PlanInfo = {
    id: 'plan-1',
    title: 'Add notes service with search and tests',
    goal: 'Add notes',
    root: 'C:/work/notes',
    status: 'done',
    steps: [
      step({}),
      step({
        id: 'step-2',
        label: '#2',
        title: 'Add notes tests',
        status: 'running',
        runId: 'run-2',
        dependsOn: ['step-1']
      })
    ],
    createdAt: 1,
    updatedAt: 3,
    revision: 1,
    checkpoint: 'file',
    autoApprove: false,
    error: null,
    merged: false
  }
  const runs = [
    run({}),
    run({
      id: 'run-2',
      title: 'Add notes tests',
      status: 'running',
      finishedAt: null,
      changedFiles: [{ path: 'test_notes.py', status: 'A', staged: false }],
      summary: null,
      pendingApproval: { id: 'approval-1', command: 'pytest -q', cwd: 'C:/data/runs/run-2/notes' }
    }),
    run({
      id: 'run-3',
      title: 'Standalone cleanup',
      planId: null,
      stepId: null,
      label: null,
      status: 'paused',
      changedFiles: [{ path: 'README.md', status: 'M', staged: false }]
    })
  ]

  const memory = buildRunMemory([plan], runs)
  assert.match(memory, /Background agent memory/)
  assert.match(memory, /Plan "Add notes service with search and tests" \(done, 1\/2 steps done\)/)
  assert.match(memory, /#1 \[done\] Add notes API — run done, files: notes\.py/)
  assert.match(memory, /#2 \[running\] Add notes tests — run running, files: test_notes\.py, waiting for approval: pytest -q/)
  assert.match(memory, /Run "Standalone cleanup" \(paused/)
  assert.ok(memory.length <= 2_600)
})

test('buildRunMemory stays empty when nothing has run', () => {
  assert.equal(buildRunMemory([], []), '')
})
