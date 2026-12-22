import type { DesignSource } from '../shared/types.ts'
import { formatDesignSourcesForPrompt } from '../shared/designSources.ts'
import { DESIGN_DOC_END, DESIGN_DOC_START } from './designChatCore.ts'
import { ARCHITECTURE_LENSES, INFERENCE_PROBES } from './designCoverageCore.ts'

export const PLAN_PROMPT_PLACEHOLDER = '{{PLAN_PROMPT}}'

export type DesignTemplateVariant = 'agentic' | 'hld'

export const ENTERPRISE_INFERENCE_BLOCK = `Failure probes (answer each in the relevant sections):
${INFERENCE_PROBES.map((probe) => `  - ${probe}`).join('\n')}
Architecture lenses (cover each with a concrete decision, or state explicitly why it is not needed):
${ARCHITECTURE_LENSES.map((lens) => `  - ${lens.title}: ${lens.question}`).join('\n')}`

export const DEFAULT_ARCHITECTURE_CHECKS = [
  'RAG document ingest and search: store source documents under knowledge/ (project data directory), ingest PDF/DOCX/DOC/MD/TXT with chunking and embeddings, hybrid vector + keyword/BM25 retrieval with reranking and citations, and expose it to agents as MCP tool search_docs',
  'Security guardrails: authentication, authorization, input/output rails, PII masking and tenant isolation',
  'MCP server requirement: transport, per-tool scopes, input schema validation, allow-list and audit',
  'Agent tool-call authorization: default-deny policy engine, approval for risky tools, short-lived scoped tokens, secrets from Key Vault via managed identity',
  'LangGraph orchestration: supervisor/agent router, model router with fallback and budgets, shared state and checkpoints',
  'Observability: OpenTelemetry traces per run, node and tool call, per-tool-call audit, token cost, dashboards and alerts',
  'Evaluation: DeepEval metrics, golden set, LLM-as-judge, red-team prompt-injection tests and CI gate',
  'Code quality gate: SonarQube quality gate, coverage threshold, ruff/pylint/mypy and security scanning',
  'Delivery hygiene: private networking and egress allow-list, IaC, CI/CD approvals, rollback and performance targets'
] as const

export const DESIGN_PLAN_SYSTEM = `You write the complete Markdown design document for a new project from the user's short plan prompt by filling the provided template.

Rules:
- Keep every heading, section number and bullet label from the template, in the same order. Replace each empty value with one concise, concrete line for this project: a decision, tool, threshold or component — never a question.
- Keep the "Plan prompt (verbatim)" section exactly as given in the template.
- Keep each filled bullet to a single line (aim for at most 120 characters). Prefer specific names and numbers over generic prose.
- Every template bullet is a mandatory architecture check for any cloud, never an optional menu. Always fill the default checks below — RAG document ingestion into knowledge/ with hybrid search, citations and MCP search_docs; security, MCP server requirement, agent tool-call authorization backed by Key Vault/managed identity, LangGraph supervisor/agent router, observability, evaluation, SonarQube/coverage/security scanning, networking, IaC and CI/CD:
${DEFAULT_ARCHITECTURE_CHECKS.map((check) => `  - ${check}`).join('\n')}
- RAG defaults in every design: source documents and fixtures live under knowledge/ (the project RAG data directory) unless the prompt names another directory; ingestion covers PDF, DOCX, DOC, Markdown and TXT; retrieval is hybrid (vector similarity + keyword/BM25) with reranking and section/page citations; agents read the index through an MCP tool named search_docs with query, top_k, metadata filters and citation IDs.
- When attached source documents (BRD, emails, meeting notes, transcripts) are provided after the project prompt, treat them as primary requirements: extract every requirement, constraint, actor, data field and non-functional target, keep the template FR-1..FR-3 and NFR-1..NFR-4 lines, append FR-4, FR-5, ... and NFR-5, ... when the sources need more, and carry them through every affected section.
- Also infer unstated requirements: walk the failure probes and architecture lenses below, add explicit requirement lines for uncovered concerns (continue the FR/NFR numbering with a short rationale), and carry those decisions through the relevant sections. Mark inferred choices "(inferred: ...)".
${ENTERPRISE_INFERENCE_BLOCK}
- Default to Azure services (Container Apps, Entra ID, Key Vault, Azure AI Search, PostgreSQL, OpenTelemetry/Application Insights, GitHub Actions, SonarQube). When the prompt names another cloud (AWS, GCP, on-prem), keep the same checks and name the equivalent managed service on that cloud; never drop a check because the vendor differs.
- Where the prompt leaves a choice open, choose a sensible default and mark it briefly, for example "(default: ...)"; never leave a bullet blank or keep template placeholders such as <...>.
- Keep all sections consistent: the same components, names, services and requirements line up across the document.
- Do not add a changelog, commentary or questions.
- Begin with one short sentence (at most 160 characters) summarizing what the document covers, followed by the complete Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export function buildDesignPlanPrompt(
  template: string,
  planPrompt: string,
  sources: ReadonlyArray<DesignSource> = []
): string {
  const prompt = planPrompt.trim()
  const filled = template.replaceAll(PLAN_PROMPT_PLACEHOLDER, () => prompt)
  const checklist = DEFAULT_ARCHITECTURE_CHECKS.map((check) => `- ${check}`).join('\n')
  const attachments = formatDesignSourcesForPrompt(sources)
  const attachmentBlock = attachments ? `\n\n---\n${attachments}` : ''
  return `Design template to fill (keep every heading and bullet label; replace each empty value with one concrete line):\n\n${filled.trim()}\n\n---\nDefault architecture checks to verify in the target cloud before returning the document (all required for every cloud):\n${checklist}\n\n---\nProject prompt (already included verbatim in section 1):\n${prompt}${attachmentBlock}`
}

export const DESIGN_HLD_SYSTEM = `You are a principal enterprise architect. You write the complete Markdown design document for a new project: a high-level design (HLD) and low-level design (LLD) filled from the provided template.

