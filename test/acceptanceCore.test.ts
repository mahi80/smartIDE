import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildAcceptanceMatrix,
  formatAcceptanceSummary,
  parseDesignRequirements,
  renderAcceptanceHtml
} from '../src/main/acceptanceCore.ts'
import { normalizeRequirementIds, parsePlanText } from '../src/shared/plan.ts'
import type { PlanInfo, PlanStepInfo, RunInfo, VerifyReport } from '../src/shared/types.ts'

const template = readFileSync('resources/design-template.md', 'utf8')
const seededDesign = readFileSync('resources/design.md', 'utf8')

test('parseDesignRequirements numbers FR/NFR/security/eval requirements with section citations', () => {
  const filled = template
    .replace('{{PLAN_PROMPT}}', 'Build a support bot')
    .replace(/^(\s*-\s*FR-\d+:)\s*$/gm, '$1 Answer a supported question with citations')
    .replace(/^(\s*-\s*NFR-\d+ Performance \(proposed target or brief value\):)\s*$/gm, '$1 p95 under 2 seconds')
    .replace(/^(\s*-\s*NFR-\d+ Reliability:)\s*$/gm, '$1 99.9% availability')
    .replace(/^(\s*-\s*NFR-\d+ Security and privacy:)\s*$/gm, '$1 PII redaction')
    .replace(/^(\s*-\s*NFR-\d+ Observability and cost:)\s*$/gm, '$1 traces and cost per request')
    .replace(/^(\s*-\s*Authentication and authorization \(roles, token policy\):)\s*$/gm, '$1 OIDC with RBAC')
    .replace(/^(\s*-\s*Input guardrails \(prompt injection, PII, allow-lists\):)\s*$/gm, '$1 Block prompt injection and redact PII')
    .replace(/^(\s*-\s*DeepEval metrics and thresholds \(proposed target or brief value\):)\s*$/gm, '$1 answer relevancy 0.85')
  const reqs = parseDesignRequirements(filled)
  assert.deepEqual(
    reqs.map((req) => req.id),
    ['SEC-1', 'SEC-2', 'EVAL-1', 'FR-1', 'FR-2', 'FR-3', 'NFR-1', 'NFR-2', 'NFR-3', 'NFR-4']
  )
  assert.equal(reqs[0].kind, 'security')
  assert.equal(reqs[0].section, '§5')
  assert.match(reqs[0].text, /OIDC with RBAC/)
  assert.match(reqs[0].text, /^Authentication and authorization/)
  assert.equal(reqs.find((req) => req.id === 'EVAL-1')?.section, '§6')
  assert.equal(reqs.find((req) => req.id === 'FR-1')?.kind, 'functional')
  assert.equal(reqs.find((req) => req.id === 'FR-1')?.section, '§12')
  assert.equal(reqs.find((req) => req.id === 'NFR-2')?.kind, 'non-functional')
  assert.equal(reqs.find((req) => req.id === 'NFR-2')?.section, '§13')
  assert.equal(reqs.find((req) => req.id === 'NFR-2')?.text, 'Reliability: 99.9% availability')
})

test('parseDesignRequirements skips unfilled template placeholders', () => {
  assert.deepEqual(parseDesignRequirements(template), [])
})

test('parseDesignRequirements reads explicit IDs from tables and prose', () => {
  const doc = [
    '# Loan copilot',
    '## 4. Security guardrails',
    '- SEC-1: Enforce row-level security',
    '- **SEC-2** Block prompt injection',
    '## 10. Evaluation',
    '- EVAL-1: Arithmetic fidelity 100%',
    '- ' + 'x'.repeat(20),
    '## 13. Non-functional requirements and sizing',
    '| Area | Target |',
    '| --- | --- |',
    '| Latency | p95 <= 5 min |',
    '| Cost | <= $2.50 per deal |'
  ].join('\n')
  const reqs = parseDesignRequirements(doc)
  assert.deepEqual(
    reqs.map((req) => `${req.id}:${req.section}`),
    ['SEC-1:§4', 'SEC-2:§4', 'EVAL-1:§10', 'NFR-1:§13', 'NFR-2:§13']
  )
  assert.equal(reqs.find((req) => req.id === 'NFR-1')?.text, 'Latency — p95 <= 5 min')
})

test('parseDesignRequirements extracts security, evaluation and NFR rows from the seeded design', () => {
  const reqs = parseDesignRequirements(seededDesign)
  const ids = reqs.map((req) => req.id)
  assert.ok(ids.includes('NFR-1'))
  assert.ok(ids.includes('SEC-1'))
  assert.ok(ids.includes('EVAL-1'))
  assert.equal(reqs.find((req) => req.id === 'NFR-1')?.kind, 'non-functional')
  assert.equal(reqs.find((req) => req.id === 'SEC-1')?.section, '§8.2')
  assert.ok(reqs.find((req) => req.id === 'EVAL-1')?.section.startsWith('§10'))
  assert.ok(reqs.every((req) => req.text.length > 8))
  assert.equal(new Set(ids).size, ids.length)
})

