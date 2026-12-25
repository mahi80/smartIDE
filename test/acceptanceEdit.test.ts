import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAcceptanceMatrix } from '../src/main/acceptanceCore.ts'
import {
  applyAcceptanceLineDelete,
  applyAcceptanceTextEdit,
  composeAcceptanceCriterion,
  inferAcceptanceKind,
  insertAcceptanceCriterion,
  type AcceptanceInsertExisting
} from '../src/shared/acceptanceEdit.ts'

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

test('inserts explicit criteria into the acceptance section and re-parses line metadata', () => {
  const doc = docLines()
  const first = insertAcceptanceCriterion(doc, {
    kind: 'evaluation',
    text: 'Run deep evaluation on a golden dataset',
    existing: existingFromDoc(doc)
  })
  assert.ok(first)
  assert.equal(first.requirementId, 'EVAL-1')
  assert.equal(first.sourceKind, 'explicit')
  assert.equal(first.section, 'Acceptance criteria')
  assert.match(first.doc, /## Acceptance criteria\n- EVAL-1: Run deep evaluation on a golden dataset/)
  const firstMatrix = buildAcceptanceMatrix(first.doc, [], [], 2000)
  const firstRow = firstMatrix.requirements.find((row) => row.requirementId === 'EVAL-1')!
  assert.equal(firstRow.text, 'Run deep evaluation on a golden dataset')
  assert.equal(firstRow.sourceLine, first.lineIndex)
  assert.equal(firstRow.section, 'Acceptance criteria')

  const second = insertAcceptanceCriterion(first.doc, {
    kind: 'functional',
    text: 'Show a saved confirmation to the user',
    existing: existingFromDoc(first.doc)
  })
  assert.ok(second)
  assert.equal(second.requirementId, 'FR-3')
  assert.equal(second.lineIndex, first.lineIndex + 1)
  assert.match(
    second.doc,
    /## Acceptance criteria\n- EVAL-1:[^\n]*\n- FR-3: Show a saved confirmation to the user/
  )
  const secondMatrix = buildAcceptanceMatrix(second.doc, [], [], 3000)
  assert.equal(
    secondMatrix.requirements.find((row) => row.requirementId === 'FR-3')?.sourceLine,
    second.lineIndex
  )
  assert.equal(
    secondMatrix.requirements.find((row) => row.requirementId === 'EVAL-1')?.sourceLine,
    first.lineIndex
  )
})

test('inserts into auto-numbered bullet and table sections without losing rows', () => {
  const doc = docLines()
  const existing = existingFromDoc(doc)

  const nfr = insertAcceptanceCriterion(doc, {
    kind: 'non-functional',
    text: 'p95 latency under 1s',
    existing
  })
  assert.ok(nfr)
  assert.equal(nfr.requirementId, 'NFR-2')
  assert.equal(nfr.sourceKind, 'table')
  assert.deepEqual(nfr.sourceCells, ['Non-functional', 'p95 latency under 1s'])
  assert.match(
    nfr.doc,
    /\| Latency \| p95 under 2s \|\n\| Non-functional \| p95 latency under 1s \|/
  )
  const nfrMatrix = buildAcceptanceMatrix(nfr.doc, [], [], 2000)
  assert.equal(
    nfrMatrix.requirements.find((row) => row.requirementId === 'NFR-1')?.text,
    'Latency — p95 under 2s'
  )
  const addedNfr = nfrMatrix.requirements.find((row) => row.requirementId === 'NFR-2')!
  assert.equal(addedNfr.text, 'Non-functional — p95 latency under 1s')
  assert.equal(addedNfr.sourceLine, nfr.lineIndex)
  assert.deepEqual(addedNfr.sourceCells, ['Non-functional', 'p95 latency under 1s'])

  const sec = insertAcceptanceCriterion(doc, {
    kind: 'security',
    text: 'Rotate API keys',
    existing
  })
  assert.ok(sec)
  assert.equal(sec.requirementId, 'SEC-3')
  assert.equal(sec.sourceKind, 'bullet')
  const secMatrix = buildAcceptanceMatrix(sec.doc, [], [], 3000)
  assert.deepEqual(
    secMatrix.requirements
      .filter((row) => row.requirementId.startsWith('SEC-'))
      .map((row) => row.requirementId),
    ['SEC-1', 'SEC-2', 'SEC-3']
  )
  const addedSec = secMatrix.requirements.find((row) => row.requirementId === 'SEC-3')!
  assert.equal(addedSec.text, 'Rotate API keys')
  assert.equal(addedSec.sourceLine, sec.lineIndex)
})

test('deletes explicit, bullet and table criteria only when the source line matches', () => {
  const doc = docLines()
  const matrix = buildAcceptanceMatrix(doc, [], [], 1000)
  const fr2 = matrix.requirements.find((row) => row.requirementId === 'FR-2')!
  const afterFr = applyAcceptanceLineDelete(doc, fr2)
  assert.ok(afterFr)
  assert.doesNotMatch(afterFr, /FR-2/)
  assert.match(afterFr, /FR-1/)
  assert.equal(applyAcceptanceLineDelete(doc, { ...fr2, requirementId: 'FR-99' }), null)
  const frMatrix = buildAcceptanceMatrix(afterFr, [], [], 2000)
  assert.equal(frMatrix.requirements.find((row) => row.requirementId === 'FR-2'), undefined)
  assert.equal(frMatrix.requirements.find((row) => row.requirementId === 'FR-1')?.sourceLine, 2)

  const nfr = matrix.requirements.find((row) => row.requirementId === 'NFR-1')!
  const afterNfr = applyAcceptanceLineDelete(doc, nfr)
  assert.ok(afterNfr)
  assert.doesNotMatch(afterNfr, /p95 under 2s/)
  assert.equal(
    buildAcceptanceMatrix(afterNfr, [], [], 3000).requirements.find(
      (row) => row.requirementId === 'NFR-1'
    ),
    undefined
  )

  const sec = matrix.requirements.find((row) => row.requirementId === 'SEC-1')!
  const afterSec = applyAcceptanceLineDelete(doc, sec)
  assert.ok(afterSec)
  const secMatrix = buildAcceptanceMatrix(afterSec, [], [], 4000)
  const secRows = secMatrix.requirements.filter((row) => row.requirementId.startsWith('SEC-'))
  assert.equal(secRows.length, 1)
  assert.equal(secRows[0].requirementId, 'SEC-1')
  assert.equal(secRows[0].text, 'Redact PII')
})

test('insert then delete lines restores the original document', () => {
  const doc = docLines()
  const inserted = insertAcceptanceCriterion(doc, {
    kind: 'functional',
    text: 'Temporary criterion',
    existing: existingFromDoc(doc)
  })
  assert.ok(inserted)
  const deleted = applyAcceptanceLineDelete(inserted.doc, {
    requirementId: inserted.requirementId,
    sourceLine: inserted.lineIndex,
    sourceKind: inserted.sourceKind,
    text: inserted.text
  })
  assert.equal(deleted, doc)
})

function existingFromDoc(doc: string): AcceptanceInsertExisting[] {
  return buildAcceptanceMatrix(doc, [], [], 1000).requirements.map((row) => ({
    requirementId: row.requirementId,
    sourceKind: row.sourceKind,
    sourceLine: row.sourceLine,
    orphan: row.orphan
  }))
}

test('acceptance kind inference and richer criteria cover functional, non-functional and impact', () => {
  assert.equal(inferAcceptanceKind('Ingest tickets from data/tickets.jsonl.'), 'functional')
  assert.equal(inferAcceptanceKind('p95 latency stays under 2s.'), 'non-functional')
  assert.equal(inferAcceptanceKind('Never expose customer secrets.'), 'security')
  assert.equal(
    inferAcceptanceKind('Report calibration metrics on the held-out set.'),
    'evaluation'
  )

  const evaluation = composeAcceptanceCriterion(
    'Report calibration metrics on the held-out set.',
    'evaluation'
  )
  assert.match(evaluation, /^Report calibration metrics on the held-out set\./)
  assert.match(evaluation, /Functional:/)
  assert.match(evaluation, /Non-functional:/)
  assert.match(evaluation, /Business impact if omitted:/)
  assert.match(evaluation, /golden or held-out dataset/i)
  assert.match(evaluation, /precision, recall and F1/i)
  assert.ok(evaluation.length <= 400)

  const security = composeAcceptanceCriterion('Never expose customer secrets.', 'security')
  assert.match(security, /negative and abuse tests/i)
  assert.match(security, /sensitive data can leak/i)

  const long = composeAcceptanceCriterion(`Requirement ${'x'.repeat(500)}`, 'functional')
  assert.ok(long.length <= 400)
  assert.ok(long.endsWith('.'))
})
