import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { MayaSessions } from '../src/main/mayaSessions.ts'
import { MayaMemoryStore, LEGACY_SESSION } from '../src/main/mayaMemory.ts'
import type { MayaArchiveEntry } from '../src/main/mayaArchive.ts'
import type { MayaLiveState } from '../src/shared/types.ts'

const a = join(tmpdir(), 'maya-project-a')
const b = join(tmpdir(), 'maya-project-b')

async function fixture(t: TestContext, options: Partial<ConstructorParameters<typeof MayaSessions>[1]> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-maya-sessions-'))
  const emitted: MayaLiveState[] = []
  const warnings: string[] = []
  const create = () => new MayaSessions(dir, {
    getDesign: () => '', getPlans: () => [], getRuns: () => [],
    emit: (state) => emitted.push(state), warn: (message) => warnings.push(message),
    archive: () => null, ...options
  })
  const sessions = create()
  t.after(async () => {
    await sessions.select(null, [])
    await rm(dir, { recursive: true, force: true })
  })
  return { sessions, create, dir, emitted, warnings }
}

test('switching keeps open sessions; removing and restarting offers isolated fresh or resumed history', async (t) => {
  const { sessions, create, warnings } = await fixture(t)
  const first = await sessions.select(a, [a])
  const id = first!.sessionId!
  const original = sessions.monitor!
  await original.recordRequest('Project A private marker')
  await original.checkpoint()
  assert.equal(await original.context(null), '')
  const other = await sessions.select(b, [a, b])
  assert.notEqual(other!.sessionId, id)
  assert.equal(await original.context(a), '')
  await sessions.monitor!.recordRequest('Late reply from A', a)
  assert.doesNotMatch(await sessions.monitor!.context(), /private marker|Late reply/)
  assert.equal((await sessions.select(a, [a]))!.sessionId, id)
  const closing = sessions.select(null, [])
  assert.equal(sessions.monitor, null)
  await closing
  const next = create()
  const choice = await next.select(a, [a])
  assert.equal(next.monitor, null)
  assert.equal(choice!.history[0].sessionId, id)
  assert.equal(await next.choose(choice!.selection, other!.sessionId!), null)
  const fresh = await next.choose(choice!.selection, 'fresh')
  assert.notEqual(fresh!.sessionId, id)
  const active = () => next.monitor!
  const state = await active().refresh()
  assert.doesNotMatch(JSON.stringify(state), /private marker|Manual memory checkpoint/)
  assert.doesNotMatch(await active().context(), /private marker/)
  await next.select(null, [])
  const again = await next.select(a, [a])
  assert.equal(again!.history.length, 2)
  assert.equal(await next.choose(choice!.selection, id), null)
  await next.choose(again!.selection, id)
  assert.match(await active().context(), /private marker/)
  assert.ok((await active().refresh()).journey.some((item) => item.title === 'Manual memory checkpoint'))
  await next.select(null, [])
  assert.deepEqual(warnings, [])
})

test('rapid A → B → A ignores the previous monitor even when a design read finishes late', async (t) => {
  let release!: (design: string) => void
  const gate = new Promise<string>((resolve) => { release = resolve })
  const { sessions, emitted } = await fixture(t, { getDesign: () => gate })
  const original = await sessions.select(a, [a])
  const previous = sessions.monitor!
  const switchAway = sessions.select(b, [b])
  const reopen = sessions.select(a, [a])
  release('## Requirements\n- FR-1: Stale requirement')
  await switchAway
  const choice = await reopen
  assert.equal(choice!.sessionId, null)
  assert.equal(emitted.length, 0)
  const fresh = await sessions.choose(choice!.selection, 'fresh')
  await previous.refresh()
  await sessions.monitor!.refresh()
  assert.notEqual(fresh!.sessionId, original!.sessionId)
  assert.ok(emitted.length && emitted.every((event) => event.sessionId === fresh!.sessionId))
})

test('legacy DuckDB memory stays resumable and PostgreSQL failures fall back to local history', async (t) => {
  const { sessions, dir, warnings } = await fixture(t, { archive: () => ({
    async latest() { throw new Error('private driver details') },
    async save() { throw new Error('private driver details') },
    async close() {}
  }) })
  const legacy = new MayaMemoryStore(dir)
  await legacy.recordJourney({ root: a, stage: 'memory', action: 'test', title: 'Legacy event' })
  assert.equal(await legacy.buildContext(null), '')
  const status = await sessions.select(a, [a])
  assert.equal(status!.archive, 'offline')
  assert.equal(status!.history[0].sessionId, LEGACY_SESSION)
  await sessions.choose(status!.selection, 'fresh')
  assert.doesNotMatch(await sessions.monitor!.context(), /Legacy event/)
  await sessions.select(null, [])
  const reopened = await sessions.select(a, [a])
  assert.equal(reopened!.history.length, 2)
  await sessions.choose(reopened!.selection, LEGACY_SESSION)
  assert.match(await sessions.monitor!.context(), /Legacy event/)
  assert.equal(warnings.length, 1)
  assert.doesNotMatch(warnings.join(''), /private driver/)
})

test('a PostgreSQL snapshot restores in a clean profile and rejects cross-project rows', async (t) => {
  const saved = new Map<string, MayaArchiveEntry>()
  const archive = () => ({
    async latest(key: string) { return saved.get(key) ?? null },
    async save(key: string, entry: MayaArchiveEntry) { saved.set(key, entry) },
    async close() {}
  })
  const { sessions } = await fixture(t, { archive })
  const original = await sessions.select(a, [a])
  await sessions.monitor!.recordRequest('Archived marker')
  await sessions.monitor!.checkpoint()
  await sessions.select(null, [])
  const restored = await fixture(t, { archive })
  const choice = await restored.sessions.select(a, [a])
  assert.equal(choice!.archive, 'postgres')
  assert.equal(choice!.history[0].sessionId, original!.sessionId)
  await restored.sessions.choose(choice!.selection, original!.sessionId!)
  assert.match(await restored.sessions.monitor!.context(), /Archived marker/)
  const bad = new MayaMemoryStore(join(restored.dir, 'wrong-root'))
  await assert.rejects(bad.restoreSession(b, [...saved.values()][0].data), /Invalid Maya archive/)
  assert.equal((await bad.stats()).episodes, 0)
})
