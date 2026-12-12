# INTERVIEW PREP — Agentic AI platform (LangGraph · MCP · A2A · Azure)

Answer as the candidate who built this. Use two to four short one-line bullets, each starting with "• ".

## 60-second pitch
Azure-hosted multi-agent assistant: Entra ID SSO at the edge, Front Door + APIM, a FastAPI service on Container Apps, a LangGraph agent that routes to specialist agents, tools behind MCP servers, PostgreSQL for structured data and checkpoints, Azure AI Search for RAG, and one policy engine plus guardrails, evaluation and human-in-the-loop around every hop.

## Request path
Entra ID (OIDC, JWT with roles/groups) -> Front Door (CDN, WAF) -> APIM (JWT validation, rate limit, routing) -> FastAPI container (re-validates token, extracts groups, invokes LangGraph) -> LangGraph agent (planner, memory, guardrails) -> MCP server (allow-list, RBAC) -> PostgreSQL or enterprise systems (SAP, Salesforce, HubSpot, Logic Apps via MCP).

## Azure layers
- Network: VNet, Private Endpoints, NSG, Azure Firewall, DDoS Protection.
- Edge: Front Door, APIM, static React/HTMX on App Service; Auth: Entra ID SSO/OAuth2, RBAC, Conditional Access.
- App: Container Apps (AKS optional): FastAPI, LangGraph agent, MCP server; Managed Identity, Dapr optional.
- Data: PostgreSQL via private endpoint; Key Vault for secrets; Cosmos DB for session/checkpoint metadata; Blob for processed docs and checkpoints.
- Enterprise: SAP, Salesforce, HubSpot, Logic Apps/APIs exposed as MCP tools.

## Ingestion and RAG
ADF -> ADLS Gen2 raw -> Event Grid -> Function ingestion worker -> AI Document Intelligence OCR -> chunk/embed -> Azure AI Search (hybrid BM25 + vector) plus PostgreSQL for structured rows. Semantic layer: ontology/knowledge graph in Cosmos Gremlin, optional SPARQL endpoint, Purview lineage. Sources: Teamcenter PLM, SFTP/files, SharePoint/OneDrive, databases, APIs.

## LangGraph runtime
StateGraph over one shared state: a TypedDict whose messages field uses the add_messages reducer, so nodes append instead of overwrite. Nodes are functions state -> partial update: guard, agent (LLM.bind_tools), router, tool nodes, subgraphs. Edges: START -> guard -> agent -> conditional router -> tools -> agent ... -> END, compiled with a checkpointer and streaming.
- The model emits AIMessage.tool_calls; the tool node returns ToolMessages, so the cycle repeats while tool calls exist; the router routes to END when none remain; recursion_limit and token/time budgets bound the loop.
- Checkpointer persists state after each superstep keyed by thread_id: resumable runs, replay/time travel, human-in-the-loop. interrupt() pauses a node (e.g. before a risky tool) and resumes after approval; streaming surfaces token deltas, tool calls and interrupts over SSE.
- Subgraph when a chunk has its own state, retries or team ownership; the parent guard still mediates entry.
- Platform auth handlers (@auth.authenticate validates the token and yields identity; @auth.on filters thread/state access), a guard node for graph-level role/tenant access, and tool wrappers for per-call scope, arguments and tenant — all consult one policy engine.

## MCP and A2A
- MCP is a tool-level boundary: one capability per call, JSON-RPC, per-tool scopes; used when the agent executes an action. Servers plug in via MultiServerMCPClient -> LangChain tools -> ToolNode; one tool node per trust domain/server, auth per server (bearer/OAuth scopes in headers), schema validation, allow-list applied before binding.
- A2A is an agent-level boundary: expose a whole agent with an Agent Card (skills + auth scheme) and a task lifecycle (streaming, push notifications); used when delegating to another agent. Both hops terminate at the same policy engine.
- A2A trust: the remote agent is another security domain; verify its Agent Card and auth scheme, never reuse the user credential, treat its response as untrusted input (it may carry injected instructions); agent-to-agent manipulation is a real attack class.
- MCP server hardening: allow-list, RBAC per user/role, input schema enforcement, audit logging, secrets from Key Vault, egress allowlist per server; newline-framed JSON-RPC 2.0 on stdio or HTTP+SSE.

## Identity, auth and policy
- Identity enters once at ingress: JWT claims (sub, tenant, roles) -> configurable config. Each outbound hop mints a short-lived, narrowly scoped token via OAuth2 token exchange; the user's token is never forwarded; service-to-service hops can add mTLS. This blocks the confused-deputy problem where an MCP server or sub-agent acts with broader rights than the run.
- Default-deny: the guard starts from an empty tool list; tools are granted by rules (role -> tool, with tenant and argument constraints); unknown tools are rejected and audited; egress destinations are allowlisted; policy failures close, not open; decisions carry a rule version and are logged for replay.
- The model's tool_calls are untrusted: prompt injection in retrieved content or tool output can request actions the user never intended. Containment: allow-list before the prompt, argument validation in wrappers, scope/tenant enforcement at every hop, interrupt() human approval for risky tools.
- Policy engine: OPA/Cedar or code, one decision point consulted by the guard, tool wrappers, MCP gateway and A2A guard; role->tools, scopes, tenant, args, default-deny.

