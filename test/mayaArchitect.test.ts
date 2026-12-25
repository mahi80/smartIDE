import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  auditWorkspace,
  emptyArchitectState,
  isSecretPath,
  sanitizeMemoryText,
  summarizeArchitect
} from '../src/main/mayaArchitect.ts'
import type {
  MayaArchitectFinding,
  PlanInfo,
  PlanStepInfo,
  RunInfo,
  VerifyReport
} from '../src/shared/types.ts'

const NOW = 2_000_000_000_000

function step(id: string, requirements: string[], patch: Partial<PlanStepInfo> = {}): PlanStepInfo {
  return {
    id,
    label: id,
    title: `Step ${id}`,
    task: `Do ${id}`,
    designRef: '',
    requirements,
    owns: [],
    dependsOn: [],
    status: 'done',
    runId: null,
    worktree: null,
    branch: null,
    baseSha: null,
    ...patch
  }
}

function plan(steps: PlanStepInfo[], patch: Partial<PlanInfo> = {}): PlanInfo {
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
    merged: false,
    ...patch
  }
}

function run(id: string, patch: Partial<RunInfo> = {}): RunInfo {
  return {
    id,
    title: `Run ${id}`,
    task: `Do ${id}`,
    root: '/repo',
    worktree: null,
    branch: null,
    status: 'done',
    createdAt: 1,
    startedAt: 1,
    finishedAt: 2,
    error: null,
    changedFiles: [],
    summary: null,
    baseSha: null,
    planId: null,
    stepId: null,
    label: null,
    lastSteer: null,
    pendingApproval: null,
    merged: false,
    leadReview: false,
    reviewOf: null,
    ...patch
  }
}

function verify(id: string, status: VerifyReport['status'], patch: Partial<VerifyReport> = {}): VerifyReport {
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
    screenshots: [],
    summary: `verification ${status}`,
    ...patch
  }
}

function audit(overrides: Partial<Parameters<typeof auditWorkspace>[0]> = {}) {
  return auditWorkspace({
    root: '/repo',
    now: NOW,
    designText: '',
    plans: [],
    runs: [],
    ...overrides
  })
}

function finding(overrides: Partial<MayaArchitectFinding> = {}): MayaArchitectFinding {
  return {
    id: 'find_1',
    checkKey: 'run-failed:r1',
    severity: 'high',
    title: 'Run failed',
    detail: 'boom',
    recommendation: 'Fix it',
    status: 'open',
    evidence: [],
    createdAt: 1,
    updatedAt: 2,
    ...overrides
  }
}

test('isSecretPath flags key and credential files but not examples or public keys', () => {
  for (const path of [
    '.env',
    'config/.env.production',
    'keys/server.pem',
    'certs/tls.key',
    'secrets/service-account.json',
    'home/.ssh/id_rsa',
    'license/license.json',
    'android/release.jks',
    'C:\\repo\\.npmrc'
  ]) {
    assert.equal(isSecretPath(path), true, path)
  }
  for (const path of [
    '.env.example',
    '.env.sample',
    'config/.env.template',
    'keys/id_rsa.pub',
    'src/env.ts',
    'docs/credentials.md',
    'README.md'
  ]) {
    assert.equal(isSecretPath(path), false, path)
  }
})

test('sanitizeMemoryText redacts credentials and tokens', () => {
  const clean = sanitizeMemoryText(
    'postgres://user:secret@db.example.com/app sk-ant-abcdef123456789 ghp_abcdefgh12345678 Authorization: Bearer abcdef123456 api_key=topsecret password: hunter2'
  )
  assert.doesNotMatch(clean, /secret@/)
  assert.match(clean, /postgres:\/\/\[redacted\]@db\.example\.com/)
  assert.doesNotMatch(clean, /sk-ant-/)
  assert.doesNotMatch(clean, /ghp_/)
  assert.doesNotMatch(clean, /abcdef123456/)
  assert.doesNotMatch(clean, /topsecret/)
  assert.doesNotMatch(clean, /hunter2/)
  assert.ok(sanitizeMemoryText('a'.repeat(900), 100).length <= 100)
})

test('a clean workspace produces no findings', () => {
  assert.deepEqual(audit(), [])
})

test('a secret file changed by an agent run is a critical finding', () => {
  const drafts = audit({
    runs: [
      run('r1', {
        status: 'done',
        changedFiles: [
          { path: 'src/app.ts', status: 'modified', staged: false },
          { path: '.env', status: 'modified', staged: false }
        ]
      })
    ]
  })
  const critical = drafts.filter((draft) => draft.severity === 'critical')
  assert.equal(critical.length, 1)
  assert.equal(critical[0].checkKey, 'secret-file-risk')
  assert.match(critical[0].detail, /\.env/)
  assert.match(critical[0].recommendation, /rotate/i)
  assert.equal(drafts[0].severity, 'critical')
})

