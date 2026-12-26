import type { PlanContract, PlanStatus, PlanStepInfo, Provider } from './types.ts'
import { isOverrideProvider, parseModelSpec } from './modelSpec.ts'

export const MAX_PLAN_AGENTS = 10
export const MAX_PLAN_CONTRACTS = 6

export interface PlanDraftStep {
  id: string
  label: string
  title: string
  task: string
  designRef: string
  requirements: string[]
  owns: string[]
  dependsOn: string[]
  provider?: Provider | null
  model?: string | null
  subagent?: string | null
}

export interface PlanDraft {
  title: string
  contracts: PlanContract[]
  steps: PlanDraftStep[]
}

function cleanText(value: unknown, cap: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, cap) : ''
}

function cleanTask(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 4000) : ''
}

export function stepLabel(index: number): string {
  return `#${index + 1}`
}

function normalizeLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const match = raw.trim().match(/^#?\s*(?:agent)?\s*(\d{1,2})$/i)
  if (!match) return null
  const n = Number(match[1])
  if (!Number.isInteger(n) || n < 1 || n > MAX_PLAN_AGENTS) return null
  return `#${n}`
}

function parseOwns(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const owns: string[] = []
  for (const item of value) {
    const clean = cleanText(item, 120).replace(/^["'`]+|["'`]+$/g, '').trim()
    if (!clean || owns.includes(clean)) continue
    owns.push(clean)
    if (owns.length >= 12) break
  }
  return owns
}

export function normalizeRequirementId(raw: unknown): string | null {
  const clean = cleanText(raw, 40)
    .toUpperCase()
    .replace(/[\s_]+/g, '')
    .replace(/[.,;:]+$/, '')
  const match = clean.match(/^([A-Z]{2,6})[-.]?(\d+(?:\.\d+)*)$/)
  if (!match) return null
  return `${match[1]}-${match[2]}`
}

export function normalizeRequirementIds(value: unknown): string[] {
  const raw: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,;]+/)
      : []
  const ids: string[] = []
  for (const item of raw) {
    const id = normalizeRequirementId(item)
    if (!id || ids.includes(id)) continue
    ids.push(id)
    if (ids.length >= 24) break
  }
  return ids
}

function findJsonObjectEnd(body: string, start: number): number {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < body.length; i += 1) {
    const ch = body[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function stripTrailingCommas(text: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ',') {
      let next = i + 1
      while (next < text.length && /\s/.test(text[next])) next += 1
      if (text[next] === '}' || text[next] === ']') continue
    }
    out += ch
  }
  return out
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  if (start < 0) {
    throw new Error('The planner did not return a JSON object.')
  }
  const end = findJsonObjectEnd(body, start)
  if (end < 0) {
    throw new Error('The planner response ended before the JSON object was complete.')
  }
  const raw = body.slice(start, end + 1)
  try {
    return JSON.parse(raw)
  } catch {
    try {
      return JSON.parse(stripTrailingCommas(raw))
    } catch {
      throw new Error('The planner returned invalid JSON.')
    }
  }
}

