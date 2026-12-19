import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  buildGoldenQuestions,
  collectHeadingNumbers,
  contentTerms,
  emptyGrade,
  formatEvalReport,
  gradeAnswer,
  summarizeEval,
  validateCitations,
  type EvalEvidence
} from '../src/main/interviewEvalCore.ts'
import {
  buildAnswerPrompt,
  formatEditorContext,
  formatRunContext
} from '../src/main/answerCore.ts'
import type {
  EvalQuestion,
  EvalQuestionResult,
  EvalReport,
  EditorSnapshot
} from '../src/shared/types.ts'

const template = readFileSync('resources/design-template.md', 'utf8')
const design = readFileSync('resources/design.md', 'utf8')
const prep = readFileSync('resources/prep.md', 'utf8')
const emptyEvidence: EvalEvidence = { prep: '', design: '', build: '', acceptance: '' }

test('contentTerms normalizes requirement IDs, folds plurals and drops stopwords', () => {
  const terms = contentTerms(
    'The design uses FR-1 and NFR-2.2 with PostgreSQL services, policies, analysis and business rules for the agent.'
  )
  assert.ok(terms.includes('fr_1'))
  assert.ok(terms.includes('nfr_2_2'))
  assert.ok(terms.includes('postgresql'))
  assert.ok(terms.includes('service'))
  assert.ok(terms.includes('policy'))
  assert.ok(terms.includes('business'))
  assert.ok(terms.includes('analysis'))
  assert.ok(!terms.includes('the'))
  assert.ok(!terms.includes('with'))
})

test('buildGoldenQuestions returns nothing for the blank template', () => {
  const questions = buildGoldenQuestions({ prep: '', design: template, build: '', acceptance: '' })
  assert.deepEqual(questions, [])
})

test('buildGoldenQuestions builds design, prep and build questions from seeded docs', () => {
  const evidence: EvalEvidence = {
    prep,
    design,
    build: 'Plan "Loan copilot" (running, 2/5 steps done): #1 done — RAG pipeline [FR-1].',
    acceptance: '- Design §4 FR-1, implemented in step #1, test passing, demo verified — Answer with citations'
  }
  const questions = buildGoldenQuestions(evidence, { maxQuestions: 30 })
  const kinds = new Set(questions.map((question) => question.kind))
  assert.ok(kinds.has('design'))
  assert.ok(kinds.has('prep'))
  assert.ok(kinds.has('build'))

  const architecture = questions.find((question) => question.question.includes('architecture'))
  assert.ok(architecture, 'expected the architecture topic question')
  assert.ok(architecture.section.startsWith('§4'))
  assert.ok(architecture.expectedTerms.length > 0)

  const oneLiner = questions.find((question) => question.question === 'Why APIM?')
  assert.ok(oneLiner, 'expected the Why APIM? one-liner')
  assert.equal(oneLiner.kind, 'prep')
  assert.ok(oneLiner.source.includes('Central JWT validation'))

  const buildQuestion = questions.find((question) => question.kind === 'build')
  assert.ok(buildQuestion)
  assert.equal(buildQuestion.expectedTerms[0], 'FR-1')
  assert.ok(buildQuestion.expectedTerms.length <= 5)
  assert.ok(buildQuestion.expectedTerms.includes('copilot'))

  const ids = questions.map((question) => question.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const question of questions) {
    assert.match(question.id, /^[DPB]\d+$/)
  }
})

test('buildGoldenQuestions honors maxQuestions and round-robins across pools', () => {
  const evidence: EvalEvidence = {
    prep,
    design,
    build: 'Plan "Loan copilot" (done): #1 done — RAG pipeline.',
    acceptance: ''
  }
  const limited = buildGoldenQuestions(evidence, { maxQuestions: 4 })
  assert.equal(limited.length, 4)
  const kinds = limited.map((question) => question.kind)
  assert.ok(kinds.includes('design'))
  assert.ok(kinds.includes('prep'))
  assert.ok(kinds.includes('build'))
})

test('buildGoldenQuestions ignores fenced code headings and placeholder lines', () => {
  const fenced = [
    '# Doc',
    '## 4. Architecture',
    '```md',
    '## 18. Risks and mitigations',
    '```',
    'The service routes requests through APIM to a FastAPI backend with Postgres checkpoints.'
  ].join('\n')
  const questions = buildGoldenQuestions({ prep: '', design: fenced, build: '', acceptance: '' })
  assert.equal(questions.length, 1)
  assert.ok(questions[0].question.includes('architecture'))
  assert.ok(!questions[0].source.includes('Risks'))
})

