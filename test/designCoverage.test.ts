import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ARCHITECTURE_LENSES,
  buildCoverageReviseInstruction,
  buildDesignCoverageJudgePrompt,
  buildJudgeReviseInstruction,
  DESIGN_COVERAGE_JUDGE_SYSTEM,
  evaluateDesignCoverage,
  parseDesignCoverageJudge
} from '../src/main/designCoverageCore.ts'
import {
  buildDesignHldPrompt,
  DESIGN_HLD_SYSTEM,
  DESIGN_PLAN_SYSTEM,
  looksLikeHldDesignDoc,
  pickDesignTemplate,
  PLAN_PROMPT_PLACEHOLDER
} from '../src/main/designPlanCore.ts'
import {
  buildDesignCoveragePrompt,
  buildDesignRevisePrompt,
  DESIGN_COVERAGE_REVISE_SYSTEM,
  DESIGN_HLD_REVISE_SYSTEM,
  DESIGN_REVISE_SYSTEM,
  parseRevisedDesign
} from '../src/main/designChatCore.ts'
import { parseDesignRequirements } from '../src/main/acceptanceCore.ts'
import { buildDesignBrief } from '../src/main/designBriefCore.ts'
import { looksLikeTemplateDesignDoc } from '../src/shared/plan.ts'
import { validatePlanDraft } from '../src/shared/planValidation.ts'
import type { PlanStepInfo } from '../src/shared/types.ts'

const hldTemplate = readFileSync(join(process.cwd(), 'resources', 'design-template-hld.md'), 'utf8')

