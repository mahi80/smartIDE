import type { DesignSource } from '../shared/types.ts'

export interface ArchitectureLens {
  id: string
  title: string
  question: string
  patterns: RegExp[]
  minHits: number
  passPatterns?: RegExp[]
  reviseHint: string
}

export const INFERENCE_PROBES = [
  'Two requests or users act on the same record or balance at the same time: which transaction boundary, isolation level, lock or atomic check prevents lost updates or double spend?',
  'The process crashes or the network drops after the database commit but before cache, queue or external calls update: how is state reconciled, retried and kept idempotent?',
  'A cache, queue, broker or downstream dependency is slow or down: what times out, degrades, trips a circuit breaker or falls back?',
  'A client retries a request or a broker redelivers a message: which idempotency key, deduplication rule or unique constraint makes it safe?',
  'Traffic grows 10x or one tenant or hot key dominates: what scales horizontally, what is pooled, and what is the p95/p99 latency and cost budget?'
] as const

export const ARCHITECTURE_LENSES: ArchitectureLens[] = [
  {
    id: 'inferred-requirements',
    title: 'Inferred requirements and assumptions',
    question:
      'Which unstated requirements, assumptions and non-goals did the architect infer from the request, and where are they recorded?',
    patterns: [/\bINF-\d+(?:\.\d+)*\b/],
    minHits: 1,
    reviseHint:
      'Record the unstated enterprise requirements as explicit INF-n lines with a short rationale, plus one-line assumptions and non-goals for every architecture lens.',
    passPatterns: []
  },
  {
    id: 'api-contracts',
    title: 'API and interface contracts',
    question:
      'Are external and internal interfaces defined with API style and versioning, endpoints, request/response schemas, error model, status codes, idempotency, pagination and rate limits?',
    patterns: [
      /\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/[A-Za-z0-9_{}:/.-]+/i,
      /\b(?:OpenAPI|Swagger|GraphQL|gRPC|protobuf)\b/i,
      /\bendpoints?\b/i,
      /\b(?:request|response)\s+(?:schemas?|bodies|fields?|models?|dtos?)\b/i,
      /\b(?:error model|status codes?|problem\+json)\b/i,
      /\b(?:idempotency[- ]key|pagination|cursor|rate limit\w*|versioning|\/v\d+\b)\b/i,
      /\b(?:contract tests?|schema validation|JSON Schema)\b/i
    ],
    minHits: 2,
    reviseHint:
      'Define concrete endpoints (method and path), request/response schemas, error model and status codes, idempotency keys, pagination, rate limits and an OpenAPI or equivalent contract.'
  },
  {
    id: 'data-model',
    title: 'Data model and storage',
    question:
      'Are the core entities, keys, constraints, indexes, migrations, retention, backup and integrity rules defined for the chosen database?',
    patterns: [
      /\b(?:schema|migrations?)\b/i,
      /\b(?:tables?|collections?|entities|aggregates?)\b/i,
      /\b(?:primary key|foreign key|unique constraint|check constraint|indexes?|composite index|constraints?)\b/i,
      /\b(?:PostgreSQL|MySQL|SQL Server|Oracle|MongoDB|DynamoDB|Cassandra|database)\b/i,
      /\b(?:append[- ]only|immutable|soft delete|retention|backup|restore|point[- ]in[- ]time|transactional ledger)\b/i,
      /\b(?:normaliz\w*|denormaliz\w*|schema evolution|expand[- ]contract)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Name the database and define core tables/entities, primary and foreign keys, unique constraints, indexes, migrations, retention, backup/restore and immutable audit or ledger records.'
  },
  {
    id: 'concurrency-consistency',
    title: 'Concurrency, transactions and consistency',
    question:
      'Are transaction boundaries, isolation levels, locking, atomic updates, idempotency, conflict resolution and reconciliation defined for concurrent access?',
    patterns: [
      /\b(?:transactions?|transactional|ACID|two[- ]phase commit|atomic(?:ally)?)\b/i,
      /\b(?:isolation level|serializable|repeatable read|read committed|snapshot isolation)\b/i,
      /\b(?:SELECT\s[^.\n]{0,80}FOR\s+UPDATE|row[- ]level lock|advisory lock|pessimistic|optimistic|version column|compare[- ]and[- ](?:set|swap)|\bCAS\b|mutex|lock order(?:ing)?|deadlock)\b/i,
      /\b(?:idempoten(?:t|cy)|deduplicat\w*|exactly[- ]once|unique request id|request key)\b/i,
      /\b(?:race condition|double[- ]spend|lost update|last[- ]write[- ]wins|concurrent (?:requests?|transfers?|updates?|writes?|withdrawals?)|retry storm)\b/i,
      /\b(?:consistency model|strong consistency|eventual consistency|conflict resolution|compensating|reconciliation)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Specify transaction boundaries and isolation level, row locks (for example SELECT ... FOR UPDATE) or optimistic version checks in a fixed lock order, deadlock retry, idempotency keys, race-condition controls and reconciliation.'
  },
  {
    id: 'caching',
    title: 'Caching and performance',
    question:
      'Is the caching decision explicit (technology or no-cache rationale) with keys, TTL, eviction, invalidation, hot keys and cache stampede handling?',
    patterns: [
      /\b(?:Redis|Memcached|Varnish|CDN|ElastiCache|Azure Cache|Caffeine|Hazelcast)\b/i,
      /\b(?:TTL|time[- ]to[- ]live|eviction|LRU|LFU|cache[- ]aside|write[- ]through|write[- ]behind|read[- ]through)\b/i,
      /\b(?:cache (?:invalidation|stampede|penetration|warming|key|keys|hit|miss|coheren\w*)|invalidat\w+ (?:the )?cache|hot key)\b/i,
      /\b(?:stale[- ]while[- ]revalidate|negative cach\w*|singleflight|request coalesc\w+)\b/i,
      /\bcach(?:e|ing)\b[^.\n]{0,80}\b(?:consisten\w*|invalidate\w*|TTL|stale|evict\w*)\b/i
    ],
    minHits: 2,
    passPatterns: [
      /\b(?:no|without|skip(?:ping)?)\s+(?:a\s+|an\s+)?(?:cache|caching)\b/i,
      /\bcach(?:e|ing)\s*:\s*(?:none|not used|not needed|not required|n\/a|disabled)\b/i
    ],
    reviseHint:
      'Make the caching decision explicit: name the cache technology (for example Redis) with keys, TTL, eviction and invalidation on writes, or state why no caching is needed.'
  },
  {
    id: 'async-messaging',
    title: 'Asynchronous work, messaging and failure handling',
    question:
      'Is asynchronous work explicit (queue technology or synchronous-only rationale) with outbox, delivery guarantees, retries, DLQ and compensation?',
    patterns: [
      /\b(?:Kafka|RabbitMQ|SQS|Service Bus|Pub\/Sub|NATS|Celery|BullMQ|Sidekiq|message broker)\b/i,
      /\b(?:outbox|inbox|change data capture|\bCDC\b|event[- ]driven|event bus|domain events?)\b/i,
      /\b(?:queues?|workers?|consumers?|producers?|consumer groups?|background jobs?|job queue|async(?:hronous)? (?:processing|workflow|worker))\b/i,
      /\b(?:dead[- ]letter|\bDLQ\b|retry|backoff|jitter|at[- ]least[- ]once|at[- ]most[- ]once|exactly[- ]once|poison message|message ordering|partition key)\b/i,
      /\b(?:saga|compensat\w+|workflow orchestrat\w*|choreograph\w*)\b/i
    ],
    minHits: 2,
    passPatterns: [
      /\b(?:no (?:async(?:hronous)?|background|queue|queues|messaging|broker)|no asynchronous (?:work|processing|jobs)|synchronous only|all (?:work|operations|requests) (?:are|is) synchronous)\b/i,
      /\basync(?:hronous)?\s*:\s*(?:none|not needed|not used)\b/i
    ],
    reviseHint:
      'Define async workflows with a queue or broker (or state synchronous-only rationale), transactional outbox/inbox, delivery guarantees, consumer idempotency, retry with backoff, DLQ and compensation.'
  },
  {
    id: 'reliability',
    title: 'Reliability and failure handling',
    question:
      'Are timeouts, retries, backoff, circuit breakers, degradation, reconciliation, failover and disaster recovery defined?',
    patterns: [
      /\b(?:timeouts?|retry|retries|exponential backoff|jitter|circuit breaker|bulkhead|rate limit\w*|throttl\w+|graceful degradation|fallback)\b/i,
      /\b(?:reconciliation|compensat\w+|rollback|replay|recovery|self[- ]heal\w*|idempoten\w*)\b/i,
      /\b(?:health ?checks?|liveness|readiness|failover|replication|disaster recovery|\bRPO\b|\bRTO\b|multi[- ]AZ|high availability|backup)\b/i,
      /\b(?:partial failure|crash|outage|dependency (?:is )?down|poison|degrade|resilien\w*|chaos)\b/i,
      /\b(?:saga|outbox|dead[- ]letter|\bDLQ\b)\b/i
    ],
    minHits: 2,
    reviseHint:
      'State timeouts and retries with exponential backoff and jitter, circuit breakers/bulkheads, graceful degradation, reconciliation or compensation, health checks, failover and DR with RPO/RTO.'
  },
  {
    id: 'security',
    title: 'Security, authorization and compliance',
    question:
      'Are authentication, authorization, tenant isolation, encryption, secrets, compliance and auditing defined?',
    patterns: [
      /\b(?:OAuth2?|OIDC|JWT|SSO|MFA|Entra ID|Keycloak|Auth0|IAM|authentication|authorization|RBAC|ABAC|least privilege)\b/i,
      /\b(?:encrypt\w*|TLS|mTLS|KMS|Key Vault|HSM|secrets? (?:manager|store|vault)|at rest|in transit)\b/i,
      /\b(?:PII|GDPR|PCI[- ]DSS|SOC ?2|HIPAA|compliance|data residency|masking|redact\w*|tokeni[sz]\w*|retention)\b/i,
      /\b(?:audit(?:ing|ing log|\slog|\strail)?|non[- ]repudiation|immutable (?:log|audit)|tamper[- ]evident|fraud)\b/i,
      /\b(?:WAF|CSRF|XSS|SQL injection|OWASP|input validation|tenant isolation|prompt injection|guardrails?)\b/i,
      /\b(?:API keys?|IP allow[- ]?list|network policy|private endpoint)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Specify OAuth2/OIDC or equivalent authentication, least-privilege RBAC/ABAC and tenant isolation, TLS and at-rest encryption with KMS/Vault secrets, PII/compliance rules, OWASP input defenses and immutable audit logging.'
  },
  {
    id: 'observability',
    title: 'Observability and operations',
    question:
      'Are structured logs, correlation IDs, metrics, traces, dashboards, SLOs, alerts, health checks and runbooks defined?',
    patterns: [
      /\b(?:OpenTelemetry|\bOTel\b|distributed tracing|trac(?:es?|ing)|spans?|correlation id|request id|trace id)\b/i,
      /\b(?:metrics?|Prometheus|Grafana|CloudWatch|Application Insights|dashboard|alert(?:s|ing)?|SLO|SLI|error budget)\b/i,
      /\b(?:structured logs?|centralized log|log aggregation|JSON logs?|log level|PII redact\w*|redaction)\b/i,
      /\b(?:runbook|on[- ]call|incident|postmortem|synthetic (?:monitor|check)|health ?check)\b/i,
      /\b(?:p9[59]|latency|error rate|throughput|queue depth)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Add structured JSON logs with correlation IDs and PII redaction, OpenTelemetry traces/spans, metrics and dashboards, SLO-based alerts, health checks and on-call runbooks.'
  },
  {
    id: 'performance',
    title: 'Performance and scalability',
    question:
      'Are p95/p99 latency and throughput targets, load tests, connection pooling, scaling and capacity limits defined?',
    patterns: [
      /\b(?:p95|p99|p50|latency|throughput|RPS|QPS|TPS|response time|SLA)\b/i,
      /\b(?:load test\w*|stress test\w*|k6|JMeter|Locust|Gatling|benchmark|capacity plan\w*|autoscal\w*|horizontal scal\w*)\b/i,
      /\b(?:connection pool\w*|batching|pagination|backpressure|sharding|partition\w*|read replica\w*|CDN|index(?:es|ing))\b/i,
      /\b(?:peak|burst|concurrent users?|traffic|growth|scal(?:e|es|ing|ability))\b/i,
      /\b\d+(?:[.,]\d+)?\s*(?:ms|s|rps|req\/s|requests per second|QPS|TPS|users|k)\b/i,
      /\b(?:hot key|noisy neighbor|rate limit\w*|bulkhead)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Set numeric p95/p99 latency and throughput targets at peak load, define load/stress tests (for example k6), connection pooling, indexes, caching, autoscaling and read replicas through a capacity plan.'
  },
  {
    id: 'testing-ci',
    title: 'Testing, quality gates and CI/CD',
    question:
      'Are unit, integration, contract, concurrency, failure-injection and load tests defined with coverage, lint, typecheck, security scans, CI/CD, canary and rollback?',
    patterns: [
      /\b(?:unit tests?|integration tests?|contract tests?|end[- ]to[- ]end|e2e|concurrency tests?|failure[- ]injection|chaos tests?)\b/i,
      /\b(?:test plan|test matrix|coverage|regression|golden set|fixtures?|test data)\b/i,
      /\b(?:CI\/CD|pipeline|GitHub Actions|GitLab CI|Jenkins|Azure DevOps|build pipeline)\b/i,
      /\b(?:lint|typecheck|type check|static analysis|SAST|DAST|dependency scan\w*|security scan\w*|SonarQube|quality gate)\b/i,
      /\b(?:load tests?|performance tests?|k6|Locust|JMeter)\b/i,
      /\b(?:canary|blue[- ]green|rollback|feature flag|merge gate|blocking checks?)\b/i
    ],
    minHits: 3,
    reviseHint:
      'Define unit, integration, contract, concurrency and failure-injection tests, e2e and load tests, coverage thresholds, lint/typecheck/SAST quality gates, CI/CD stages, canary and rollback.'
  }
]

export interface LensCoverage {
  id: string
  title: string
  covered: boolean
  hits: number
  required: number
  question: string
  hint: string
}

export interface DesignCoverageReport {
  covered: boolean
  lenses: LensCoverage[]
  gaps: LensCoverage[]
  matched: number
  total: number
  summary: string
}

const EMPTY_BULLET = /^[-*+]\s+.*:\s*$/
const TABLE_DIVIDER = /^\|?[\s:|-]+\|?$/

function contentLines(doc: string): string[] {
  const lines: string[] = []
  let inFence = false
  for (const raw of String(doc ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')) {
    const line = raw.trim()
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      if (line) lines.push(line)
      continue
    }
    if (!line) continue
    if (/^#{1,6}\s/.test(line)) continue
    if (EMPTY_BULLET.test(line)) continue
    if (/^[-*+]\s*<.*>$/.test(line)) continue
    if (/^<[^>]+>$/.test(line)) continue
    if (/^>\s*Summary:\s*<.*>$/i.test(line)) continue
    if (line.includes('|') && TABLE_DIVIDER.test(line)) continue
    lines.push(line)
  }
  return lines
}

export function evaluateDesignCoverage(doc: string): DesignCoverageReport {
  const text = contentLines(doc).join('\n')
  const lenses: LensCoverage[] = ARCHITECTURE_LENSES.map((lens) => {
    const hits = lens.patterns.filter((pattern) => pattern.test(text)).length
    const passed = lens.passPatterns?.some((pattern) => pattern.test(text)) ?? false
    return {
      id: lens.id,
      title: lens.title,
      covered: passed || hits >= lens.minHits,
      hits,
      required: lens.minHits,
      question: lens.question,
      hint: lens.reviseHint
    }
  })
  const gaps = lenses.filter((lens) => !lens.covered)
  const matched = lenses.length - gaps.length
  const covered = gaps.length === 0
  const summary = covered
    ? `Architecture coverage: all ${lenses.length} lenses covered.`
    : `Architecture coverage: ${matched}/${lenses.length} lenses covered; missing: ${gaps
        .map((gap) => gap.id)
        .join(', ')}.`
  return { covered, lenses, gaps, matched, total: lenses.length, summary }
}

export function buildCoverageReviseInstruction(gaps: ReadonlyArray<LensCoverage>): string {
  if (!gaps.length) return ''
  return gaps.map((gap) => `- ${gap.title}: ${gap.hint}`).join('\n')
}

export type JudgeLensStatus = 'covered' | 'partial' | 'missing'

export interface JudgeLensResult {
  id: string
  title: string
  status: JudgeLensStatus
  evidence: string
  gap: string
}

export interface DesignJudgeResult {
  verdict: 'covered' | 'gaps'
  lenses: JudgeLensResult[]
  unstated: string[]
  missing: string[]
  summary: string
}

export const DESIGN_COVERAGE_JUDGE_SYSTEM = `You are a principal enterprise architect acting as an LLM judge for design-document coverage.
Review the supplied HLD/LLD design document against the project request and every architecture lens.
Judge substance, not headings: mark a lens "covered" only when the document states concrete decisions for this system (named components, schemas, locks or isolation, TTLs or invalidation, retries or DLQ, auth, encryption and audit, metrics and SLOs, numeric targets, tests and gates). A generic buzzword or template heading is "partial" or "missing".
Also list important requirements an enterprise architect would infer that the document still does not state ("unstated").
Return ONLY one JSON object, no markdown fences or prose:
{"lenses":[{"id":"<lens id>","status":"covered|partial|missing","evidence":"<=160 chars quoted or paraphrased from the document","gap":"<=160 chars concrete missing decision or empty string"}],"unstated":["<=160 chars each"]}
Include every lens id exactly once.`

export function buildDesignCoverageJudgePrompt(
  planPrompt: string,
  doc: string,
  sources: ReadonlyArray<DesignSource> = []
): string {
  const request = planPrompt.trim() || '(attached source documents only)'
  const body = String(doc ?? '').trim()
  const capped =
    body.length > 36_000 ? `${body.slice(0, 36_000).trimEnd()}\n…(design document truncated)` : body
  const sourceBlocks = sources
    .map(
      (source) =>
        `### ${source.name} (${source.chars.toLocaleString('en-US')} chars${source.truncated ? ', truncated' : ''}${source.ocr ? ', OCR' : ''})\n${source.text}`
    )
    .join('\n\n')
  const sourceSection = sourceBlocks
    ? `\n\n---\nAttached source documents (primary brief context alongside the project request):\n\n${sourceBlocks}`
    : ''
  const lensCatalog = ARCHITECTURE_LENSES.map(
    (lens, index) => `${index + 1}. ${lens.id} — ${lens.title}: ${lens.question}`
  ).join('\n')
  return `Project request:\n${request}${sourceSection}\n\nDesign document:\n${capped}\n\nArchitecture lenses to judge (use these exact ids):\n${lensCatalog}\n\nReturn the JSON verdict.`
}

function cleanJudgeText(value: unknown, cap = 240): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, cap)
}

const LENS_ALIASES: Record<string, string> = {
  assumptions: 'inferred-requirements',
  inference: 'inferred-requirements',
  inferred: 'inferred-requirements',
  'inferred-requirement': 'inferred-requirements',
  api: 'api-contracts',
  'api-contract': 'api-contracts',
  interfaces: 'api-contracts',
  'interface-contracts': 'api-contracts',
  data: 'data-model',
  storage: 'data-model',
  'data-storage': 'data-model',
  database: 'data-model',
  concurrency: 'concurrency-consistency',
  consistency: 'concurrency-consistency',
  transactions: 'concurrency-consistency',
  'transactions-locking': 'concurrency-consistency',
  locking: 'concurrency-consistency',
  cache: 'caching',
  'caching-performance': 'caching',
  performance: 'performance',
  scalability: 'performance',
  async: 'async-messaging',
  asyncs: 'async-messaging',
  messaging: 'async-messaging',
  queues: 'async-messaging',
  'async-failure-handling': 'async-messaging',
  resilience: 'reliability',
  'failure-handling': 'reliability',
  'reliability-failure-handling': 'reliability',
  'security-compliance': 'security',
  authorization: 'security',
  compliance: 'security',
  operations: 'observability',
  'observability-operations': 'observability',
  testing: 'testing-ci',
  'testing-quality': 'testing-ci',
  'testing-quality-gates': 'testing-ci',
  'ci-cd': 'testing-ci',
  quality: 'testing-ci'
}

function normalizeJudgeId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/^[#\d.\-]+/, '')
    .replace(/[^a-z0-9-]/g, '')
  if (!slug) return null
  if (ARCHITECTURE_LENSES.some((lens) => lens.id === slug)) return slug
  return LENS_ALIASES[slug] ?? null
}

function normalizeJudgeStatus(value: unknown, covered: unknown): JudgeLensStatus {
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (/^(?:covered|cover|full|pass|passed|ok|yes|complete)$/.test(text)) return 'covered'
    if (/^(?:partial|partially[- ]?covered|partly|weak|incomplete)$/.test(text)) return 'partial'
    if (/^(?:missing|gap|uncovered|fail|failed|no|none|absent|not[- ]?covered)$/.test(text)) {
      return 'missing'
    }
  }
  if (typeof value === 'boolean') return value ? 'covered' : 'missing'
  if (covered === true) return 'covered'
  if (covered === false) return 'missing'
  return 'missing'
}

function findJsonObjectEnd(body: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < body.length; i += 1) {
    const ch = body[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function stripTrailingCommas(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ',') {
      let next = i + 1
      while (next < text.length && /\s/.test(text[next])) next += 1
      if (text[next] === '}' || text[next] === ']') continue
    }
    out += ch
  }
  return out
}

function extractJudgeObject(text: string): Record<string, unknown> | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  if (start < 0) return null
  const end = findJsonObjectEnd(body, start)
  if (end < 0) return null
  const raw = body.slice(start, end + 1)
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    try {
      const parsed = JSON.parse(stripTrailingCommas(raw)) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
  }
}

function parseUnstated(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/\r?\n/)
      : []
  const items: string[] = []
  for (const entry of raw) {
    const clean = cleanJudgeText(entry, 240)
    if (!clean || items.includes(clean)) continue
    items.push(clean)
    if (items.length >= 8) break
  }
  return items
}

export function parseDesignCoverageJudge(raw: string): DesignJudgeResult | null {
  const payload = extractJudgeObject(String(raw ?? ''))
  if (!payload) return null
  const items = Array.isArray(payload.lenses) ? payload.lenses : null
  if (!items) return null
  const byId = new Map<string, Record<string, unknown>>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = normalizeJudgeId(record.id ?? record.lens ?? record.name)
    if (!id) continue
    byId.set(id, record)
  }
  if (!byId.size) return null
  const lenses: JudgeLensResult[] = ARCHITECTURE_LENSES.map((lens) => {
    const record = byId.get(lens.id)
    if (!record) {
      return {
        id: lens.id,
        title: lens.title,
        status: 'missing',
        evidence: '',
        gap: 'The judge did not assess this lens.'
      }
    }
    const status = normalizeJudgeStatus(record.status ?? record.verdict, record.covered)
    const evidence = cleanJudgeText(record.evidence)
    const gap =
      status === 'covered'
        ? ''
        : cleanJudgeText(record.gap ?? record.missing ?? record.issue) ||
          'Not covered by concrete decisions.'
    return { id: lens.id, title: lens.title, status, evidence, gap }
  })
  const unstated = parseUnstated(
    payload.unstated ?? payload.unstatedGaps ?? payload.unstated_requirements
  )
  const missing = lenses.filter((lens) => lens.status !== 'covered').map((lens) => lens.id)
  const verdict: DesignJudgeResult['verdict'] = missing.length === 0 && !unstated.length ? 'covered' : 'gaps'
  const coveredCount = lenses.length - missing.length
  const summary =
    verdict === 'covered'
      ? `Coverage judge: all ${lenses.length} architecture lenses covered.`
      : `Coverage judge: ${coveredCount}/${lenses.length} lenses covered; gaps in ${missing.join(', ')}${
          unstated.length ? `; ${unstated.length} unstated requirement(s)` : ''
        }.`
  return { verdict, lenses, unstated, missing, summary }
}

export function buildJudgeReviseInstruction(result: DesignJudgeResult): string {
  const lines = result.lenses
    .filter((lens) => lens.status !== 'covered')
    .map(
      (lens) =>
        `- ${lens.title} (${lens.status}): ${lens.gap || lens.evidence || 'Not covered by concrete decisions.'}`
    )
  for (const item of result.unstated) lines.push(`- Unstated requirement: ${item}`)
  if (!lines.length) return '- Review the document for any remaining unstated enterprise requirements.'
  return lines.join('\n')
}