test('golden design questions rank expected terms by real frequency, not first mention', () => {
  const doc = [
    '# Doc',
    '## 4. Architecture',
    'Alpha introduces beta and gamma once, then alpha repeats beta, and alpha repeats again with gamma and delta.',
    'Alpha and beta close the section so alpha and beta end up most frequent.'
  ].join('\n')
  const [question] = buildGoldenQuestions({ prep: '', design: doc, build: '', acceptance: '' })
  assert.ok(question)
  assert.deepEqual(question.expectedTerms.slice(0, 3), ['alpha', 'beta', 'gamma'])
})

test('prep topic questions break frequency ties with document-wide anchors', () => {
  const prep = [
    '# PREP',
    '## 60-second pitch',
    'Azure-hosted multi-agent assistant: Entra ID SSO with FastAPI, a LangGraph agent, tools behind MCP servers and policy guardrails.',
    '## Request path',
    'LangGraph agent calls MCP servers; tools run behind policy and guardrails with MCP scopes and MCP allow-lists.',
    '## LangGraph runtime',
    'LangGraph state routes tools to MCP servers under guardrails and policy checks for every agent.'
  ].join('\n')
  const [question] = buildGoldenQuestions({ prep, design: '', build: '', acceptance: '' })
  assert.ok(question)
  assert.equal(question.kind, 'prep')
  for (const term of ['tool', 'mcp', 'agent']) {
    assert.ok(question.expectedTerms.includes(term), `expected ${term} in ${question.expectedTerms}`)
  }
  assert.ok(!question.expectedTerms.includes('hosted'))
  assert.ok(!question.expectedTerms.includes('multi'))
  assert.equal(question.expectedTerms.length, 5)
})

test('golden design questions skip pure numbers and keep plurals folded', () => {
  const doc = [
    '# Doc',
    '## 1. Problem and business outcome',
    'Underwriters spend 100 hours on memos; 100 memos are reviewed by underwriters, and underwriters draft memos with credit memory.'
  ].join('\n')
  const [question] = buildGoldenQuestions({ prep: '', design: doc, build: '', acceptance: '' })
  assert.ok(question)
  assert.ok(question.expectedTerms.includes('underwriter'))
  assert.ok(question.expectedTerms.includes('memo'))
  assert.ok(!question.expectedTerms.includes('100'))
  assert.ok(question.expectedTerms.length <= 5)
})

test('build question falls back to status prose when no requirement is covered', () => {
  const acceptance = [
    'Acceptance matrix (0/35 requirements covered, 0 verified):',
    '- Design §4 FR-1, not yet covered by a plan step — Answer questions with citations'
  ].join('\n')
  const [question] = buildGoldenQuestions({ prep: '', design: '', build: '', acceptance })
  assert.ok(question)
  assert.ok(question.expectedTerms.length > 0)
  assert.ok(question.expectedTerms.length <= 5)
  assert.ok(!question.expectedTerms.some((term) => /^(?:FR|NFR|SEC|EVAL|REQ)-/i.test(term)))
  assert.ok(question.expectedTerms.includes('covered'))
})

test('collectHeadingNumbers ignores headings inside code fences', () => {
  const doc = ['# Doc', '## 4. Architecture', '```', '## 9. Not real', '```', '### 4.1 Details'].join('\n')
  const numbers = collectHeadingNumbers(doc)
  assert.ok(numbers.has('4'))
  assert.ok(numbers.has('4.1'))
  assert.ok(!numbers.has('9'))
})

test('validateCitations accepts traceability and numbered design citations', () => {
  const evidence: EvalEvidence = {
    prep: '',
    design: '# Doc\n\n## 4. Architecture\n\n### 4.1 Details\n',
    build: '',
    acceptance: '- Design §4 FR-1, implemented in step #1, test passing, demo verified'
  }
  const answer =
    'We use APIM (Design §4 FR-1, implemented in step #1, test passing, demo verified), see Design §4 and Design §4.1. Also Design §12 and Design §4 FR-9.'
  const { citations, invented } = validateCitations(answer, evidence)
  const byText = new Map(citations.map((citation) => [citation.text, citation.valid]))
  assert.equal(byText.get('Design §4 FR-1'), true)
  assert.equal(byText.get('Design §4'), true)
  assert.equal(byText.get('Design §4.1'), true)
  assert.equal(byText.get('Design §12'), false)
  assert.equal(byText.get('Design §4 FR-9'), false)
  assert.equal(invented, 2)
})

