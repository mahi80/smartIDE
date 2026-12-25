import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MayaMemoryStore } from '../src/main/mayaMemory.ts'

const ROOT = 'C:\\Workspace\\Maya Memory Demo'
const OTHER_ROOT = 'C:\\Workspace\\Other Project'

async function withStore(fn: (store: MayaMemoryStore, dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-memory-'))
  try {
    await fn(new MayaMemoryStore(dir), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('episodes and semantic facts persist across store instances', async () => {
  await withStore(async (store, dir) => {
    const episode = await store.recordEpisode({
      sessionId: 'sess_1',
      root: ROOT,
      kind: 'chat',
      title: 'Chat request',
      detail: 'Explain the architecture token=supersecretvalue',
      severity: 'info',
      semantic: [
        { category: 'design', key: 'requirements', text: 'Design defines FR-1 and FR-2', confidence: 0.9 }
      ]
    })
    assert.match(episode.id, /^ep_/)
    assert.doesNotMatch(episode.detail, /supersecretvalue/)

    const fact = await store.rememberSemantic({
      root: ROOT,
      category: 'design',
      key: 'requirements',
      text: 'Design defines FR-1, FR-2 and NFR-1',
      confidence: 0.75
    })
    assert.match(fact.id, /^sem_/)
    assert.equal(fact.hits, 2)
    assert.equal(fact.confidence, 0.9)

    const other = await store.recordEpisode({
      sessionId: 'sess_2',
      root: OTHER_ROOT,
      kind: 'chat',
      title: 'Other workspace',
      detail: 'not part of the first root',
      severity: 'info'
    })

    const reopened = new MayaMemoryStore(dir)
    const episodes = await reopened.recentEpisodes(ROOT, 10)
    assert.equal(episodes.length, 1)
    assert.equal(episodes[0].id, episode.id)
    assert.equal(episodes[0].detail, 'Explain the architecture token=[redacted]')
    const otherEpisodes = await reopened.recentEpisodes(OTHER_ROOT, 10)
    assert.deepEqual(otherEpisodes.map((item) => item.id), [other.id])
    const semantics = await reopened.listSemantics(ROOT, 10)
    assert.equal(semantics.length, 1)
    assert.equal(semantics[0].text, 'Design defines FR-1, FR-2 and NFR-1')
    assert.equal(semantics[0].hits, 2)
  })
})

test('findings open, update, resolve and reopen deterministically', async () => {
  await withStore(async (store, dir) => {
    const first = await store.upsertFindings(
      ROOT,
      [
        {
          checkKey: 'run-failed:r1',
          severity: 'high',
          title: 'Run "Build" failed',
          detail: 'TypeError: boom',
          recommendation: 'Fix the type error'
        },
        {
          checkKey: 'browser-errors',
          severity: 'medium',
          title: 'Browser errors',
          detail: '2 console errors',
          recommendation: 'Inspect console'
        }
      ],
      1000
    )
    assert.deepEqual(first.opened.sort(), ['browser-errors', 'run-failed:r1'])
    assert.deepEqual(first.resolved, [])
    assert.equal(first.changed, true)
    assert.equal(first.findings.length, 2)
    assert.equal(first.findings[0].severity, 'high')

    const same = await store.upsertFindings(
      ROOT,
      [
        {
          checkKey: 'run-failed:r1',
          severity: 'high',
          title: 'Run "Build" failed',
          detail: 'TypeError: boom',
          recommendation: 'Fix the type error'
        },
        {
          checkKey: 'browser-errors',
          severity: 'medium',
          title: 'Browser errors',
          detail: '2 console errors',
          recommendation: 'Inspect console'
        }
      ],
      2000
    )
    assert.equal(same.changed, false)
    assert.deepEqual(same.opened, [])
    assert.deepEqual(same.resolved, [])
    assert.equal(same.findings.find((item) => item.checkKey === 'run-failed:r1')?.updatedAt, 1000)

    const partial = await store.upsertFindings(
      ROOT,
      [
        {
          checkKey: 'run-failed:r1',
          severity: 'critical',
          title: 'Run "Build" leaked a key',
          detail: 'sk-ant-abcdef123456789',
          recommendation: 'Rotate the key now'
        }
      ],
      3000
    )
    assert.deepEqual(partial.resolved, ['browser-errors'])
    assert.deepEqual(partial.opened, [])
    assert.equal(partial.changed, true)
    assert.equal(partial.findings.length, 1)
    assert.equal(partial.findings[0].severity, 'critical')
    assert.equal(partial.findings[0].detail, '[redacted]')
    assert.equal(partial.findings[0].createdAt, 1000)
    assert.equal(partial.findings[0].updatedAt, 3000)

    const reopened = new MayaMemoryStore(dir)
    assert.equal((await reopened.listFindings(ROOT, false)).length, 1)
    const all = await reopened.listFindings(ROOT, true)
    assert.equal(all.length, 2)
    assert.equal(all.find((item) => item.checkKey === 'browser-errors')?.status, 'resolved')

    const back = await reopened.upsertFindings(
      ROOT,
      [
        {
          checkKey: 'browser-errors',
          severity: 'medium',
          title: 'Browser errors',
          detail: '1 console error',
          recommendation: 'Inspect console'
        }
      ],
      4000
    )
    assert.deepEqual(back.opened, ['browser-errors'])
    assert.deepEqual(back.resolved, ['run-failed:r1'])
  })
})

test('checkpoints capture counts, persist and build chat context', async () => {
  await withStore(async (store, dir) => {
    await store.recordEpisode({
      sessionId: 'sess_1',
      root: ROOT,
      kind: 'chat',
      title: 'Chat request',
      detail: 'Fix the login flow',
      severity: 'info'
    })
    await store.rememberSemantic({
      root: ROOT,
      category: 'architecture',
      key: 'verdict',
      text: 'concern: Run failed',
      confidence: 0.85
    })
    await store.upsertFindings(
      ROOT,
      [
        {
          checkKey: 'run-failed:r1',
          severity: 'high',
          title: 'Run failed',
          detail: 'Tests failed',
          recommendation: 'Fix tests'
        }
      ],
      5000
    )

    const checkpoint = await store.saveCheckpoint({
      root: ROOT,
      sessionId: 'sess_1',
      label: 'Manual memory checkpoint',
      reason: 'manual',
      now: 6000
    })
    assert.match(checkpoint.id, /^mcp_/)
    assert.equal(checkpoint.episodes, 1)
    assert.equal(checkpoint.semantics, 1)
    assert.equal(checkpoint.findings, 1)

    const reopened = new MayaMemoryStore(dir)
    const checkpoints = await reopened.listCheckpoints(ROOT, 5)
    assert.equal(checkpoints.length, 1)
    assert.equal(checkpoints[0].label, 'Manual memory checkpoint')
    assert.equal(checkpoints[0].createdAt, 6000)

    const stats = await reopened.stats(ROOT)
    assert.deepEqual(
      {
        episodes: stats.episodes,
        semantic: stats.semantic,
        openFindings: stats.openFindings,
        checkpoints: stats.checkpoints,
        lastCheckpointAt: stats.lastCheckpointAt,
        lastCheckpointLabel: stats.lastCheckpointLabel
      },
      {
        episodes: 1,
        semantic: 1,
        openFindings: 1,
        checkpoints: 1,
        lastCheckpointAt: 6000,
        lastCheckpointLabel: 'Manual memory checkpoint'
      }
    )

    const context = await reopened.buildContext(ROOT)
    assert.match(context, /DuckDB memory totals: 1 episode\(s\), 1 semantic fact\(s\), 1 open finding\(s\), 1 checkpoint\(s\)\./)
    assert.match(context, /Latest memory checkpoint: "Manual memory checkpoint"/)
    assert.match(context, /Episodic memory \(newest first\):\n- \[.*\] \(info\) chat: Chat request — Fix the login flow/)
    assert.match(context, /Semantic memory \(learned facts\):\n- \[architecture\] verdict: concern: Run failed/)
    assert.match(context, /Open tech-architect findings:\n- \(high\) Run failed — Tests failed \| Fix: Fix tests/)

    const longContext = await reopened.buildContext(ROOT, 60)
    assert.ok(longContext.length <= 60)
  })
})