test('failed runs, verification, plans and step gates are high findings', () => {
  const drafts = audit({
    plans: [
      plan(
        [
          step('s1', ['FR-1'], {
            status: 'failed',
            gate: {
              status: 'failed',
              attempts: 2,
              error: null,
              checks: [
                { name: 'test', status: 'failed', detail: '2 tests failed' },
                { name: 'typecheck', status: 'passed', detail: 'ok' }
              ]
            }
          })
        ],
        { id: 'p1' }
      ),
      plan([], { id: 'p2', status: 'failed', error: 'gate crashed' }),
      plan([], { id: 'p3', status: 'interrupted' })
    ],
    runs: [
      run('r1', { status: 'failed', error: 'agent crashed' }),
      run('r2', { status: 'done', verification: verify('v1', 'failed') })
    ]
  })
  const byKey = new Map(drafts.map((draft) => [draft.checkKey, draft]))
  assert.equal(byKey.get('run-failed:r1')?.severity, 'high')
  assert.equal(byKey.get('run-verify:r2')?.severity, 'high')
  assert.equal(byKey.get('plan-failed:p2')?.severity, 'high')
  assert.equal(byKey.get('plan-interrupted:p3')?.severity, 'medium')
  assert.equal(byKey.get('step-gate:p1:s1')?.severity, 'high')
  assert.match(byKey.get('step-gate:p1:s1')?.detail ?? '', /2 tests failed/)
  assert.equal(byKey.get('step-failed:p1:s1')?.severity, 'high')
})

test('guided builds require approval only after local setup, independent of worker scheduling', () => {
  const build = plan([], {
    status: 'running',
    team: { mode: 'business', answers: ['private answer'], brief: {
      checkpoints: ['private checkpoint'], questions: ['private question'], summary: 'private summary',
      outcomes: [], risks: [], roles: ['qa'], parallel: 1
    } }
  })
  const check = () => audit({ plans: [build] }).find((item) => item.checkKey === 'team-checkpoint:p1')
  assert.equal(check(), undefined)
  build.delivery = { versionId: 'v1', planId: 'source', version: 'v1', buildNumber: 2, directory: 'builds/b2',
    baseSha: 'a'.repeat(40), target: 'main', branch: 'candidate', leadReview: true }
  const waiting = check()
  assert.ok(waiting?.mandatory)
  assert.equal(waiting.severity, 'high')
  assert.match(waiting.title, /Build 2.*approval/)
  assert.match(waiting.detail, /local setup.*no workers/i)
  assert.match(waiting.recommendation, /Design → Final plan → Builds.*approve or request changes/)
  assert.doesNotMatch(JSON.stringify(waiting), /private/)
  build.delivery.hold = true
  assert.deepEqual(check(), waiting)
  for (const approved of [true, false]) {
    build.delivery.teamDecision = { approved, at: NOW }
    assert.equal(check(), undefined)
  }
  delete build.delivery.teamDecision
  for (const status of ['draft', 'interrupted', 'cancelled', 'failed', 'done'] as const) {
    build.status = status
    assert.equal(check(), undefined)
  }
  build.status = 'running'
  build.team!.brief.checkpoints = []
  assert.equal(check(), undefined)
  delete build.team
  assert.equal(check(), undefined)
})

test('work without a design document is high; substantial design without ids is medium', () => {
  const missing = audit({ plans: [plan([step('s1', [])])] })
  assert.equal(missing.find((draft) => draft.checkKey === 'design-missing')?.severity, 'high')

  const noIds = audit({ designText: 'We will build a support bot with a queue and a worker. '.repeat(6) })
  assert.equal(noIds.find((draft) => draft.checkKey === 'design-no-requirements')?.severity, 'medium')
})

test('design requirements not planned yet are a medium finding', () => {
  const drafts = audit({ designText: '## Requirements\n- FR-1: Answer questions\n- FR-2: Escalate\n' })
  const notPlanned = drafts.find((draft) => draft.checkKey === 'design-not-planned')
  assert.equal(notPlanned?.severity, 'medium')
  assert.deepEqual(notPlanned?.evidence, ['FR-1', 'FR-2'])
})

test('uncovered, orphan and failing requirements are detected from plan steps', () => {
  const designText = ['## Requirements', '- FR-1: Answer questions', '- FR-2: Escalate to a ticket'].join('\n')
  const uncovered = audit({
    designText,
    plans: [plan([step('s1', ['FR-1'])])]
  })
  assert.equal(uncovered.find((draft) => draft.checkKey === 'requirements-uncovered')?.severity, 'high')
  assert.match(uncovered.find((draft) => draft.checkKey === 'requirements-uncovered')?.detail ?? '', /FR-2/)

  const orphan = audit({
    designText,
    plans: [plan([step('s1', ['FR-1', 'FR-2', 'FR-9'])])]
  })
  const orphanFinding = orphan.find((draft) => draft.checkKey === 'orphan-requirements')
  assert.equal(orphanFinding?.severity, 'high')
  assert.equal(orphanFinding?.mandatory, true)
  assert.equal(orphanFinding?.compliance, true)
  assert.match(orphanFinding?.detail ?? '', /FR-9/)

  const failing = audit({
    designText,
    plans: [plan([step('s1', ['FR-1', 'FR-2'], { status: 'failed' })])],
    runs: [run('r1', { status: 'failed', planId: 'p1', stepId: 's1', error: 'tests failed' })]
  })
  assert.equal(failing.find((draft) => draft.checkKey === 'requirements-failing')?.severity, 'high')
})

