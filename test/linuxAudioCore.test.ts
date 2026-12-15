import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  Pcm16FrameSplitter,
  frameLevel,
  linuxAudioHint
} from '../src/main/linuxAudioCore.ts'

function pcm16(samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * 2)
  samples.forEach((sample, index) => buffer.writeInt16LE(sample, index * 2))
  return buffer
}

test('Pcm16FrameSplitter converts little-endian samples into Float32 frames across arbitrary chunks', () => {
  const splitter = new Pcm16FrameSplitter(4)
  const input = pcm16([0, 16384, -16384, 32767, -32768, 8192, 0, 4096, -4096])
  const frames = [
    ...splitter.push(input.subarray(0, 3)),
    ...splitter.push(input.subarray(3, 10)),
    ...splitter.push(input.subarray(10))
  ]
  assert.equal(frames.length, 2)
  assert.equal(frames[0].length, 4)
  assert.ok(Math.abs(frames[0][0]) < 1e-6)
  assert.ok(Math.abs(frames[0][1] - 0.5) < 1e-4)
  assert.ok(Math.abs(frames[0][2] + 0.5) < 1e-4)
  assert.ok(Math.abs(frames[0][3] - 0.99997) < 1e-4)
  assert.ok(Math.abs(frames[1][0] + 1) < 1e-6)

  const tail = splitter.push(pcm16([8192, 0, 0, 0]))
  assert.equal(tail.length, 1)
  assert.ok(Math.abs(tail[0][0] + 0.125) < 1e-4)
  assert.ok(Math.abs(tail[0][1] - 0.25) < 1e-4)
})

test('Pcm16FrameSplitter carries a leftover byte into the next chunk', () => {
  const splitter = new Pcm16FrameSplitter(1)
  const input = pcm16([16384])
  assert.equal(splitter.push(input.subarray(0, 1)).length, 0)
  const frames = splitter.push(input.subarray(1))
  assert.equal(frames.length, 1)
  assert.ok(Math.abs(frames[0][0] - 0.5) < 1e-4)
})

test('frameLevel clamps the RMS-scaled level to 1', () => {
  assert.equal(frameLevel(new Float32Array(0)), 0)
  assert.equal(frameLevel(new Float32Array([0, 0, 0, 0])), 0)
  const level = frameLevel(new Float32Array([0.01, -0.01, 0.01, -0.01]))
  assert.ok(level > 0.1 && level < 0.2)
  assert.equal(frameLevel(new Float32Array([1, -1, 1, -1])), 1)
})

test('linuxAudioHint explains missing parec, unreachable servers and missing monitors', () => {
  const enoent = linuxAudioHint('spawn parec ENOENT')
  assert.match(enoent, /Install pulseaudio-utils/)
  const refused = linuxAudioHint('Connection failure: Connection refused')
  assert.match(refused, /No PulseAudio\/PipeWire server answered/)
  const monitor = linuxAudioHint("Failed to parse module arguments: @DEFAULT_MONITOR@ not found")
  assert.match(monitor, /No default output monitor was found/)
  assert.match(linuxAudioHint(''), /needs PulseAudio or PipeWire/)
  assert.match(linuxAudioHint('some other error\nsecond line'), /some other error/)
})
