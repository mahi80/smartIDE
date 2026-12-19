import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAcceptanceMatrix, renderAcceptanceHtml } from '../src/main/acceptanceCore.ts'
import {
  buildAcceptanceWalkthrough,
  buildWalkthroughMarkdown,
  frameFileName,
  isSafeRecordingId,
  normalizeWalkthroughRequirements,
  walkthroughFrameImageKey,
  walkthroughFrames,
  walkthroughTitle
} from '../src/shared/walkthroughCore.ts'
import type {
  AcceptanceWalkthrough,
  BrowserRecordingEvent,
  PlanInfo,
  PlanStepInfo
} from '../src/shared/types.ts'

const events: BrowserRecordingEvent[] = [
  { at: 1000, kind: 'tab', detail: 'recording started (none)' },
  {
    at: 2500,
    kind: 'navigate',
    url: 'http://localhost:5173/actions',
    title: 'Actions Demo',
    artifact: 'C:\\repo\\.smartide\\artifacts\\walkthroughs\\rec-abc\\01-navigate.png'
  },
  {
    at: 4000,
    kind: 'action',
    url: 'http://localhost:5173/actions',
    title: 'Actions Demo',
    detail: 'click button#greet',
    artifact: '/repo/.smartide/artifacts/walkthroughs/rec-abc/02-action.png'
  },
  {
    at: 4200,
    kind: 'action',
    url: 'http://localhost:5173/actions',
    detail: 'click button#greet again',
    artifact: '/repo/.smartide/artifacts/walkthroughs/rec-abc/01-navigate.png'
  },
  { at: 4300, kind: 'download', url: 'http://localhost:5173/report.txt', detail: 'report.txt' }
]

function walkthrough(overrides: Partial<AcceptanceWalkthrough> = {}): AcceptanceWalkthrough {
  const built = buildAcceptanceWalkthrough({
    id: 'rec-abc',
    root: '/repo',
    startedAt: 1000,
    endedAt: 5000,
    events,
    requirements: ['fr-1', 'FR-2', 'NFR-1'],
    artifact: '/repo/.smartide/artifacts/walkthroughs/rec-abc/walkthrough.md'
  })
  return { ...built, ...overrides }
}

function step(
  id: string,
  label: string,
  requirements: string[],
  patch: Partial<PlanStepInfo> = {}
): PlanStepInfo {
  return {
    id,
    label,
    title: `Step ${label}`,
    task: `Step ${label}`,
    designRef: '',
    requirements,
    owns: [],
    dependsOn: [],
    status: 'done',
    runId: `run-${id}`,
    worktree: `/w/${id}`,
    branch: `b-${id}`,
    baseSha: 'abc',
    ...patch
  }
}

function plan(steps: PlanStepInfo[]): PlanInfo {
  return {
    id: 'p1',
    title: 'Plan',
    goal: 'Goal',
    root: '/repo',
    status: 'done',
    steps,
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    checkpoint: 'file',
    autoApprove: true,
    error: null,
    merged: false
  }
}

test('walkthroughCore validates recording ids, frame names, requirements and frames', () => {
  assert.equal(isSafeRecordingId('rec-abc123-dead'), true)
  assert.equal(isSafeRecordingId('../rec-abc'), false)
  assert.equal(isSafeRecordingId('rec-abc/../x'), false)
  assert.equal(isSafeRecordingId('rec-ABC'), false)
  assert.deepEqual(normalizeWalkthroughRequirements(['fr-1', 'FR-1', 'nfr 2', 'bad', 'sec-1']), [
    'FR-1',
    'NFR-2',
    'SEC-1'
  ])
  assert.equal(frameFileName(3, 'action'), '03-action.png')
  const frames = walkthroughFrames(events)
  assert.equal(frames.length, 3)
  assert.deepEqual(
    frames.map((frame) => [frame.index, frame.name, frame.kind]),
    [
      [1, '01-navigate.png', 'navigate'],
      [2, '02-action.png', 'action'],
      [3, '03-01-navigate.png', 'action']
    ]
  )
  assert.equal(frames[1].detail, 'click button#greet')
  assert.equal(walkthroughTitle(events, 1000), 'Actions Demo')
  assert.equal(
    walkthroughTitle([{ at: 1, kind: 'navigate', url: 'https://example.com/x', title: 'New tab' }], 1000),
    'example.com'
  )
})