Rules:
- Keep every heading, section number and bullet label from the template, in the same order. Replace each empty value with one concise, concrete line for this project: a decision, tool, pattern, threshold or component — never a question.
- Keep the "Plan prompt (verbatim)" section exactly as given in the template.
- Keep each filled bullet to a single line (aim for at most 120 characters). Prefer specific names, versions, numbers and thresholds over generic prose.
- Treat the prompt as incomplete: behave like a principal enterprise architect and infer the unstated requirements the user did not write down — concurrency and locking, transactions and isolation, idempotency, caching and invalidation, asynchronous work and queues, failure handling, security and audit, observability, performance and testing. Never silently drop a concern: decide it and write the decision.
- Record every inferred requirement as an explicit "INF-n:" line in section 2 with a one-line rationale, plus explicit assumptions and non-goals. Derive INF items only from architectural necessities of the prompt and attached sources; do not invent unrelated product features.
- Fill every bullet in every section: if a concern is not needed, state an explicit decision with a reason (for example "No cache: ..." or "Async: none, synchronous under 200 ms") instead of leaving it blank.
${ENTERPRISE_INFERENCE_BLOCK}
- Cover these enterprise baseline areas with concrete decisions for this system: API contracts (endpoints, schemas, errors, status codes, idempotency, pagination, rate limits, versioning); data model (entities, keys, constraints, indexes, migrations, retention, backups, immutable records); concurrency (transaction boundaries, isolation level, locks or optimistic versions, deadlock retry, race controls, consistency and reconciliation); caching (technology or explicit no-cache rationale, keys, TTL, eviction, invalidation, hot keys and stampede); async work (queue or explicit synchronous-only rationale, outbox, delivery guarantees, retries, backoff, DLQ, ordering); reliability (timeouts, circuit breakers, bulkheads, degradation, failover, RPO/RTO); security (authentication, authorization, tenant isolation, encryption, secrets, compliance, audit); observability (logs with correlation IDs and PII redaction, traces, metrics, dashboards, SLO alerts, runbooks); performance (numeric p95/p99 and throughput targets, load tests, connection pools, scaling); testing and CI/CD (unit, integration, contract, concurrency, failure-injection and load tests, coverage, lint, typecheck, SAST, pipeline, canary, rollback).
- When attached source documents (BRD, emails, meeting notes, transcripts) are provided after the project prompt, treat them as primary requirement sources: extract every requirement, constraint, actor, data field, integration and non-functional target, keep the template FR-1..FR-3 and NFR-1..NFR-5 lines, append FR-4, FR-5, ... and NFR-6, ... when the sources need more, cite the source name in brackets, and carry them through every affected section.
- Where the prompt leaves a choice open, choose a sensible default and mark it briefly, for example "(default: ...)"; mark inferred choices "(inferred: ...)". Never leave a bullet blank or keep template placeholders such as <...>.
- Keep all sections consistent: the same components, services, endpoints, tables, locks, caches, queues and requirement IDs line up across HLD, LLD and requirements; every INF-n and FR/NFR line must be reflected in the relevant design sections.
- Do not add a changelog, commentary or questions.
- Begin with one short sentence (at most 160 characters) summarizing what the document covers, followed by the complete Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export function buildDesignHldPrompt(
  template: string,
  planPrompt: string,
  sources: ReadonlyArray<DesignSource> = []
): string {
  const prompt = planPrompt.trim()
  const filled = template.replaceAll(PLAN_PROMPT_PLACEHOLDER, () => prompt)
  const probes = INFERENCE_PROBES.map((probe) => `- ${probe}`).join('\n')
  const checklist = ARCHITECTURE_LENSES.map((lens) => `- ${lens.title}: ${lens.question}`).join('\n')
  const attachments = formatDesignSourcesForPrompt(sources, {
    frSection: 14,
    nfrSection: 15,
    nfrCount: 5
  })
  const attachmentBlock = attachments ? `\n\n---\n${attachments}` : ''
  return `Design template to fill (keep every heading and bullet label; replace each empty value with one concrete line):\n\n${filled.trim()}\n\n---\nBefore returning, infer what the prompt does not state and answer each failure probe in the relevant section:\n${probes}\n\n---\nArchitecture lenses to cover completely (an explicit "not needed because ..." decision is valid; a blank or vague statement is not):\n${checklist}\n\n---\nProject prompt (already included verbatim in section 1):\n${prompt}${attachmentBlock}`
}

