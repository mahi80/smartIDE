import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildDesignPlanPrompt,
  DEFAULT_ARCHITECTURE_CHECKS,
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

test('bundled design template includes the default cloud architecture checks', () => {
  for (const needle of [
    'supervisor/agent router',
    'Model router',
    'MCP server requirement',
    'Tool-call authorization for agents',
    'Key Vault and secret flow',
    'Per-tool-call audit',
    'token cost tracking',
    'Target cloud mapping',
    'Infrastructure as code',
    'Security hotspots',
    'Architecture defaults verified',
    'knowledge/',
    'Hybrid search',
    'MCP `search_docs` tool',
    'Citations and grounding'
  ]) {
    assert.ok(template.includes(needle), `template should mention ${needle}`)
  }
})

test('design plan prompt treats default architecture checks as mandatory for any cloud', () => {
  assert.ok(DEFAULT_ARCHITECTURE_CHECKS.length >= 8)
  for (const check of DEFAULT_ARCHITECTURE_CHECKS) {
    assert.ok(DESIGN_PLAN_SYSTEM.includes(check), `system prompt should include ${check}`)
  }
  assert.match(DESIGN_PLAN_SYSTEM, /mandatory architecture check for any cloud/)
  assert.match(DESIGN_PLAN_SYSTEM, /never drop a check because the vendor differs/)
  assert.match(DESIGN_PLAN_SYSTEM, /knowledge\//)
  assert.match(DESIGN_PLAN_SYSTEM, /hybrid.*BM25/i)
  assert.match(DESIGN_PLAN_SYSTEM, /search_docs/)
  assert.match(DESIGN_PLAN_SYSTEM, /PDF, DOCX, DOC, Markdown and TXT/)
  assert.ok(DEFAULT_ARCHITECTURE_CHECKS.some((check) => check.includes('search_docs')))
  assert.ok(DEFAULT_ARCHITECTURE_CHECKS.some((check) => check.includes('knowledge/')))
  const prompt = buildDesignPlanPrompt(template, 'Build an AWS claims assistant.')
  assert.match(prompt, /Default architecture checks to verify in the target cloud/)
  assert.match(prompt, /required for every cloud/)
  assert.ok(prompt.includes('MCP server requirement'))
  assert.ok(prompt.includes('Key Vault'))
  assert.ok(prompt.includes('search_docs'))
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

test('appends uploaded source documents to the plan prompt', () => {
  const prompt = buildDesignPlanPrompt(template, 'Credit card underwriting assistant.', [
    {
      id: 'brd',
      name: 'BRD-credit-card.pdf',
      text: 'FR-40 Applicants upload pay stubs.\nNFR-40 Fraud checks finish under 300 ms.',
      chars: 78,
      truncated: false,
      ocr: true
    }
  ])
  assert.match(prompt, /Attached source documents/)
  assert.ok(prompt.includes('### BRD-credit-card.pdf (78 chars, OCR)'))
  assert.ok(prompt.includes('FR-40 Applicants upload pay stubs.'))
  assert.ok(prompt.includes('appending FR-4, FR-5'))
  assert.ok(DESIGN_PLAN_SYSTEM.includes('attached source documents'))
  assert.ok(prompt.indexOf('Project prompt (already included verbatim in section 1):') < prompt.indexOf('Attached source documents'))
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