test('normalizeRequirementIds uppercases, dedupes and drops junk', () => {
  assert.deepEqual(normalizeRequirementIds(['fr-1', 'FR-1', 'nfr 2', 'SEC-1', 'bad', 42]), [
    'FR-1',
    'NFR-2',
    'SEC-1'
  ])
  assert.deepEqual(normalizeRequirementIds('FR-1, EVAL-2; FR-1'), ['FR-1', 'EVAL-2'])
})

test('parsePlanText parses declared requirement IDs and defaults to empty', () => {
  const plan = parsePlanText(
    JSON.stringify({
      title: 'Support bot',
      steps: [
        {
          id: 'rag',
          title: 'RAG',
          task: 'Build retrieval',
          requirements: ['fr-1', 'NFR-1', 'fr-1']
        },
        { id: 'eval', title: 'Eval', task: 'Add evals', requirementIds: 'EVAL-1, EVAL-2' },
        { id: 'ui', title: 'UI', task: 'Build UI' }
      ]
    }),
    'fallback'
  )
  assert.deepEqual(plan.steps[0].requirements, ['FR-1', 'NFR-1'])
  assert.deepEqual(plan.steps[1].requirements, ['EVAL-1', 'EVAL-2'])
  assert.deepEqual(plan.steps[2].requirements, [])
})

