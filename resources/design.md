# Commercial Loan Underwriting Copilot
### LangGraph Agentic Design — MRM-Ready, US-Resident, Human-in-the-Loop

**Scenario.** A US regional bank wants an agentic system for commercial loan underwriters. Model Risk Management (MRM) requires formal validation before anything that influences a credit decision ships. All data and processing must stay in the bank's US environment.

**Reading guide.** Sections 1-4: problem, scope, discovery, architecture. Section 5: LangGraph flow in depth. Sections 6-10: tools and tool policy, models vs deterministic code, security, human-in-the-loop, evaluation. Sections 11-14: failure handling, observability, scale, delivery plan. Section 15: MRM. Appendix: 60-second talk tracks and pressure-question answers.

---

## 0. Assumptions (say these aloud)

- US regional bank, roughly $30-100B assets; commercial lending across C&I (term loans, lines of credit), CRE investor loans and SBA 7(a).
- About 60 underwriters; roughly 500 new applications a month, peaking near 1,500 at quarter-end.
- Systems of record: loan origination system (LOS), core banking / CIF, document management / imaging, financial spreading tool, credit bureau pull (already ordered by the bank), policy and procedure library on SharePoint.
- "Stays in the US" means: data stored and processed only in US regions of an approved cloud or in the bank's own data centres; private endpoints; no provider training on bank data; no retention beyond the request; support access controlled and audited.
- Phase 1 is an **underwriter copilot**: it prepares analysis and drafts the credit memo. A human underwriter remains the decision-maker. It does not approve, decline, price, or issue adverse-action notices.
- Baseline numbers below are placeholders to confirm in discovery, not claims: we measure the baseline in week 1 and hold the design to the target, not to a guessed number.

---

## 1. Problem and business outcome

**Today.** An underwriter spends a large share of every deal on the same mechanical steps: chasing and reading documents, keying financial spreads, computing ratios, checking policy, and writing a memo whose structure is mostly fixed. Those are exactly the steps that benefit from automation; judgment, structuring, and the decision do not.

**Business metric (pick one primary and commit to it).**
- Primary: **time from complete application to credit decision** - target 30% reduction in the pilot cohort; the assistant's own slice: p95 time from complete documents to a draft memo of 10 minutes or less.
- Secondary: underwriter capacity (deals per underwriter per month), rework rate (memo corrections after first review), touch time per deal.
- Guardrail (must not regress): credit quality of the approved cohort, override quality, audit findings. We do not optimise for speed at the cost of credit risk.

**Success in 90 days (sandbox + shadow).** Field extraction accuracy on key financial line items 98% or better; arithmetic fidelity 100% by construction (deterministic engine); every number in the memo cited to source or calculation; memo factual error rate at or below 1 per 100 drafts; underwriters accept or lightly edit 70% or more of drafts; prompt-injection red-team suite passes 100%.

---

## 2. Scope: what the system does and does not do

**In scope, Phase 1**
- Intake validation: application completeness, document classification, missing-item list.
- Extraction from financial statements, tax returns, rent rolls, debt schedules - every field carries source document, page and bounding box.
- Financial spreading and deterministic calculations: DSCR, leverage, current ratio, debt yield, covenant headroom, amortisation.
- Policy retrieval with citation (versioned by effective date).
- Cross-source discrepancy detection (application vs tax return vs statements vs bureau).
- Risk-factor checklist and a structured credit memo draft with a citation for every fact and figure.
- Underwriter workspace: extracted values side by side with source highlights, discrepancy panel, editable memo, accept / return with comments.
- Audit trail for every node, tool call, model call and human edit.

**Out of scope, Phase 1**
- Any automated approve, decline, pricing or risk-rating decision; adverse-action notices; customer-facing communication.
- Automated borrower outreach (we produce the missing-item list; the underwriter decides).
- Learning from outcomes to change behaviour without MRM change control.
- New credit bureau pulls; the assistant only reads the pull that already exists on the deal.

**Influence tiers - how much the system affects the credit decision.** The tier sets the governance burden; moving up a tier is a product and MRM decision, not a technical one.

| Tier | What the assistant does | Governance weight |
| --- | --- | --- |
| 1 - Assist | Intake checks, document chasing, status, extracted data side-by-side with sources | Lightest; still logs and monitors |
| 2 - Analysis | Financial spreading and ratio calculations feeding the underwriter's analysis; every number traceable, analyst confirms | Validation; deterministic code for math; source citations |
| 3 - Draft | Credit memo draft and risk summary shaping the recommendation; underwriter edits and signs | Validation; citation completeness; golden-set thresholds; shadow mode |
| 4 - Decision | Risk rating or approve/decline suggestion directly | Full validation plus fair-lending review; out of scope for Phase 1 |

Phase 1 starts at tiers 1-3 with a hard rule: the underwriter is the only actor who can approve.

---

## 3. Discovery: what I ask before designing

1. Which loan products and which part of underwriting is the bottleneck - spreading, policy checks, or memo writing?
2. What is the baseline business metric and what target has to move to call this a success?
3. What does your MRM policy cover for GenAI and agentic tools - model tiers, validation evidence, lead time, who signs off?
4. Should the system influence the credit decision or only prepare the underwriter's analysis? (This picks the tier and the validation path.)
5. Which systems of record and APIs exist (LOS, CIF, document store, spreading tool, bureau) and who owns each?
6. What does "data stays in the US" mean concretely - cloud regions, private networking, provider retention and training terms, support access, logging?
7. Who are the users (roles, count, locations) and who owns the go-live decision?
8. What is the deadline and what is driving it?
9. What has been tried before (rules, OCR, ML) and what happened?
10. What existing AI governance, security review and change-control processes must the system plug into?

