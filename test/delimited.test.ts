import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delimiterFor, parseDelimited } from '../src/renderer/src/delimited.ts'

test('parses plain csv rows and columns', () => {
  const table = parseDelimited('name,qty\napple,3\npear,5\n', ',')
  assert.deepEqual(table.rows, [
    ['name', 'qty'],
    ['apple', '3'],
    ['pear', '5']
  ])
  assert.equal(table.columns, 2)
  assert.equal(table.truncated, false)
})

test('handles quoted fields, escaped quotes and embedded newlines', () => {
  const table = parseDelimited('a,"b,1","say ""hi""\nthere"\r\n1,2,3', ',')
  assert.deepEqual(table.rows, [
    ['a', 'b,1', 'say "hi"\nthere'],
    ['1', '2', '3']
  ])
})

test('handles crlf, trailing delimiter and tsv', () => {
  const table = parseDelimited('a\tb\t\r\n1\t2\t\r\n', delimiterFor('x.tsv'))
  assert.deepEqual(table.rows, [
    ['a', 'b', ''],
    ['1', '2', '']
  ])
  assert.equal(delimiterFor('x.csv'), ',')
})

test('caps rows and columns and reports truncation', () => {
  const wide = parseDelimited('a,b,c,d', ',', 10, 2)
  assert.deepEqual(wide.rows, [['a', 'b']])
  assert.equal(wide.truncated, true)

  const tall = parseDelimited('1\n2\n3\n4\n', ',', 2)
  assert.equal(tall.rows.length, 2)
  assert.equal(tall.truncated, true)
})

test('empty text yields an empty table', () => {
  const table = parseDelimited('', ',')
  assert.deepEqual(table.rows, [])
  assert.equal(table.columns, 0)
})
