export const DESIGN_DOC_START = '<<<DESIGN_DOC'
export const DESIGN_DOC_END = '>>>DESIGN_DOC'

export const DESIGN_REVISE_SYSTEM = `You maintain the Markdown design document shown in the SmartIDE overlay.
The user sends a new requirement or change request. Update the design document so it satisfies the request completely.

Rules:
- Keep the existing structure, heading style and section numbering unless the request requires a change; leave unrelated sections unchanged.
- Carry the change through every section it affects: scope and goals, components and data flow, APIs and data model, non-functional requirements, risks and tests. Keep terminology consistent.
- Preserve the default cloud architecture and RAG checks in every revision, mapping names to the target cloud: RAG document ingestion from knowledge/ (PDF/DOCX/DOC/MD/TXT), hybrid vector + keyword/BM25 search with reranking, citations and MCP search_docs tool, security guardrails, MCP server requirement, agent tool-call authorization via Key Vault/managed identity, LangGraph supervisor/agent router, observability and tool-call audit, evaluation, SonarQube/coverage/security scanning, networking, IaC and CI/CD.
- If the change implies an unstated enterprise requirement (concurrency, transactions or locking, idempotency, caching, async failure handling, security, observability, performance, tests), record it as a requirement line and carry it through the affected sections.
- Do not add a changelog, commentary or placeholders.
- Begin with one short sentence (at most 160 characters) summarizing what changed, followed by the complete updated Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete updated Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export const DESIGN_HLD_REVISE_SYSTEM = `You maintain the Markdown HLD/LLD design document shown in the SmartIDE overlay.
The user sends a new requirement or change request. Update the design document so it satisfies the request completely.

Rules:
- Keep the existing structure, heading style and section numbering unless the request requires a change; leave unrelated sections unchanged.
- Carry the change through every affected section: scope and goals, HLD components and data flow, API contracts, data model, concurrency/transactions/locking, caching, async/messaging, reliability, security/compliance, observability, LLD, testing/CI/CD and requirements. Keep terminology consistent.
- If the change implies unstated enterprise requirements, add or update explicit INF-n lines with rationale and reflect them in the requirements and design sections.
- Write concrete decisions (names, schemas, locks, TTLs, thresholds, failure handling) and mark inferred choices "(inferred: ...)".
- Do not add a changelog, commentary or placeholders.
- Begin with one short sentence (at most 160 characters) summarizing what changed, followed by the complete updated Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete updated Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export const DESIGN_COVERAGE_REVISE_SYSTEM = `You update a Markdown HLD/LLD design document after an enterprise-architecture coverage review.
Apply every requested gap concretely in the right sections and requirements while preserving valid existing content and template headings.

Rules:
- Return the complete updated document, not a fragment or patch.
- Keep existing heading structure and section numbering; keep unrelated sections unchanged.
- Replace vague statements with concrete decisions: named components, schemas, transactions and locks, idempotency keys, cache TTLs and invalidation, retries and DLQ, auth/encryption/audit, metrics/SLOs, numeric targets and tests.
- Turn inferred requirements into explicit "INF-n:" lines in the Inferred requirements section and keep them consistent with the functional and non-functional requirements; add or update requirement lines when a gap is a requirement.
- Never leave placeholders or questions; choose sensible defaults and mark them "(default: ...)" or "(inferred: ...)".
- Do not add a changelog or commentary.
- Begin with one short sentence (at most 160 characters) summarizing what changed, followed by the complete updated Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete updated Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export function buildDesignCoveragePrompt(doc: string, gaps: string): string {
  return `Current design document:\n\n${doc.trim()}\n\n---\nEnterprise architecture coverage gaps to close (update every affected section and requirement; keep the rest unchanged):\n${gaps.trim()}`
}

export function buildDesignRevisePrompt(instruction: string, doc: string): string {
  const current = doc.trim()
  const request = instruction.trim()
  return current
    ? `Current design document:\n\n${current}\n\n---\nNew requirement or change request:\n${request}`
    : `There is no design document yet. Write one.\n\nNew requirement or change request:\n${request}`
}

export interface RevisedDesign {
  doc: string
  summary: string
}

function cleanSummary(raw: string): string {
  const line = raw
    .replace(/```[a-zA-Z]*/g, '')
    .split(/\r?\n/)
    .map((part) => part.replace(/^[\s*#>_`\-–—]+/, '').replace(/[*_`\s]+$/, '').trim())
    .find(Boolean)
  return line ? line.slice(0, 240) : ''
}

export function parseRevisedDesign(
  raw: string,
  fallbackSummary = 'Updated the design document.'
): RevisedDesign | null {
  const text = raw.trim()
  if (!text) return null

  let doc: string
  let summary = ''
  const start = text.indexOf(DESIGN_DOC_START)
  if (start >= 0) {
    const end = text.lastIndexOf(DESIGN_DOC_END)
    if (end <= start) return null
    summary = cleanSummary(text.slice(0, start))
    doc = text.slice(start + DESIGN_DOC_START.length, end).trim()
  } else {
    const fence = text.match(/```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/)
    if (fence) {
      summary = cleanSummary(text.slice(0, fence.index ?? 0))
      doc = fence[1].trim()
    } else if (/^#{1,6}\s/.test(text)) {
      doc = text
    } else {
      const heading = text.search(/^#{1,6}\s/m)
      if (heading > 0 && heading < 400) {
        summary = cleanSummary(text.slice(0, heading))
        doc = text.slice(heading).trim()
      } else {
        doc = text
      }
    }
  }

  if (doc.length < 20 || !/^#{1,6}\s/m.test(doc)) return null
  return {
    doc: doc.endsWith('\n') ? doc : `${doc}\n`,
    summary: summary || fallbackSummary
  }
}