test('code-changing runs without tests and browser errors are medium findings', () => {
  const drafts = audit({
    runs: [
      run('r1', {
        title: 'Implement feature',
        status: 'done',
        changedFiles: [{ path: 'src/feature.ts', status: 'modified', staged: false }]
      }),
      run('r2', {
        title: 'Feature with tests',
        status: 'done',
        changedFiles: [
          { path: 'src/other.ts', status: 'modified', staged: false },
          { path: 'test/other.test.ts', status: 'added', staged: false }
        ]
      })
    ],
    browser: { consoleErrors: 2, networkFailures: 1 }
  })
  assert.equal(drafts.find((draft) => draft.checkKey === 'tests-not-updated:r1')?.severity, 'medium')
  assert.equal(drafts.find((draft) => draft.checkKey === 'tests-not-updated:r2'), undefined)
  const browser = drafts.find((draft) => draft.checkKey === 'browser-errors')
  assert.equal(browser?.severity, 'medium')
  assert.match(browser?.detail ?? '', /2 console errors and 1 failed network request/)
})

test('draft removals, missing asks, plan references and acceptance gaps are mandatory', () => {
  const designText = '## Requirements\n- FR-1: Sign in\n- SEC-1: Protect user data'
  const surface = {
    root: '/repo', ready: true, designDirty: true, designDraft: 'FR-1: Sign in',
    planPrompt: 'Cover FR-1, sec-8, SEC-8 and EVAL-1.9',
    askCoverage: {
      sources: ['plan'], keyRequirements: [{ text: 'Show totals', source: 'plan', evidence: '', covered: true }],
      requiredBehaviors: [{ text: 'Audit activity password=private-value', source: 'plan', evidence: '', covered: false }]
    },
    acceptance: {
      at: NOW, baseValid: true, total: 1, covered: 0, verified: 0, walked: 0, failed: 1, uncovered: 0, orphan: 0,
      rows: [{ requirementId: 'EVAL-3', kind: 'evaluation' as const, text: 'Check thresholds',
        status: 'failed' as const, covered: false, orphan: false }]
    }
  }
  const plans = [plan([step('s1', ['FR-1', 'SEC-1'])])]
  const drafts = audit({ designText, surface, plans })
  assert.deepEqual(drafts.map((draft) => draft.checkKey).sort(), [
    'asks-missing', 'draft-acceptance-gaps', 'draft-removes-requirements', 'plan-prompt-requirements-missing'
  ])
  assert.ok(drafts.every((draft) => draft.mandatory && draft.compliance && draft.severity === 'high'))
  assert.deepEqual(drafts.find((draft) => draft.checkKey === 'plan-prompt-requirements-missing')?.evidence, ['SEC-8', 'EVAL-1.9'])
  assert.doesNotMatch(JSON.stringify(drafts), /private-value|Show totals/)
  for (const patch of [{ ready: false }, { root: '/other' }, { busy: true }]) {
    assert.deepEqual(audit({ designText, plans, surface: { ...surface, ...patch } }), [])
  }
  assert.deepEqual(audit({ designText, plans, surface: {
    designDraft: '', designDirty: false, acceptance: { ...surface.acceptance, baseValid: false }
  } }), [])
})

test('ordinary missing asks are mandatory but not compliance-sensitive; empty plans cannot hide gaps', () => {
  const drafts = audit({
    designText: 'FR-1: Display totals', plans: [plan([])],
    askCoverage: { sources: [], keyRequirements: [{ text: 'Display chart', covered: false, source: 'plan', evidence: '' }], requiredBehaviors: [] }
  })
  const asks = drafts.find((item) => item.checkKey === 'asks-missing')
  assert.equal(asks?.mandatory, true)
  assert.equal(asks?.compliance, false)
  assert.equal(drafts.find((item) => item.checkKey === 'requirements-uncovered')?.mandatory, true)
})

test('summarizeArchitect derives verdicts from open findings', () => {
  const clean = summarizeArchitect([], NOW)
  assert.equal(clean.verdict, 'clear')
  assert.equal(clean.openCount, 0)

  const watch = summarizeArchitect(
    [finding({ severity: 'medium' }), finding({ id: 'f2', checkKey: 'x', status: 'resolved' })],
    NOW
  )
  assert.equal(watch.verdict, 'watch')
  assert.equal(watch.openCount, 1)

  const concern = summarizeArchitect([finding({ severity: 'high' }), finding({ id: 'f2', severity: 'low' })], NOW)
  assert.equal(concern.verdict, 'concern')
  assert.equal(concern.findings.length, 2)
  assert.equal(concern.findings[0].severity, 'high')

  const critical = summarizeArchitect(
    [finding({ severity: 'high' }), finding({ id: 'f2', severity: 'critical', title: 'Secret leaked' })],
    NOW
  )
  assert.equal(critical.verdict, 'critical')
  assert.match(critical.summary, /Secret leaked/)
  assert.equal(emptyArchitectState().lastCheckedAt, null)
})
