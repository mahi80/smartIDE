import type {
  EvalCitation,
  EvalGrade,
  EvalQuestion,
  EvalQuestionKind,
  EvalQuestionResult,
  EvalReport,
  EvalSummary
} from '../shared/types.ts'

export interface EvalEvidence {
  prep: string
  design: string
  build: string
  acceptance: string
}

export interface EvalAnswerTiming {
  answer: string
  error?: string
  firstTokenMs: number
  totalMs: number
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'have', 'has',
  'had', 'will', 'would', 'can', 'could', 'should', 'how', 'what', 'why', 'when', 'where',
  'which', 'who', 'whom', 'whose', 'your', 'you', 'our', 'their', 'they', 'them', 'its',
  'into', 'over', 'under', 'about', 'also', 'than', 'then', 'but', 'not', 'all', 'any',
  'each', 'every', 'more', 'most', 'some', 'such', 'only', 'other', 'one', 'two', 'three',
  'per', 'via', 'using', 'used', 'use', 'uses', 'make', 'makes', 'made', 'need', 'needs',
  'may', 'might', 'must', 'does', 'did', 'doing', 'done', 'been', 'being', 'there', 'here',
  'these', 'those', 'so', 'if', 'as', 'at', 'by', 'in', 'on', 'of', 'to', 'an', 'is',
  'be', 'or', 'we', 'my', 'me', 'us', 'it', 'do', 'no', 'yes', 'say', 'says', 'said',
  'give', 'tell', 'explain', 'describe', 'walk', 'through', 'project', 'system', 'answer',
  'candidate', 'step', 'steps', 'implemented', 'test', 'tests', 'passing', 'demo',
  'verified', 'plan', 'status', 'current', 'live', 'design', 'document', 'work', 'works',
  'working', 'different', 'difference', 'between', 'whats', 'lets', 'keep', 'keeps',
  'kept', 'well', 'just', 'like', 'also', 'much', 'many', 'still', 'even', 'own', 'same',
  'non', 'pre', 'overall', 'part', 'parts', 'first', 'new', 'way', 'ways', 'thing', 'things',
  'yet'
])

function normalizeRequirementTokens(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\b(fr|nfr|sec|eval|req)-(\d+(?:\.\d+)*)\b/g, (_match, prefix: string, number: string) => {
      return ` ${prefix}_${number.replace(/\./g, '_')} `
    })
}