export function normalizeContractPath(raw: unknown, index = 0): string {
  const text = cleanText(raw, 160).replace(/\\/g, '/').replace(/^\.?\//, '')
  const relative = text.replace(/^\.smartide\/contracts\//i, '')
  const parts = relative.split('/').filter((part) => part && part !== '.')
  if (
    !parts.length ||
    parts.length > 6 ||
    parts.some((part) => part === '..' || !/^[A-Za-z0-9._-]+$/.test(part))
  ) {
    return `contract-${index + 1}.md`
  }
  return parts.join('/').slice(0, 120)
}

function parseContracts(raw: unknown): PlanContract[] {
  if (!Array.isArray(raw)) return []
  const contracts: PlanContract[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const content =
      typeof record.content === 'string'
        ? record.content.replace(/\r\n/g, '\n').trim().slice(0, 8_000)
        : ''
    if (!content) continue
    let path = normalizeContractPath(record.path ?? record.name, contracts.length)
    while (seen.has(path.toLowerCase())) {
      path = path.replace(/(\.[A-Za-z0-9]+)?$/, (ext) => `-${contracts.length + 1}${ext}`)
    }
    seen.add(path.toLowerCase())
    contracts.push({
      path,
      summary: cleanText(record.summary ?? record.description, 200),
      content
    })
    if (contracts.length >= MAX_PLAN_CONTRACTS) break
  }
  return contracts
}

export function contractsExcerpt(contracts: PlanContract[] | undefined, cap = 6_000): string {
  if (!contracts?.length) return ''
  const blocks = contracts.map((contract) => {
    const heading = `### .smartide/contracts/${contract.path}`
    const summary = contract.summary ? `\n_${contract.summary}_` : ''
    return `${heading}${summary}\n\`\`\`\n${contract.content}\n\`\`\``
  })
  const text = blocks.join('\n\n')
  if (text.length <= cap) return text
  return `${text.slice(0, cap).trimEnd()}\n…(contracts truncated)`
}

function nextFreeLabel(used: Set<string>, start: number): string {
  for (let n = start + 1; n <= MAX_PLAN_AGENTS; n += 1) {
    const label = `#${n}`
    if (!used.has(label)) return label
  }
  for (let n = 1; n <= MAX_PLAN_AGENTS; n += 1) {
    const label = `#${n}`
    if (!used.has(label)) return label
  }
  return `#${used.size + 1}`
}

export function parsePlanText(text: string, fallbackTitle: string): PlanDraft {
  return parsePlanObject(extractJson(text), fallbackTitle)
}

export function parsePlanObject(value: unknown, fallbackTitle: string): PlanDraft {
  const raw = value as { title?: unknown; contracts?: unknown; steps?: unknown }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.steps)) {
    throw new Error('The planner response has no steps array.')
  }
  const steps: PlanDraftStep[] = []
  const seen = new Set<string>()
  const labels = new Set<string>()
  for (const item of raw.steps) {
    if (!item || typeof item !== 'object') continue
    const step = item as Record<string, unknown>
    let id = cleanText(step.id, 16).toLowerCase().replace(/[^a-z0-9_-]/g, '')
    if (!id || seen.has(id)) id = `s${steps.length + 1}`
    while (seen.has(id)) id = `${id}x`
    const title = cleanText(step.title ?? step.name, 120)
    const task = cleanTask(step.task ?? step.description ?? step.instructions)
    if (!title || !task) continue
    const rawDeps = Array.isArray(step.dependsOn)
      ? step.dependsOn
      : Array.isArray(step.depends_on)
        ? step.depends_on
        : []
    const dependsOn: string[] = []
    for (const dep of rawDeps) {
      const clean = cleanText(dep, 16).toLowerCase()
      if (!clean || clean === id || !seen.has(clean)) continue
      if (!dependsOn.includes(clean)) dependsOn.push(clean)
    }
    let label = normalizeLabel(step.label ?? step.agent)
    if (!label || labels.has(label)) label = nextFreeLabel(labels, steps.length)
    seen.add(id)
    labels.add(label)
    const modelSpec = parseModelSpec(typeof step.model === 'string' ? step.model : null)
    const rawProvider = typeof step.provider === 'string' ? step.provider.trim().toLowerCase() : ''
    const provider: Provider | null = isOverrideProvider(rawProvider)
      ? rawProvider
      : modelSpec.provider
    steps.push({
      id,
      label,
      title,
      task,
      designRef: cleanText(step.designRef ?? step.design_ref ?? step.section, 160),
      requirements: normalizeRequirementIds(
        step.requirements ?? step.requirementIds ?? step.requirement_ids ?? step.reqIds
      ),
      owns: parseOwns(step.owns ?? step.files ?? step.ownership),
      dependsOn,
      provider,
      model: modelSpec.model,
      subagent: cleanText(step.subagent ?? step.agentRole ?? step.agent_role, 60).toLowerCase() || null
    })
  }
  if (steps.length < 2) {
    throw new Error('The planner produced fewer than two usable steps.')
  }
  if (planLayers(steps).flat().length !== steps.length) {
    throw new Error('The planner produced a cyclic dependency graph.')
  }
  const title = cleanText(raw.title, 120) || fallbackTitle
  return { title, contracts: parseContracts(raw.contracts), steps }
}

