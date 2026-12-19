import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SESSION_MEMORY_FRAMES,
  formatSessionMemoryPrompt,
  selectSessionFrames
} from '../src/main/sessionMemoryCore.ts'
import type { ScreenFrame } from '../src/main/screenMemoryCore.ts'

function frame(at: number, data: string): ScreenFrame {
  return { at, data, width: 1920, height: 1080, displayId: '1' }
}

test('selectSessionFrames keeps the newest distinct frames oldest first', () => {
  const frames = [
    frame(1_000, 'a'),
    frame(2_000, 'b'),
    frame(2_500, 'b'),
    frame(3_000, 'c'),
    frame(4_000, 'd'),
    frame(5_000, 'e'),
    frame(6_000, 'f')
  ]
  assert.deepEqual(
    selectSessionFrames(frames, 3).map((item) => item.data),
    ['d', 'e', 'f']
  )
  assert.equal(selectSessionFrames(frames).length, SESSION_MEMORY_FRAMES)
  assert.deepEqual(selectSessionFrames(frames, 0), [])
  assert.deepEqual(selectSessionFrames([frame(1, '')], 2), [])
})

test('formatSessionMemoryPrompt includes interviewer asks and screenshot timeline', () => {
  const frames = [
    frame(Date.UTC(2026, 0, 1, 10, 0, 1), 'one'),
    frame(Date.UTC(2026, 0, 1, 10, 0, 20), 'two')
  ]
  const prompt = formatSessionMemoryPrompt({
    transcript: '- QUESTION: Build the payments dashboard.\n- STATEMENT: Use React.',
    frames,
    attachedCount: 2
  })
  assert.match(prompt, /Session memory \(continuous screenshots \+ interviewer asks\)/)
  assert.match(prompt, /Interviewer asks and statements so far, oldest first:\n- QUESTION: Build the payments dashboard\./)
  assert.match(prompt, /Screenshot memory: 2 screenshot\(s\) captured this session, oldest first:/)
  assert.match(prompt, /- Screenshot 1: \d{2}:\d{2}:\d{2}/)
  assert.match(prompt, /- Screenshot 2: \d{2}:\d{2}:\d{2}/)
  assert.match(prompt, /last 2 screenshot\(s\).*attached to this message as images/i)
  assert.match(prompt, /build or update the codebase from this memory/i)
})

test('formatSessionMemoryPrompt handles empty transcript and empty frames', () => {
  const prompt = formatSessionMemoryPrompt({ transcript: '', frames: [], attachedCount: 0 })
  assert.match(prompt, /Interviewer asks and statements so far, oldest first: \(none captured yet\)/)
  assert.match(prompt, /Screenshot memory: no screenshots captured yet\./)
  assert.doesNotMatch(prompt, /attached to this message/)
})