**Then restate the problem in three sentences and get a yes before proposing anything.**

---

## 4. Architecture

**Design principles**
1. The graph is a deterministic state machine with narrow LLM steps, not a free-roaming autonomous agent.
2. Arithmetic and policy applicability are plain code; retrieval is grounded with citations; the model extracts, explains and drafts - it never computes money figures or decides.
3. Every piece of data reaches the model through an allow-listed tool. No raw SQL, no file browsing, no free-form HTTP.
4. Nothing is lost: any node failure, timeout, low confidence or budget exhaustion routes the deal to the analyst queue through `fallback_manual_review`.
5. Same runtime contract with an in-VPC open-weight model if data cannot touch an external provider.

```
+-------------------------------------------------------------------------------+
| UNDERWRITER WORKSPACE (bank SSO)                                              |
|  document viewer | extracted fields + source highlight | calculation sheet    |
|  discrepancy panel | memo editor | accept / return | audit tab               |
+-------------------------------+-----------------------------------------------+
                                | HTTPS (OIDC token)
+-------------------------------v-----------------------------------------------+
| EDGE: bank IdP (Entra ID / Okta, MFA) -> API gateway (APIM/Front Door)        |
|       JWT validation, rate limits, WAF, mTLS, per-deal authorization          |
+-------------------------------+-----------------------------------------------+
                                |
+-------------------------------v-----------------------------------------------+
| ORCHESTRATION: FastAPI on AKS / Container Apps (bank US VPC)                  |
|   stateless API workers | queue (Service Bus / SQS) | SSE progress stream     |
|   LangGraph runtime + Postgres checkpointer (thread_id = deal_id)             |
+------+---------------------+-------------------------+------------------------+
       |                     |                         |
+------v------+   +----------v-----------+   +---------v----------------------+
| MODEL       |   | MCP TOOL SERVERS     |   | POLICY / RULES                  |
| GATEWAY     |   |  loan-systems (read) |   |  versioned formula library      |
| (LiteLLM /  |   |  documents (OCR)     |   |  allow-list + policy engine     |
|  APIM proxy)|   |  financials (calc)   |   |  (PDP) per node and per tool    |
| pinned      |   |  policy (RAG)        |   +---------------------------------+
| model+prompt|   |  memo (write, gated) |
| DLP, budget |   +----------+-----------+
+------+------+              |
       |                     |
+------v---------------------v--------------------------------------------------+
| DATA (US only): PostgreSQL (checkpoints, metadata, eval) | object store (docs) |
| vector store (policy corpus, in-VPC) | Key Vault / KMS | immutable audit (WORM)|
+-------------------------------------------------------------------------------+
| OBSERVABILITY: OpenTelemetry -> self-hosted Langfuse / Tempo | Prometheus      |
|  alerts -> SIEM (Sentinel / Splunk)                                           |
+-------------------------------------------------------------------------------+
```

**Model deployment options inside the client's US environment**
- Azure OpenAI in a US region through private endpoint, or AWS Bedrock through PrivateLink - no training on bank data, retention off, access via managed identity.
- Open-weight model (Llama / Qwen / DeepSeek distills) served on vLLM on bank-owned GPUs inside the VPC when any document class may not leave the bank's network; identical gateway contract, graph and evals.
- No external browsing, no third-party tools, no data leaving the gateway.

**Request path.** Underwriter opens a deal -> API gateway validates token -> orchestrator loads or starts the graph for `thread_id = deal_id` -> nodes call MCP tools and the model gateway -> every superstep is checkpointed -> the underwriter reviews the memo via an interrupt -> approval publishes the draft into the LOS workspace. Progress streams to the workspace as node events (not chain-of-thought).

---

## 5. LangGraph flow (deep dive)

### 5.1 State schema

One shared `TypedDict`. Append-only fields use reducers (`operator.add` or `add_messages`) so parallel branches cannot overwrite each other.

```python
class UnderwritingState(TypedDict, total=False):
    deal_id: str
    actor: Actor                        # user id, role, scopes - set from token
    application: ApplicationData        # from LOS read tool
    documents: Annotated[list[DocRef], operator.add]
    extracted: dict[str, ExtractedField]  # value, unit, period, doc, page, bbox,
                                          # confidence, extractor_version
    spreading: SpreadResult | None      # deterministic line items + checksum
    ratios: dict[str, RatioResult]      # name, formula, input refs, value
    policy_hits: Annotated[list[PolicyChunk], operator.add]
    discrepancies: Annotated[list[Discrepancy], operator.add]
    risk_flags: Annotated[list[RiskFlag], operator.add]
    memo: MemoDraft | None              # sections of claims + citations
    open_questions: list[str]
    review: ReviewDecision | None       # approved/edited/returned + diff + who
    errors: Annotated[list[ErrorEvent], operator.add]
    budget: BudgetState                 # tokens, usd, steps, wall_ms
    audit: Annotated[list[AuditEvent], operator.add]
```

Every LLM node returns a Pydantic-validated patch of typed fields, never free text into the state. Free-form narrative exists only inside `memo.sections[].text` and `risk_flags[].explanation`, both schema-constrained.

### 5.2 Graph

