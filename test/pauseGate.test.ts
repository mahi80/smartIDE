import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PauseGate } from '../src/main/pauseGate.ts'

const settle = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('an open gate lets wait resolve immediately', async () => {
  const gate = new PauseGate()
  let done = false
  await gate.wait().then(() => {
    done = true
  })
  assert.equal(done, true)
})

test('pause blocks waiters and resume wakes every one in order', async () => {
  const gate = new PauseGate()
  const order: number[] = []
  gate.pause()
  const first = gate.wait().then(() => order.push(1))
  const second = gate.wait().then(() => order.push(2))
  await settle()
  assert.equal(gate.isPaused, true)
  assert.deepEqual(order, [])
  gate.resume()
  await Promise.all([first, second])
  assert.deepEqual(order, [1, 2])
  assert.equal(gate.isPaused, false)
})

test('a waiter that arrives while paused wakes on resume', async () => {
  const gate = new PauseGate()
  gate.pause()
  let done = false
  const waiter = gate.wait().then(() => {
    done = true
  })
  await settle()
  assert.equal(done, false)
  gate.resume()
  await waiter
  assert.equal(done, true)
})

test('re-pausing after resume blocks again', async () => {
  const gate = new PauseGate()
  gate.pause()
  gate.resume()
  gate.pause()
  let done = false
  const waiter = gate.wait().then(() => {
    done = true
  })
  await settle()
  assert.equal(done, false)
  gate.resume()
  await waiter
})

test('stop releases paused waiters so a cancel can finish', async () => {
  const gate = new PauseGate()
  gate.pause()
  const waiter = gate.wait()
  gate.stop()
  await waiter
  assert.equal(gate.isPaused, false)
})

test('stop makes later pauses no-ops', async () => {
  const gate = new PauseGate()
  gate.stop()
  gate.pause()
  assert.equal(gate.isPaused, false)
  await gate.wait()
})

test('pause is idempotent and a single resume releases every waiter', async () => {
  const gate = new PauseGate()
  gate.pause()
  gate.pause()
  gate.pause()
  let woken = 0
  const waiters = Array.from({ length: 3 }, () =>
    gate.wait().then(() => {
      woken += 1
    })
  )
  await settle()
  assert.equal(woken, 0)
  gate.resume()
  await Promise.all(waiters)
  assert.equal(woken, 3)
})

test('wait resolves when stopped, even if resumed and paused again', async () => {
  const gate = new PauseGate()
  gate.pause()
  const waiter = gate.wait()
  gate.stop()
  gate.resume()
  gate.pause()
  await waiter
  assert.equal(gate.isPaused, false)
})
