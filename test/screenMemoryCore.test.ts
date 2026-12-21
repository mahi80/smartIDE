import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ScreenMemory,
  SCREEN_MEMORY_LIMIT,
  SCREEN_STORE_GAP_MS,
  screenSignatureDiff,
  type ScreenFrame
} from '../src/main/screenMemoryCore.ts'
import {
  buildAnswerPrompt,
  buildScreenContent,
  formatContactSheetNote,
  formatScreenMemoryNote
} from '../src/main/answerCore.ts'

function frame(at: number, data: string): ScreenFrame {
  return { at, data, width: 1920, height: 1080, displayId: '1' }
}

function signature(changedPixels: Array<[number, number, number]>, fill = 40): Uint8Array {
  const bytes = new Uint8Array(32 * 32 * 4).fill(fill)
  for (const [pixel, channel, value] of changedPixels) bytes[pixel * 4 + channel] = value
  return bytes
}

test('screen memory stores first frame, skips duplicates and small visual changes', () => {
  const memory = new ScreenMemory()
  const base = signature([])
  assert.equal(memory.add(frame(1_000, 'a'), base), true)
  assert.equal(memory.add(frame(4_000, 'a'), base), false)
  // One tiny changed pixel stays under the diff threshold and inside the gap.
  const tiny = signature([[10, 0, 200]])
  assert.equal(memory.add(frame(7_000, 'b'), tiny), false)
  // Three changed pixels count as a real screen change.
  const real = signature([
    [10, 0, 200],
    [11, 1, 200],
    [12, 2, 200]
  ])
  assert.equal(memory.add(frame(10_000, 'c'), real), true)
  assert.equal(memory.size, 2)
})

test('screen memory captures slow edits after the store gap and keeps a bounded ring', () => {
  const memory = new ScreenMemory()
  const base = signature([])
  memory.add(frame(1_000, 'a'), base)
  // Same signature but the gap elapsed: the slow edit is still recorded.
  assert.equal(memory.add(frame(1_000 + SCREEN_STORE_GAP_MS, 'a-slow'), base), true)
  for (let index = 0; index < SCREEN_MEMORY_LIMIT + 5; index += 1) {
    const value = index % 2 === 0 ? 200 : 40
    memory.add(
      frame(100_000 + index * 1_000, `f-${index}`),
      signature([
        [0, 0, value],
        [1, 1, value],
        [2, 2, value]
      ])
    )
  }
  assert.equal(memory.size, SCREEN_MEMORY_LIMIT)
})

test('screen memory returns earlier distinct frames oldest first', () => {
  const memory = new ScreenMemory()
  memory.add(frame(1_000, 'one'))
  memory.add(frame(5_000, 'two'))
  memory.add(frame(9_000, 'three'))
  const current = frame(13_000, 'three')
  assert.deepEqual(
    memory.historyBefore(current, 2).map((item) => item.data),
    ['one', 'two']
  )
  assert.deepEqual(
    memory.historyBefore(frame(17_000, 'four'), 1).map((item) => item.data),
    ['three']
  )
  assert.deepEqual(memory.historyBefore(null, 2), [])
  memory.clear()
  assert.equal(memory.size, 0)
})

test('screen memory samples scroll frames evenly across the stored history', () => {
  const memory = new ScreenMemory()
  for (let index = 1; index <= 9; index += 1) {
    memory.add(frame(index * 1_000, `f${index}`))
  }
  const current = frame(10_000, 'f10')
  memory.add(current)
  assert.deepEqual(
    memory.historyBefore(current, 4).map((item) => item.data),
    ['f1', 'f4', 'f6', 'f9']
  )
  assert.match(formatContactSheetNote(9), /contact-sheet image is attached with 9 screenshots/)
  assert.match(formatContactSheetNote(9), /last tile is the current screen/)
  assert.equal(formatContactSheetNote(1), '')
})

test('screen memory seeds persisted frames, emits stored frames and returns all oldest first', () => {
  const stored: string[] = []
  const memory = new ScreenMemory((frame) => stored.push(frame.data))
  memory.seed([frame(3_000, 'three'), frame(1_000, 'one'), frame(2_000, 'two'), frame(2_500, 'two')])
  assert.deepEqual(
    memory.all().map((item) => item.data),
    ['one', 'two', 'three']
  )
  assert.equal(memory.add(frame(4_000, 'three'), null), false)
  assert.equal(memory.add(frame(5_000, 'four'), null), true)
  assert.deepEqual(stored, ['four'])
})

test('screen signature diff counts only noticeably changed pixels', () => {
  const previous = signature([])
  const next = signature([
    [0, 0, 70],
    [1, 1, 64],
    [2, 2, 45]
  ])
  assert.equal(screenSignatureDiff(previous, next), 2)
})

test('screen answer content attaches earlier frames oldest first before the current screen', () => {
  const current = { at: 30_000, data: 'now' }
  const earlier = [
    { at: 5_000, data: 'old-one' },
    { at: 25_000, data: 'old-two' }
  ]
  const content = buildScreenContent('answer this', current, earlier)
  assert.deepEqual(
    content.map((block) => (block.type === 'text' ? `text:${block.text.slice(0, 18)}` : `image:${block.source.data}`)),
    [
      'text:Earlier screen sna',
      'text:Earlier screen 1 o',
      'image:old-one',
      'text:Earlier screen 2 o',
      'image:old-two',
      'text:Current screen:',
      'image:now',
      'text:answer this'
    ]
  )
  const single = buildScreenContent('answer this', current)
  assert.equal(single.length, 2)
  assert.equal(buildScreenContent('no screen', null, earlier).length, 1)
})

test('answer prompt includes the screen memory block only when earlier snapshots exist', () => {
  assert.equal(formatScreenMemoryNote(0), '')
  assert.ok(formatScreenMemoryNote(2).includes('2 earlier screen snapshot(s)'))
  const without = buildAnswerPrompt({ mode: 'explain', question: 'Why this change?' })
  const withMemory = buildAnswerPrompt({
    mode: 'explain',
    question: 'Why this change?',
    screenBlock: formatScreenMemoryNote(2)
  })
  assert.ok(!without.includes('Screen memory:'))
  assert.ok(withMemory.includes('Screen memory: 2 earlier screen snapshot(s)'))
  assert.ok(withMemory.indexOf('Screen memory:') < withMemory.indexOf('The interviewer\'s line:'))
})