test('gradeAnswer rewards grounded answers and flags invented citations', () => {
  const evidence: EvalEvidence = {
    prep: '',
    design: '# Doc\n\n## 4. Architecture\n\nAPIM validates JWT tokens, enforces rate limits and routes requests to FastAPI services.\n',
    build: '',
    acceptance: ''
  }
  const question: EvalQuestion = {
    id: 'D1',
    kind: 'design',
    question: 'Walk me through the architecture of your system.',
    section: '§4 Architecture',
    expectedTerms: ['apim', 'jwt', 'fastapi', 'rate'],
    source: ''
  }
  const grounded = gradeAnswer(
    question,
    'APIM validates JWT tokens, enforces rate limits and routes requests to FastAPI services (Design §4).',
    evidence
  )
  assert.equal(grounded.label, 'grounded')
  assert.equal(grounded.factRecall, 1)
  assert.ok(grounded.grounding > 0.8)
  assert.equal(grounded.fromDesignState, true)
  assert.equal(grounded.inventedCitations, 0)

  const invented = gradeAnswer(
    question,
    'APIM validates JWT tokens and routes to FastAPI (Design §4 FR-3).',
    evidence
  )
  assert.equal(invented.label, 'weak')
  assert.equal(invented.inventedCitations, 1)

  const empty = gradeAnswer(question, '   ', evidence)
  assert.equal(empty.label, 'error')
  assert.deepEqual(emptyGrade(), empty)
})

test('gradeAnswer matches expected facts across plural variants', () => {
  const evidence: EvalEvidence = {
    prep: '',
    design: '# Doc\n\n## 4. Architecture\n\nUnderwriters follow policies and draft memos from credit data.\n',
    build: '',
    acceptance: ''
  }
  const question: EvalQuestion = {
    id: 'D1',
    kind: 'design',
    question: 'How does it work?',
    section: '§4 Architecture',
    expectedTerms: ['underwriter', 'policy', 'memo'],
    source: ''
  }
  const grade = gradeAnswer(question, 'Underwriters follow policies and write memos.', evidence)
  assert.equal(grade.factRecall, 1)
  assert.equal(grade.label, 'grounded')
})

test('gradeAnswer matches derived word forms without matching unrelated lookalikes', () => {
  const evidence: EvalEvidence = {
    prep: '',
    design: '# Doc\n\n## 4. Architecture\n\nThe service validates tokens before routing and the deployment uses agents.\n',
    build: '',
    acceptance: ''
  }
  const question: EvalQuestion = {
    id: 'D1',
    kind: 'design',
    question: 'How does it work?',
    section: '§4 Architecture',
    expectedTerms: ['validation', 'deploy', 'agent', 'contract'],
    source: ''
  }
  const grade = gradeAnswer(
    question,
    'The service validates tokens before routing; the agentic deployment is not a contrast.',
    evidence
  )
  assert.equal(grade.factRecall, 0.75)
})

test('summarizeEval aggregates rates, percentiles and counts', () => {
  const question: EvalQuestion = {
    id: 'D1',
    kind: 'design',
    question: 'Q?',
    section: '§4',
    expectedTerms: [],
    source: ''
  }
  const results: EvalQuestionResult[] = [
    {
      question,
      answer: 'grounded answer',
      firstTokenMs: 100,
      totalMs: 1000,
      grade: { grounding: 0.8, factRecall: 0.6, fromDesignState: true, citations: [], inventedCitations: 0, label: 'grounded' }
    },
    {
      question: { ...question, id: 'D2' },
      answer: 'partial answer',
      firstTokenMs: 300,
      totalMs: 2000,
      grade: { grounding: 0.4, factRecall: 0.2, fromDesignState: false, citations: [], inventedCitations: 1, label: 'partial' }
    },
    {
      question: { ...question, id: 'D3' },
      answer: '',
      error: 'Request failed',
      firstTokenMs: 0,
      totalMs: 50,
      grade: emptyGrade('error')
    }
  ]
  const summary = summarizeEval(results)
  assert.equal(summary.total, 3)
  assert.equal(summary.answered, 2)
  assert.equal(summary.fromDesignStateRate, 0.5)
  assert.ok(Math.abs(summary.avgGrounding - 0.6) < 1e-9)
  assert.ok(Math.abs(summary.avgFactRecall - 0.4) < 1e-9)
  assert.equal(summary.firstTokenP50Ms, 100)
  assert.equal(summary.firstTokenP90Ms, 300)
  assert.equal(summary.totalP50Ms, 1000)
  assert.equal(summary.inventedCitations, 1)
  assert.equal(summary.groundedCount, 1)
})

