import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DuckDBInstance } from '@duckdb/node-api'
import { CheckpointManager } from '../src/main/checkpoints.ts'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `smartide-${prefix}-`))
}

test('checkpoints capture, diff and restore the whole workspace', async () => {
  const base = await tempDir('cp-base')
  const root = await tempDir('cp-root')
  try {
    await writeFile(join(root, 'a.txt'), 'one\n', 'utf8')
    await mkdir(join(root, 'sub'), { recursive: true })
    await writeFile(join(root, 'sub', 'b.txt'), 'two\n', 'utf8')
    await writeFile(join(root, '.env'), 'SECRET=1\n', 'utf8')
    await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'skip\n', 'utf8')

    const manager = new CheckpointManager(base)
    const cp = await manager.capture([root], 'Fix the bug', 'Fix the failing test')
    assert.equal(cp.complete, true)
    assert.equal(cp.fileCount, 2)
    assert.equal(cp.finalizedAt, null)
    assert.equal(cp.label, 'Fix the bug')

    await writeFile(join(root, 'a.txt'), 'changed\n', 'utf8')
    await rm(join(root, 'sub', 'b.txt'))
    await writeFile(join(root, 'c.txt'), 'new\n', 'utf8')
    await writeFile(join(root, '.env'), 'SECRET=2\n', 'utf8')
    await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'changed skip\n', 'utf8')

    const done = await manager.finalize(cp.id)
    assert.ok(done)
    assert.notEqual(done.finalizedAt, null)
    const byPath = new Map(done.changes.map((change) => [change.path, change.status]))
    assert.equal(byPath.get('a.txt'), 'modified')
    assert.equal(byPath.get('sub/b.txt'), 'deleted')
    assert.equal(byPath.get('c.txt'), 'added')
    assert.equal(byPath.has('.env'), false)
    assert.equal(byPath.has('node_modules/pkg/index.js'), false)

    const result = await manager.restore(cp.id, [root])
    assert.equal(result.ok, true)
    assert.equal(result.restored, 2)
    assert.equal(result.deleted, 1)
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'one\n')
    assert.equal(await readFile(join(root, 'sub', 'b.txt'), 'utf8'), 'two\n')
    await assert.rejects(stat(join(root, 'c.txt')))
    assert.equal(await readFile(join(root, '.env'), 'utf8'), 'SECRET=2\n')
    assert.equal(
      await readFile(join(root, 'node_modules', 'pkg', 'index.js'), 'utf8'),
      'changed skip\n'
    )

    const reloaded = new CheckpointManager(base)
    const listed = await reloaded.list([root])
    assert.equal(listed.length, 1)
    assert.equal(listed[0].changes.length, 3)

    const clean = await reloaded.finalize(cp.id)
    assert.equal(clean?.changes.length, 3)
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test('checkpoints scope restore to open roots and reject incomplete snapshots', async () => {
  const base = await tempDir('cp-base2')
  const rootA = await tempDir('cp-a')
  const rootB = await tempDir('cp-b')
  try {
    await writeFile(join(rootA, 'one.txt'), 'a1', 'utf8')
    await writeFile(join(rootB, 'two.txt'), 'b1', 'utf8')
    const manager = new CheckpointManager(base)
    const cp = await manager.capture([rootA, rootB], 'Multi-root', 'change both')
    await writeFile(join(rootA, 'one.txt'), 'a2', 'utf8')
    await writeFile(join(rootB, 'two.txt'), 'b2', 'utf8')
    await manager.finalize(cp.id)

    const blocked = await manager.restore(cp.id, [])
    assert.equal(blocked.ok, false)
    const onlyB = await manager.restore(cp.id, [rootB])
    assert.equal(onlyB.ok, true)
    assert.equal(await readFile(join(rootB, 'two.txt'), 'utf8'), 'b1')
    assert.equal(await readFile(join(rootA, 'one.txt'), 'utf8'), 'a2')

    const both = await manager.restore(cp.id, [rootA, rootB])
    assert.equal(both.ok, true)
    assert.equal(await readFile(join(rootA, 'one.txt'), 'utf8'), 'a1')

    const metaPath = join(base, cp.id, 'meta.json')
    const meta = JSON.parse(await readFile(metaPath, 'utf8'))
    meta.complete = false
    await writeFile(metaPath, JSON.stringify(meta), 'utf8')
    const reloaded = new CheckpointManager(base)
    const refused = await reloaded.restore(cp.id, [rootA, rootB])
    assert.equal(refused.ok, false)
    assert.match(String(refused.error), /incomplete/i)

    const listedA = await reloaded.list([rootA])
    assert.equal(listedA.length, 1)
    const listedOther = await reloaded.list([join(base, 'not-a-root')])
    assert.equal(listedOther.length, 0)
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(rootA, { recursive: true, force: true })
    await rm(rootB, { recursive: true, force: true })
  }
})