const FULL_BANKING_DESIGN = `# Design Document — Retail Bank Transfers

> Summary: Retail banking API for accounts, domestic transfers and ledger history with fraud checks and audit.

## 1. Plan prompt (verbatim)
Build a retail banking app with accounts, transfers and transaction history.

## 2. Inferred requirements and assumptions
- INF-1: Concurrent transfers from the same account are serialized with row locks and an idempotency key so balances never go negative.
- INF-2: The transfer API is idempotent: a duplicated client request or queue redelivery returns the original result.
- INF-3: Ledger entries are immutable and auditable for 7 years with PII masked.
- INF-4: Balance reads may cache for 5 seconds; the cache is invalidated on every committed transfer.
- INF-5: Asynchronous notifications use Kafka with an outbox, retries and a dead-letter queue.
- Assumptions: single region with multi-AZ PostgreSQL; web and mobile clients authenticate via OIDC.
- Non-goals: international SWIFT wires and card issuing are out of scope for M1.

## 3. Scope, actors and context (HLD)
- Business goals and success metrics: 99.95% availability, p95 transfer latency under 250 ms.
- Actors, roles and external systems: customer, teller, fraud engine, notification service.
- Key user journeys and data flows: login, transfer, statement read, fraud alert.
- In scope and out of scope: domestic transfers in scope; loans out of scope.
- Constraints and regulatory context: PCI-DSS and GDPR data residency in the EU.

## 4. High-level architecture (HLD)
- Architecture style and component boundaries: modular monolith API, separate worker, PostgreSQL and Redis.
- Components and responsibilities: API gateway, transfer service, ledger service, fraud adapter, notification worker.
- Synchronous request flow: API -> transfer service -> PostgreSQL transaction -> Redis invalidation.
- Asynchronous and event flow: transfer service writes outbox -> Kafka -> notification worker.
- Target cloud and managed services (default: AWS): EKS, RDS PostgreSQL Multi-AZ, ElastiCache Redis, MSK Kafka, KMS.
- Environments and deployment topology: dev, staging and prod across three availability zones.

## 5. API and interface contracts
- API style and versioning (REST/GraphQL/gRPC): REST /v1 with an OpenAPI 3.1 contract.
- Key endpoints (method, path, auth, purpose): POST /v1/transfers and GET /v1/accounts/{id}/balance.
- Request and response schemas with validation rules: JSON Schema request bodies with amount, currency and idempotency key.
- Error model and HTTP status codes: problem+json with 400, 404, 409 and 503 status codes.
- Idempotency, pagination and rate limits: Idempotency-Key header, cursor pagination, 100 requests/minute rate limit.
- External integrations, webhooks and timeouts: fraud engine over gRPC with a 200 ms deadline and signed webhooks.

## 6. Data model and storage
- Core entities and relationships: customers, accounts, transfers and ledger_entries tables.
- Database choice and schema ownership (default: PostgreSQL): RDS PostgreSQL 16 with Flyway migrations.
- Keys, constraints and indexes: primary key UUIDs, foreign keys, unique constraint on idempotency_key, composite index on account_id and created_at.
- Migrations and schema evolution: expand-contract migrations with backward-compatible releases.
- Retention, archival, backup and restore: point-in-time recovery for 35 days; statements retained 7 years.
- Immutable ledger or audit records: append-only ledger_entries with triggers blocking updates.

## 7. Concurrency, transactions and consistency
- Transaction boundaries and isolation level: each transfer is one ACID transaction at READ COMMITTED isolation level.
- Locking strategy (pessimistic/optimistic, lock order, deadlock retry): SELECT ... FOR UPDATE row-level locks on both account rows in account_id order; deadlock retry with jitter; optimistic version column for profile edits.
- Atomic updates and race-condition controls: conditional debit update prevents lost update and double-spend; unique constraint on idempotency_key.
- Idempotency keys and duplicate request handling: idempotency table stores the request key and response for 24 hours; duplicate request returns the stored response.
- Consistency model and conflict resolution: strong consistency for balances, eventual consistency for notifications.
- Reconciliation and compensating actions: nightly ledger reconciliation and compensating reversal for failed transfers.

## 8. Caching and performance
- Caching decision and technology (Redis/CDN/none, default: Redis): ElastiCache Redis cache-aside for balances.
- Cache keys, TTL, eviction and invalidation: key acct:{id}:balance, TTL 5 seconds, LRU eviction, invalidated on commit.
- Hot keys, stampede, penetration and warmup: singleflight request coalescing, negative caching and cache warming for hot accounts.
- Performance targets (p95/p99 latency, throughput, peak load): p95 250 ms and p99 500 ms at 500 RPS peak.
- Connection pooling, indexing and scaling strategy: PgBouncer connection pool, composite indexes, horizontal API autoscaling, read replica for statements.
- Capacity plan and load testing: k6 load test at 2x peak burst and capacity plan reviewed quarterly.

## 9. Asynchronous work, messaging and failure handling
- Async workflows and queue technology (default: Kafka): MSK Kafka topic transfer-events with notification workers.
- Transactional outbox/inbox and delivery guarantees: transactional outbox in the same DB transaction, at-least-once delivery, consumer inbox deduplication.
- Consumer idempotency, ordering and poison messages: consumer idempotency by event id, partition key account_id, poison message routed to DLQ.
- Retry, exponential backoff, jitter and dead-letter queue: 5 retries with exponential backoff and jitter, then DLQ with replay tooling.
- Timeouts, circuit breakers, bulkheads and rate limiting: 200 ms timeouts, circuit breaker on fraud engine, bulkhead pool and rate limits.
- Graceful degradation, failover and disaster recovery (RPO/RTO): read-only balance cache during fraud outage; Multi-AZ failover, RPO 5 minutes and RTO 30 minutes.

## 10. Security, authorization and compliance
- Authentication (OAuth2/OIDC, MFA) and session policy: OIDC with MFA, 15 minute JWT access tokens.
- Authorization model (RBAC/ABAC, tenant isolation, least privilege): RBAC with least privilege; customers access only their own accounts.
- Encryption in transit and at rest, secrets and key management: TLS/mTLS, encryption at rest with KMS, secrets in AWS Secrets Manager.
- Input validation and OWASP defenses: schema validation, WAF, CSRF and SQL injection protections.
- PII, regulatory compliance and data residency (default: EU): PII masking in logs, GDPR and PCI-DSS compliance.
- Audit logging, non-repudiation and fraud controls: immutable audit trail, tamper-evident audit log and fraud scoring.

## 11. Observability and operations
- Structured logs, correlation IDs and PII redaction: JSON structured logs with correlation id and PII redaction.
- Metrics and OpenTelemetry traces/spans: OpenTelemetry traces and spans; Prometheus metrics.
- Dashboards, SLOs and alert thresholds: Grafana dashboards, SLO 99.95%, alerts on p95 > 300 ms and error rate > 0.5%.
- Health checks, runbooks and on-call: liveness/readiness health checks, runbooks and on-call rotation.
- Cost monitoring and capacity alerts: budget alerts and queue depth alerts.

## 12. Low-level design (LLD)
- Module/package structure and responsibilities: transfer module, ledger module, account repository, idempotency store.
- Core classes, functions and service contracts: TransferService.transfer, LedgerRepository.append, AccountRepository.lockForUpdate.
- Key algorithms and sequence flows (happy path and failures): validate -> lock accounts in order -> insert transfer and ledger entries -> outbox -> commit -> cache invalidation.
- Validation rules and error handling by layer: DTO validation at the API; domain errors mapped to problem+json.
- Configuration, feature flags and environment variables: namespaced config and feature flags for fraud checks.
- Data access and repository patterns: repository pattern with explicit transaction boundaries.

## 13. Testing and quality gates
- Unit, integration and contract tests: unit tests, integration tests on PostgreSQL and contract tests against the OpenAPI schema.
- Concurrency, failure-injection and reconciliation tests: concurrency tests for parallel transfers, failure-injection for Kafka and reconciliation tests.
- End-to-end and load tests: e2e tests plus k6 load tests.
- Coverage, lint, typecheck and static analysis (SAST): 85% coverage, lint, typecheck, SonarQube SAST and dependency scans.
- CI/CD pipeline, environments, approvals and rollback: GitHub Actions CI/CD pipeline with quality gates, canary deploys and rollback.

## 14. Functional requirements
- FR-1 Customers can open accounts and view balances.
- FR-2 Customers can submit domestic transfers with an idempotency key.
- FR-3 Customers can view transaction history and ledger entries.

## 15. Non-functional requirements
- NFR-1 Performance: p95 transfer latency under 250 ms at 500 RPS peak.
- NFR-2 Reliability: 99.95% availability, Multi-AZ failover, RPO 5 minutes and RTO 30 minutes.
- NFR-3 Security and privacy: OIDC with MFA, RBAC, TLS, encryption at rest, PII masking and audit trail.
- NFR-4 Observability and operations: OpenTelemetry traces, SLO dashboards, alerts and runbooks.
- NFR-5 Scalability and cost: autoscaling API, PgBouncer pools and a monthly cost budget.

## 16. Key decisions and rationale
- Architecture and database choices: PostgreSQL ACID transactions because transfers need strong consistency.
- Concurrency, consistency and caching trade-offs: pessimistic row locks for transfers; short TTL Redis balance cache with invalidation.
- Security and compliance decisions: OIDC, KMS and immutable audit trail for PCI-DSS and GDPR.
- Build vs buy and cloud portability: managed RDS/ElastiCache/MSK on AWS with standard PostgreSQL fallback.
- Open risks and mitigations: hot account contention mitigated by lock ordering and rate limits.

## 17. Milestones and acceptance
- M1: ledger, transfers and concurrency controls.
- M2: outbox notifications, observability and compliance audits.
- Acceptance checks: concurrency tests, k6 load test, security scan and SLO dashboards.
`

