import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseJsonl } from '../src/renderer/src/jsonl.ts'

test('parses one JSON object per line and unions keys in first-seen order', () => {
  const table = parseJsonl(
    '{"id":1,"claim":"first"}\n{"doc_id":4983,"title":"T","abstract":["a","b"],"structured":true}\n'
  )
  assert.deepEqual(table.columns, ['id', 'claim', 'doc_id', 'title', 'abstract', 'structured'])
  assert.deepEqual(table.rows, [
    ['1', 'first', '', '', '', ''],
    ['', '', '4983', 'T', '["a","b"]', 'true']
  ])
  assert.equal(table.truncated, false)
  assert.equal(table.skipped, 0)
})

test('handles BOM, CRLF, blank lines and invalid lines', () => {
  const table = parseJsonl('\uFEFF{"a":1}\r\n\r\nnot json\n{"a":null,"b":2}\r\n')
  assert.deepEqual(table.columns, ['a', 'b'])
  assert.deepEqual(table.rows, [
    ['1', ''],
    ['', '2']
  ])
  assert.equal(table.skipped, 1)
})

test('caps rows, columns and long cell values', () => {
  const text = [
    '{"a":"x","b":1,"c":2}',
    '{"a":"' + 'y'.repeat(50) + '","b":1,"c":2}',
    '{"a":"z"}',
    ''
  ].join('\n')
  const table = parseJsonl(text, 1, 2, 10)
  assert.equal(table.rows.length, 1)
  assert.deepEqual(table.columns, ['a', 'b'])
  assert.equal(table.truncated, true)

  const narrow = parseJsonl('{"a":"' + 'y'.repeat(50) + '"}', 10, 10, 10)
  assert.equal(narrow.rows[0][0], 'yyyyyyyyyy…')
})

test('non-object lines use a value column', () => {
  const table = parseJsonl('{"a":1}\n[1,2]\n"text"\n')
  assert.deepEqual(table.columns, ['a', 'value'])
  assert.deepEqual(table.rows, [
    ['1', ''],
    ['', '[1,2]'],
    ['', 'text']
  ])
})

test('empty or whitespace-only input yields an empty table', () => {
  const empty = parseJsonl('')
  assert.deepEqual(empty.columns, [])
  assert.deepEqual(empty.rows, [])
  const blank = parseJsonl(' \n\r\n\t')
  assert.deepEqual(blank.columns, [])
  assert.deepEqual(blank.rows, [])
  assert.equal(blank.skipped, 0)
})
