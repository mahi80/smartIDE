# Design Document — <project name>

> Summary: <one line: what the system does and for whom>

## 1. Plan prompt (verbatim)
{{PLAN_PROMPT}}

## 2. RAG (retrieval-augmented generation)
- Knowledge directory and ingestion (knowledge/; PDF, DOCX, DOC, Markdown, TXT):
- Chunking and embeddings:
- Hybrid search (vector + keyword/BM25) and reranking:
- MCP `search_docs` tool (query, top_k, metadata filters, citations):
- Citations and grounding in answers:
- Index ACL and tenant isolation:

## 3. LangGraph orchestration
- Graph nodes and supervisor/agent router:
- Model router (primary, fallback, cost and latency caps):
- Shared state, reducers and checkpoints:
- Tool routing, MCP/A2A boundaries and tool-node permissions:
- Human-in-the-loop (interrupt/approve) and failure handling:
- Recursion limit, token/time budgets and escalation:

## 4. Security guardrails
- Authentication and authorization (roles, token policy):
- Input guardrails (prompt injection, PII, allow-lists):
- Output guardrails and tool permissions:
- MCP server requirement (transport, per-tool scopes, schema validation):
- Tool-call authorization for agents (default-deny, approval gates, audit):
- Key Vault and secret flow (managed identity, short-lived scoped tokens):
- Network security (private endpoints, WAF, egress allow-list):
- Data handling (masking, encryption, retention, tenant isolation):

## 5. Evaluation (DeepEval and custom)
- DeepEval metrics and thresholds:
- Custom evaluations and golden set:
- Groundedness, citation and latency checks:
- LLM-as-judge and red-team injection tests:
- CI gate on evaluation results:

## 6. Observability
- Traces, logs and metrics (OTel per run, node and tool call):
- LLM observability and token cost tracking:
- Per-tool-call audit (identity, args, policy decision, egress):
- Dashboards, SLOs and alerts:
- Telemetry export, retention and PII redaction:

## 7. Azure Container Apps hosting
- Target cloud mapping (Azure default; AWS/GCP/on-prem equivalents):
- Services and containers:
- Ingress, scaling and networking:
- Private networking, WAF and egress allow-list:
- Managed dependencies (PostgreSQL, Azure AI Search, Key Vault):
- Managed identity wiring to Key Vault and data stores:

## 8. CI/CD
- Pipeline stages (lint, test, build, scan, deploy):
- Security scanning (SAST, dependency, image, secrets):
- Infrastructure as code and artifact registry:
- Environments, approvals and rollback:

## 9. Performance testing
- Load profile and targets (p95 latency, throughput):
- Cost and token budget per request:
- Tooling and where it runs:

## 10. Code quality gate: SonarQube, coverage, ruff, pylint
- SonarQube quality gate (or cloud equivalent):
- Test coverage threshold:
- ruff, pylint and mypy rules:
- Security hotspots and secrets scan:
- CI enforcement and blocking rules:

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
- MCP server requirement (transport, scopes, allow-list):
- Where the MCP server is hosted:
- Tool-call authorization and Key Vault secret flow:
- Observability, evaluation and code quality gates:
- Cloud portability mapping (AWS/GCP/on-prem equivalents):
- Why not Azure AI Foundry (or another managed agent platform):

## 14. Milestones and acceptance
- M1:
- M2:
- Acceptance checks:
- Architecture defaults verified (security, MCP, tool auth, observability, SonarQube):
