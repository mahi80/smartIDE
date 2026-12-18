import type { DesignSource } from '../shared/types.ts'
import { formatDesignSourcesForPrompt } from '../shared/designSources.ts'
import { DESIGN_DOC_END, DESIGN_DOC_START } from './designChatCore.ts'

export const PLAN_PROMPT_PLACEHOLDER = '{{PLAN_PROMPT}}'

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
