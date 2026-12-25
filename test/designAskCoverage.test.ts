import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDesignAskCoverage } from '../src/main/designAskCore.ts'
import type { DesignSource } from '../src/shared/types.ts'

function source(name: string, text: string): DesignSource {
  return { id: `workspace:${name}`, name, text, chars: text.length, truncated: false, ocr: false }
}

const TASK = `# Evidence investigator

Build an LLM system that retrieves evidence and cites abstracts.

## Requirements
- Ingest the supplied corpus in data/corpus.jsonl.
- Every answer must cite the abstract and passage.
- Refuse to answer when evidence is missing.
- Use Python 3.11 and no external paid APIs.
- Report calibration metrics on the held-out set.

## Required behaviors and outcomes
- A user uploads a question and receives a grounded answer with citations.
- Answers remain accurate on the held-out set.

## Background
- This document was reviewed by the team on Monday.
`

test('extracts key requirements and required behaviors from TASK.md', () => {
  const result = buildDesignAskCoverage('', 'can u check task.md', [
    source('TASK.md', TASK)
  ])
  assert.deepEqual(result.sources, ['TASK.md'])
  const keyTexts = result.keyRequirements.map((item) => item.text)
  assert.ok(keyTexts.some((text) => text.includes('data/corpus.jsonl')))
  assert.ok(keyTexts.some((text) => text.includes('Abstract') || text.includes('abstract')))
  assert.ok(keyTexts.some((text) => text.includes('Python 3.11')))
  assert.ok(keyTexts.some((text) => text.includes('calibration metrics')))
  assert.ok(!keyTexts.some((text) => text.includes('reviewed by the team')))
  const behaviorTexts = result.requiredBehaviors.map((item) => item.text)
  assert.equal(behaviorTexts.length, 2, 'explicit behavior section drives the behavior panel')
  assert.ok(behaviorTexts.some((text) => text.includes('grounded answer')))
  assert.ok(behaviorTexts.some((text) => text.includes('held-out set')))
  assert.ok(!behaviorTexts.some((text) => text.includes('reviewed by the team')))
})

test('paraphrased design coverage is detected per item', () => {
  const doc = `# Design

## 1. Plan prompt (verbatim)
- Ingest the supplied corpus in data/corpus.jsonl.
- Every answer must cite the abstract and passage.
- Refuse to answer when evidence is missing.
- Use Python 3.11 and no external paid APIs.
- Report calibration metrics on the held-out set.

### Ask interpretation
- Required behaviors and outcomes: ingest corpus, cite abstracts, refuse when evidence is missing, report calibration metrics.

## 2. Working slice
- Reads data/corpus.jsonl at startup, chunks passages and builds a local index.
- Returns a grounded response with citations to the abstract and source passage.
- Returns "insufficient evidence" and declines when no supporting passage is found.
- Runtime is Python 3.11 with no paid API calls.
- Evaluation computes calibration error on the test split.
- Users upload questions and receive grounded answers with citations.
- Answers stay accurate on the test split.
`
  const result = buildDesignAskCoverage(doc, '', [source('TASK.md', TASK)])
  const find = (needle: string) =>
    [...result.keyRequirements, ...result.requiredBehaviors].find((item) =>
      item.text.toLowerCase().includes(needle.toLowerCase())
    )
  assert.equal(find('data/corpus.jsonl')?.covered, true)
  assert.equal(find('cite the abstract and passage')?.covered, true)
  assert.equal(find('Refuse to answer')?.covered, true)
  assert.equal(find('Python 3.11')?.covered, true)
  assert.equal(find('calibration metrics')?.covered, true)
  assert.equal(find('grounded answer')?.covered, true)
  assert.equal(find('remain accurate')?.covered, true)
})

test('plan prompt and ask interpretation repeats do not count as coverage', () => {
  const doc = `# Design

## 1. Plan prompt (verbatim)
${TASK}

### Ask interpretation
- Required behaviors and outcomes: Ingest data/corpus.jsonl, cite extracts, refuse missing evidence, use Python 3.11, report calibration metrics on the held-out set.
`
  const result = buildDesignAskCoverage(doc, '', [source('TASK.md', TASK)])
  assert.ok(result.keyRequirements.length > 0)
  assert.ok(result.keyRequirements.every((item) => !item.covered), 'nothing is covered by section 1')
  assert.ok(result.requiredBehaviors.every((item) => !item.covered))
  assert.ok(result.keyRequirements.every((item) => item.evidence === ''))
})

test('missing parts of a mixed requirement stay uncovered', () => {
  const task = source(
    'TASK.md',
    `# Task\n## Requirements\n- Use Python 3.11 and no external paid APIs.\n- Report calibration metrics on the held-out set.\n`
  )
  const doc = `# Design\n## Working slice\n- Runs on Python 3.11.\n- Evaluates the model.\n`
  const result = buildDesignAskCoverage(doc, '', [task])
  const python = result.keyRequirements.find((item) => item.text.includes('Python 3.11'))
  const metrics = result.keyRequirements.find((item) => item.text.includes('calibration metrics'))
  assert.equal(python?.covered, false, 'missing paid API constraint should stay uncovered')
  assert.equal(metrics?.covered, false)
})

test('attached brief is preferred over unrelated attached data', () => {
  const result = buildDesignAskCoverage('', '', [
    source('data/sample.jsonl', '{"question":"q","answer":"a"}'),
    source('BRD.md', '# BRD\n## Requirements\n- Support single sign-on for workspace members.\n')
  ])
  assert.deepEqual(result.sources, ['BRD.md'])
  assert.ok(result.keyRequirements.some((item) => item.text.includes('single sign-on')))
})

test('file-check-only prompt without sources yields empty panels', () => {
  const result = buildDesignAskCoverage('# Design\n- something', 'can u check task.md', [])
  assert.deepEqual(result, { sources: [], keyRequirements: [], requiredBehaviors: [] })
})

test('plan prompt is used when no task source is available', () => {
  const result = buildDesignAskCoverage(
    '# Design\n\n## Working slice\n- Supports signing in and listing open tasks.',
    'A small task tracker used by one team.',
    []
  )
  assert.deepEqual(result.sources, ['Plan prompt'])
  assert.ok(result.keyRequirements.length >= 1)
  assert.ok(result.requiredBehaviors.length >= 1)
})

test('plain text task without headings still yields items', () => {
  const result = buildDesignAskCoverage(
    '# Design\n## Working slice\n- Adds tasks and lists them.',
    '',
    [source('TASK.md', 'Build a command line todo list. Add tasks, list them, and delete completed items.')]
  )
  assert.ok(result.keyRequirements.length >= 1)
  assert.ok(result.requiredBehaviors.length >= 1)
})

test('item counts are capped and order is preserved', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `- Requirement number ${index + 1} must be handled.`)
  const result = buildDesignAskCoverage(
    '',
    '',
    [source('TASK.md', `# Task\n## Requirements\n${lines.join('\n')}\n`)]
  )
  assert.ok(result.keyRequirements.length <= 16)
  const numbers = result.keyRequirements.map((item) => Number(item.text.match(/\d+/)?.[0] ?? 0))
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b))
})