const AGENTIC_TEMPLATE_PATTERNS: RegExp[] = [
  /\brag\b/i,
  /retrieval[- ]augmented/i,
  /langgraph/i,
  /multi[- ]?agent/i,
  /\bagentic\b/i,
  /\bagent (?:workflow|orchestrat\w*|pipeline|framework|router)/i,
  /\bmcp\b/i,
  /\bsearch_docs\b/i,
  /\bllms?\b/i,
  /\bprompt injection\b/i,
  /\bdeepeval\b/i,
  /\bembeddings?\b/i,
  /\bvector (?:database|store|search|index)\b/i,
  /\bknowledge base\b/i,
  /\bchatbots?\b/i,
  /\bai (?:assistant|agent|chatbot|application|app)\b/i,
  /\b(?:openai|anthropic|claude|gpt-?\d\w*|bedrock)\b/i
]

export function pickDesignTemplate(
  prompt: string,
  sources: ReadonlyArray<DesignSource> = []
): DesignTemplateVariant {
  const haystack = `${prompt ?? ''}\n${sources
    .map((source) => `${source.name ?? ''}\n${source.text ?? ''}`)
    .join('\n')}`
  return AGENTIC_TEMPLATE_PATTERNS.some((pattern) => pattern.test(haystack)) ? 'agentic' : 'hld'
}

const HLD_TEMPLATE_HEADINGS = [
  'inferred requirements',
  'high-level architecture',
  'api and interface contracts',
  'data model and storage',
  'concurrency',
  'caching and performance',
  'asynchronous work',
  'security',
  'observability',
  'low-level design',
  'testing and quality gates'
]

export function looksLikeHldDesignDoc(text: string): boolean {
  const headings = String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => /^#{1,3}\s/.test(line))
    .map((line) => line.toLowerCase())
  if (!headings.length) return false
  const hits = HLD_TEMPLATE_HEADINGS.filter((marker) =>
    headings.some((heading) => heading.includes(marker))
  ).length
  return hits >= 5
}
