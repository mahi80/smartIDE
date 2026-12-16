import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLeadReviewTask,
  LEAD_REVIEW_DIRECTIVE,
  leadRunTitle,
  shouldAutoLeadReview
} from '../src/main/leadCore.ts'
import type { RunInfo } from '../src/shared/types.ts'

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
    summary: 'Done.',
    baseSha: null,
    planId: null,
    stepId: null,
    label: null,
    lastSteer: null,
    pendingApproval: null,
    merged: false,
    leadReview: false,
    reviewOf: null,
    ...overrides
  }
}

test('lead directive covers ADR, blast radius, impact and the verdict format', () => {
  assert.match(LEAD_REVIEW_DIRECTIVE, /docs\/adr\//)
  assert.match(LEAD_REVIEW_DIRECTIVE, /docs\/decisions\//)
  assert.match(LEAD_REVIEW_DIRECTIVE, /ARCHITECTURE\.md/)
  assert.match(LEAD_REVIEW_DIRECTIVE, /Blast radius/)
  assert.match(LEAD_REVIEW_DIRECTIVE, /Impact on other code/)
  assert.match(LEAD_REVIEW_DIRECTIVE, /Verdict/)
  assert.match(LEAD_REVIEW_DIRECTIVE, /fix what you find directly in this worktree/)
})

test('buildLeadReviewTask carries the subject, steps and changed files', () => {
  const task = buildLeadReviewTask({
    title: 'Add notes service',
    goal: 'Ship searchable notes',
    task: 'Implement the notes API',
    steps: ['#1 — Add notes API', '#2 — Add tests'],
    changedFiles: ['notes.py', 'tests/test_notes.py']
  })
  assert.match(task, /^Team lead review: Add notes service/)
  assert.match(task, /Goal: Ship searchable notes/)
  assert.match(task, /authoring agent was asked: Implement the notes API/)
  assert.match(task, /#1 — Add notes API/)
  assert.match(task, /Changed files \(2\):/)
  assert.match(task, /- tests\/test_notes\.py/)
  assert.match(task, /blast radius/)
})

test('buildLeadReviewTask caps very long file lists', () => {
  const files = Array.from({ length: 45 }, (_, index) => `src/file-${index}.ts`)
  const task = buildLeadReviewTask({ title: 'Big change', changedFiles: files })
  assert.match(task, /Changed files \(45\):/)
  assert.match(task, /… 5 more/)
  assert.doesNotMatch(task, /src\/file-44\.ts/)
})

test('shouldAutoLeadReview only fires for finished standalone runs with changes', () => {
  assert.equal(shouldAutoLeadReview(run({})), true)
  assert.equal(shouldAutoLeadReview(run({ status: 'failed' })), false)
  assert.equal(shouldAutoLeadReview(run({ leadReview: true })), false)
  assert.equal(shouldAutoLeadReview(run({ planId: 'plan-1' })), false)
  assert.equal(shouldAutoLeadReview(run({ changedFiles: [] })), false)
})

test('leadRunTitle stays within the cap', () => {
  const title = leadRunTitle('a'.repeat(120))
  assert.ok(title.length <= 52)
  assert.match(title, /^Team lead review — /)
  assert.match(title, /…$/)
})
