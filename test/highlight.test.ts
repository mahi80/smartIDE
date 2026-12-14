import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseHighlightTag, stripHighlightTag } from '../src/shared/highlightTag.ts'

test('parses the highlight marker from model output', () => {
  assert.deepEqual(parseHighlightTag('Some bullets\n[HIGHLIGHT 12-34]'), {
    fromLine: 12,
    toLine: 34
  })
  assert.deepEqual(parseHighlightTag('[highlight 3 - 5]'), { fromLine: 3, toLine: 5 })
  assert.equal(parseHighlightTag('no marker here'), null)
})

test('normalizes reversed or invalid line ranges', () => {
  assert.deepEqual(parseHighlightTag('[HIGHLIGHT 40-12]'), { fromLine: 40, toLine: 40 })
  assert.deepEqual(parseHighlightTag('[HIGHLIGHT 0-7]'), { fromLine: 1, toLine: 7 })
})

test('strips the marker without leaving stray blank lines', () => {
  assert.equal(
    stripHighlightTag('• does x\n• risk y\n[HIGHLIGHT 4-9]\n'),
    '• does x\n• risk y'
  )
  assert.equal(stripHighlightTag('plain answer'), 'plain answer')
})
