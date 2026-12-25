import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAcceptanceMatrix } from '../src/main/acceptanceCore.ts'
import { applyAcceptanceTextEdit } from '../src/shared/acceptanceEdit.ts'

function docLines() {
  return [
    '# Support bot',
    '## 11. Functional requirements',
    '- FR-1: Answer questions with citations',
    '- FR-2: Escalate to a ticket',
    '## 12. Non-functional requirements',
    '| Area | Target |',
    '| --- | --- |',
    '| Latency | p95 under 2s |',
    '## 13. Security',
    '- Block prompt injection',
    '- Redact PII'
  ].join('\n')
}

test('acceptance rows expose design line metadata and edits rewrite those lines', () => {
  const doc = docLines()
  const matrix = buildAcceptanceMatrix(doc, [], [], 1000)
  const fr1 = matrix.requirements.find((row) => row.requirementId === 'FR-1')!
  assert.equal(fr1.sourceKind, 'explicit')
  assert.equal(fr1.sourceLine, 2)

  const editedExplicit = applyAcceptanceTextEdit(doc, fr1, 'Answer with citations and show source links')
  assert.ok(editedExplicit)
  assert.match(editedExplicit, /- FR-1: Answer with citations and show source links/)

  const nfr1 = matrix.requirements.find((row) => row.requirementId === 'NFR-1')!
  assert.equal(nfr1.sourceKind, 'table')
  assert.deepEqual(nfr1.sourceCells, ['Latency', 'p95 under 2s'])
  const editedTable = applyAcceptanceTextEdit(doc, nfr1, 'Latency — p95 under 1s')
  assert.ok(editedTable)
  assert.match(editedTable, /\| Latency \| p95 under 1s \|/)

  const sec1 = matrix.requirements.find((row) => row.requirementId === 'SEC-1')!
  assert.equal(sec1.sourceKind, 'bullet')
  const editedBullet = applyAcceptanceTextEdit(doc, sec1, 'Block prompt injection and jailbreaks')
  assert.ok(editedBullet)
  assert.match(editedBullet, /- Block prompt injection and jailbreaks/)
  assert.match(editedBullet, /- Redact PII/)
})

test('acceptance edits ignore orphan rows and empty replacements', () => {
  const doc = docLines()
  const matrix = buildAcceptanceMatrix(doc, [], [], 1000)
  const fr1 = matrix.requirements.find((row) => row.requirementId === 'FR-1')!
  assert.equal(applyAcceptanceTextEdit(doc, fr1, '   '), null)
  assert.equal(
    applyAcceptanceTextEdit(
      doc,
      { requirementId: 'FR-99', sourceKind: 'explicit', sourceLine: 2 },
      'Should not edit another requirement'
    ),
    null
  )
  assert.equal(
    applyAcceptanceTextEdit(doc, { requirementId: 'FR-99', text: 'orphan' }, 'Nope'),
    null
  )
})
