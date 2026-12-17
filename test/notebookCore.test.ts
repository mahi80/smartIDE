import { test } from 'node:test'
import assert from 'node:assert/strict'
import { notebookToText, parseNotebook } from '../src/shared/notebookCore.ts'

const notebook = JSON.stringify({
  nbformat: 4,
  metadata: { kernelspec: { display_name: 'Python 3.12', name: 'python3', language: 'python' } },
  cells: [
    { cell_type: 'markdown', metadata: {}, source: ['# Demo\n', 'Some text'] },
    {
      cell_type: 'code',
      execution_count: 2,
      metadata: {},
      source: ['print("hi")\n', 'x = 40 + 2\nx'],
      outputs: [
        { output_type: 'stream', name: 'stdout', text: ['hi\n'] },
        { output_type: 'execute_result', execution_count: 2, data: { 'text/plain': ['42'] }, metadata: {} },
        { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['Traceback…', 'ValueError: bad'] }
      ]
    },
    {
      cell_type: 'code',
      execution_count: null,
      metadata: {},
      source: 'plot()',
      outputs: [{ output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=' }, metadata: {} }]
    }
  ]
})

test('parseNotebook reads cells, outputs and kernel metadata', () => {
  const doc = parseNotebook(notebook)
  assert.equal(doc.kernel, 'Python 3.12')
  assert.equal(doc.language, 'python')
  assert.equal(doc.cells.length, 3)
  assert.equal(doc.cells[0].cellType, 'markdown')
  assert.equal(doc.cells[0].source, '# Demo\nSome text')
  assert.equal(doc.cells[1].executionCount, 2)
  assert.equal(doc.cells[1].outputs.length, 3)
  assert.deepEqual(doc.cells[1].outputs[0], { type: 'stream', name: 'stdout', text: 'hi\n' })
  assert.deepEqual(doc.cells[1].outputs[1], {
    type: 'data',
    result: true,
    mime: 'text/plain',
    text: '42'
  })
  const err = doc.cells[1].outputs[2]
  assert.equal(err.type, 'error')
  assert.equal(err.type === 'error' ? err.ename : '', 'ValueError')
  const image = doc.cells[2].outputs[0]
  assert.equal(image.type, 'data')
  assert.deepEqual(image.type === 'data' ? image.image : null, {
    mediaType: 'image/png',
    base64: 'iVBORw0KGgo='
  })
})

test('parseNotebook rejects malformed JSON and empty input', () => {
  assert.throws(() => parseNotebook('not json'), /not valid JSON/)
  assert.equal(parseNotebook('{}').cells.length, 0)
})

test('notebookToText renders a readable cell transcript for chat attachments', () => {
  const text = notebookToText(parseNotebook(notebook))
  assert.match(text, /Jupyter notebook \(Python 3\.12, 3 cells\)/)
  assert.match(text, /## Cell 1 \[markdown\]/)
  assert.match(text, /## Cell 2 \[2\]/)
  assert.match(text, /--- stdout ---/)
  assert.match(text, /\b42\b/)
  assert.match(text, /error: ValueError: bad/)
  assert.match(text, /image\/png image/)
})