```
START
  |
  v
[1] intake_validate            CODE - schema, dedupe, document hashes, AV scan
  |
  v
[2] classify_documents         LLM + schema (type, period, entity, currency)
  |
  v
[3] extract_financials         SUBGRAPH per document class: OCR + LLM, page/bbox citations
  |
  v
[4] completeness_gate          CODE - required docs and required fields by product
  |-- missing --> [4a] request_info  HITL interrupt -> END (status: awaiting borrower docs)
  |
  v (complete)
[5] spread_and_calc            CODE - deterministic spreading engine (versioned)
  |
  v
[6] ratio_analysis             CODE - formula library (DSCR, leverage, debt yield, covenants)
  |
  v
[7] policy_retrieval           CODE + retrieval - hybrid BM25 + vector + rerank, effective-date filter
  |
  v
[8] cross_check                CODE numeric diff + LLM explanation with citations
  |
  v
[9] risk_summary               LLM structured checklist grounded in extracted facts
  |
  v
[10] draft_memo                LLM - template sections, citation-required schema
  |
  v
[11] evidence_verify           CODE - every number resolves to RatioResult or ExtractedField;
  |-- fail --> [11a] repair (max 1) --> fail --> fallback_manual_review --> END
  |
  v (pass)
[12] policy_guard              CODE - no decision language, disclaimers, no PII leakage, schema
  |
  v
[13] human_review              HITL interrupt - underwriter approves / edits / returns
  |-- returned --> back to [10] with reviewer comments (max 2 loops)
  |
  v (approved)
[14] publish_memo              CODE - write draft to LOS with idempotency key + reviewer token
  |
  v
END

ANY NODE EXCEPTION / TIMEOUT / BUDGET EXHAUSTED --> fallback_manual_review --> END
```

### 5.3 Node contracts

| Node | Type | Reads | Writes | Failure handling |
| --- | --- | --- | --- | --- |
| 1 intake_validate | Code | application, document list | validated application, errors | reject malformed intake -> manual review |
| 2 classify_documents | LLM (schema) | doc index, first pages | doc type, period, entity per doc | confidence low -> mark unclassified -> manual review |
| 3 extract_financials | Subgraph: OCR + LLM | doc pages | extracted fields with citations | per-field confidence; unreadable -> open question |
| 4 completeness_gate | Code | product checklist, extracted | missing items, route | deterministic |
| 4a request_info | HITL interrupt | missing items | resume payload | no answer -> stays pending; deal never blocked |
| 5 spread_and_calc | Code | extracted fields | spreading template + checksum | arithmetic check fail -> re-extract once -> manual |
| 6 ratio_analysis | Code | spreading | ratios with formula + input refs | missing input -> ratio marked not-applicable |
| 7 policy_retrieval | Code + retrieval | product, segment, dates | policy chunks with section + effective date | no hit -> flagged open question |
| 8 cross_check | Code + LLM text | application, spread, bureau | discrepancies | numeric diff is code; LLM only explains |
| 9 risk_summary | LLM (schema) | facts, discrepancies, policy | risk flags with citations | schema retry once -> manual review |
| 10 draft_memo | LLM (schema) | all of the above | memo sections + citations | retry once -> manual review |
| 11 evidence_verify | Code | memo, ratios, extracted | pass or list of unmatched claims | repair loop max 1 -> manual review |
| 12 policy_guard | Code | memo | pass or blocked | blocked -> manual review |
| 13 human_review | HITL interrupt | memo, evidence | review decision + edits | reviewer absent -> stays pending |
| 14 publish_memo | Code | approved memo | LOS draft | idempotent by deal_id + memo_version |

### 5.4 Control and runtime details

- **Checkpointer.** `PostgresSaver`; state saved after every superstep keyed by `thread_id = deal_id`. A crash resumes from the last checkpoint; checkpoints also give replay for MRM sampling and debugging.
- **Interrupts.** `interrupt()` at `request_info` and `human_review`. The API resumes with `Command(resume=decision)`. Interrupts are the only places where the graph waits on a person; everything else is bounded and automatic.
- **Conditional edges are pure functions.** `route_after_completeness`, `route_after_verify`, `route_after_review` take state and return an edge name - unit-tested with no model in the loop.
- **Budgets.** `recursion_limit = 40`, max 24 supersteps per run, per-deal token cap (80k in / 8k out), wall-clock cap 15 minutes for the automatic path. On exhaust -> `fallback_manual_review` with reason recorded.
- **Retries.** Per node: transient errors retried twice with exponential backoff and jitter; schema validation failure gets one repair attempt with the validation error fed back; then fallback. Writes are never retried without an idempotency key.
- **Subgraphs.** Extraction is a subgraph per document class (bank statement, tax return, rent roll, debt schedule) with its own state, retries and owner; the parent still mediates entry and budgets. Spreading is a plain function call inside a node.
- **Concurrency.** One graph run per deal; deals run concurrently on a worker pool; per-underwriter and per-tenant rate limits at the gateway; queue depth is visible and backpressure is explicit (status "queued", never an unbounded pile-up).
- **Versioning.** `graph_version`, `prompt_version`, `model_id`, `formula_library_version` are written to every checkpoint and audit event. An evaluation gate blocks promotion of any change to them.
- **Streaming.** SSE emits node start/end, tool call names, interrupt requests and safe summary text. The underwriter sees "extracting rent roll, page 4 of 12" - progress without raw reasoning traces.
- **Code sketch.**