test('checkpoints require at least one open project folder', async () => {
  const base = await tempDir('cp-base3')
  try {
    const manager = new CheckpointManager(base)
    await assert.rejects(manager.capture([], 'x', 'y'), /project folder/i)
    const missing = await manager.restore('cp-missing', [base])
    assert.equal(missing.ok, false)
    assert.match(String(missing.error), /not found/i)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('checkpoints record changes in DuckDB and roll back one assistant change at a time', async () => {
  const base = await tempDir('cp-duck-base')
  const root = await tempDir('cp-duck-root')
  try {
    await writeFile(join(root, 'app.txt'), 'v0\n', 'utf8')
    const manager = new CheckpointManager(base)

    const first = await manager.capture([root], 'First assistant edit', 'First edit')
    await writeFile(join(root, 'app.txt'), 'v1\n', 'utf8')
    await writeFile(join(root, 'new.txt'), 'added\n', 'utf8')
    await manager.finalize(first.id)

    const second = await manager.capture([root], 'Second assistant edit', 'Second edit')
    await writeFile(join(root, 'app.txt'), 'v2\n', 'utf8')
    await manager.finalize(second.id)

    const clean = await manager.capture([root], 'No-op turn', 'Just a question')
    await manager.finalize(clean.id)

    const instance = await DuckDBInstance.create(join(base, 'checkpoints.duckdb'))
    const conn = await instance.connect()
    try {
      const checkpointCount = (await conn.runAndReadAll('SELECT COUNT(*) AS n FROM checkpoints')).getRowObjects()[0]
      assert.equal(Number(checkpointCount.n), 3)
      const changes = (
        await conn.runAndReadAll(
          'SELECT checkpoint_id, path, status FROM checkpoint_changes ORDER BY path'
        )
      ).getRowObjects()
      assert.deepEqual(
        changes.map((row) => `${row.checkpoint_id === first.id ? 'first' : 'second'}:${row.path}:${row.status}`).sort(),
        [
          `first:app.txt:modified`,
          `first:new.txt:added`,
          `second:app.txt:modified`
        ]
      )
    } finally {
      conn.closeSync()
      instance.closeSync()
    }

    const one = await manager.rollbackLatest([root])
    assert.equal(one.ok, true)
    assert.equal(one.checkpointId, second.id)
    assert.match(String(one.message), /Rolled back "Second assistant edit"/)
    assert.equal(await readFile(join(root, 'app.txt'), 'utf8'), 'v1\n')
    assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'added\n')

    const two = await manager.rollbackLatest([root])
    assert.equal(two.ok, true)
    assert.equal(two.checkpointId, first.id)
    assert.equal(await readFile(join(root, 'app.txt'), 'utf8'), 'v0\n')
    await assert.rejects(stat(join(root, 'new.txt')))

    const three = await manager.rollbackLatest([root])
    assert.equal(three.ok, false)
    assert.match(String(three.error), /No assistant change/i)

    const reloaded = new CheckpointManager(base)
    const listed = await reloaded.list([root])
    assert.equal(listed.length, 3)
    assert.equal(listed.every((item) => typeof item.rolledBackAt === 'number'), true)
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})