export function planOrder(steps: Pick<PlanDraftStep, 'id' | 'dependsOn'>[]): string[] {
  return planLayers(steps).flat()
}

const FOUNDATION_OWN_PATTERNS: RegExp[] = [
  /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|gemfile|composer\.json)$/i,
  /(^|\/)(openapi|swagger)\.ya?ml$/i,
  /(^|\/)[^/]*schema\.(?:prisma|sql|json)$/i,
  /(^|\/)(\.smartide\/contracts|contracts)(\/|$)/i,
  /(^|\/)docker-compose\.ya?ml$/i,
  /(^|\/)dockerfile$/i
]
const FOUNDATION_TEXT =
  /\b(scaffold(?:ing)?|tooling|bootstrap|monorepo|project setup|shared contracts?|foundation|initiali[sz]e)\b/i

function normalizedOwnPath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').toLowerCase()
}

type FoundationCandidate = Pick<
  PlanDraftStep,
  'id' | 'label' | 'title' | 'task' | 'owns' | 'dependsOn'
>

export function foundationStepIndex(steps: FoundationCandidate[]): number {
  let best = -1
  let bestScore = 0
  steps.forEach((step, index) => {
    const owns = step.owns.map(normalizedOwnPath).filter(Boolean)
    let score = FOUNDATION_OWN_PATTERNS.filter((pattern) => owns.some((item) => pattern.test(item))).length
    if (score > 0 && FOUNDATION_TEXT.test(`${step.title} ${step.task.slice(0, 300)}`)) score += 2
    if (score > bestScore) {
      best = index
      bestScore = score
    }
  })
  if (best >= 0) return best
  return steps.findIndex(
    (step) => step.owns.length > 0 && FOUNDATION_TEXT.test(`${step.title} ${step.task.slice(0, 300)}`)
  )
}

export function planDependencyOrphans<T extends FoundationCandidate>(steps: T[]): T[] {
  const foundation = foundationStepIndex(steps)
  if (foundation < 0) return []
  return steps.filter((step, index) => index > foundation && step.dependsOn.length === 0)
}

export function repairPlanDependencies(plan: PlanDraft): PlanDraft {
  const foundation = foundationStepIndex(plan.steps)
  if (foundation < 0) return plan
  const root = plan.steps[foundation]
  let changed = false
  const steps = plan.steps.map((step, index) => {
    if (index <= foundation || step.dependsOn.length > 0) return step
    changed = true
    return { ...step, dependsOn: [root.id] }
  })
  return changed ? { ...plan, steps } : plan
}

export function planLayers(steps: Pick<PlanDraftStep, 'id' | 'dependsOn'>[]): string[][] {
  const remaining = new Map(steps.map((step) => [step.id, new Set(step.dependsOn)]))
  const done = new Set<string>()
  const layers: string[][] = []
  while (remaining.size) {
    const layer = [...remaining.entries()]
      .filter(([, deps]) => [...deps].every((dep) => done.has(dep) || !remaining.has(dep)))
      .map(([id]) => id)
    if (!layer.length) {
      break
    }
    layers.push(layer)
    for (const id of layer) {
      done.add(id)
      remaining.delete(id)
    }
  }
  return layers
}

export function derivePlanStatus(steps: PlanStepInfo[], started: boolean): PlanStatus {
  if (!started) return 'draft'
  if (steps.some((step) => step.status === 'running')) return 'running'
  if (steps.some((step) => step.status === 'interrupted')) return 'interrupted'
  if (steps.every((step) => step.status === 'done')) return 'done'
  if (steps.some((step) => step.status === 'failed')) return 'failed'
  if (steps.every((step) => step.status === 'cancelled')) return 'cancelled'
  return 'running'
}

export function planProgress(steps: PlanStepInfo[]): { done: number; total: number } {
  return { done: steps.filter((step) => step.status === 'done').length, total: steps.length }
}