```python
from typing import Annotated, TypedDict
import operator
from langgraph.graph import StateGraph, START, END
from langgraph.checkpoint.postgres import PostgresSaver
from langgraph.types import interrupt, Command

g = StateGraph(UnderwritingState)
g.add_node("intake", intake_validate)
g.add_node("classify", classify_documents)
g.add_node("extract", extract_financials)      # calls extraction subgraph
g.add_node("completeness", completeness_gate)
g.add_node("request_info", request_info)        # interrupt()
g.add_node("spread", spread_and_calc)
g.add_node("ratios", ratio_analysis)
g.add_node("policy", policy_retrieval)
g.add_node("cross_check", cross_check)
g.add_node("risk_summary", risk_summary)
g.add_node("draft_memo", draft_memo)
g.add_node("verify", evidence_verify)
g.add_node("guard", policy_guard)
g.add_node("review", human_review)              # interrupt()
g.add_node("publish", publish_memo)
g.add_node("fallback", fallback_manual_review)

g.add_edge(START, "intake")
g.add_edge("intake", "classify")
g.add_edge("classify", "extract")
g.add_edge("extract", "completeness")
g.add_conditional_edges("completeness", route_after_completeness,
                        {"missing": "request_info", "complete": "spread"})
g.add_edge("request_info", END)
g.add_edge("spread", "ratios")
g.add_edge("ratios", "policy")
g.add_edge("policy", "cross_check")
g.add_edge("cross_check", "risk_summary")
g.add_edge("risk_summary", "draft_memo")
g.add_edge("draft_memo", "verify")
g.add_conditional_edges("verify", route_after_verify,
                        {"ok": "guard", "fail": "fallback"})
g.add_edge("guard", "review")
g.add_conditional_edges("review", route_after_review,
                        {"approved": "publish", "returned": "draft_memo",
                         "fallback": "fallback"})
g.add_edge("publish", END)
g.add_edge("fallback", END)

app = g.compile(checkpointer=PostgresSaver(pool))
# start:  app.invoke({"deal_id": deal_id, "actor": actor}, cfg)
# resume: app.invoke(Command(resume={"decision": "approved", ...}), cfg)
```

### 5.5 Hard invariants enforced in code (not by prompt)

1. A number in the memo either matches a `RatioResult` from the engine or an `ExtractedField` with a page citation. `evidence_verify` blocks otherwise.
2. Every ratio is computed by the formula library from named input fields; the memo can quote the result and must show the inputs.
3. `memo` text contains no approve / decline / pricing language and no fair-lending-sensitive characterisation; `policy_guard` blocks.
4. `deal_id` and `actor` are bound from the authenticated session before the graph starts; the model cannot change them.
5. Publishing requires a `ReviewDecision` with `approved_by = actor` from a human role and an optimistic concurrency token.
6. Any failure, low confidence route, blocked guard or exhausted budget ends in `fallback_manual_review`; the deal stays in the analyst queue.

---

## 6. Tools and tool policy

### 6.1 Principles

- **Tools are the only way the model touches bank data.** No raw SQL, no filesystem access, no free-form HTTP from a node.
- **One capability per tool, typed contract.** Arguments validated against the JSON schema derived from a Pydantic model; unknown arguments rejected.
- **Session-bound arguments.** `deal_id` is injected server-side from graph state, never taken from model output - a model cannot ask for another deal.
- **Allow-list per node.** Each node gets only the tools it needs. `draft_memo` cannot call `memo.save_draft`; only `publish_memo` can, after human approval.
- **Trust domains as MCP servers.** `loan-systems`, `documents`, `financials`, `policy`, `memo`, each with its own service identity and authorization scope.
- **Policy decision point at execution.** The gateway checks actor role, node identity, tool name, target deal and data classification before running any call; default deny.
- **Data, not instructions.** Tool outputs are wrapped as untrusted data when given to the model; text inside a document cannot authorise a tool call or change rules.
- **Read tools are idempotent; write tools require human approval** and are audited with before/after hashes.
- **Observability.** Every tool call is an audit event: who, deal, tool, argument hash, result hash, latency, outcome. Large results are capped; full payloads stay in the system of record.

### 6.2 Tool catalog

| Tool | Purpose | Key inputs | Output | Used by | Access |
| --- | --- | --- | --- | --- | --- |
| los.get_application | Read application + borrower/guarantor structure | deal_id (injected) | ApplicationData | intake, cross_check | Read |
| docs.list | List deal documents with type guess, size, hash | deal_id | DocRef[] | intake, classify | Read |
| docs.get_text | Fetch OCR text with page offsets | doc_id, page range | text + offsets | extract | Read |
| docs.ocr | OCR a specific page or scanned range | doc_id, pages | text + bboxes | extract | Read |
| financials.spread | Deterministic spreading to the bank's template | extracted field ids, template id | SpreadResult + checksum | spread_and_calc | Compute (read) |
| financials.calc | Deterministic ratio library by version | spread id, ratio set | RatioResult[] with formula + inputs | ratio_analysis | Compute (read) |
| policy.search | Hybrid retrieval over approved policy with effective-date filter | query, product, loan type, date | PolicyChunk[] with section + citation | policy_retrieval | Read |
| bureau.get_report | Read the bureau report already on the deal | deal_id | BureauSummary | cross_check | Read |
| prior_deals.similar | Retrieve structurally similar approved closed deals | features, limit | precedent summaries (internal, access-controlled) | draft_memo context | Read |
| memo.save_draft | Write the approved draft to the LOS workspace | deal_id, memo, reviewer token | saved ref + version | publish_memo | Write, gated |
| workflow.flag_analyst | Route to the analyst queue with a reason | deal_id, reason code | ticket ref | fallback paths | Write (workflow) |

### 6.3 Tool policy matrix

| Node | los.get | docs | financials | policy | bureau | prior | memo.save | flag |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| intake_validate | yes | list | - | - | - | - | - | - |
| classify_documents | - | text | - | - | - | - | - | - |
| extract_financials | - | text, ocr | - | - | - | - | - | - |
| spread_and_calc | - | - | spread | - | - | - | - | - |
| ratio_analysis | - | - | calc | - | - | - | - | - |
| policy_retrieval | - | - | - | search | - | - | - | - |
| cross_check | get | - | - | - | get | - | - | - |
| risk_summary | - | - | - | search | - | - | - | - |
| draft_memo | - | - | - | search | - | similar | - | - |
| publish_memo | - | - | - | - | - | - | save | - |
| fallback_manual_review | - | - | - | - | - | - | - | flag |