test('buildWalkthroughMarkdown renders a timeline with requirements and frame images', () => {
  const walk = walkthrough()
  const markdown = buildWalkthroughMarkdown({
    id: walk.id,
    title: walk.title,
    root: walk.root,
    startedAt: walk.startedAt,
    endedAt: walk.endedAt,
    requirements: walk.requirements,
    events,
    frames: walk.frames,
    linkFor: (frame) => `frames/${frame.name}`
  })
  assert.match(markdown, /^# Browser walkthrough: Actions Demo/)
  assert.match(markdown, /- Requirements: `FR-1`, `FR-2`, `NFR-1`/)
  assert.match(markdown, /- Events: 5 · URLs: 2 · Frames: 3/)
  assert.match(markdown, /### 2\. \+2s · navigate/)
  assert.match(markdown, /- URL: `http:\/\/localhost:5173\/actions`/)
  assert.match(markdown, /!\[02-action\.png\]\(frames\/02-action\.png\)/)
  assert.match(markdown, /click button#greet/)
})

test('walkthroughs promote uncovered and implemented Acceptance rows to walked and cite frames', () => {
  const doc = [
    '## 11. Functional requirements',
    '- FR-1: Walked without a plan step',
    '- FR-2: Implemented and walked',
    '- FR-3: Verified remains verified',
    '- FR-4: Failed remains failed',
    '- FR-5: Untouched'
  ].join('\n')
  const steps = [
    step('impl', '#2', ['FR-2']),
    step('verified', '#3', ['FR-3'], {
      gate: {
        status: 'passed',
        attempts: 1,
        error: null,
        checks: [{ name: 'test', status: 'passed', detail: 'ok' }]
      },
      runId: 'run-verified'
    }),
    step('failed', '#4', ['FR-4'], {
      gate: { status: 'failed', attempts: 1, error: 'boom', checks: [] }
    })
  ]
  const runs = [
    {
      id: 'run-verified',
      title: 'verified',
      task: 'verified',
      root: '/repo',
      worktree: '/w/verified',
      branch: 'b-verified',
      status: 'done' as const,
      createdAt: 1,
      startedAt: 1,
      finishedAt: 2,
      error: null,
      changedFiles: [],
      summary: null,
      baseSha: 'abc',
      planId: 'p1',
      stepId: 'verified',
      label: null,
      lastSteer: null,
      pendingApproval: null,
      merged: false,
      leadReview: false,
      reviewOf: null,
      verification: {
        id: 'run-verified',
        status: 'passed' as const,
        url: 'http://localhost',
        recipe: 'npm run dev',
        startedAt: 1,
        finishedAt: 2,
        checks: [],
        consoleErrors: [],
        failedRequests: [],
        screenshots: [],
        summary: 'ok'
      }
    }
  ]
  const walk = walkthrough({ requirements: ['FR-1', 'FR-2', 'FR-3', 'FR-4'] })
  const matrix = buildAcceptanceMatrix(doc, [plan(steps)], runs, 5000, [walk])
  const byId = (id: string) => matrix.requirements.find((row) => row.requirementId === id)!
  assert.equal(byId('FR-1').status, 'walked')
  assert.equal(byId('FR-1').walkthroughs?.length, 1)
  assert.equal(
    byId('FR-1').citation,
    'Design §11 FR-1, browser walkthrough "Actions Demo" captured (3 frames, 2 URLs)'
  )
  assert.equal(byId('FR-2').status, 'walked')
  assert.equal(
    byId('FR-2').citation,
    'Design §11 FR-2, implemented in step #2, browser walkthrough "Actions Demo" captured (3 frames, 2 URLs)'
  )
  assert.equal(byId('FR-3').status, 'verified')
  assert.match(byId('FR-3').citation, /demo verified, browser walkthrough "Actions Demo" captured/)
  assert.equal(byId('FR-4').status, 'failed')
  assert.equal(byId('FR-5').status, 'uncovered')
  assert.equal(matrix.verified, 1)
  assert.equal(matrix.walked, 2)
  assert.equal(matrix.covered, 4)
  assert.match(matrix.summary, /1 verified · 2 walked · 1 failing/)

  const html = renderAcceptanceHtml(matrix, 'Matrix', {
    [walkthroughFrameImageKey(walk.id, '01-navigate.png')]: 'data:image/png;base64,FRAME'
  })
  assert.match(html, /src="data:image\/png;base64,FRAME"/)
  assert.match(html, /badge walked">Walked/)
  assert.match(html, /Walkthrough: Actions Demo/)
  assert.match(html, /3 frames · 2 URLs · FR-1, FR-2, FR-3, FR-4/)
  assert.match(html, /01-navigate\.png/)
  assert.match(html, /click button#greet/)
  const labelsOnly = renderAcceptanceHtml(matrix)
  assert.doesNotMatch(labelsOnly, /<img/)
  assert.match(labelsOnly, /01-navigate\.png/)
})
