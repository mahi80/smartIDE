import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PlanStepInfo, PlanStepStatus } from '../src/shared/types.ts'
import {
  contractsExcerpt,
  derivePlanStatus,
  designSectionExcerpt,
  foundationStepIndex,
  looksLikeTemplateDesignDoc,
  parsePlanText,
  planDependencyOrphans,
  planLayers,
  planOrder,
  planProgress,
  repairPlanDependencies,
  trimDesignDoc
} from '../src/shared/plan.ts'

function step(id: string, status: PlanStepStatus): PlanStepInfo {
  return {
    id,
    label: `#${id}`,
    title: id,
    task: id,
    designRef: '',
    owns: [],
    dependsOn: [],
    status,
    runId: null,
    worktree: null,
    branch: null,
    baseSha: null
  }
}

test('parsePlanText reads fenced JSON and normalizes ids and deps', () => {
  const text = [
    'Here is the plan:',
    '```json',
    JSON.stringify({
      title: 'Add export flow',
      steps: [
        { id: 'Step 1!', title: 'Scaffold export module', task: 'Create the file', dependsOn: [] },
        { id: 's2', title: 'Wire it up', task: 'Call the module', dependsOn: ['step1'] }
      ]
    }),
    '```'
  ].join('\n')
  const plan = parsePlanText(text, 'fallback')
  assert.equal(plan.title, 'Add export flow')
  assert.deepEqual(
    plan.steps.map((item) => item.id),
    ['step1', 's2']
  )
  assert.deepEqual(plan.steps[1].dependsOn, ['step1'])
})

test('parsePlanText drops forward deps, dedupes ids and keeps every step', () => {
  const many = Array.from({ length: 11 }, (_, index) => ({
    id: 'dup',
    title: `Step ${index}`,
    task: `Do ${index}`
  }))
  many[0] = { ...many[0], id: 'first', title: 'First', task: 'Do first' }
  const text = JSON.stringify({
    steps: [
      { id: 'a', title: 'A', task: 'do a', dependsOn: ['b'] },
      { id: 'a', title: 'B', task: 'do b', dependsOn: [] },
      ...many
    ]
  })
  const plan = parsePlanText(text, 'fallback')
  assert.deepEqual(plan.steps[0].dependsOn, [])
  assert.equal(plan.steps[1].id, 's2')
  assert.equal(plan.steps.length, 13)
  assert.equal(new Set(plan.steps.map((item) => item.id)).size, plan.steps.length)
})

test('parsePlanText extracts the balanced JSON object despite braces in strings and trailing prose', () => {
  const text = [
    'Plan follows.',
    '{"title":"Use {braces}","steps":[{"id":"a","title":"A","task":"handle } and { in text"},{"id":"b","title":"B","task":"do b"}]}',
    'Done. Trailing note {not json}'
  ].join('\n')
  const plan = parsePlanText(text, 'fallback')
  assert.equal(plan.title, 'Use {braces}')
  assert.equal(plan.steps[0].task, 'handle } and { in text')
  assert.equal(plan.steps.length, 2)
})

test('parsePlanText tolerates trailing commas in model JSON', () => {
  const plan = parsePlanText(
    '{"title":"Commas","steps":[{"id":"a","title":"A","task":"do a",},{"id":"b","title":"B","task":"do b",},],}',
    'fallback'
  )
  assert.equal(plan.title, 'Commas')
  assert.equal(plan.steps.length, 2)
})

test('parsePlanText reports a truncated response clearly', () => {
  assert.throws(
    () =>
      parsePlanText(
        '{"title":"Cut off","steps":[{"id":"a","title":"A","task":"do a"},{"id":"b","title":"B","task":"do',
        'fallback'
      ),
    /ended before the JSON object was complete/
  )
})

test('parsePlanText rejects responses with fewer than two usable steps', () => {
  assert.throws(() => parsePlanText('{"steps":[{"id":"a","title":"A","task":"do a"}]}', 'x'))
  assert.throws(() => parsePlanText('no json here', 'x'))
})

