import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDesignCodebaseQaPrompt,
  buildDesignRevisePrompt,
  cleanDesignAnswer,
  DESIGN_CODEBASE_QA_SYSTEM,
  DESIGN_DOC_END,
  DESIGN_DOC_START,
  parseRevisedDesign
} from '../src/main/designChatCore.ts'

test('builds a revise prompt with the current document and the request', () => {
  const prompt = buildDesignRevisePrompt('Add retries', '# Design\n\nBody')
  assert.match(prompt, /^Current design document:\n\n# Design\n\nBody/)
  assert.match(prompt, /New requirement or change request:\nAdd retries$/)
})

test('builds a revise prompt when the document is empty', () => {
  const prompt = buildDesignRevisePrompt('Write the design', '   ')
  assert.match(prompt, /There is no design document yet/)
  assert.match(prompt, /Write the design$/)
})

test('parses markers, summary and the updated document', () => {
  const raw = `Added a retry section.\n${DESIGN_DOC_START}\n# Design\n\n## Retries\n\n3 attempts\n${DESIGN_DOC_END}\n`
  const parsed = parseRevisedDesign(raw)
  assert.ok(parsed)
  assert.equal(parsed.summary, 'Added a retry section.')
  assert.equal(parsed.doc, '# Design\n\n## Retries\n\n3 attempts\n')
})

test('rejects a truncated reply whose closing marker is missing', () => {
  const raw = `Summary\n${DESIGN_DOC_START}\n# Design\n\n## Retries\n\n3 att`
  assert.equal(parseRevisedDesign(raw), null)
})

test('falls back to a fenced markdown block when markers are ignored', () => {
  const raw = 'Here is the update:\n```markdown\n# Design\n\n## Retries\n\n3 attempts\n```\n'
  const parsed = parseRevisedDesign(raw)
  assert.ok(parsed)
  assert.equal(parsed.summary, 'Here is the update:')
  assert.equal(parsed.doc, '# Design\n\n## Retries\n\n3 attempts\n')
})

test('falls back to raw markdown or a heading after a preamble', () => {
  const direct = parseRevisedDesign('# Design\n\n## Retries\n\n3 attempts')
  assert.ok(direct)
  assert.equal(direct.doc, '# Design\n\n## Retries\n\n3 attempts\n')

  const preamble = parseRevisedDesign('Updated the retry flow:\n\n# Design\n\n## Retries\n\n3 attempts')
  assert.ok(preamble)
  assert.equal(preamble.summary, 'Updated the retry flow:')
  assert.equal(preamble.doc, '# Design\n\n## Retries\n\n3 attempts\n')
})

test('rejects replies without a markdown document', () => {
  assert.equal(parseRevisedDesign(''), null)
  assert.equal(parseRevisedDesign('I cannot change the document.'), null)
  assert.equal(parseRevisedDesign(`${DESIGN_DOC_START}\nshort\n${DESIGN_DOC_END}`), null)
})

test('builds a read-only codebase question prompt and strips document wrappers from answers', () => {
  const prompt = buildDesignCodebaseQaPrompt(
    'Where is calculateTotal used?',
    '## Complete workspace index\nsrc/cart.ts\n@@ src/cart.ts:1-3\n1: export function calculateTotal() {}',
    '# Design\n\nOld content'
  )
  assert.match(prompt, /Workspace codebase context:/)
  assert.match(prompt, /src\/cart\.ts:1-3/)
  assert.match(prompt, /Question about the workspace codebase/)
  assert.match(prompt, /Where is calculateTotal used\?/)
  assert.match(prompt, /Current design document \(reference only/)
  assert.match(DESIGN_CODEBASE_QA_SYSTEM, /read-only question-answering mode/)
  assert.match(DESIGN_CODEBASE_QA_SYSTEM, /path:line or path:start-end/)
  assert.match(DESIGN_CODEBASE_QA_SYSTEM, /do not output a document wrapper/i)

  assert.equal(cleanDesignAnswer('  The function is in src/cart.ts:1.  '), 'The function is in src/cart.ts:1.')
  assert.equal(
    cleanDesignAnswer(`See src/cart.ts:1.\n${DESIGN_DOC_START}\n# Design\n${DESIGN_DOC_END}`),
    'See src/cart.ts:1.'
  )
})
