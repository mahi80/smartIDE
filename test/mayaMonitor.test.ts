import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MayaMemoryStore } from '../src/main/mayaMemory.ts'
import { MayaMonitor } from '../src/main/mayaMonitor.ts'
import { IPC } from '../src/shared/ipc.ts'
import type { MayaLiveState, MayaSurfaceSnapshot, PlanInfo, PlanStepInfo, RunInfo } from '../src/shared/types.ts'

const ROOT = 'C:\\Workspace\\Monitor Demo'

function plan(patch: Partial<PlanInfo> = {}): PlanInfo {
  return {
    id: 'p1',
    title: 'Build chat',
    goal: 'Build chat',
    root: ROOT,
    status: 'done',
    steps: [],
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

function run(patch: Partial<RunInfo> = {}): RunInfo {
  return {
    id: 'r1',
    title: 'Add login',
    task: 'Add login',
    root: ROOT,
    worktree: null,
    branch: null,
    status: 'running',
    createdAt: 1,
    startedAt: 1,
    finishedAt: null,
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

test('monitor records events, audits findings, checkpoints memory and emits live state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-monitor-'))
  try {
    const memory = new MayaMemoryStore(join(dir, 'memory'))
    let design = ''
    let plans: PlanInfo[] = []
    let runs: RunInfo[] = []
    const emitted: MayaLiveState[] = []
    let now = 10_000
    const monitor = new MayaMonitor({
      memory,
      getRoot: () => ROOT,
      getDesign: () => design,
      getPlans: () => plans,
      getRuns: () => runs,
      emit: (state) => emitted.push(state),
      autoCheckpointMs: 60_000,
      now: () => now
    })

    const initial = await monitor.refresh('test')
    assert.equal(initial.architect.verdict, 'clear')
    assert.equal(initial.architect.lastCheckedAt, 10_000)
    assert.equal(initial.memory.episodes, 1)
    assert.equal(initial.memory.checkpoints, 0)
    assert.ok(emitted.length >= 1)

    design = '## Requirements\n- FR-1: Sign in\n- FR-2: Log out\n'
    now = 20_000
    const watch = await monitor.refresh('design')
    assert.equal(watch.architect.verdict, 'watch')
    assert.equal(watch.architect.findings.length, 1)
    assert.equal(watch.memory.checkpoints, 1)
    assert.ok(watch.recent.some((episode) => episode.title === 'Tech architect: 1 new finding'))

    plans = [
      plan({
        status: 'running',
        steps: [
          {
            id: 's1',
            label: 's1',
            title: 'Login',
            task: 'Login',
            designRef: '',
            requirements: ['FR-1', 'FR-2'],
            owns: [],
            dependsOn: [],
            status: 'running',
            runId: 'r1',
            worktree: null,
            branch: null,
            baseSha: null
          }
        ]
      })
    ]
    now = 30_000
    const resolved = await monitor.refresh('plan')
    assert.equal(resolved.architect.verdict, 'clear')
    assert.ok(resolved.recent.some((episode) => /resolved/i.test(episode.title)))

    now = 40_000
    runs = [run({ status: 'failed', error: 'tests failed', finishedAt: 40_000 })]
    monitor.observeIdeEvent(IPC.runsEvent, [{ type: 'status', run: run({ status: 'failed', error: 'tests failed' }) }])
    const failedRun = await monitor.refresh('run-failed')
    assert.equal(failedRun.architect.verdict, 'concern')
    assert.equal(failedRun.architect.findings[0].severity, 'high')
    assert.ok(failedRun.recent.some((episode) => /Run "Add login" failed/.test(episode.title)))

    now = 50_000
    const checkpointed = await monitor.checkpoint('manual', ROOT)
    assert.equal(checkpointed.memory.lastCheckpointLabel, 'Manual memory checkpoint')
    assert.equal(checkpointed.memory.lastCheckpointAt, 50_000)
    const checkpoints = await memory.listCheckpoints(ROOT, 10)
    assert.equal(checkpoints[0].label, 'Manual memory checkpoint')

    await monitor.recordRequest('Fix the login flow api_key=topsecretvalue', ROOT, 'Chat request', 'chat')
    // Drain the request refresh before opening a second DuckDB store on this file.
    const { recent: recorded } = await monitor.refresh('panel')
    assert.equal(recorded[0].title, 'Chat request')
    assert.doesNotMatch(recorded[0].detail, /topsecretvalue/)

    const context = await monitor.context(ROOT, 4000)
    assert.match(context, /DuckDB memory totals:/)
    assert.match(context, /Run "Add login" failed/)
    assert.match(context, /Semantic memory \(learned facts\):/)
    await monitor.dispose()

    // Reopen to prove DuckDB persisted everything across instances.
    const reopened = new MayaMemoryStore(join(dir, 'memory'))
    const stats = await reopened.stats(ROOT)
    assert.ok(stats.episodes >= 4)
    assert.ok(stats.semantic >= 2)
    assert.equal(stats.openFindings, 2)
    assert.ok(stats.checkpoints >= 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('surface diffs are scoped, coalesced, redacted and preserved until a reliable recheck', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-surface-'))
  const memory = new MayaMemoryStore(dir)
  const other = 'C:\\Workspace\\Elsewhere'
  let root: string | null = ROOT
  let now = 1000
  const saved = 'FR-1: Sign in'
  const createMonitor = () => new MayaMonitor({ memory, getRoot: () => root, getDesign: () => root === ROOT ? saved : '',
    getPlans: () => [], getRuns: () => [], emit: (state) => monitor.observeIdeEvent(IPC.mayaLiveState, [state]), now: () => now })
  let monitor = createMonitor()
  try {
    const ask = { text: 'Audit trail token=private-value', source: 'plan', evidence: 'private-value', covered: false }
    const row = { requirementId: 'SEC-2', kind: 'security' as const, text: 'private-value', status: 'uncovered' as const, covered: false, orphan: false }
    const acceptance = { at: now, baseValid: true, total: 1, covered: 0, verified: 0, walked: 0, failed: 0, uncovered: 1, orphan: 0, rows: [row] }
    const snapshot: MayaSurfaceSnapshot = {
      root, ready: true, at: now, designDirty: true, designDraft: 'SEC-2: private-value', designSavedChars: saved.length,
      planPrompt: 'SEC-2\nprivate-value', activeView: 'design', acceptance,
      askCoverage: { keyRequirements: [ask], requiredBehaviors: [], sources: ['token=private-value'] }
    }
    monitor.observeSurface({ ...snapshot, root: other })
    monitor.observeSurface({ ...snapshot, planPrompt: 'SEC-8' })
    monitor.observeSurface(snapshot)
    const first = await monitor.refresh('panel')
    assert.equal(first.surface.attachedAt, now)
    assert.equal(first.surface.designDirty, true)
    assert.deepEqual(first.surface.designRequirementIds, ['SEC-2'])
    assert.equal(first.surface.askMissing, 1)
    assert.equal(first.surface.planPromptLines, 2)
    assert.equal(first.surface.acceptanceUncovered, 1)
    assert.deepEqual(first.journey.filter((item) => item.action === 'prompt-edited').map((item) => item.stage), ['plan'])
    assert.equal(first.compliance.length, 4)
    assert.ok(first.compliance.every((item) => item.action === 'opened'))
    assert.doesNotMatch(JSON.stringify(first), /private-value|SEC-8/)
    now += 100
    monitor.observeSurface({ ...snapshot, at: now, busy: true, designDraft: '', planPrompt: '' })
    monitor.observeSurface({ ...snapshot, at: now, acceptance: { ...acceptance, at: now } })
    monitor.observeSurface({ ...snapshot, planPrompt: 'STALE SEC-8' })
    const repeat = await monitor.refresh('interval')
    assert.equal(repeat.memory.journey, first.memory.journey)
    assert.equal(repeat.memory.compliance, first.memory.compliance)
    assert.equal(repeat.memory.checkpoints, first.memory.checkpoints)

    now += 100
    monitor.observeSurface({ ...snapshot, at: now, designDraft: 'SEC-2: private-other',
      planPrompt: 'SEC-2\nprivate-other', activeView: 'plan',
      acceptance: { ...acceptance, at: now, failed: 1, uncovered: 0, rows: [{ ...row, status: 'failed', text: 'private-other' }] } })
    const edited = await monitor.refresh('panel')
    assert.equal(edited.surface.activeView, 'plan')
    assert.equal(edited.surface.askCompletedAt, 1000)
    assert.ok(edited.journey.some((item) => item.action === 'rows-changed' && /SEC-2 edited.*uncovered.*failed/.test(item.detail)))
    assert.equal(edited.journey.filter((item) => item.action === 'draft-edited').length, 2)
    assert.equal(edited.journey.filter((item) => item.action === 'prompt-edited').length, 2)
    assert.ok(edited.journey.some((item) => item.action === 'finding-updated'))
    assert.doesNotMatch(JSON.stringify(edited), /private-value|private-other/)

    root = other
    monitor.observeSurface(snapshot)
    const isolated = await monitor.refresh('project-open')
    assert.equal(isolated.surface.attachedAt, null)
    assert.equal(isolated.architect.openCount, 0)
    assert.equal(isolated.compliance.length, 0)
    assert.equal(isolated.journey.length, 0)
    assert.doesNotMatch(await monitor.context(), /SEC-2/)
    root = null
    assert.equal((await monitor.refresh()).memory.compliance, 0)
    assert.equal(await monitor.context(), '')
    await monitor.dispose()

    root = ROOT
    monitor = createMonitor()
    monitor.observeSurface({ root, ready: false, planPrompt: '', designDraft: '' })
    const unloaded = await monitor.refresh('startup')
    assert.equal(unloaded.memory.compliance, edited.memory.compliance)
    assert.equal(unloaded.architect.openCount, edited.architect.openCount)
    monitor.observeSurface({ root, ready: true, acceptance: { ...acceptance, baseValid: false, rows: [] }, askCoverage: null })
    assert.equal((await monitor.refresh()).memory.compliance, edited.memory.compliance)
    now += 100
    monitor.observeSurface({ root, ready: true, designDirty: false, designDraft: saved, planPrompt: '',
      askCoverage: { keyRequirements: [{ ...ask, covered: true }], requiredBehaviors: [], sources: [] },
      acceptance: { ...acceptance, rows: [], total: 0, uncovered: 0 } })
    const resolved = await monitor.refresh('manual-audit')
    assert.equal(resolved.compliance.filter((item) => item.action === 'resolved').length, 4)
    assert.equal(resolved.journey.filter((item) => item.action === 'finding-resolved').length, 4)
    now += 100
    monitor.observeSurface({ ...snapshot, at: now })
    const reopened = await monitor.refresh()
    assert.equal(reopened.compliance.filter((item) => item.action === 'reopened').length, 4)
    assert.equal(reopened.journey.filter((item) => item.action === 'finding-reopened').length, 4)
  } finally {
    await monitor.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('journey follows same-length saves, plan steps, gates and files without recording live edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-events-'))
  const memory = new MayaMemoryStore(dir)
  let design = 'FR-1: Sign in'
  const monitor = new MayaMonitor({ memory, getRoot: () => ROOT, getDesign: () => design,
    getPlans: () => [], getRuns: () => [], emit: () => undefined, now: () => 1000 })
  try {
    await monitor.refresh()
    design = 'FR-1: Log out'
    const step: PlanStepInfo = { id: 's1', title: 'Login', task: 'Login', label: 's1', designRef: '',
      requirements: ['FR-1'], owns: [], dependsOn: [], status: 'running', runId: 'r1', worktree: null, branch: null, baseSha: null }
    const running = plan({ status: 'running', steps: [step] })
    monitor.observeIdeEvent(IPC.plansEvent, [{ type: 'plan', plan: running }])
    step.gate = { status: 'failed', attempts: 1, checks: [{ name: 'test', status: 'failed', detail: 'private-output' }], error: null }
    step.status = 'failed'
    for (let i = 0; i < 2; i++) monitor.observeIdeEvent(IPC.plansEvent, [{ type: 'plan', plan: running }])
    monitor.observeIdeEvent(IPC.runsEvent, [{ type: 'status', run: run() }])
    const changed = run({ changedFiles: [{ path: 'src/main.ts', status: 'modified', staged: false }] })
    for (let i = 0; i < 2; i++) monitor.observeIdeEvent(IPC.runsEvent, [{ type: 'status', run: changed }])
    const verification = { id: 'v1', status: 'failed', checks: [{ name: 'demo', status: 'failed', detail: 'private-output' }] }
    monitor.observeIdeEvent(IPC.runsEvent, [{ type: 'status', run: { ...changed, verification } }])
    const qa = { root: ROOT, id: 'qa1', status: 'passed', checks: [{ id: 'lint', status: 'passed', output: 'private-output' }] }
    for (let i = 0; i < 2; i++) monitor.observeIdeEvent(IPC.qaEvent, [{ type: 'status', run: qa }])
    monitor.observeIdeEvent(IPC.runsEvent, [{ type: 'delta', runId: 'r1', text: 'private-output' }])
    monitor.observeIdeEvent(IPC.editorFileChanged, [{ path: 'src/draft.ts', live: true, content: 'private-output' }])
    monitor.observeIdeEvent(IPC.editorFileChanged, [{ path: 'src/saved.ts', content: 'private-output' }])
    const build = plan({ id: 'b2', title: 'v1.2 · Build 1 — Chat', delivery: {
      versionId: 'v12', planId: 'p1', version: 'v1.2', buildNumber: 1, directory: 'builds/b2',
      baseSha: 'a'.repeat(40), target: 'main', branch: 'candidate', leadReview: true
    } })
    monitor.observeIdeEvent(IPC.plansEvent, [{ type: 'plan', plan: build }])
    const sha = 'b'.repeat(40)
    Object.assign(build.delivery!, { leadSha: sha, integrationSha: sha, candidateSha: sha,
      integrationChecks: [{ name: 'test', status: 'passed', detail: 'private-output' }],
      uxReviews: [{ sha, approved: true, at: 1000, reviewer: 'Local host' }] })
    for (let i = 0; i < 2; i++) monitor.observeIdeEvent(IPC.plansEvent, [{ type: 'plan', plan: build }])
    await monitor.recordRequest('Fix login token=private-output', ROOT, 'Chat request', 'chat')
    const state = await monitor.checkpoint()
    const events = state.journey
    for (const action of ['saved', 'step-gate', 'files-changed', 'file-changed', 'verification', 'qa', 'request',
      'lead-review', 'integration', 'integration-checks', 'candidate', 'ux-review']) {
      assert.equal(events.filter((item) => item.action === action).length, 1, action)
    }
    assert.equal(events.filter((item) => item.action === 'step-status').length, 2)
    assert.ok(events.some((item) => item.action === 'checkpoint' && /Manual/.test(item.title)))
    assert.doesNotMatch(JSON.stringify(events), /private-output|draft\.ts/)
    assert.match(JSON.stringify(events), /src\/main\.ts/)
  } finally {
    await monitor.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('guided build checkpoints survive restart, log each decision once and clear independently of hold', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-build-'))
  const memory = new MayaMemoryStore(dir)
  const build = plan({ status: 'running', goal: 'private goal',
    team: { mode: 'enterprise', answers: ['private answer'], brief: {
      summary: 'private summary', questions: ['private question'], checkpoints: ['private checkpoint', 'private second'],
      outcomes: [], risks: [], roles: ['security'], parallel: 2
    } },
    delivery: { versionId: 'v1', planId: 'source', version: 'v1', buildNumber: 1, directory: 'builds/b1',
      baseSha: 'a'.repeat(40), target: 'main', branch: 'candidate', leadReview: true }
  })
  const create = () => new MayaMonitor({ memory, getRoot: () => ROOT, getDesign: () => 'Chat',
    getPlans: () => [build], getRuns: () => [], emit: () => undefined })
  let monitor = create()
  const publish = () => {
    build.revision++
    for (let i = 0; i < 2; i++) monitor.observeIdeEvent(IPC.plansEvent, [{ type: 'plan', plan: build }])
  }
  try {
    const initial = await monitor.refresh('startup')
    assert.match(initial.architect.summary, /approval.*Design → Final plan → Builds/)
    assert.equal(initial.surface.attachedAt, null)
    await monitor.dispose()
    monitor = create()
    await monitor.refresh('startup')
    publish()
    build.delivery!.hold = true
    publish()
    build.delivery!.hold = false
    publish()
    const held = await monitor.refresh()
    assert.equal(held.architect.openCount, 1)
    assert.equal(held.journey.filter((entry) => entry.action === 'scheduling').length, 2)
    assert.equal(held.journey.filter((entry) => /waiting for your approval/.test(entry.title)).length, 1)

    build.delivery!.teamDecision = { approved: true, at: 10 }
    publish()
    const resumed = await monitor.refresh()
    assert.equal(resumed.architect.openCount, 0)
    assert.doesNotMatch(resumed.architect.summary, /approval/)
    build.status = 'interrupted'
    publish()
    build.status = 'running'
    publish()
    assert.equal((await monitor.refresh()).architect.openCount, 0)

    // Both transitions can arrive between audits, with rejection and cancellation in one event.
    build.id = 'p2'
    delete build.delivery!.teamDecision
    publish()
    build.status = 'cancelled'
    build.delivery!.teamDecision = { approved: false, at: 20 }
    publish()
    const rejected = await monitor.refresh()
    assert.equal(rejected.architect.openCount, 0)
    const events = rejected.journey.filter((item) => item.action.startsWith('team-checkpoint-'))
    assert.deepEqual(events.map((item) => `${item.refId}:${item.action}`).sort(), [
      'p1:team-checkpoint-approved', 'p1:team-checkpoint-waiting',
      'p2:team-checkpoint-changes-requested', 'p2:team-checkpoint-waiting'
    ])
    assert.doesNotMatch(JSON.stringify(rejected), /private/)

    build.id = 'p3'
    build.status = 'running'
    delete build.delivery!.teamDecision
    assert.equal((await monitor.refresh()).architect.openCount, 1)
    build.status = 'cancelled'
    const cancelled = await monitor.refresh()
    assert.equal(cancelled.architect.openCount, 0)
    assert.equal(cancelled.journey.filter((item) => item.refId === 'p3').length, 1)
  } finally {
    await monitor.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

test('monitor with no active workspace stays empty and ignores events', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-monitor-empty-'))
  try {
    const memory = new MayaMemoryStore(join(dir, 'memory'))
    const monitor = new MayaMonitor({
      memory,
      getRoot: () => null,
      getDesign: () => '',
      getPlans: () => [],
      getRuns: () => [],
      emit: () => undefined,
      now: () => 1000
    })
    const state = await monitor.refresh('empty')
    assert.equal(state.root, null)
    assert.equal(state.architect.lastCheckedAt, null)
    monitor.observeIdeEvent(IPC.chatDone, [{}])
    monitor.observeIdeEvent(IPC.chatError, ['boom'])
    const after = await monitor.checkpoint('manual', null)
    assert.equal(after.root, null)
    assert.equal((await memory.stats(null)).episodes, 0)
    await monitor.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