function foldPlural(token: string): string {
  if (token.length <= 3 || /[^a-z]/.test(token)) return token
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`
  if (/(?:ses|xes|zes|ches|shes)$/.test(token)) return token.slice(0, -2)
  if (token.endsWith('s') && !/(?:ss|us|is)$/.test(token)) return token.slice(0, -1)
  return token
}

function tokenStream(text: string): string[] {
  const tokens = normalizeRequirementTokens(text).match(/[a-z0-9_]+/g) ?? []
  const out: string[] = []
  for (const token of tokens) {
    if (token.length < 3) continue
    if (STOPWORDS.has(token)) continue
    if (/^_+$/.test(token)) continue
    const folded = foldPlural(token)
    if (STOPWORDS.has(folded)) continue
    out.push(folded)
  }
  return out
}

export function contentTerms(text: string): string[] {
  return [...new Set(tokenStream(text))]
}

export const EXPECTED_TERM_LIMIT = 5

function termCounts(text: string): { counts: Map<string, number>; order: Map<string, number> } {
  const counts = new Map<string, number>()
  const order = new Map<string, number>()
  let index = 0
  for (const term of tokenStream(text)) {
    if (/^\d+$/.test(term)) continue
    if (!counts.has(term)) order.set(term, index++)
    counts.set(term, (counts.get(term) ?? 0) + 1)
  }
  return { counts, order }
}

function extractExpectedTerms(
  text: string,
  limit = EXPECTED_TERM_LIMIT,
  background?: Map<string, number>
): string[] {
  const { counts, order } = termCounts(text)
  return [...counts.entries()]
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        (background ? (background.get(b[0]) ?? 0) - (background.get(a[0]) ?? 0) : 0) ||
        (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0)
    )
    .slice(0, limit)
    .map(([term]) => term)
}

interface RawSection {
  heading: string
  number: string
  title: string
  body: string
}

function finishSection(section: { heading: string; lines: string[] }): RawSection {
  const numbered = section.heading.match(/^(\d+(?:\.\d+)*)\.?\s+(.+)$/)
  return {
    heading: section.heading,
    number: numbered ? numbered[1] : '',
    title: numbered ? numbered[2].trim() : section.heading,
    body: section.lines.join('\n')
  }
}

function parseSections(markdown: string): RawSection[] {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')
  const sections: RawSection[] = []
  let current: { heading: string; lines: string[] } | null = null
  let inFence = false
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      if (current) current.lines.push(raw)
      continue
    }
    if (!inFence) {
      const h2 = raw.match(/^##\s+(?!#)(.+?)\s*#*\s*$/)
      if (h2) {
        if (current) sections.push(finishSection(current))
        current = { heading: h2[1].trim(), lines: [] }
        continue
      }
      if (/^#\s+(?!#)/.test(raw) && current) {
        sections.push(finishSection(current))
        current = null
        continue
      }
    }
    if (current) current.lines.push(raw)
  }
  if (current) sections.push(finishSection(current))
  return sections
}

function cleanSectionBody(body: string): string {
  const lines: string[] = []
  let inFence = false
  for (const raw of String(body ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = raw.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (!trimmed) continue
    if (inFence) continue
    if (/^[-*+]\s+[^:]{1,90}:\s*$/.test(trimmed)) continue
    if (/^\{\{[^}]+\}\}$/.test(trimmed)) continue
    lines.push(trimmed)
  }
  return lines.join('\n')
}

const DESIGN_TOPICS: Array<{ match: RegExp; ask: string }> = [
  {
    match: /problem|business outcome/i,
    ask: 'What problem does the system solve and what business outcome does it deliver?'
  },
  { match: /scope/i, ask: 'What is in scope and out of scope for the system?' },
  { match: /architecture/i, ask: 'Walk me through the architecture of your system.' },
  { match: /langgraph flow|\bflow\b|workflow/i, ask: 'Walk me through the graph or request flow of the system.' },
  { match: /model strategy/i, ask: 'Which steps use a model and which are handled by code?' },
  { match: /tools? and tool policy|tool policy|tools and/i, ask: 'How do you govern and validate tool calls?' },
  { match: /security|privacy|governance/i, ask: 'How do you handle security, privacy and governance?' },
  { match: /human-in-the-loop|reviewer|workspace/i, ask: 'How does the human-in-the-loop review work?' },
  { match: /evaluation|eval\b/i, ask: 'How do you evaluate the system and its quality?' },
  { match: /failure|resilien/i, ask: 'How does the system handle failures and stay resilient?' },
  { match: /observability|operations/i, ask: 'How do you handle observability and operations?' },
  { match: /non-functional|sizing/i, ask: 'How does the design meet its non-functional requirements?' },
  { match: /delivery plan|team/i, ask: 'What is the delivery plan and team?' },
  { match: /risks? (and|&) mitigations?/i, ask: 'What are the key risks and how do you mitigate them?' },
  { match: /mrm|validation approach/i, ask: 'How would you approach model risk validation?' }
]

const PREP_TOPICS: Array<{ match: RegExp; ask: string }> = [
  { match: /pitch/i, ask: 'Give me your 60-second pitch for this project.' },
  { match: /request path/i, ask: 'Walk me through the request path from the user to the data stores.' },
  { match: /azure layers/i, ask: 'What are the Azure layers in your architecture?' },
  { match: /ingestion|rag/i, ask: 'How do ingestion and retrieval-augmented generation work?' },
  { match: /langgraph runtime/i, ask: 'How does the LangGraph runtime work?' },
  { match: /mcp|a2a/i, ask: 'What is the difference between MCP and A2A?' },
  { match: /identity|auth/i, ask: 'Where are authentication and authorization enforced?' },
  { match: /memory/i, ask: 'How do you handle memory?' },
  {
    match: /hallucination|evaluation|observability|guardrails/i,
    ask: 'How do you stop hallucination and evaluate the system?'
  },
  { match: /governance|ops|security/i, ask: 'How do you handle governance, operations and security?' }
]

function makeQuestion(
  kind: EvalQuestionKind,
  question: string,
  section: string,
  expectedTerms: string[],
  source: string
): EvalQuestion {
  return {
    id: '',
    kind,
    question: question.replace(/\s+/g, ' ').trim(),
    section,
    expectedTerms,
    source: source.replace(/\s+/g, ' ').trim().slice(0, 280)
  }
}

export function buildGoldenQuestions(
  evidence: EvalEvidence,
  options: { maxQuestions?: number } = {}
): EvalQuestion[] {
  const maxQuestions = Math.max(1, Math.min(30, options.maxQuestions ?? 10))
  const designPool: EvalQuestion[] = []
  const prepPool: EvalQuestion[] = []
  const prepTopicPool: EvalQuestion[] = []
  const buildPool: EvalQuestion[] = []

  for (const section of parseSections(evidence.design)) {
    const body = cleanSectionBody(section.body)
    if (body.length < 40) continue
    const topic = DESIGN_TOPICS.find((candidate) => candidate.match.test(section.title))
    if (!topic) continue
    const expectedTerms = extractExpectedTerms(body)
    if (!expectedTerms.length) continue
    designPool.push(
      makeQuestion(
        'design',
        topic.ask,
        section.number ? `§${section.number} ${section.title}` : section.title,
        expectedTerms,
        body
      )
    )
  }

  const prepBackground = termCounts(evidence.prep).counts
  for (const section of parseSections(evidence.prep)) {
    const body = cleanSectionBody(section.body)
    if (/ready one-liners/i.test(section.title)) {
      for (const rawLine of section.body.split('\n')) {
        const match = rawLine.trim().match(/^[-*+]\s+(.+?\?)\s*(.+)$/)
        if (!match) continue
        const question = match[1].replace(/\s+/g, ' ').trim()
        const answer = match[2].trim()
        const expectedTerms = extractExpectedTerms(answer)
        if (!expectedTerms.length) continue
        prepPool.push(makeQuestion('prep', question, 'prep · ready one-liners', expectedTerms, answer))
      }
      continue
    }
    if (body.length < 40) continue
    const topic = PREP_TOPICS.find((candidate) => candidate.match.test(section.title))
    if (!topic) continue
    const expectedTerms = extractExpectedTerms(body, EXPECTED_TERM_LIMIT, prepBackground)
    if (!expectedTerms.length) continue
    prepTopicPool.push(makeQuestion('prep', topic.ask, `prep · ${section.title}`, expectedTerms, body))
  }

  if (evidence.acceptance.trim() || evidence.build.trim()) {
    const coveredIds: string[] = []
    for (const line of evidence.acceptance.split('\n')) {
      const match = line.match(/\b((?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*)\b/i)
      if (!match) continue
      if (/not yet covered/i.test(line)) continue
      const id = match[1].toUpperCase()
      if (!coveredIds.includes(id)) coveredIds.push(id)
    }
    const expectedTerms = coveredIds.slice(0, 3)
    if (expectedTerms.length < EXPECTED_TERM_LIMIT) {
      const acceptanceHead = coveredIds.length
        ? ''
        : (evidence.acceptance
            .split('\n')
            .find((line) => line.trim() && !line.trim().startsWith('- ')) ?? '')
      const prose = [evidence.build, acceptanceHead]
        .join('\n')
        .replace(/\b(?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*\b/gi, ' ')
      for (const term of extractExpectedTerms(prose, EXPECTED_TERM_LIMIT - expectedTerms.length)) {
        if (!expectedTerms.some((existing) => contentTerms(existing).includes(term))) {
          expectedTerms.push(term)
        }
      }
    }
    if (expectedTerms.length) {
      buildPool.push(
        makeQuestion(
          'build',
          'Which requirements are implemented and verified so far, and what is the current build status?',
          'live build status',
          expectedTerms,
          evidence.build.trim() || evidence.acceptance.trim()
        )
      )
    }
  }

  const pools = [designPool, prepPool, prepTopicPool, buildPool].filter((pool) => pool.length > 0)
  const selected: EvalQuestion[] = []
  const seen = new Set<string>()
  for (let round = 0; selected.length < maxQuestions; round++) {
    let added = false
    for (const pool of pools) {
      if (selected.length >= maxQuestions) break
      const candidate = pool[round]
      if (!candidate) continue
      added = true
      const key = candidate.question.toLowerCase().replace(/\s+/g, ' ').trim()
      if (seen.has(key)) continue
      seen.add(key)
      selected.push(candidate)
    }
    if (!added) break
  }

  const counters: Record<EvalQuestionKind, number> = { design: 0, prep: 0, build: 0 }
  const prefix: Record<EvalQuestionKind, string> = { design: 'D', prep: 'P', build: 'B' }
  for (const question of selected) {
    counters[question.kind] += 1
    question.id = `${prefix[question.kind]}${counters[question.kind]}`
  }
  return selected
}

export function collectHeadingNumbers(design: string): Set<string> {
  const numbers = new Set<string>()
  let inFence = false
  for (const raw of String(design ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = raw.trim()
    if (/^```/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = trimmed.match(/^#{1,6}\s+(\d+(?:\.\d+)*)\.?\s+\S/)
    if (match) numbers.add(match[1])
  }
  return numbers
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function validateCitations(
  answer: string,
  evidence: EvalEvidence
): { citations: EvalCitation[]; invented: number } {
  const citations: EvalCitation[] = []
  const seen = new Set<string>()
  const push = (text: string, valid: boolean): void => {
    const clean = text.replace(/\s+/g, ' ').trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    citations.push({ text: clean, valid })
  }

  let rest = String(answer ?? '')
  const requirementCitation =
    /Design\s*§\s*(\d+(?:\.\d+)*)\s+((?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*)/gi
  for (const match of rest.matchAll(requirementCitation)) {
    const section = match[1]
    const id = match[2].toUpperCase()
    const accepted = new RegExp(
      `§\\s*${escapeRegExp(section)}\\s+${escapeRegExp(id)}\\b`,
      'i'
    ).test(evidence.acceptance)
    push(match[0], accepted)
  }
  rest = rest.replace(requirementCitation, ' ')

  const headingNumbers = collectHeadingNumbers(evidence.design)
  const sectionCitation = /Design\s*§\s*(\d+(?:\.\d+)*)/gi
  for (const match of rest.matchAll(sectionCitation)) {
    push(match[0], headingNumbers.has(match[1]))
  }

  return { citations, invented: citations.filter((citation) => !citation.valid).length }
}

function shareStem(a: string, b: string): boolean {
  if (a === b) return true
  if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false
  if (a.length < 5 || b.length < 5) return false
  let common = 0
  while (common < a.length && common < b.length && a[common] === b[common]) common += 1
  return common >= Math.max(5, Math.min(a.length, b.length) - 1)
}

function answerHasTerm(answerTerms: string[], expected: string): boolean {
  return answerTerms.some((term) => shareStem(term, expected))
}

export function emptyGrade(label: EvalGrade['label'] = 'error'): EvalGrade {  return {
    grounding: 0,
    factRecall: 0,
    fromDesignState: false,
    citations: [],
    inventedCitations: 0,
    label
  }
}

export function gradeAnswer(
  question: EvalQuestion,
  answer: string,
  evidence: EvalEvidence
): EvalGrade {
  const text = String(answer ?? '')
  if (!text.trim()) return emptyGrade()

  const answerTerms = contentTerms(text)
  const answerSet = new Set(answerTerms)
  const corpus = new Set(contentTerms([evidence.prep, evidence.design, evidence.build, evidence.acceptance].join('\n')))
  const designState = new Set(contentTerms([evidence.design, evidence.build, evidence.acceptance].join('\n')))
  const questionTerms = new Set(contentTerms(question.question))

  const grounded = answerTerms.filter((term) => corpus.has(term)).length
  const grounding = answerTerms.length ? grounded / answerTerms.length : 0

  const expected = question.expectedTerms.filter(Boolean)
  let recallHits = 0
  for (const term of expected) {
    const pieces = contentTerms(term)
    if (pieces.length && pieces.every((piece) => answerHasTerm(answerTerms, piece))) recallHits += 1
  }
  const factRecall = expected.length ? recallHits / expected.length : 0

  const { citations, invented } = validateCitations(text, evidence)
  const validCitations = citations.filter((citation) => citation.valid).length
  const designHits = [...answerSet].filter(
    (term) => designState.has(term) && !questionTerms.has(term)
  ).length
  const fromDesignState = designHits >= 2 || validCitations > 0

  const label: EvalGrade['label'] =
    invented > 0
      ? 'weak'
      : grounding >= 0.55 && factRecall >= 0.35
        ? 'grounded'
        : grounding >= 0.35
          ? 'partial'
          : 'weak'

  return {
    grounding,
    factRecall,
    fromDesignState,
    citations,
    inventedCitations: invented,
    label
  }
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[index])
}

export function summarizeEval(results: EvalQuestionResult[]): EvalSummary {
  const scored = results.filter((result) => result.answer.trim().length > 0)
  const count = scored.length
  const total = results.length
  const sum = (pick: (result: EvalQuestionResult) => number): number =>
    count ? scored.reduce((acc, result) => acc + pick(result), 0) / count : 0
  const firstTokens = scored.map((result) => result.firstTokenMs).filter((ms) => ms > 0)
  const totals = scored.map((result) => result.totalMs).filter((ms) => ms > 0)
  return {
    total,
    answered: count,
    fromDesignStateRate: sum((result) => (result.grade.fromDesignState ? 1 : 0)),
    avgGrounding: sum((result) => result.grade.grounding),
    avgFactRecall: sum((result) => result.grade.factRecall),
    firstTokenP50Ms: percentile(firstTokens, 50),
    firstTokenP90Ms: percentile(firstTokens, 90),
    totalP50Ms: percentile(totals, 50),
    inventedCitations: results.reduce((acc, result) => acc + result.grade.inventedCitations, 0),
    groundedCount: scored.filter((result) => result.grade.label === 'grounded').length
  }
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function formatEvalReport(report: EvalReport): string {
  const summary = report.summary
  const lines: string[] = [
    '# Interview answer quality report',
    '',
    `- Generated: ${report.createdAt}`,
    `- Provider / model: ${report.provider || 'unknown'} / ${report.model || 'unknown'}`,
    `- Questions: ${summary.total} (answered ${summary.answered})`,
    '',
    '## Summary',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Answered from design/build state | ${percent(summary.fromDesignStateRate)} (${Math.round(summary.fromDesignStateRate * summary.answered)}/${summary.answered}) |`,
    `| Average grounding | ${percent(summary.avgGrounding)} |`,
    `| Average fact recall | ${percent(summary.avgFactRecall)} |`,
    `| Grounded answers | ${summary.groundedCount}/${summary.answered} |`,
    `| First-token latency p50 / p90 | ${summary.firstTokenP50Ms} ms / ${summary.firstTokenP90Ms} ms |`,
    `| Total latency p50 | ${summary.totalP50Ms} ms |`,
    `| Invented citations | ${summary.inventedCitations} |`,
    '',
    '## Questions',
    ''
  ]

  for (const result of report.results) {
    const question = result.question
    lines.push(`### ${question.id}. ${question.question}`)
    lines.push('')
    lines.push(`- Kind: ${question.kind} · ${question.section}`)
    if (result.error) {
      lines.push(`- Error: ${result.error}`)
    }
    lines.push(
      `- Grade: ${result.grade.label} · grounding ${percent(result.grade.grounding)} · fact recall ${percent(result.grade.factRecall)} · ${result.grade.fromDesignState ? 'from design/build state' : 'not from design/build state'}`
    )
    lines.push(`- Latency: first token ${Math.round(result.firstTokenMs)} ms · total ${Math.round(result.totalMs)} ms`)
    lines.push(
      `- Citations: ${
        result.grade.citations.length
          ? result.grade.citations
              .map((citation) => `${citation.text} (${citation.valid ? 'valid' : 'invalid'})`)
              .join('; ')
          : 'none'
      }`
    )
    if (question.expectedTerms.length) {
      lines.push(`- Expected facts: ${question.expectedTerms.join(', ')}`)
    }
    lines.push('')
    if (result.answer.trim()) {
      lines.push(
        result.answer
          .trim()
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')
      )
      lines.push('')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}