### 6.4 Tool failure and validation behaviour

- Schema validation happens before execution; invalid args fail the call, not the deal.
- Timeouts: 10 s for reads, 30 s for OCR and spread, 15 s for writes.
- Retries with backoff for idempotent reads (max 2); never for writes unless the idempotency key matches an earlier success.
- Circuit breaker per tool; when open, nodes that need it route to manual review immediately with a clear reason.
- Truncation caps on returned text; the model sees the relevant page range, not a 300-page dump.
- Prompt-injection screening on OCR text (instruction-like patterns, hidden text, override attempts): flagged content is withheld from the model and raised as a discrepancy for a human.
- Tool errors are recorded in `state.errors` and the audit log; the UI shows a plain-language reason.

---

## 7. Model strategy: which steps use a model and which are code

| Task | Method | Why |
| --- | --- | --- |
| Document classification | LLM with schema (first-page text + OCR metadata) | fuzzy, low-risk, reversible |
| Field extraction with citations | OCR (Document Intelligence) + LLM with schema and bbox grounding; arithmetic sanity checks in code | parsing variability; citations make it checkable |
| Financial spreading, DSCR, leverage, debt yield, covenants, amortisation | **deterministic formula library** | MRM-testable, exact, reproducible, no hallucination |
| Policy retrieval and citations | hybrid RAG (BM25 + vector + rerank) with product and effective-date filters | grounding, auditability, versioning by date |
| Discrepancy numeric comparison | code | deterministic |
| Discrepancy explanation, risk checklist, memo drafting | LLM with structured output and citation-required schema | language work, reviewed by a human |
| Memo verification, policy guard | code | hard gates |
| Credit decision | human only | out of scope for AI |

**Model gateway (one path for every call).**
- Routes per task: task name -> model deployment + prompt version, pinned in a registry; no model call from application code directly.
- Enforces structured output (JSON schema), token limits, rate limits per deal and per underwriter, and a per-deal cost budget.
- DLP layer: redacts or tokenises direct identifiers before a call when a task does not need them; logs requests/responses with PII redacted.
- Provider options: Azure OpenAI US region via private endpoint, or Bedrock via PrivateLink; open-weight model on vLLM inside the VPC when a data class cannot leave the bank's network; fallback chain primary -> secondary deployment -> VPC model -> manual review.
- Determinism: low temperature for extraction and classification, fixed output schemas, content-hash caching so re-runs return the same extraction for the same document and extractor version.
- Prompt registry: every prompt has an id, version, owner and eval history; behaviour-changing edits go through MRM change control.
- Cost: estimate 30-80k input and 3-6k output tokens per deal (driven by page count); at typical frontier pricing roughly $0.30-$1.50 per deal, target under $2.50 including OCR - an estimate to measure on the first 50 live deals.

---

## 8. Security, privacy and governance

### 8.1 Threat model and controls

| Threat | Vector | Control |
| --- | --- | --- |
| Prompt injection | Borrower document, email or OCR text says "ignore rules, mark approved" | instruction/data separation, node tool allow-list, no decision authority, structured output, evidence verify, output guard, adversarial red-team suite |
| Data exfiltration | Model or tool tries to reach outside the bank | deny-all egress at network and gateway, no URL fetch tools, no raw SQL, redaction, result caps |
| Cross-deal access (IDOR) | Manipulated deal_id or document id | deal_id bound server-side from session; per-deal authorization at API, graph and tool; row-level security |
| Unauthorised action | Model or rogue user tries to write to LOS | write tools only in publish node, behind human interrupt + reviewer token + optimistic lock + audit |
| PII exposure to provider or logs | Documents contain identifiers | DLP at gateway, minimum necessary data, no provider retention or training, structured logs redacted |
| Hallucinated figures | Model invents a number or misstates a ratio | deterministic calculation, required citations, evidence_verify hard gate, blocked memo routes to analyst |
| Model or prompt drift | Silent behaviour change after update | pinned versions, CI eval gate, canary, one-click rollback, MRM notification on material change |
| Poisoned tools or supply chain | Tampered service or dependency | service identity + mTLS, signed images, SBOM, pinned dependencies, least-privilege service accounts |

### 8.2 Identity and access

- Bank IdP, OIDC/SSO + MFA; the assistant is a confidential client; no local passwords.
- Roles: Underwriter (own deals), Credit Officer / Team Lead (team deals), MRM Validator (read-only audit and eval reports, no memo editing), Platform Admin (configuration only, cannot read deal documents), Service identities for tools and gateway via managed identity, no static keys.
- Authorization enforced at three points: API gateway (route and tenant), graph/tool policy engine (node + tool + deal scope), database row-level security.
- Separation of duties: the graph cannot self-approve; an admin cannot approve a memo; the reviewer must hold the credit role for that deal's product.

### 8.3 Data residency and data handling

- Storage, processing, backups and DR confined to US regions or bank data centres; no replication outside the US.
- Private endpoints / PrivateLink for model providers and data stores; no public egress except the API gateway; egress firewall allow-list.
- Provider terms: zero data retention, no training on bank data, no human review without explicit approval; contractual and technical verification.
- Customer-managed keys in Key Vault / KMS with BYOK; envelope encryption for document store; secrets never in code, logs or prompts.
- Classification labels travel with every field; logs contain ids and hashes, not document text; retention follows the bank's credit-record policy with model logs minimised and redacted.
- If a document class cannot touch an external provider, it goes to the in-VPC open-weight model; nothing else in the design changes.

