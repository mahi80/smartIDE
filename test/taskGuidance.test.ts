import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTaskPoints } from '../src/main/designAskCore.ts'
import { acceptanceStep, decisionQuestion, inferTaskScope, prioritizeTask } from '../src/shared/taskGuidance.ts'
import type { AcceptanceMatrix, AcceptanceStatus } from '../src/shared/types.ts'

test('scope follows delivery expectations rather than any mention of production', () => {
  assert.equal(inferTaskScope('Technical interview. A production-ready system is not expected.'), 'PoC')
  assert.equal(inferTaskScope('Build a proof of concept; no enterprise features.'), 'PoC')
  assert.equal(inferTaskScope('Production deployment with an internal demo.'), 'Enterprise')
  assert.equal(inferTaskScope('Prototype and deploy to production.'), 'Unclear')
  assert.equal(inferTaskScope('Create a file importer.'), 'Unclear')
  assert.equal(inferTaskScope('Not a proof of concept; ship to production.'), 'Enterprise')
  assert.equal(inferTaskScope('Build a production app for customers.'), 'Enterprise')
  assert.equal(inferTaskScope('A prototype. Later deploy to production.'), 'PoC')
  assert.equal(inferTaskScope('Build a prototype. Deploy to production later.'), 'PoC')
  assert.equal(inferTaskScope('Build a PoC. Production ready will come later.'), 'PoC')
  assert.equal(inferTaskScope('Support 99.99% uptime and disaster recovery.'), 'Enterprise')
  assert.equal(inferTaskScope('PoC for an enterprise client.'), 'PoC')
  assert.equal(inferTaskScope('A demo. Must support 24/7 operations with an SLA and disaster recovery.'), 'Enterprise')
})

test('preserve exact paragraph coordinates through markdown cleanup, tables and duplicate bullets', () => {
  const brief = ['\uFEFF---', 'title: Demo', '---', '## Required behavior', '', '- **Show** every citation', '  with its source.', '```', 'must ignore', '```', '- Show every citation with its source.', '| Key | Text |', '| --- | --- |', '| A | Verify input |'].join('\r\n')
  const points = buildTaskPoints(brief, '# System\n\n- Show every citation\n  with its source.')
  assert.deepEqual(points.map(({ fromLine, toLine }) => [fromLine, toLine]), [[6, 7], [11, 11], [14, 14]])
  assert.deepEqual(points[0].design, { fromLine: 3, toLine: 4 })
  assert.equal(points[2].design, null)
  assert.equal(prioritizeTask(points, 'PoC')[0].fromLine, 14)
})

test('guide does not silently truncate the list at the coverage panel limit', () => {
  const points = buildTaskPoints(Array.from({ length: 50 }, (_, i) => `- Provide feature ${i}`).join('\n'), '')
  assert.equal(points.length, 50)
  assert.equal(points[49].fromLine, 50)
})

test('prioritize a working path for PoC and operations for enterprise, never skip privacy', () => {
  const items = buildTaskPoints('## Required behavior\n- Retrieve matching documents.\n- Log audit events.\n- Protect personal data.', '')
  assert.deepEqual(prioritizeTask(items, 'PoC').map((item) => item.fromLine), [4, 2, 3])
  assert.deepEqual(prioritizeTask(items, 'Enterprise').map((item) => item.fromLine), [4, 3, 2])
  assert.match(decisionQuestion(items[0].text, 'Enterprise'), /outage/)
  assert.match(decisionQuestion(items[0].text, 'PoC'), /sample input/)
  assert.match(decisionQuestion('Critically examine unsupported conclusions', 'PoC'), /counterexample/)
})

test('design edits invalidate verification and a failed check takes priority over implementation', () => {
  const matrix = (...states: AcceptanceStatus[]) => ({ requirements: states.map((status, i) => ({ status, requirementId: `FR-${i + 1}` })) }) as AcceptanceMatrix
  assert.match(acceptanceStep(matrix('verified'), true, 'Enterprise'), /Save/)
  assert.match(acceptanceStep(matrix('implemented', 'failed', 'tested', 'verified'), false, 'PoC'), /1\/4 verified.*FR-2/)
  const orphan = matrix('verified', 'failed')
  orphan.requirements[0].orphan = true
  assert.match(acceptanceStep(orphan, false, 'Enterprise'), /0\/2 verified.*failure.*FR-2/)
  assert.match(acceptanceStep(matrix('verified'), false, 'Enterprise'), /rollback/)
  assert.doesNotMatch(acceptanceStep(null, false, 'PoC'), /verified/)
})
