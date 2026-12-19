import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSessionMemoryStore } from '../src/main/sessionMemory.ts'
import type { ScreenFrame } from '../src/main/screenMemoryCore.ts'

function frame(at: number, data: string): ScreenFrame {
  return { at, data, width: 1280, height: 720, displayId: '1' }
}

test('session memory store persists frames to disk, loads them oldest first and clears them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-session-memory-'))
  try {
    const store = createSessionMemoryStore(dir)
    assert.deepEqual(await store.load(), [])
    store.persist(frame(3_000, Buffer.from('three').toString('base64')))
    store.persist(frame(1_000, Buffer.from('one').toString('base64')))
    await store.flush()

    const reopened = createSessionMemoryStore(dir)
    const loaded = await reopened.load()
    assert.deepEqual(
      loaded.map((item) => Buffer.from(item.data, 'base64').toString()),
      ['one', 'three']
    )
    assert.equal(loaded[0].width, 1280)
    assert.equal(loaded[0].displayId, '1')

    await reopened.clear()
    assert.deepEqual(await createSessionMemoryStore(dir).load(), [])
    assert.deepEqual(await readdir(dir), ['index.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