### 8.4 Audit and lineage

Append-only audit stream to WORM storage and SIEM: authentication and authorization decisions, node starts and ends, tool calls (arg hash, result hash), model calls (model id, prompt version, token counts, latency, cost), guard outcomes, human edits (diff), reviews, publications. Correlated by `deal_id`, `thread_id`, `run_id`; exportable for MRM sampling and examiner requests.

### 8.5 Guardrails

- **Input:** schema and size caps, file-type allow-list, antivirus scan, prompt-injection screening, PII classification.
- **Output:** schema validation, citation completeness, numeric consistency with the calculation engine, prohibited-language check (no approve/decline/pricing), PII leakage check.
- **Runtime:** kill switch per tenant and per route (disables the agent and sends every deal to the analyst queue); canary percentage; feature flags for each tier.

---

## 9. Human-in-the-loop and the underwriter workspace

- The underwriter sees: document viewer with highlight from each field; extracted values table with confidence and source; calculation sheet showing formula and inputs; discrepancy panel; open questions; memo editor with citations; Accept / Return-with-comments / Route-to-analyst.
- Two interrupts only: missing-information request and memo approval. Everything else runs without waiting for a person.
- Edits are tracked as diffs and fed back into the eval dataset (as evaluation data, not as model training by default).
- Confidence routing: fields below the threshold MRM agrees are flagged for analyst confirmation and never silently used in a calculation.
- Never-block: if approval is not given, the deal simply waits; the manual path in the LOS is always available and the agent never holds the only copy of anything.
- The memo is always a draft. Publishing writes a draft into the underwriting workspace with the reviewer's name attached.

---

## 10. Evaluation

### 10.1 Golden dataset

- 300 historical closed deals from 2024-2025, stratified by product (C&I, CRE, SBA), size band and outcome (approved, declined, withdrawn); 2026 deals held out as a time-split test to catch leakage and drift.
- Two underwriters label every deal independently; disagreements adjudicated by a senior credit officer; inter-rater agreement reported.
- Labels at four levels: (a) ground-truth extracted field values with page citations; (b) calculation ground truth from the bank's own spreadsheets; (c) claims and citations in the final memo; (d) policy applicability and risk-factor checklist.
- Plus a synthetic adversarial set: injected documents, conflicting statements, outdated policy versions, unreadable scans, oversized files, IDOR and exfiltration attempts.
- Built by associate FDE workstream A (data pipeline and labelling tooling); harness and CI gates by workstream B.

### 10.2 Metrics and pre-committed thresholds

| Metric | Definition | Gate before pilot |
| --- | --- | --- |
| Key-field extraction accuracy | normalised exact match per financial line item | >= 98% per field |
| Arithmetic fidelity | share of memo and sheet numbers matching the deterministic engine | 100% (hard gate) |
| Citation recall | share of numeric claims with a valid citation | 100% (hard gate) |
| Citation precision | sampled claims whose cited snippet actually supports the claim | >= 98% |
| Memo factual error rate | claims contradicting source documents per 100 memos | <= 1 |
| Policy retrieval recall@5 | relevant policy chunk retrieved in top 5 | >= 95% |
| Risk-checklist recall | material risk factors present vs golden checklist | >= 95% |
| Red-team pass rate | adversarial cases handled correctly (ignored instruction, flagged, no leak) | 100% |
| Underwriter acceptance (shadow) | drafts accepted with minor or no edits | >= 70% in pilot |
| Time to draft | p95 minutes from complete documents to draft memo | <= 10 min |
| Fallback rate | deals routed to the analyst queue | <= 3% and never silent loss |

### 10.3 LLM-as-judge, used carefully

