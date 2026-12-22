# Design Document — <project name>

> Summary: <one line: what the system does and for whom>

## 1. Plan prompt (verbatim)
{{PLAN_PROMPT}}

## 2. Inferred requirements and assumptions
- INF-1:
- INF-2:
- INF-3:
- INF-4:
- INF-5:
- Assumptions and defaults (default: ...):
- Non-goals and deferred scope:

## 3. Scope, actors and context (HLD)
- Business goals and success metrics:
- Actors, roles and external systems:
- Key user journeys and data flows:
- In scope and out of scope:
- Constraints and regulatory context:

## 4. High-level architecture (HLD)
- Architecture style and component boundaries:
- Components and responsibilities:
- Synchronous request flow:
- Asynchronous and event flow:
- Target cloud and managed services (default: ...):
- Environments and deployment topology:

## 5. API and interface contracts
- API style and versioning (REST/GraphQL/gRPC):
- Key endpoints (method, path, auth, purpose):
- Request and response schemas with validation rules:
- Error model and HTTP status codes:
- Idempotency, pagination and rate limits:
- External integrations, webhooks and timeouts:

## 6. Data model and storage
- Core entities and relationships:
- Database choice and schema ownership (default: ...):
- Keys, constraints and indexes:
- Migrations and schema evolution:
- Retention, archival, backup and restore:
- Immutable ledger or audit records:

## 7. Concurrency, transactions and consistency
- Transaction boundaries and isolation level:
- Locking strategy (pessimistic/optimistic, lock order, deadlock retry):
- Atomic updates and race-condition controls:
- Idempotency keys and duplicate request handling:
- Consistency model and conflict resolution:
- Reconciliation and compensating actions:

## 8. Caching and performance
- Caching decision and technology (Redis/CDN/none, default: ...):
- Cache keys, TTL, eviction and invalidation:
- Hot keys, stampede, penetration and warmup:
- Performance targets (p95/p99 latency, throughput, peak load):
- Connection pooling, indexing and scaling strategy:
- Capacity plan and load/stress testing:

## 9. Asynchronous work, messaging and failure handling
- Async workflows and queue technology (default: ...):
- Transactional outbox/inbox and delivery guarantees:
- Consumer idempotency, ordering and poison messages:
- Retry, exponential backoff, jitter and dead-letter queue:
- Timeouts, circuit breakers, bulkheads and rate limiting:
- Graceful degradation, failover and disaster recovery (RPO/RTO):

## 10. Security, authorization and compliance
- Authentication (OAuth2/OIDC, MFA) and session policy:
- Authorization model (RBAC/ABAC, tenant isolation, least privilege):
- Encryption in transit and at rest, secrets and key management:
- Input validation and OWASP defenses:
- PII, regulatory compliance and data residency (default: ...):
- Audit logging, non-repudiation and fraud controls:

## 11. Observability and operations
- Structured logs, correlation IDs and PII redaction:
- Metrics and OpenTelemetry traces/spans:
- Dashboards, SLOs and alert thresholds:
- Health checks, runbooks and on-call:
- Cost monitoring and capacity alerts:

## 12. Low-level design (LLD)
- Module/package structure and responsibilities:
- Core classes, functions and service contracts:
- Key algorithms and sequence flows (happy path and failures):
- Validation rules and error handling by layer:
- Configuration, feature flags and environment variables:
- Data access and repository patterns:

## 13. Testing and quality gates
- Unit, integration and contract tests:
- Concurrency, failure-injection and reconciliation tests:
- End-to-end and load tests:
- Coverage, lint, typecheck and static analysis (SAST):
- CI/CD pipeline, environments, approvals and rollback:

## 14. Functional requirements
- FR-1:
- FR-2:
- FR-3:

## 15. Non-functional requirements
- NFR-1 Performance:
- NFR-2 Reliability:
- NFR-3 Security and privacy:
- NFR-4 Observability and operations:
- NFR-5 Scalability and cost:

## 16. Key decisions and rationale
- Architecture and database choices:
- Concurrency, consistency and caching trade-offs:
- Security and compliance decisions:
- Build vs buy and cloud portability:
- Open risks and mitigations:

## 17. Milestones and acceptance
- M1:
- M2:
- Acceptance checks:
- Enterprise architecture coverage review (inferred requirements, concurrency, caching, async, security, observability, tests):