test('parsePlanText falls back to the supplied title', () => {
  const plan = parsePlanText(
    '{"steps":[{"id":"a","title":"A","task":"do a"},{"id":"b","title":"B","task":"do b"}]}',
    'my title'
  )
  assert.equal(plan.title, 'my title')
})

test('planLayers groups independent steps and stops on cycles', () => {
  assert.deepEqual(
    planLayers([
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['a'] }
    ]),
    [['a'], ['b', 'c']]
  )
  assert.deepEqual(
    planLayers([
      { id: 'a', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['a'] }
    ]),
    []
  )
})

test('derivePlanStatus follows the lifecycle', () => {
  const statuses = (...list: PlanStepStatus[]) => list.map((status, index) => step(`s${index}`, status))
  assert.equal(derivePlanStatus(statuses('pending', 'pending'), false), 'draft')
  assert.equal(derivePlanStatus(statuses('done', 'running'), true), 'running')
  assert.equal(derivePlanStatus(statuses('done', 'interrupted'), true), 'interrupted')
  assert.equal(derivePlanStatus(statuses('done', 'done'), true), 'done')
  assert.equal(derivePlanStatus(statuses('done', 'failed'), true), 'failed')
  assert.equal(derivePlanStatus(statuses('cancelled', 'cancelled'), true), 'cancelled')
  assert.equal(derivePlanStatus(statuses('done', 'pending'), true), 'running')
})

test('parsePlanText assigns numbered agent labels, ownership and design refs', () => {
  const plan = parsePlanText(
    JSON.stringify({
      title: 'Build loan copilot',
      steps: [
        {
          id: 'scaffold',
          label: '#1',
          title: 'Scaffold',
          task: 'Create tooling',
          owns: ['pyproject.toml', 'Dockerfile', 'pyproject.toml'],
          designRef: '10. Code quality gate'
        },
        {
          id: 'rag',
          label: 2,
          title: 'RAG',
          task: 'Build retrieval',
          owns: 'src/rag'
        },
        {
          id: 'graph',
          title: 'Graph',
          task: 'Build graph',
          label: '#agent3'
        },
        {
          id: 'api',
          title: 'API',
          task: 'Build API',
          label: '#2'
        }
      ]
    }),
    'fallback'
  )
  assert.deepEqual(
    plan.steps.map((item) => item.label),
    ['#1', '#2', '#3', '#4']
  )
  assert.deepEqual(plan.steps[0].owns, ['pyproject.toml', 'Dockerfile'])
  assert.equal(plan.steps[0].designRef, '10. Code quality gate')
  assert.deepEqual(plan.steps[1].owns, [])
  assert.equal(plan.steps[2].label, '#3')
})

