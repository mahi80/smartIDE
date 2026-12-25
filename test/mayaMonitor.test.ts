import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MayaMemoryStore } from '../src/main/mayaMemory.ts'
import { MayaMonitor } from '../src/main/mayaMonitor.ts'
import { IPC } from '../src/shared/ipc.ts'
import type { MayaLiveState, PlanInfo, RunInfo } from '../src/shared/types.ts'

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
    await new Promise((resolve) => setTimeout(resolve, 30))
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
    const recorded = await memory.recentEpisodes(ROOT, 5)
    assert.equal(recorded[0].title, 'Chat request')
    assert.doesNotMatch(recorded[0].detail, /topsecretvalue/)

    const context = await monitor.context(ROOT, 4000)
    assert.match(context, /DuckDB memory totals:/)
    assert.match(context, /Run "Add login" failed/)
    assert.match(context, /Semantic memory \(learned facts\):/)
    monitor.dispose()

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
    monitor.dispose()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
