import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown, parseProseBlocks } from '../src/renderer/src/markdownBlocks.ts'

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
    { kind: 'list', ordered: true, start: 1, items: ['one', 'two'] }
  ])
})

test('switching between bullet and number starts a new list', () => {
  assert.deepEqual(parseProseBlocks('- a\n1. b'), [
    { kind: 'list', ordered: false, items: ['a'] },
    { kind: 'list', ordered: true, start: 1, items: ['b'] }
  ])
})

test('more than six hashes is plain text', () => {
  assert.deepEqual(parseProseBlocks('####### nope'), [{ kind: 'text', text: '####### nope' }])
})

test('empty input yields no blocks', () => {
  assert.deepEqual(parseProseBlocks(''), [])
})

test('CRLF line endings parse like LF and leave no carriage returns', () => {
  assert.deepEqual(parseProseBlocks('# Title\r\n- one\r\n- two\r\nend\r\n'), [
    { kind: 'heading', level: 1, text: 'Title' },
    { kind: 'list', ordered: false, items: ['one', 'two'] },
    { kind: 'text', text: 'end\n' }
  ])
})

test('an indented line continues the previous list item', () => {
  assert.deepEqual(parseProseBlocks('- first item\n  carries on here\n- second'), [
    { kind: 'list', ordered: false, items: ['first item\ncarries on here', 'second'] }
  ])
})

test('a blank line then unindented text ends the list', () => {
  assert.deepEqual(parseProseBlocks('- item\n\nafter'), [
    { kind: 'list', ordered: false, items: ['item'] },
    { kind: 'text', text: '\nafter' }
  ])
})

test('an ordered list keeps its starting number', () => {
  assert.deepEqual(parseProseBlocks('3. third\n4. fourth'), [
    { kind: 'list', ordered: true, start: 3, items: ['third', 'fourth'] }
  ])
})

test('a "# heading" line inside fenced code stays code', () => {
  assert.deepEqual(parseMarkdown('Intro\n```python\n# heading-like comment\nx = 1\n```\n# Real'), [
    { kind: 'prose', blocks: [{ kind: 'text', text: 'Intro\n' }] },
    { kind: 'code', lang: 'python', code: '# heading-like comment\nx = 1' },
    { kind: 'prose', blocks: [{ kind: 'heading', level: 1, text: 'Real' }] }
  ])
})

test('an unterminated fence (a streaming answer) is still code', () => {
  assert.deepEqual(parseMarkdown('```js\nconst a = 1'), [
    { kind: 'code', lang: 'js', code: 'const a = 1' }
  ])
})

test('fences with CRLF line endings keep clean code and language', () => {
  assert.deepEqual(parseMarkdown('```py\r\nprint(1)\r\n```\r\n'), [
    { kind: 'code', lang: 'py', code: 'print(1)' }
  ])
})
