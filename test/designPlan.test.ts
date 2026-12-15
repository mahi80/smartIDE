import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildDesignPlanPrompt,
  DESIGN_PLAN_SYSTEM,
  PLAN_PROMPT_PLACEHOLDER
} from '../src/main/designPlanCore.ts'
import { DESIGN_DOC_END, DESIGN_DOC_START, parseRevisedDesign } from '../src/main/designChatCore.ts'

const template = readFileSync(join(process.cwd(), 'resources', 'design-template.md'), 'utf8')

test('bundled design template covers the required areas', () => {
  for (const needle of [
    'RAG',
    'LangGraph',
    'Security guardrails',
    'DeepEval',
    'Observability',
    'Azure Container Apps',
    'CI/CD',
    'Performance testing',
    'SonarQube',
    'coverage',
    'ruff',
    'pylint',
    'Functional requirements',
    'Non-functional requirements',
    'Key decisions and rationale'
  ]) {
    assert.ok(template.includes(needle), `template should mention ${needle}`)
  }
  assert.ok(template.includes(PLAN_PROMPT_PLACEHOLDER))
})

test('builds a plan prompt with the template filled and the raw plan prompt verbatim', () => {
  const prompt = buildDesignPlanPrompt(
    template,
    '  Build a claims triage assistant.\nFastAPI + LangGraph on Azure.  '
  )
  assert.match(prompt, /Design template to fill/)
  assert.ok(prompt.includes('Build a claims triage assistant.\nFastAPI + LangGraph on Azure.'))
  assert.ok(!prompt.includes(PLAN_PROMPT_PLACEHOLDER))
  assert.ok(prompt.includes('## 14. Milestones and acceptance'))
  assert.match(
    prompt,
    /Project prompt \(already included verbatim in section 1\):\nBuild a claims triage assistant\./
  )
})

test('keeps dollar patterns in the plan prompt literal', () => {
  const prompt = buildDesignPlanPrompt(template, 'Budget cap is $& and $1 per claim; keep it literal.')
  assert.ok(prompt.includes('Budget cap is $& and $1 per claim; keep it literal.'))
  const section = prompt.split('## 1. Plan prompt (verbatim)')[1].split('## 2.')[0]
  assert.equal(section.trim(), 'Budget cap is $& and $1 per claim; keep it literal.')
})

test('the plan system prompt requires the marker-wrapped complete document', () => {
  assert.ok(DESIGN_PLAN_SYSTEM.includes(DESIGN_DOC_START))
  assert.ok(DESIGN_PLAN_SYSTEM.includes(DESIGN_DOC_END))
  assert.match(DESIGN_PLAN_SYSTEM, /Keep every heading/)
})

test('parses a generated plan document with its own fallback summary', () => {
  const raw = `${DESIGN_DOC_START}\n# Design Document — Claims triage\n\n## 1. Plan prompt (verbatim)\nBuild a claims triage assistant.\n${DESIGN_DOC_END}`
  const parsed = parseRevisedDesign(raw, 'Generated the design document from the plan.')
  assert.ok(parsed)
  assert.equal(parsed.summary, 'Generated the design document from the plan.')
  assert.match(parsed.doc, /^# Design Document/)
  assert.ok(parsed.doc.endsWith('\n'))
})