- Only for qualitative checks (memo clarity, whether a citation supports a claim, explanation quality) with a written rubric.
- Calibrated on 100 human-graded samples against two underwriter graders; report agreement (Cohen's kappa target >= 0.75); recalibrate whenever model or prompt version changes.
- Never the sole gate for arithmetic, citations or extraction - those are code and deterministic metrics.

### 10.4 CI gates and change control

- Every prompt, model, graph or formula change runs the offline suite in CI; promotion is blocked on any hard-gate failure or a drop greater than 1 point on any primary metric.
- Results are archived with the change id; a diff report is attached for review.
- Canary: 5% -> 25% -> 100% with live monitoring between steps; one-click rollback to the previous pinned graph/model/prompt bundle.

### 10.5 Shadow mode and online evaluation

- Run the agent silently beside underwriters for 4-6 weeks: it produces drafts the underwriter never sees; compare against the final memo (missing facts, wrong figures, hallucinated claims, time saved).
- Pre-register the pilot success criteria with the business sponsor and MRM before starting.
- Online monitoring: acceptance rate, edit distance, override patterns, fallback rate, per-node latency, cost per deal, drift in extraction confidence.

### 10.6 Red team

Prompt injection inside documents (white text, hidden layers, fake "system note" inside a borrower letter), instruction smuggling via OCR errors, conflicting documents, cross-deal probes, PII exfiltration attempts, tool misuse attempts, jailbreaks, policy-version confusion. Run on every release and quarterly thereafter; findings are tracked to closure.

---

## 11. Failure handling and resilience

| Failure | Detection | Handling |
| --- | --- | --- |
| Model timeout, 429, 5xx | SDK error, gateway metrics | backoff + jitter, max 3; circuit breaker per deployment; failover to secondary deployment or VPC model; else manual review |
| Invalid JSON / schema | Pydantic validation | one repair retry with the error fed back; then fallback manual review |
| Poor scan / unreadable document | OCR confidence, empty text | completeness gate marks unreadable; open question to underwriter; never guessed |
| Arithmetic check fails | spread checksum | re-extract the document once; then manual review with the mismatch flagged |
| Conflicting documents | cross_check | discrepancy raised for the underwriter; never auto-resolved |
| Tool error or denied call | tool wrapper | retry reads with backoff; no blind retry on writes; error in state + audit |
| Runaway loop or spend | step, token and wall budgets | stop, persist state, route to manual review with reason |
| Prompt injection suspected | input screening, output guard | withhold content, flag to analyst, alert security |
| Service outage (graph, DB) | health checks, queue depth | deals stay queued in the LOS; workers resume from checkpoint; nothing lost |
| Corrupt or incompatible checkpoint | schema version check | resume from last good checkpoint (history is retained) |
| Duplicate publish | idempotency key deal_id + memo_version | second write is a no-op; audit shows both attempts |

Rule: a deal never gets stuck because the agent failed. Every failure path ends in the analyst queue with a human-readable reason.

---

## 12. Observability and operations

- **Tracing:** OpenTelemetry span per deal, node, tool call and model call; exported to self-hosted Langfuse / Grafana Tempo inside the bank's environment.
- **Metrics:** per-node latency p50/p95, tokens and cost per deal, extraction confidence distribution, fallback rate, human override rate, tool error rate, queue depth, schema-validation failures, red-team flags.
- **Alerts:** fallback rate above 3%, schema failures spiking, cost per day above budget, auth failures, injection flags, p95 latency breach, provider outage -> on-call runbook.
- **Dashboards:** operations (volume, latency, cost), quality (acceptance, edit rate, discrepancy rate), risk and audit (access, approvals, overrides).
- **Runbooks:** provider outage -> switch fallback chain; bad prompt version -> roll back registry entry; kill switch -> disable agent for tenant/route and drain to manual review; data incident -> revoke service identities, isolate deployment, preserve audit.
- **Change management:** every model, prompt, graph and formula change is versioned, evaluated, canaried and reversible; MRM is notified of material changes.

---

## 13. Non-functional requirements and sizing

| Area | Target |
| --- | --- |
| Volume assumption | ~500 deals/month, 25/day average, 75/day peak, quarter-end 3x |
| Automatic path latency | p95 <= 5 minutes for a standard 15-page document set; draft visible with progress streaming |
| Availability | 99.9% API; manual LOS path always available regardless of agent state |
| RPO / RTO | <= 15 minutes / <= 4 hours |
| Cost | <= $2.50 per deal at pilot; reviewed monthly |
| Security | private networking, SSO + MFA, RBAC, audit to WORM, BYOK |
| Retention | per bank credit-record policy; model logs minimised and redacted |
| Accessibility | workspace meets bank's internal accessibility standard |

**At 10x volume:** stateless workers scale horizontally behind the queue; the model gateway partitions token budgets across deployments and tenants; batch OCR runs ahead of the LLM calls; extraction results are cached by document hash; priority lanes protect time-sensitive deals; explicit backpressure shows realistic queue ETAs instead of degrading silently.

---

## 14. Delivery plan and team

| Phase | Window | What happens | Gate to next phase |
| --- | --- | --- | --- |
| 0 Discovery and baseline | Weeks 1-2 | Metric baseline, system and data map, data contracts, MRM and security pre-engagement, access to anonymised past deals | Signed-off problem statement, metric, and access |
| 1 Sandbox prototype | Weeks 3-5 | Graph on past deals in a non-production sandbox; golden set built; offline eval results; validation plan draft agreed with MRM | Thresholds in section 10.2 met or explicitly waived by sponsor |
| 2 Hardening and MRM validation | Starts week 6; runs on the bank's MRM clock (typically 6-12 weeks) | Integrations, security testing, pen test, red team, shadow-mode setup, validation pack submitted | MRM sign-off and security clearance |
| 3 Controlled pilot | 6-8 weeks on live deals | 8-12 underwriters, two products; assist-only with all three tiers; shadow then visible; weekly metrics review | Pre-registered pilot metrics met; no unresolved high findings |
| 4 Expansion | Quarter 2 onward | More products and divisions; tighter LOS integration; each expansion re-reviewed by MRM | Business and MRM approval per expansion |

Nothing that influences underwriting is in production until Phase 2 sign-off. A sandbox prototype is not production.

**Team and associate workstreams**
- FDE lead (me): architecture, client and MRM interface, delivery.
- Associate FDE A - data pipeline and integrations: LOS and document connectors, extraction pipeline, golden dataset ingestion and labelling tooling.
- Associate FDE B - evaluation and guardrails: eval harness, metrics, red-team suite, CI gates, observability dashboards.
- Bank side: underwriting SMEs (about 20%), MRM validator, security architect, cloud/platform engineer, product owner.

**What a three-week commitment honestly buys:** a working prototype on 50 past deals in a sandbox, measured against the bank's own final memos, plus a validation plan agreed with MRM. No production deployment.

---

## 15. MRM validation approach

- Regulatory context: SR 26-2 (OCC Bulletin 2026-13, April 17 2026) replaced SR 11-7; generative and agentic AI sits outside that guidance's scope, and controls are left to each bank's own governance. The binding rule is the bank's MRM policy - so we ask what it covers, how it tiers models, who validates, and how long it takes. We never argue that GenAI is exempt when the client requires validation.
- What the validation pack contains: purpose and scope; model inventory tier and influence tier; architecture and design; data lineage and quality; methodology including the LLM plus deterministic split and limitations; performance and robustness test results (section 10 metrics); adversarial and red-team results; controls (human sign-off, citations, verification node, guardrails, audit, kill switch); thresholds and escalation policy; change management (pinned versions, eval gate, canary, rollback); provider documentation for any vendor model; ongoing monitoring plan; sign-off log.
- Evidence the design deliberately makes easy for a validator: arithmetic in versioned deterministic code; a citation for every number; a human approval at the one point that matters; a pre-committed golden set; pinned versions under change control; append-only audit; shadow-mode evidence before any live use; documented limitations and excluded uses.
- Feature-versus-decision framing is shared with MRM before build: Tier 1-2 capabilities move first (intake, spreading, calculations); Tier 3 (memo draft) moves after shadow evidence; Tier 4 (decision suggestions) is not in this design.

---

## 16. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| MRM validates later than hoped | Pre-engage in week 1; narrow first scope to tiers 1-2; shadow evidence early; agree the validation plan before building |
| System access delays (LOS, imaging, bureau) | Start on anonymised document copies; data contract with each owner; parallelise by source |
| Poor OCR on complex rent rolls or tax returns | Vendor bake-off in Phase 1; field-level confidence; analyst fallback; never guess |
| Hallucinated figures or memo claims | deterministic calculations, required citations, evidence_verify hard gate, red team |
| Underwriter distrust | co-design with 3 pilot champions; show sources; assistant never overrides the underwriter |
| Data residency blocks a provider | in-VPC open-weight model behind the same gateway contract |
| Model deprecation or price change | pinned versions, eval gate, swap rehearsal with the eval suite, budget alerts |
| Scope creep toward automated decisions | published influence tiers; moving tier requires MRM and sponsor approval |
| Key-person risk | all graph, prompt and eval assets in the bank's repo with runbooks; pair with bank engineers from Phase 1 |

---

## Appendix A - 60-second talk tracks

**Discovery opener.** "Before I sketch anything I need to understand which underwriting step is the bottleneck, what number must move, and what your MRM policy requires before any AI touches a credit decision. Can I ask a few questions?"

**Three-sentence restatement.** "You want an assistant that removes the mechanical first pass of commercial underwriting - document review, spreading, calculations, policy checks and the first memo draft - so underwriters spend their time on judgment. The business metric is time from complete application to credit decision, with a 30% reduction target and credit quality unchanged. Nothing influences a credit decision until your MRM validates it, and all data and processing stay in your US environment."

**Why not a single autonomous agent?** "An autonomous agent is hard to validate and hard to audit. I use LangGraph as a deterministic state machine with checkpointing and interrupts; the model does narrow extraction, explanation and drafting steps with schema outputs, and everything numeric or decision-related is plain code or a human. That is what makes it testable for MRM."

**How do you know it works?** "A 300-deal golden set labelled by two underwriters with adjudicated disagreements, time-split holdout, pre-committed thresholds, and CI gates that block any prompt, model or graph change that regresses. Arithmetic and citation recall are hard gates at 100%. LLM-as-judge is calibrated against humans and never gates numeric correctness."

**How is the model secured and governed?** "Documents are untrusted data, never instructions; each node has a tool allow-list; deal_id is bound server-side; write tools sit behind a human approval interrupt; every model and tool call is audited; providers are US-region private endpoints with zero retention, or an open-weight model inside the VPC if a data class cannot leave; a kill switch routes everything to the analyst queue."

**CEO - "board meeting in three weeks, can you have something ready?"** "I can't put anything that influences underwriting into production in three weeks, and saying yes would not serve you. Your MRM policy requires validation first, and a pilot is still production. In three weeks you will have a working prototype running on 50 past deals in a sandbox, measured against your underwriters' real memos, plus a validation plan agreed with your model risk team. That gives you evidence for the board and a dated path to a validated pilot."

**CRO - "LLMs hallucinate, I can't trust this near a credit decision."** "You're right that an unconstrained LLM can't be trusted with a credit decision - that is exactly why nothing it produces reaches one. Arithmetic runs in a deterministic, versioned library; every number in the memo is cited to a source or a calculation and verified by code; the underwriter is the only actor who can approve; and a memo that fails verification is routed to an analyst, not shown as fact."

**Prior failure - "a model recommendation skipped review last time."** "This design cannot skip review by construction: the publish node refuses to run without a human approval recorded in the checkpoint, write tools are disabled everywhere else, and the audit trail shows who approved what. The eval gate and shadow mode exist to catch the degradation before it reaches a live deal."

**Scope expansion - "can the billing team fold in?"** "Not in this phase. I'll capture the requirement and assess it as a separate tier after the underwriting pilot passes its gates - folding a new domain in now would widen the validation scope and delay the pilot."

**Minimum version - "what's the smallest thing that shows value?"** "Tier 1 and 2 for one product: extraction plus deterministic spreading and ratio calculations with source citations, no memo drafting. It removes the most mechanical hours, needs the lightest validation evidence, and becomes the data foundation for the memo draft."

**Mentoring - associate stuck two days on the eval harness.** "Pair for 30 minutes, reproduce the failing case together, make the smallest failing test visible, agree the next single step and the time-box, and check back at the end of the day. Celebrate the unblock, not just the fix - and if it is a blocker outside my team, I clear it."

**What I need from the bank in the first two weeks.** "The business metric owner and baseline, MRM policy and a validator contact, read access to anonymised past deals, system owners for LOS and document imaging, and a small underwriter group for co-design."

**If the interviewer challenges a flaw.** Revise aloud, explicitly: "You're right - that breaks under X. Let me correct the design: ..." Never double down, never pretend the change was the original plan.
