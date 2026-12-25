# Design Document — <project name>

> Summary: <one line: what the system does and for whom>

## 1. Plan prompt (verbatim)
{{PLAN_PROMPT}}

### Ask interpretation
- Primary ask (from the plan prompt and referenced task files):
- Required behaviors and outcomes:
- Data, constraints and non-goals:
- Template defaults vs. asked scope (assumptions / optional hardening):

## 2. Working slice, mocks and run instructions
- Buildable slice for this iteration (smallest end-to-end flow):
- Supplied data, fixtures and mocks (format, location, seed/import path):
- Run and demo steps (install, ingest/index, start, sample query, expected output):
- Explicitly cut for later (optional hardening / assumptions):

## 3. Inferred requirements and assumptions
- INF-1:
- INF-2:
- INF-3:
- INF-4:
- INF-5:
- Assumptions and defaults (default: ...):
- Template-only items and labels (assumption: ... / optional hardening: ...):
- Non-goals and deferred scope:

## 4. Scope, actors and context (HLD)
- Business goals and success metrics:
- Actors, roles and external systems:
- Key user journeys and data flows:
- In scope and out of scope:
- Constraints and regulatory context:

## 5. High-level architecture (HLD)
- Architecture style and component boundaries:
- Components and responsibilities:
- Synchronous request flow:
- Asynchronous and event flow:
- Target cloud and managed services (default or optional hardening: ...):
- Environments and deployment topology:

## 6. API and interface contracts
- API style and versioning (REST/GraphQL/gRPC):
- Key endpoints (method, path, auth, purpose):
- Request and response schemas with validation rules:
- Error model and HTTP status codes:
- Idempotency, pagination and rate limits:
- External integrations, webhooks and timeouts:

## 7. Data model and storage
- Core entities and relationships:
- Database choice and schema ownership (default: ...):
- Keys, constraints and indexes:
- Migrations and schema evolution:
- Retention, archival, backup and restore:
- Immutable ledger or audit records:

## 8. Concurrency, transactions and consistency
- Transaction boundaries and isolation level:
- Locking strategy (pessimistic/optimistic, lock order, deadlock retry):
- Atomic updates and race-condition controls:
- Idempotency keys and duplicate request handling:
- Consistency model and conflict resolution:
- Reconciliation and compensating actions:

## 9. Caching and performance
- Caching decision and technology (Redis/CDN/none, default: ...):
- Cache keys, TTL, eviction and invalidation:
- Hot keys, stampede, penetration and warmup:
- Performance targets (proposed target or assumption: p95/p99 latency, throughput, peak load):
- Connection pooling, indexing and scaling strategy:
- Capacity plan and load/stress testing:

## 10. Asynchronous work, messaging and failure handling
- Async workflows and queue technology (default: ...):
- Transactional outbox/inbox and delivery guarantees:
- Consumer idempotency, ordering and poison messages:
- Retry, exponential backoff, jitter and dead-letter queue:
- Timeouts, circuit breakers, bulkheads and rate limiting:
- Graceful degradation, failover and disaster recovery (RPO/RTO):

## 11. Security, authorization and compliance
- Authentication (OAuth2/OIDC, MFA) and session policy:
- Authorization model (RBAC/ABAC, tenant isolation, least privilege):
- Encryption in transit and at rest, secrets and key management:
- Input validation and OWASP defenses:
- PII, regulatory compliance and data residency (default: ...):
- Audit logging, non-repudiation and fraud controls:

## 12. Observability and operations
- Structured logs, correlation IDs and PII redaction:
- Metrics and OpenTelemetry traces/spans:
- Dashboards, SLOs and alert thresholds:
- Health checks, runbooks and on-call:
- Cost monitoring and capacity alerts:

## 13. Low-level design (LLD)
- Module/package structure and responsibilities:
- Core classes, functions and service contracts:
- Key algorithms and sequence flows (happy path and failures):
- Validation rules and error handling by layer:
- Configuration, feature flags and environment variables:
- Data access and repository patterns:

## 14. Testing and quality gates
- Unit, integration and contract tests:
- Concurrency, failure-injection and reconciliation tests:
- End-to-end and load tests:
- Coverage, lint, typecheck and static analysis (SAST):
- CI/CD pipeline, environments, approvals and rollback:

## 15. Functional requirements
- FR-1:
- FR-2:
- FR-3:

## 16. Non-functional requirements
- NFR-1 Performance (proposed target or brief value):
- NFR-2 Reliability:
- NFR-3 Security and privacy:
- NFR-4 Observability and operations:
- NFR-5 Scalability and cost:

## 17. Key decisions and rationale
- Architecture and database choices:
- Concurrency, consistency and caching trade-offs:
- Security and compliance decisions:
- Build vs buy and cloud portability:
- Open risks and mitigations:

## 18. Milestones and acceptance
- M1:
- M2:
- Acceptance checks:
- Enterprise architecture coverage review (inferred requirements, concurrency, caching, async, security, observability, tests):