test('formatEvalReport renders summary, citations and quoted answers', () => {
  const question: EvalQuestion = {
    id: 'B1',
    kind: 'build',
    question: 'Which requirements are implemented?',
    section: 'live build status',
    expectedTerms: ['FR-1'],
    source: ''
  }
  const report: EvalReport = {
    createdAt: '2026-12-16T00:00:00.000Z',
    provider: 'anthropic',
    model: 'claude-sonnet-5',
    summary: summarizeEval([
      {
        question,
        answer: 'FR-1 is implemented\nand demo verified.',
        firstTokenMs: 420,
        totalMs: 1900,
        grade: {
          grounding: 1,
          factRecall: 1,
          fromDesignState: true,
          citations: [{ text: 'Design §4 FR-1', valid: true }],
          inventedCitations: 0,
          label: 'grounded'
        }
      }
    ]),
    results: [
      {
        question,
        answer: 'FR-1 is implemented\nand demo verified.',
        firstTokenMs: 420,
        totalMs: 1900,
        grade: {
          grounding: 1,
          factRecall: 1,
          fromDesignState: true,
          citations: [{ text: 'Design §4 FR-1', valid: true }],
          inventedCitations: 0,
          label: 'grounded'
        }
      }
    ]
  }
  const markdown = formatEvalReport(report)
  assert.match(markdown, /# Interview answer quality report/)
  assert.match(markdown, /First-token latency p50 \/ p90 \| 420 ms \/ 420 ms/)
  assert.match(markdown, /### B1\. Which requirements are implemented\?/)
  assert.match(markdown, /Design §4 FR-1 \(valid\)/)
  assert.match(markdown, /> FR-1 is implemented\n> and demo verified\./)
})

test('answer prompt includes transcript, editor, run context and citation rules', () => {
  const prompt = buildAnswerPrompt({
    mode: 'explain',
    question: 'How do you stop prompt injection?',
    transcript: 'Interviewer: Why APIM?\nCandidate: Central JWT validation.',
    editorBlock: 'Editor context — my live editor buffer\n\n',
    runBlock: 'Last run of my code (failed):\n```\nboom\n```\n\n'
  })
  assert.ok(prompt.startsWith('[MODE: explain]'))
  assert.ok(prompt.includes('Interviewer transcript so far, oldest first:'))
  assert.ok(prompt.includes('Editor context'))
  assert.ok(prompt.includes('Last run of my code (failed)'))
  assert.ok(prompt.includes('"Design §N"'))
  assert.ok(prompt.includes('Design §X REQ-ID'))
  assert.ok(prompt.includes('The interviewer\'s line: "How do you stop prompt injection?"'))
  assert.ok(prompt.includes('Key terms: '))
  assert.ok(prompt.includes('like telling a layman'))
})

test('formatEditorContext handles missing snapshot, selection and outline', () => {
  assert.equal(formatEditorContext(null), '')
  const snapshot: EditorSnapshot = {
    name: 'app.py',
    path: '/repo/app.py',
    cursorLine: 12,
    totalLines: 40,
    windowStartLine: 5,
    windowText: 'def handler():\n    return 1',
    selection: { fromLine: 10, toLine: 12, text: 'def handler():\n    return 1' },
    outline: ['def handler()'],
    at: 0
  }
  const withSelection = formatEditorContext(snapshot)
  assert.ok(withSelection.includes('app.py (/repo/app.py)'))
  assert.ok(withSelection.includes('Highlighted selection (lines 10–12)'))
  assert.ok(withSelection.includes('File outline:'))
  const noSelection = formatEditorContext({ ...snapshot, selection: null })
  assert.ok(noSelection.includes('Code around the cursor (from line 5)'))
})

test('formatRunContext only includes output for debugging questions', () => {
  const lastRun = { ok: false, stdout: 'out', stderr: 'Traceback: boom' }
  assert.equal(formatRunContext('Walk me through your architecture', lastRun), '')
  const debug = formatRunContext('Why is my code failing here?', lastRun)
  assert.ok(debug.includes('Last run of my code (failed):'))
  assert.ok(debug.includes('Traceback: boom'))
  const okRun = formatRunContext('Show me the output', { ok: true, stdout: '42', stderr: '' })
  assert.ok(okRun.includes('Last run of my code (exit ok):'))
  assert.ok(okRun.includes('42'))
})