function step(
  id: string,
  label: string,
  title: string,
  requirements: string[],
  patch: Partial<PlanStepInfo> = {}
): PlanStepInfo {
  return {
    id,
    label,
    title,
    task: title,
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
    title: 'Support bot',
    goal: 'Build support bot',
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

function run(
  id: string,
  stepId: string,
  status: RunInfo['status'],
  patch: Partial<RunInfo> = {}
): RunInfo {
  return {
    id,
    title: stepId,
    task: stepId,
    root: '/repo',
    worktree: `/w/${stepId}`,
    branch: `b-${stepId}`,
    status,
    createdAt: 1,
    startedAt: 1,
    finishedAt: 2,
    error: null,
    changedFiles: [],
    summary: null,
    baseSha: 'abc',
    planId: 'p1',
    stepId,
    label: null,
    lastSteer: null,
    pendingApproval: null,
    merged: false,
    leadReview: false,
    reviewOf: null,
    ...patch
  }
}

function report(id: string, status: VerifyReport['status'], screenshots: string[] = []): VerifyReport {
  return {
    id,
    status,
    url: 'http://localhost:5173/',
    recipe: 'npm run dev',
    startedAt: 1,
    finishedAt: 2,
    checks: [],
    consoleErrors: [],
    failedRequests: [],
    screenshots,
    summary: status === 'passed' ? 'Verified in a headless browser.' : 'Verification skipped.'
  }
}

test('buildAcceptanceMatrix maps requirements to steps, files, tests, screenshots and status', () => {
  const doc = [
    '# Support bot',
    '## 4. Security guardrails',
    '- SEC-1: Enforce row-level security',
    '## 5. Evaluation',
    '- EVAL-1: Answer relevancy 0.85',
    '## 11. Functional requirements',
    '- FR-1: Answer questions with citations',
    '- FR-2: Escalate to a ticket',
    '- FR-3: Export a transcript',
    '## 12. Non-functional requirements',
    '- NFR-1 Performance: p95 under 2s'
  ].join('\n')
  const steps = [
    step('rag', '#2', 'RAG pipeline', ['FR-1', 'NFR-1'], {
      gate: {
        status: 'passed',
        attempts: 1,
        error: null,
        checks: [
          { name: 'test', status: 'passed', detail: 'ok' },
          { name: 'typecheck', status: 'passed', detail: 'ok' },
          { name: 'verify', status: 'passed', detail: 'Verified http://localhost:5173/' }
        ]
      }
    }),
    step('api', '#3', 'API', ['FR-2', 'SEC-1'], {
      gate: {
        status: 'passed',
        attempts: 1,
        error: null,
        checks: [{ name: 'test', status: 'passed', detail: 'ok' }]
      }
    }),
    step('eval', '#9', 'Evaluation', ['EVAL-1'], {
      status: 'running',
      gate: { status: 'running', attempts: 1, error: null, checks: [] }
    }),
    step('export', '#10', 'Export', ['FR-3'], {
      status: 'done',
      gate: {
        status: 'failed',
        attempts: 2,
        error: 'test failed',
        checks: [{ name: 'test', status: 'failed', detail: 'export test failed' }]
      }
    })
  ]
  const runs = [
    run('run-rag', 'rag', 'done', {
      changedFiles: [
        { path: 'src/rag/answer.py', status: 'A', staged: true },
        { path: 'tests/test_rag.py', status: 'A', staged: true }
      ],
      verification: report('run-rag', 'passed', ['01-initial.png', '02-interaction.png'])
    }),
    run('run-api', 'api', 'done', {
      changedFiles: [{ path: 'src/api/routes.py', status: 'M', staged: true }],
      verification: report('run-api', 'skipped')
    }),
    run('run-eval', 'eval', 'running'),
    run('run-export', 'export', 'done', {
      verification: report('run-export', 'failed')
    })
  ]
  const matrix = buildAcceptanceMatrix(doc, [plan(steps)], runs, 1000)
  assert.equal(matrix.total, 6)
  assert.equal(matrix.covered, 6)
  assert.equal(matrix.verified, 2)
  assert.equal(matrix.requirements.find((row) => row.requirementId === 'FR-1')?.status, 'verified')
  assert.equal(matrix.requirements.find((row) => row.requirementId === 'FR-2')?.status, 'tested')
  assert.equal(matrix.requirements.find((row) => row.requirementId === 'EVAL-1')?.status, 'in_progress')
  assert.equal(matrix.requirements.find((row) => row.requirementId === 'FR-3')?.status, 'failed')
  assert.equal(matrix.requirements.find((row) => row.requirementId === 'SEC-1')?.status, 'tested')
  assert.equal(matrix.requirements.find((row) => row.requirementId === '?')?.status, undefined)
  const fr1 = matrix.requirements.find((row) => row.requirementId === 'FR-1')!
  assert.equal(fr1.section, '§11')
  assert.deepEqual(fr1.steps[0].files, ['src/rag/answer.py', 'tests/test_rag.py'])
  assert.deepEqual(fr1.steps[0].screenshots, ['01-initial.png', '02-interaction.png'])
  assert.equal(fr1.steps[0].verifyId, 'run-rag')
  assert.equal(fr1.citation, 'Design §11 FR-1, implemented in step #2, test passing, demo verified')
  const fr2 = matrix.requirements.find((row) => row.requirementId === 'FR-2')!
  assert.equal(fr2.citation, 'Design §11 FR-2, implemented in step #3, test passing, demo not verified')
  assert.match(formatAcceptanceSummary(matrix), /Design §11 FR-1, implemented in step #2, test passing, demo verified/)
  assert.match(formatAcceptanceSummary(matrix), /Acceptance matrix \(6\/6 requirements covered/)
})

test('buildAcceptanceMatrix flags uncovered requirements, orphans and keeps legacy plans safe', () => {
  const doc = ['## 11. Functional requirements', '- FR-1: Do a thing'].join('\n')
  const legacy: PlanInfo = {
    ...plan([
      {
        ...step('old', '#1', 'Legacy', []),
        requirements: undefined
      }
    ])
  }
  const uncovered = buildAcceptanceMatrix(doc, [legacy], [])
  assert.equal(uncovered.requirements[0].status, 'uncovered')
  assert.equal(
    uncovered.requirements[0].citation,
    'Design §11 FR-1, not yet covered by a plan step'
  )
  const orphan = buildAcceptanceMatrix(doc, [
    plan([step('impl', '#1', 'Implement', ['FR-1', 'FR-99'])])
  ], [])
  assert.equal(orphan.total, 2)
  const orphanRow = orphan.requirements.find((row) => row.requirementId === 'FR-99')!
  assert.equal(orphanRow.orphan, true)
  assert.equal(orphanRow.status, 'implemented')
  assert.match(
    orphanRow.citation,
    /Plan FR-99, implemented in step #1, not yet verified/
  )
})

test('renderAcceptanceHtml escapes content and embeds screenshots when available', () => {
  const doc = ['## 11. Functional requirements', '- FR-1: Handle <script> & quotes "x"'].join('\n')
  const steps = [
    step('rag', '#2', 'RAG <pipeline>', ['FR-1'], {
      gate: {
        status: 'passed',
        attempts: 1,
        error: null,
        checks: [{ name: 'test', status: 'passed', detail: 'ok' }]
      }
    })
  ]
  const runs = [
    run('run-rag', 'rag', 'done', {
      verification: report('run-rag', 'passed', ['01-initial.png'])
    })
  ]
  const matrix = buildAcceptanceMatrix(doc, [plan(steps)], runs, 1000)
  const html = renderAcceptanceHtml(matrix, 'Matrix', {
    'run-rag/01-initial.png': 'data:image/png;base64,AAAA'
  })
  assert.match(html, /Handle &lt;script&gt; &amp; quotes &quot;x&quot;/)
  assert.match(html, /RAG &lt;pipeline&gt;/)
  assert.match(html, /src="data:image\/png;base64,AAAA"/)
  assert.match(html, /Verified/)
  const noImage = renderAcceptanceHtml(matrix)
  assert.doesNotMatch(noImage, /<img/)
  assert.match(noImage, /01-initial\.png/)
})