const TEMPLATE_HEADINGS = [
  'plan prompt',
  'rag (retrieval',
  'langgraph orchestration',
  'security guardrails',
  'evaluation (deepeval',
  'azure container apps',
  'ci/cd',
  'performance testing',
  'sonarqube',
  'key decisions and rationale'
]

export function looksLikeTemplateDesignDoc(text: string): boolean {
  const headings = String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => /^#{1,3}\s/.test(line))
    .map((line) => line.toLowerCase())
  if (!headings.length) return false
  const hits = TEMPLATE_HEADINGS.filter((marker) =>
    headings.some((heading) => heading.includes(marker))
  ).length
  return hits >= 5
}

export function trimDesignDoc(text: string, cap = 20_000): string {
  const clean = String(text ?? '').trim()
  if (clean.length <= cap) return clean
  const cut = clean.slice(0, cap)
  const newline = cut.lastIndexOf('\n')
  const body = newline > cap * 0.6 ? cut.slice(0, newline) : cut
  return `${body.trimEnd()}\n…(design document truncated at ${cap} characters)`
}

interface DocSection {
  heading: string
  body: string
}

function docSections(doc: string): DocSection[] {
  const sections: DocSection[] = []
  let current: DocSection | null = null
  for (const line of String(doc ?? '').split(/\r?\n/)) {
    const match = line.match(/^#{2,3}\s+(.+?)\s*$/)
    if (match) {
      if (current) sections.push(current)
      current = { heading: match[1].trim(), body: '' }
      continue
    }
    if (current) current.body += `${line}\n`
  }
  if (current) sections.push(current)
  return sections
}

const SECTION_HINTS: Array<[RegExp, string]> = [
  [/rag|retriev|embed|chunk|vector|rerank|ingest/i, 'rag'],
  [/langgraph|router|routing|orchestrat|graph/i, 'langgraph'],
  [/mcp|tool server|tool policy/i, 'mcp'],
  [/auth|guardrail|security|pii|prompt injection|secrets/i, 'security'],
  [/eval|deepeval|golden/i, 'evaluation'],
  [/observab|trace|telemetry|metric|monitor/i, 'observability'],
  [/container app|azure|deploy|hosting|docker|compose/i, 'container apps'],
  [/ci\/cd|pipeline|github actions|github workflow/i, 'ci/cd'],
  [/performance|load test|latency|throughput|locust|\bk6\b/i, 'performance'],
  [/sonar|coverage|ruff|pylint|mypy|quality gate/i, 'sonarqube'],
  [/frontend|front-end|\bui\b|react|next\.js|screen|workspace/i, 'frontend'],
  [/api|data model|schema|database|postgres/i, 'api']
]

export function designSectionExcerpt(
  doc: string,
  designRef: string,
  hint = '',
  cap = 4_000
): string {
  const sections = docSections(doc)
  if (!sections.length) return ''
  const ref = String(designRef ?? '').trim().toLowerCase()
  let chosen: DocSection | undefined
  if (ref) {
    chosen = sections.find((section) => {
      const heading = section.heading.toLowerCase()
      return heading.includes(ref) || ref.includes(heading)
    })
  }
  if (!chosen && hint) {
    const text = hint.toLowerCase()
    const refs = SECTION_HINTS.filter(([pattern]) => pattern.test(text))
    let bestScore = 0
    for (const section of sections) {
      const heading = section.heading.toLowerCase()
      let score = 0
      if (refs.some(([pattern]) => pattern.test(heading))) score += 2
      const words = heading
        .replace(/[^a-z0-9/ ]/g, ' ')
        .split(/\s+/)
        .filter((word) => word.length >= 5)
      if (words.some((word) => text.includes(word))) score += 3
      if (score > bestScore) {
        bestScore = score
        chosen = section
      }
    }
  }
  if (!chosen) return ''
  const text = `## ${chosen.heading}\n${chosen.body.trim()}`.trim()
  if (text.length <= cap) return text
  return `${text.slice(0, cap).trimEnd()}\n…(section truncated)`
}