const THIN_DESIGN = `# Banking App

## 1. Plan prompt
Build a banking app.

## 2. Requirements
- FR-1 Users can transfer money.
- NFR-1 Performance: fast.
`

function parseAllCoveredJudge(): string {
  return JSON.stringify({
    verdict: 'covered',
    lenses: ARCHITECTURE_LENSES.map((lens) => ({
      id: lens.id,
      status: 'covered',
      evidence: 'Concrete decision present.',
      gap: ''
    })),
    unstated: []
  })
}

function step(id: string, label: string, patch: Partial<PlanStepInfo> = {}): PlanStepInfo {
  return {
    id,
    label,
    title: id,
    task: `do ${id}`,
    designRef: '',
    requirements: [],
    owns: [],
    dependsOn: [],
    status: 'pending',
    runId: null,
    worktree: null,
    branch: null,
    baseSha: null,
    ...patch
  }
}

test('bundled HLD template covers HLD, LLD and inferred requirements without matching the agentic template', () => {
  for (const needle of [
    'Ask interpretation',
    'Primary ask (from the plan prompt and referenced task files):',
    'Template defaults vs. asked scope (assumptions / optional hardening):',
    'Inferred requirements and assumptions',
    'INF-1',
    'High-level architecture (HLD)',
    'API and interface contracts',
    'Data model and storage',
    'Concurrency, transactions and consistency',
    'Caching and performance',
    'Asynchronous work, messaging and failure handling',
    'Security, authorization and compliance',
    'Observability and operations',
    'Low-level design (LLD)',
    'Testing and quality gates',
    'Functional requirements',
    'Non-functional requirements',
    'Key decisions and rationale',
    'Milestones and acceptance'
  ]) {
    assert.ok(hldTemplate.includes(needle), `HLD template should mention ${needle}`)
  }
  assert.ok(hldTemplate.includes(PLAN_PROMPT_PLACEHOLDER))
  assert.equal(looksLikeTemplateDesignDoc(hldTemplate), false)
  assert.equal(looksLikeHldDesignDoc(hldTemplate), true)
  assert.equal(looksLikeHldDesignDoc(FULL_BANKING_DESIGN), true)
  assert.equal(looksLikeHldDesignDoc(THIN_DESIGN), false)
  assert.deepEqual(parseDesignRequirements(hldTemplate), [])
  assert.deepEqual(
    parseDesignRequirements(THIN_DESIGN).map((requirement) => requirement.id),
    ['FR-1', 'NFR-1']
  )
})

