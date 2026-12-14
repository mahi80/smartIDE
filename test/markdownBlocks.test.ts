import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseProseBlocks } from '../src/renderer/src/markdownBlocks.ts'

test('plain text stays one text block with its newlines', () => {
  assert.deepEqual(parseProseBlocks('one\ntwo\n'), [{ kind: 'text', text: 'one\ntwo\n' }])
})

test('ATX headings become heading blocks with their level', () => {
  assert.deepEqual(parseProseBlocks('# Title\n\n### Sub **bold**\nbody'), [
    { kind: 'heading', level: 1, text: 'Title' },
    { kind: 'text', text: '\n' },
    { kind: 'heading', level: 3, text: 'Sub **bold**' },
    { kind: 'text', text: 'body' }
  ])
})

test('a hash without a space is not a heading', () => {
  assert.deepEqual(parseProseBlocks('#hashtag and #1'), [{ kind: 'text', text: '#hashtag and #1' }])
})

test('consecutive bullets group into one unordered list', () => {
  assert.deepEqual(parseProseBlocks('Intro:\n- first\n* second\n+ third\nafter'), [
    { kind: 'text', text: 'Intro:\n' },
    { kind: 'list', ordered: false, items: ['first', 'second', 'third'] },
    { kind: 'text', text: 'after' }
  ])
})

test('numbered items group into an ordered list', () => {
  assert.deepEqual(parseProseBlocks('1. one\n2) two\n'), [
    { kind: 'list', ordered: true, items: ['one', 'two'] },
    { kind: 'text', text: '' }
  ].filter((block) => block.kind !== 'text' || block.text))
})

test('switching between bullet and number starts a new list', () => {
  assert.deepEqual(parseProseBlocks('- a\n1. b'), [
    { kind: 'list', ordered: false, items: ['a'] },
    { kind: 'list', ordered: true, items: ['b'] }
  ])
})

test('more than six hashes is plain text', () => {
  assert.deepEqual(parseProseBlocks('####### nope'), [{ kind: 'text', text: '####### nope' }])
})

test('empty input yields no blocks', () => {
  assert.deepEqual(parseProseBlocks(''), [])
})
