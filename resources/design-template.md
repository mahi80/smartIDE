# Design Document — <project name>

> Summary: <one line: what the system does and for whom>

## 1. Plan prompt (verbatim)
{{PLAN_PROMPT}}

## 2. RAG (retrieval-augmented generation)
- Knowledge sources and ingestion:
- Chunking and embeddings:
- Retrieval, filtering and reranking:
- Citations and grounding in answers:

## 3. LangGraph orchestration
- Graph nodes and routing:
- Shared state and checkpoints:
- Human-in-the-loop and failure handling:

## 4. Security guardrails
- Authentication and authorization (roles, token policy):
- Input guardrails (prompt injection, PII, allow-lists):
- Output guardrails and tool permissions:
- Secrets and data handling:

## 5. Evaluation (DeepEval and custom)
- DeepEval metrics and thresholds:
- Custom evaluations and golden set:
- CI gate on evaluation results:

## 6. Observability
- Traces, logs and metrics:
- Dashboards and alerts:

## 7. Azure Container Apps hosting
- Services and containers:
- Ingress, scaling and networking:
- Managed dependencies (PostgreSQL, Azure AI Search, Key Vault):

## 8. CI/CD
- Pipeline stages (lint, test, build, deploy):
- Environments, approvals and rollback:

## 9. Performance testing
- Load profile and targets (p95 latency, throughput):
- Tooling and where it runs:

## 10. Code quality gate: SonarQube, coverage, ruff, pylint
- SonarQube quality gate:
- Test coverage threshold:
- ruff, pylint and mypy rules:

## 11. Functional requirements
- FR-1:
- FR-2:
- FR-3:

## 12. Non-functional requirements
- NFR-1 Performance:
- NFR-2 Reliability:
- NFR-3 Security and privacy:
- NFR-4 Observability and cost:

## 13. Key decisions and rationale
- Model router and orchestration choice:
- Authentication and authorization policy:
- Where the MCP server is hosted:
- Why not Azure AI Foundry (or another managed agent platform):

## 14. Milestones and acceptance
- M1:
- M2:
- Acceptance checks:
