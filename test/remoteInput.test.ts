import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MeetInputEvent } from '../src/shared/types.ts'
import { RemoteInput } from '../src/main/collab/remoteInput.ts'

function fakeLog(): MeetInputEvent[] {
  return ((globalThis as Record<string, unknown>).__smartideRemoteInput ?? []) as MeetInputEvent[]
}

test('remote input in fake mode records sanitized input only while active', async () => {
  const input = new RemoteInput({ fake: true })
  assert.deepEqual(fakeLog(), [])
  await input.start()
  try {
    input.send({ type: 'mouseMove', x: 2, y: -3 })
    input.send({ type: 'mouseButton', button: 'left', down: true, x: 0.5, y: 0.5 })
    input.send({ type: 'wheel', x: 0.5, y: 0.5, deltaY: 120 })
    input.send({ type: 'text', text: 'a' })
    input.send({ type: 'key', key: 'Enter', down: true })
    input.send({ type: 'key', key: 'Enter', down: false })
    input.send({ type: 'paste', text: 'line 1\r\nline 2' })
    input.send({ type: 'bogus' } as unknown as MeetInputEvent)
    assert.deepEqual(fakeLog(), [
      { type: 'mouseMove', x: 1, y: 0 },
      { type: 'mouseButton', button: 'left', down: true, x: 0.5, y: 0.5 },
      { type: 'wheel', x: 0.5, y: 0.5, deltaY: 120 },
      { type: 'text', text: 'a' },
      { type: 'key', key: 'Enter', down: true },
      { type: 'key', key: 'Enter', down: false },
      { type: 'paste', text: 'line 1\nline 2' }
    ])
  } finally {
    input.stop()
  }
  assert.equal(input.isActive, false)
  input.send({ type: 'text', text: 'b' })
  assert.equal(fakeLog().length, 7)
  await input.start()
  input.send({ type: 'text', text: 'c' })
  input.stop()
  assert.equal(fakeLog().length, 8)
})