test('design helpers detect the bundled template and trim to a section', () => {
  const templateDoc = [
    '# Design Document',
    '## 1. Plan prompt (verbatim)',
    'Build a support bot.',
    '## 2. RAG (retrieval-augmented generation)',
    '- Knowledge sources and ingestion: Confluence pages',
    '- Citations and grounding in answers: cite page ids',
    '## 3. LangGraph orchestration',
    '- Graph nodes and routing: triage -> retrieve -> answer',
    '## 4. Security guardrails',
    '- Input guardrails: allow-listed topics',
    '## 6. Observability',
    '- Traces, logs and metrics: OpenTelemetry',
    '## 7. Azure Container Apps hosting',
    '- Services and containers: api, ui',
    '## 8. CI/CD',
    '- Pipeline stages: lint, test, build, deploy',
    '## 13. Key decisions and rationale',
    '- Model router and orchestration choice: LangGraph'
  ].join('\n')
  assert.equal(looksLikeTemplateDesignDoc(templateDoc), true)
  assert.equal(
    looksLikeTemplateDesignDoc('# Underwriting copilot\n## 1. Problem\n## 5. LangGraph flow'),
    false
  )
  const excerpt = designSectionExcerpt(templateDoc, '2. RAG (retrieval-augmented generation)')
  assert.match(excerpt, /^## 2\. RAG/)
  assert.match(excerpt, /Citations and grounding/)
  assert.doesNotMatch(excerpt, /LangGraph orchestration/)
  const byHint = designSectionExcerpt(templateDoc, '', 'Implement the retrieval and citations pipeline')
  assert.match(byHint, /^## 2\. RAG/)
  assert.equal(designSectionExcerpt(templateDoc, '99. Missing'), '')
  const trimmed = trimDesignDoc(templateDoc, 200)
  assert.ok(trimmed.length <= 240)
  assert.match(trimmed, /design document truncated/)
})

test('planProgress counts completed steps', () => {
  assert.deepEqual(
    planProgress([step('a', 'done'), step('b', 'failed'), step('c', 'done')]),
    { done: 2, total: 3 }
  )
})

test('foundation detection and dependency repair are domain agnostic', () => {
  const draft = parsePlanText(
    JSON.stringify({
      title: 'Warehouse tracker',
      steps: [
        { id: 'base', label: '#1', title: 'Scaffold workspace', task: 'Create tooling and shared contracts', owns: ['package.json', '.smartide/contracts/api.yaml', 'Dockerfile'] },
        { id: 'inventory', label: '#2', title: 'Inventory API', task: 'Build inventory module', owns: ['api/inventory.ts'], dependsOn: ['base'] },
        { id: 'dashboard', label: '#3', title: 'React dashboard', task: 'Build dashboard UI', owns: ['ui/src'] }
      ]
    }),
    'fallback'
  )
  assert.equal(foundationStepIndex(draft.steps), 0)
  assert.deepEqual(planDependencyOrphans(draft.steps).map((step) => step.label), ['#3'])
  const repaired = repairPlanDependencies(draft)
  assert.deepEqual(repaired.steps[2].dependsOn, ['base'])
  assert.deepEqual(repaired.steps[1].dependsOn, ['base'])

  const noFoundation = parsePlanText(
    JSON.stringify({
      title: 'Docs and scripts',
      steps: [
        { id: 'guides', label: '#1', title: 'Write guides', task: 'Write docs', owns: ['docs/'] },
        { id: 'lint', label: '#2', title: 'Add lint rules', task: 'Configure lint', owns: ['eslint.config.js'] }
      ]
    }),
    'fallback'
  )
  assert.equal(foundationStepIndex(noFoundation.steps), -1)
  assert.deepEqual(planDependencyOrphans(noFoundation.steps), [])
  assert.deepEqual(repairPlanDependencies(noFoundation), noFoundation)
})

test('parsePlanText normalizes shared contracts and dedupes paths', () => {
  const plan = parsePlanText(
    JSON.stringify({
      title: 'Contracts',
      contracts: [
        {
          path: '.smartide/contracts/api/openapi.yaml',
          summary: 'Loan API',
          content: 'openapi: 3.1.0'
        },
        { path: '../evil.sql', summary: 'bad path', content: 'create table loans(id int);' },
        { path: 'api/openapi.yaml', summary: 'duplicate', content: 'second copy' },
        { path: 'notes.md', content: '   ' }
      ],
      steps: [
        { id: 'a', title: 'A', task: 'do a' },
        { id: 'b', title: 'B', task: 'do b' }
      ]
    }),
    'fallback'
  )
  assert.deepEqual(
    plan.contracts.map((contract) => contract.path),
    ['api/openapi.yaml', 'contract-2.md', 'api/openapi-3.yaml']
  )
  assert.equal(plan.contracts[0].summary, 'Loan API')
  assert.equal(plan.contracts[0].content, 'openapi: 3.1.0')
  assert.equal(contractsExcerpt(plan.contracts).includes('### .smartide/contracts/api/openapi.yaml'), true)
  assert.match(contractsExcerpt(plan.contracts, 60), /contracts truncated/)
  assert.equal(planOrder([
    { id: 'a', dependsOn: [] },
    { id: 'b', dependsOn: ['a'] },
    { id: 'c', dependsOn: ['a'] }
  ]).join(','), 'a,b,c')
})
