import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildBuildSummary, buildDesignBrief } from '../src/main/designBriefCore.ts'
import type { PlanInfo, RunInfo } from '../src/shared/types.ts'

const template = readFileSync('resources/design-template.md', 'utf8')

test('design brief keeps summary, section first lines, requirements and full rationale', () => {
  const doc = [
    '# Design Document — Support Bot',
    '',
    '> RAG assistant over internal docs with citations.',
    '',
    '## 2. RAG (retrieval-augmented generation)',
    '- Knowledge sources and ingestion: Azure AI Search over SharePoint exports',
    '- Chunking and embeddings: 512-token chunks, ada-002',
    '- Retrieval, filtering and reranking: hybrid search, top 8 reranked',
    '',
    '## 11. Functional requirements',
    '- FR-1: Answer questions with citations',
    '- FR-2: Support ticket escalation',
    '',
    '## 12. Non-functional requirements',
    '- NFR-1 Performance: p95 under 2s',
    '- NFR-3 Security and privacy: PII redaction',
    '',
    '## 13. Key decisions and rationale',
    '- Model router and orchestration choice: LangGraph router because it keeps state and retries explicit.',
    '- Authentication and authorization policy: OIDC with RBAC; JWT scoped per role.',
    '- Where the MCP server is hosted: Azure Container App behind internal ingress.',
    '- Why not Azure AI Foundry: vendor lock-in; we need custom guardrails and DeepEval gates.',
    '',
    '## 14. Milestones and acceptance',
    '- M1: Ingest + retrieve',
    '- M2: API + UI'
  ].join('\n')
  const brief = buildDesignBrief(doc)
  assert.match(brief, /# Design Document — Support Bot/)
  assert.match(brief, /RAG assistant over internal docs/)
  assert.match(brief, /Knowledge sources and ingestion: Azure AI Search/)
  assert.doesNotMatch(brief, /Chunking and embeddings/)
  assert.match(brief, /FR-1: Answer questions with citations/)
  assert.match(brief, /NFR-3 Security and privacy: PII redaction/)
  assert.match(brief, /Why not Azure AI Foundry: vendor lock-in/)
  assert.match(brief, /Where the MCP server is hosted: Azure Container App/)
  assert.match(brief, /## 14\. Milestones and acceptance\n- M1: Ingest \+ retrieve/)
})

test('design brief returns empty for blank doc and truncates long docs', () => {
  assert.equal(buildDesignBrief(''), '')
  assert.equal(buildDesignBrief('# just a title'), '')
  const doc = [
    '# Big',
    '## 1. Plan prompt',
    'Build a large system.',
    '## 2. RAG',
    'x'.repeat(5000)
  ].join('\n')
  const brief = buildDesignBrief(doc, 200)
  assert.ok(brief.length <= 200 + 30)
  assert.match(brief, /design brief truncated/)
})

test('template headings parse into a non-empty brief', () => {
  const filled = template
    .replace('{{PLAN_PROMPT}}', 'Build RAG assistant')
    .replace(/^(\s*-\s*[^:\n]+:)\s*$/gm, '$1 filled in')
  const brief = buildDesignBrief(filled)
  assert.match(brief, /Build RAG assistant/)
  assert.match(brief, /Key decisions and rationale/)
  assert.match(brief, /Where the MCP server is hosted: filled in/)
})

function samplePlan(): PlanInfo {
  return {
    id: 'p1',
    title: 'Support Bot Build',
    goal: 'Build a support bot',
    root: '/repo',
    status: 'running',
    steps: [
      {
        id: 's1',
        label: '#1',
        title: 'Scaffold',
        task: 'scaffold',
        designRef: '',
        owns: [],
        dependsOn: [],
        status: 'done',
        runId: 'r1',
        worktree: '/w1',
        branch: 'b1',
        baseSha: 'a'
      },
      {
        id: 's2',
        label: '#2',
        title: 'RAG pipeline',
        task: 'rag',
        designRef: '',
        owns: [],
        dependsOn: ['s1'],
        status: 'running',
        runId: 'r2',
        worktree: '/w2',
        branch: 'b2',
        baseSha: 'a'
      }
    ],
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    checkpoint: 'file',
    autoApprove: true,
    error: null,
    merged: false
  }
}

function sampleRun(id: string, title: string, status: RunInfo['status']): RunInfo {
  return {
    id,
    title,
    task: title,
    root: '/repo',
    worktree: null,
    branch: null,
    status,
    createdAt: 1,
    startedAt: 1,
    finishedAt: null,
    error: null,
    changedFiles: [],
    summary: null,
    baseSha: null,
    planId: 'p1',
    stepId: 's1',
    label: '#1',
    lastSteer: null,
    pendingApproval: null,
    merged: false,
    leadReview: false,
    reviewOf: null
  }
}

test('build summary lists plan steps and standalone runs', () => {
  const summary = buildBuildSummary([samplePlan()], [sampleRun('r1', 'Scaffold', 'done')])
  assert.match(summary, /Plan "Support Bot Build" \(running, 1\/2 steps done\)/)
  assert.match(summary, /#1 done — Scaffold/)
  assert.match(summary, /#2 running — RAG pipeline/)
  assert.doesNotMatch(summary, /Standalone run/)
})

test('build summary picks active plan over finished and includes standalone runs', () => {
  const donePlan: PlanInfo = {
    ...samplePlan(),
    id: 'p0',
    title: 'Old Plan',
    status: 'done',
    merged: true
  }
  const runningPlan = samplePlan()
  const standalone = sampleRun('r9', 'Loose task', 'waiting')
  standalone.planId = null
  standalone.stepId = null
  standalone.label = null
  const summary = buildBuildSummary([donePlan, runningPlan], [sampleRun('r1', 'Scaffold', 'done'), standalone])
  assert.match(summary, /Plan "Support Bot Build"/)
  assert.match(summary, /Standalone run "Loose task": waiting/)
  assert.equal(buildBuildSummary([], []), '')
})

test('build summary mentions merged status for finished plans', () => {
  const base = samplePlan()
  const plan: PlanInfo = {
    ...base,
    status: 'done',
    merged: true,
    steps: base.steps.map((step) => ({ ...step, status: 'done' as const }))
  }
  const summary = buildBuildSummary([plan], [])
  assert.match(summary, /done, merged into main, 2\/2 steps done/)
})