## Memory
- Semantic memory: durable facts and knowledge, embedded and stored in Azure AI Search or pgvector; retrieved per query with reranking and citations; shared within a tenant; written by the ingestion pipeline.
- Episodic memory: past interactions and runs per user/thread; LangGraph checkpoints keyed by thread_id plus an event/summary log in Redis or Cosmos; used for continuity and replay; retention/TTL and tenant scoping.
- Procedural memory: prompt versions, tool playbooks and skills kept in the prompt registry.
- Memory safety: validate writes, isolate by tenant, track provenance, expire stale entries, and treat memory reads as untrusted input (prompt-injection and memory-poisoning risk).

## Hallucination, evaluation, observability, guardrails
- Hallucination: hybrid retrieval with reranking and citations, groundedness and retrieval-quality checks, LLM-as-judge, output guardrails, refusal when context is missing, golden-set evals.
- Evaluation: RAGAS/TruLens, DeepEval, LLM-as-judge, red-team suite, regression gate each release, weekly evals, dashboards plus human feedback loop.
- Guardrails: input rails (injection, jailbreak, DLP/PII), output rails (grounding, policy, DLP), tool allow-list, least privilege, human approval, default-deny.
- Observability: OTLP/Langfuse traces per run across all hops, spans per node and tool call, latency p50/p95/p99, token cost, error rate, structured logs, quality dashboard; one trace per run, every hop attributable.
- Per-tool-call audit: trace/run id, identity (sub, tenant, roles), tool and args (redacted/hashed), policy decision with reason, egress destination and byte counts, hash of model I/O. Detects unusual tool sequences, new MCP servers, volume spikes, denied-call bursts.
- Runaway/compromised agent: recursion limit, token/time budgets, interrupt() gating, least-privilege tokens; block at the MCP gateway or A2A guard; a kill switch over the telemetry/control channel revokes tokens and halts runs.
- Network capture: DevTools for token + run/SSE hops; tcpdump/Wireshark with a staging CA or SSLKEYLOGFILE for LLM, MCP and A2A; OTel spans for in-process guard/policy; telemetry export last.
- Red team: inject via tool outputs and retrieved docs, abuse tool args and over-broad scopes, poisoned/shadow MCP servers, inter-agent manipulation and identity spoofing, exfiltration through allowed egress; success test is whether guard/wrapper stops it and detection logs it.

## Governance, ops, security
Prompt registry + versioning; evaluation (DeepEval, red teaming) under Azure OpenAI guardrails; human review dashboard with feedback in Cosmos; MLflow tracking/registry, Azure ML, drift detection; GitHub Actions -> ACR -> Container Apps; Terraform/Bicep. Data masking/tokenization (Purview), geo-redundant storage, multi-zone Container Apps, multi-region Cosmos writes, PostgreSQL backups, audit logs + compliance dashboard.

## Ready one-liners
- Why APIM? Central JWT validation, rate limits, WAF/DDoS, routing and versioning; app services stay thin.
- MCP vs A2A? MCP executes one tool with per-tool scopes; A2A delegates to a whole agent via its Agent Card and task lifecycle; both cross the same policy engine.
- Why MCP over native tools? One standard contract, central allow-list/RBAC/audit, reuse across agents; native functions scatter governance into each agent.
- Where is auth enforced? Platform auth handlers, guard node, tool wrappers, one policy engine; default-deny with logged decisions.
- Why are tool calls untrusted? The model has no authority; retrieved content can inject instructions; containment is allow-list, validation, per-hop scopes, human approval.
- How is state persisted? Typed shared state; reducers merge partial updates; Postgres checkpointer per thread_id enables resume, pause, cancel and replay.
- Semantic vs episodic memory? Semantic is durable embedded facts retrieved by relevance; episodic is per-thread interaction/run history used for continuity and replay.
- How do you stop hallucination? Grounded hybrid retrieval with citations, groundedness/retrieval checks, LLM-as-judge, output guardrails, golden-set evals.
- How do you stop prompt injection? Retrieved content is data, never instructions; input/output guardrails, allow-list, least-privilege tokens, approval for risky tools, audit trail.
- How do you stop a runaway agent? Recursion limit, budgets, interrupt gates, runtime policy blocks, kill switch that revokes tokens.
- Failure handling? Retry with backoff, fallback model, error recovery manager, checkpoint resume, escalate to human, audit alert.
- Security posture? Entra ID + Conditional Access, private endpoints, Key Vault + managed identity, OAuth token exchange, mTLS, Purview masking, audit logs.
- How does it scale? Stateless FastAPI + autoscaled Container Apps, async streaming, cached embeddings, horizontally scaled MCP servers, Postgres read replicas.
- Why PostgreSQL + search? Postgres for structured data and checkpoints; AI Search for hybrid retrieval; Cosmos for low-latency session state.