test('selects the HLD template for general projects and the agentic template for RAG or LangGraph prompts', () => {
  assert.equal(pickDesignTemplate('A small task tracker used by one team.'), 'hld')
  assert.equal(pickDesignTemplate('Build a retail banking app with accounts, transfers and transaction history.'), 'hld')
  assert.equal(pickDesignTemplate('Build a claims triage RAG assistant with LangGraph and MCP tools'), 'agentic')
  assert.equal(pickDesignTemplate('Internal support chatbot over policy documents'), 'agentic')
  assert.equal(
    pickDesignTemplate('Build a document portal.', [
      {
        id: 'brd',
        name: 'brd.md',
        text: 'Use embeddings and hybrid retrieval for knowledge base search.',
        chars: 60,
        truncated: false,
        ocr: false
      }
    ]),
    'agentic'
  )
})

test('HLD system prompt and plan prompt require inferred requirements and lens coverage', () => {
  assert.ok(DESIGN_HLD_SYSTEM.includes('<<<DESIGN_DOC'))
  assert.ok(DESIGN_HLD_SYSTEM.includes('>>>DESIGN_DOC'))
  assert.match(DESIGN_HLD_SYSTEM, /principal enterprise architect/i)
  assert.match(DESIGN_HLD_SYSTEM, /Keep every heading/)
  assert.match(DESIGN_HLD_SYSTEM, /INF-n:/)
  assert.match(DESIGN_HLD_SYSTEM, /prompt as incomplete/i)
  assert.match(DESIGN_HLD_SYSTEM, /### Ask interpretation/)
  assert.match(DESIGN_HLD_SYSTEM, /optional hardening/)
  for (const lens of ARCHITECTURE_LENSES) {
    assert.ok(DESIGN_HLD_SYSTEM.includes(lens.title), `HLD system prompt should include lens ${lens.id}`)
    assert.ok(DESIGN_PLAN_SYSTEM.includes(lens.title), `agentic system prompt should include lens ${lens.id}`)
  }
  assert.match(DESIGN_HLD_SYSTEM, /two requests or users act on the same record/i)
  assert.match(DESIGN_PLAN_SYSTEM, /infer unstated requirements/i)

  const prompt = buildDesignHldPrompt(
    hldTemplate,
    '  Build a retail banking app with accounts, transfers and $& $1 history.  '
  )
  assert.match(prompt, /Design template to fill/)
  assert.ok(prompt.includes('Build a retail banking app with accounts, transfers and $& $1 history.'))
  assert.ok(!prompt.includes(PLAN_PROMPT_PLACEHOLDER))
  assert.match(prompt, /infer what the prompt does not state/i)
  assert.match(prompt, /Architecture lenses to cover completely/)
  assert.ok(prompt.includes('Concurrency, transactions and consistency: Are transaction boundaries'))
  assert.match(
    prompt,
    /Project prompt \(already included verbatim in section 1\):\nBuild a retail banking app/
  )

  const withSource = buildDesignHldPrompt(hldTemplate, 'Credit card underwriting app.', [
    {
      id: 'brd',
      name: 'BRD-card.pdf',
      text: 'FR-40 Applicants upload pay stubs.',
      chars: 30,
      truncated: false,
      ocr: true
    }
  ])
  assert.match(withSource, /Attached source documents/)
  assert.ok(withSource.includes('### BRD-card.pdf (30 chars, OCR)'))
  assert.ok(withSource.includes('FR-40 Applicants upload pay stubs.'))
  assert.ok(withSource.includes('sections 15 and 16'))
  assert.ok(withSource.includes('NFR-1..NFR-5'))
  assert.ok(withSource.includes('appending FR-4, FR-5'))
  assert.ok(
    withSource.indexOf('Project prompt (already included verbatim in section 1):') <
      withSource.indexOf('Attached source documents')
  )
})

test('revise prompts preserve HLD inference rules and coverage prompts wrap the document', () => {
  assert.ok(DESIGN_HLD_REVISE_SYSTEM.includes('<<<DESIGN_DOC'))
  assert.match(DESIGN_HLD_REVISE_SYSTEM, /INF-n/)
  assert.match(DESIGN_HLD_REVISE_SYSTEM, /concurrency/i)
  assert.match(DESIGN_HLD_REVISE_SYSTEM, /Do not add a changelog/)
  assert.ok(DESIGN_COVERAGE_REVISE_SYSTEM.includes('>>>DESIGN_DOC'))
  assert.match(DESIGN_COVERAGE_REVISE_SYSTEM, /coverage review/i)
  assert.match(DESIGN_COVERAGE_REVISE_SYSTEM, /INF-n:/)
  const coveragePrompt = buildDesignCoveragePrompt('# Design\n\n## 7. Concurrency', '- Caching: add Redis TTL')
  assert.match(coveragePrompt, /Current design document/)
  assert.match(coveragePrompt, /Enterprise architecture coverage gaps to close/)
  assert.ok(coveragePrompt.includes('- Caching: add Redis TTL'))
  const revised = parseRevisedDesign(
    `Filled concurrency gaps.\n<<<DESIGN_DOC\n# Design\n\n## 7. Concurrency\n- Transactions use row locks.\n>>>DESIGN_DOC`,
    'fallback'
  )
  assert.ok(revised)
  assert.equal(revised.summary, 'Filled concurrency gaps.')
  assert.match(DESIGN_REVISE_SYSTEM, /supplied prepared corpus/i)
  assert.match(DESIGN_REVISE_SYSTEM, /working slice/i)
  assert.match(DESIGN_REVISE_SYSTEM, /optional hardening/i)
  assert.match(DESIGN_REVISE_SYSTEM, /proposed target/i)
  assert.match(buildDesignRevisePrompt('Add caching', '# Design'), /Current design document/)
})

test('coverage linter flags thin or blank designs and passes a fully covered banking design', () => {
  const blank = evaluateDesignCoverage(hldTemplate)
  assert.equal(blank.covered, false)
  assert.equal(blank.matched, 0)
  assert.equal(blank.gaps.length, ARCHITECTURE_LENSES.length)

  const thin = evaluateDesignCoverage(THIN_DESIGN)
  assert.equal(thin.covered, false)
  assert.equal(thin.matched, 0)
  assert.deepEqual(
    thin.gaps.map((gap) => gap.id),
    ARCHITECTURE_LENSES.map((lens) => lens.id)
  )
  assert.match(thin.summary, /Architecture coverage: 0\/11 lenses covered/)

  const full = evaluateDesignCoverage(FULL_BANKING_DESIGN)
  assert.equal(full.covered, true, `unexpected gaps: ${full.gaps.map((gap) => gap.id).join(', ')}`)
  assert.equal(full.total, ARCHITECTURE_LENSES.length)
  assert.equal(full.matched, ARCHITECTURE_LENSES.length)
  assert.deepEqual(full.gaps, [])
  assert.match(full.summary, /all 11 lenses covered/)
})

test('coverage linter accepts explicit no-cache and synchronous-only decisions', () => {
  const doc = FULL_BANKING_DESIGN.replace(
    /## 8\. Caching and performance[\s\S]*?(?=## 9\.)/,
    `## 8. Caching and performance
- Caching decision and technology: no caching; PostgreSQL indexed reads with connection pooling and p95 latency under 200 ms.
- Performance targets: p95 200 ms at 500 RPS peak; k6 load test and autoscaling capacity plan.
`
  ).replace(
    /## 9\. Asynchronous work[\s\S]*?(?=## 10\.)/,
    `## 9. Asynchronous work, messaging and failure handling
- Async workflows and queue technology: synchronous only; no queues, with 2 s timeouts, retry with backoff and circuit breaker.
- Graceful degradation, failover and disaster recovery: Multi-AZ failover, RPO 5 minutes, RTO 30 minutes.
`
  )
  const report = evaluateDesignCoverage(doc)
  assert.equal(report.covered, true, `unexpected gaps: ${report.gaps.map((gap) => gap.id).join(', ')}`)
  const caching = report.lenses.find((lens) => lens.id === 'caching')
  const asyncLens = report.lenses.find((lens) => lens.id === 'async-messaging')
  assert.equal(caching?.covered, true)
  assert.equal(asyncLens?.covered, true)
})

test('builds targeted revise instructions for coverage gaps', () => {
  const report = evaluateDesignCoverage(THIN_DESIGN)
  const instruction = buildCoverageReviseInstruction(report.gaps)
  assert.match(instruction, /Inferred requirements and assumptions:/)
  assert.match(instruction, /Concurrency, transactions and consistency:/)
  assert.match(instruction, /idempotency keys/i)
  assert.match(instruction, /Caching and performance:/)
  assert.match(instruction, /Redis/i)
  assert.match(instruction, /Asynchronous work, messaging and failure handling:/)
  assert.match(instruction, /Security, authorization and compliance:/)
  assert.match(instruction, /Testing, quality gates and CI\/CD:/)
  assert.equal(buildCoverageReviseInstruction([]), '')
})

test('LLM judge prompt, parser and revise instruction validate coverage strictly', () => {
  assert.ok(DESIGN_COVERAGE_JUDGE_SYSTEM.includes('covered|partial|missing'))
  assert.match(DESIGN_COVERAGE_JUDGE_SYSTEM, /ONLY one JSON object/)
  assert.match(DESIGN_COVERAGE_JUDGE_SYSTEM, /unstated/)
  const judgePrompt = buildDesignCoverageJudgePrompt(
    'Build a retail banking app.',
    FULL_BANKING_DESIGN
  )
  assert.match(judgePrompt, /Project request:\nBuild a retail banking app\./)
  assert.match(judgePrompt, /Architecture lenses to judge \(use these exact ids\):/)
  for (const lens of ARCHITECTURE_LENSES) {
    assert.ok(judgePrompt.includes(`${lens.id} — ${lens.title}`))
  }
  assert.ok(judgePrompt.includes('## 7. Concurrency, transactions and consistency'))

  const judgeWithSource = buildDesignCoverageJudgePrompt(
    'check TASK.md',
    FULL_BANKING_DESIGN,
    [
      {
        id: 'task',
        name: 'TASK.md',
        text: 'Build a SciFact claim verifier over data/corpus.jsonl.',
        chars: 55,
        truncated: false,
        ocr: false
      }
    ]
  )
  assert.match(judgeWithSource, /Attached source documents/)
  assert.ok(judgeWithSource.includes('### TASK.md (55 chars)'))
  assert.ok(judgeWithSource.includes('data/corpus.jsonl'))

  const covered = parseDesignCoverageJudge(
    `Here is my review:\n\`\`\`json\n${parseAllCoveredJudge()}\n\`\`\``
  )
  assert.ok(covered)
  assert.equal(covered.verdict, 'covered')
  assert.equal(covered.lenses.length, ARCHITECTURE_LENSES.length)
  assert.deepEqual(covered.missing, [])
  assert.deepEqual(covered.unstated, [])
  assert.match(covered.summary, /all 11 architecture lenses covered/)

  const partial = parseDesignCoverageJudge(
    JSON.stringify({
      verdict: 'covered',
      lenses: [
        {
          id: 'Concurrency',
          status: 'partial',
          evidence: 'Uses transactions.',
          gap: 'No locking or idempotency strategy.'
        },
        { id: 'Caching', status: 'missing', gap: 'No cache decision.' },
        { id: 'observability', covered: true, evidence: 'OpenTelemetry traces.' },
        { id: 'testing_ci', status: 'partial', gap: 'No failure-injection tests.' },
        { id: 'not-a-lens', status: 'missing' }
      ],
      unstated: [
        'Refund reversals must be idempotent',
        'Refund reversals must be idempotent',
        ' Daily reconciliation report required '
      ]
    })
  )
  assert.ok(partial)
  assert.equal(partial.verdict, 'gaps')
  const byId = new Map(partial.lenses.map((lens) => [lens.id, lens]))
  assert.equal(byId.get('concurrency-consistency')?.status, 'partial')
  assert.equal(byId.get('concurrency-consistency')?.gap, 'No locking or idempotency strategy.')
  assert.equal(byId.get('caching')?.status, 'missing')
  assert.equal(byId.get('caching')?.gap, 'No cache decision.')
  assert.equal(byId.get('observability')?.status, 'covered')
  assert.equal(byId.get('observability')?.evidence, 'OpenTelemetry traces.')
  assert.equal(byId.get('observability')?.gap, '')
  assert.equal(byId.get('testing-ci')?.status, 'partial')
  assert.equal(byId.get('inferred-requirements')?.status, 'missing')
  assert.equal(byId.get('inferred-requirements')?.gap, 'The judge did not assess this lens.')
  assert.deepEqual(partial.unstated, [
    'Refund reversals must be idempotent',
    'Daily reconciliation report required'
  ])
  assert.ok(partial.missing.includes('concurrency-consistency'))
  assert.ok(partial.missing.includes('caching'))
  assert.ok(partial.missing.includes('testing-ci'))
  assert.ok(partial.missing.includes('inferred-requirements'))
  assert.ok(!partial.missing.includes('observability'))
  assert.match(partial.summary, /1\/11 lenses covered/)
  assert.match(partial.summary, /2 unstated requirement\(s\)/)

  const instruction = buildJudgeReviseInstruction(partial)
  assert.match(instruction, /Concurrency, transactions and consistency \(partial\): No locking or idempotency strategy\./)
  assert.match(instruction, /Caching and performance \(missing\): No cache decision\./)
  assert.match(instruction, /Unstated requirement: Refund reversals must be idempotent/)
  assert.match(instruction, /Unstated requirement: Daily reconciliation report required/)

  const trailingComma = parseDesignCoverageJudge(
    '```json\n{"lenses":[{"id":"inferred-requirements","status":"covered"},],}\n```'
  )
  assert.ok(trailingComma)
  assert.equal(trailingComma.verdict, 'gaps')
  assert.equal(trailingComma.lenses.filter((lens) => lens.status === 'covered').length, 1)
  assert.equal(trailingComma.missing.length, ARCHITECTURE_LENSES.length - 1)

  assert.equal(parseDesignCoverageJudge('not json at all'), null)
  assert.equal(parseDesignCoverageJudge('{"lenses":[]}'), null)
  assert.equal(parseDesignCoverageJudge('{"lenses":[{"id":"not-a-lens","status":"covered"}]}'), null)
  assert.equal(parseDesignCoverageJudge('{"lenses":[{"id":"caching","status":"covered"}'), null)
})

test('INF inferred requirements flow into the acceptance catalog, plan validation and design brief', () => {
  const requirements = parseDesignRequirements(FULL_BANKING_DESIGN)
  const inferred = requirements.filter((requirement) => requirement.id.startsWith('INF-'))
  assert.deepEqual(
    inferred.map((requirement) => requirement.id),
    ['INF-1', 'INF-2', 'INF-3', 'INF-4', 'INF-5']
  )
  assert.ok(inferred.every((requirement) => requirement.kind === 'other'))
  assert.ok(inferred.every((requirement) => requirement.section === '§2'))
  assert.match(inferred[0].text, /Concurrent transfers from the same account/)
  assert.deepEqual(
    requirements.filter((requirement) => requirement.id.startsWith('FR-')).map((item) => item.id),
    ['FR-1', 'FR-2', 'FR-3']
  )
  assert.deepEqual(
    requirements.filter((requirement) => requirement.id.startsWith('NFR-')).map((item) => item.id),
    ['NFR-1', 'NFR-2', 'NFR-3', 'NFR-4', 'NFR-5']
  )

  const catalog = requirements.map((requirement) => requirement.id)
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', {
          owns: ['package.json'],
          designRef: '1. Plan prompt (verbatim)'
        }),
        step('api', '#2', {
          owns: ['api/'],
          dependsOn: ['base'],
          requirements: ['INF-1', 'FR-1'],
          designRef: '7. Concurrency, transactions and consistency'
        })
      ]
    },
    FULL_BANKING_DESIGN,
    catalog
  )
  assert.deepEqual(validation.covered, ['INF-1', 'FR-1'])
  assert.ok(validation.uncovered.includes('INF-2'))
  assert.ok(validation.uncovered.includes('NFR-1'))
  assert.ok(
    validation.issues.some((issue) => /Uncovered design requirements: .*INF-2/.test(issue.message))
  )

  const brief = buildDesignBrief(FULL_BANKING_DESIGN)
  assert.ok(brief.includes('INF-1: Concurrent transfers from the same account'))
  assert.ok(brief.includes('INF-5: Asynchronous notifications use Kafka'))
  assert.ok(brief.includes('FR-2 Customers can submit domestic transfers'))
})
