import type { AcceptanceSourceKind, RequirementKind } from './types.ts'

export interface AcceptanceTextTarget {
  requirementId: string
  text?: string
  sourceLine?: number
  sourceKind?: AcceptanceSourceKind
  sourceCells?: string[]
}

export interface AcceptanceInsertExisting {
  requirementId: string
  sourceKind?: AcceptanceSourceKind
  sourceLine?: number
  orphan?: boolean
}

export interface AcceptanceInsertRequest {
  kind: RequirementKind
  text: string
  existing?: AcceptanceInsertExisting[]
}

export interface AcceptanceInsertResult {
  doc: string
  lineIndex: number
  requirementId: string
  kind: RequirementKind
  text: string
  sourceKind: AcceptanceSourceKind
  sourceCells?: string[]
  section: string
  sectionTitle: string
}

const MAX_CRITERION_CHARS = 400

const EXPLICIT_LINE =
  /^(\s*(?:[-*+]\s+|\d+[.)]\s+|\|\s*)?(?:[*_`]{0,2})\s*((?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*)\b)(.*)$/i

const EVAL_PATTERN =
  /\b(?:eval(?:uation)?s?|metrics?|precision|recall|f1|accuracy|calibrat\w*|golden\s+(?:data)?set|ground[- ]?truth|benchmark\w*|rubric|scores?|scoring|held[- ]?out|hold[- ]?out|test\s+(?:set|split)|thresholds?)\b/i
const SECURITY_PATTERN =
  /\b(?:secur\w*|secret\w*|pii|privacy|redact\w*|encrypt\w*|authenticat\w*|authori[sz]\w*|permissions?|access\s+control|injection|jailbreak\w*|guardrails?|never\s+(?:expose|leak|share|log)|prohibit\w*|forbid\w*|compliance|gdpr|hipaa|soc\s?2|audit\w*)\b/i
const NON_FUNCTIONAL_PATTERN =
  /\b(?:latency|throughput|performance|availability|scalab\w*|reliab\w*|timeouts?|p9[59]|sla|slo|uptime|rate[- ]?limits?|durab\w*|observab\w*|monitor\w*|cost|budget|memory|concurren\w*|error\s+rate|(?:under|within)\s+\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds?))\b/i

interface CriterionGuidance {
  functional: string
  nonFunctional: string
  business: string
}

const GUIDANCE: Record<RequirementKind, CriterionGuidance> = {
  functional: {
    functional: 'verify end-to-end behavior, inputs, errors and named test evidence',
    nonFunctional: 'check repeatability, failure handling and runtime limits',
    business:
      'the workflow is incomplete, sign-off cannot be evidenced and defects reach users or downstream results'
  },
  'non-functional': {
    functional: 'expose the measured behavior under a defined workload',
    nonFunctional: 'prove the target with a load test, threshold and monitoring',
    business:
      'performance or reliability risk stays hidden and SLA or cost targets cannot be validated'
  },
  security: {
    functional: 'enforce the control and prove it with negative and abuse tests',
    nonFunctional: 'audit enforcement, least privilege and retention rules',
    business: 'sensitive data can leak, compliance fails and customer trust is damaged'
  },
  evaluation: {
    functional: 'define a golden or held-out dataset, scoring code and metric threshold',
    nonFunctional: 'make the evaluation repeatable, documented and reviewed',
    business:
      'deep-eval validity drops and precision, recall and F1 can look misleading or overstated'
  },
  other: {
    functional: 'define the observable outcome, owner and acceptance check',
    nonFunctional: 'confirm repeatability and operational impact',
    business: 'the ask cannot be verified or signed off and delivery risk stays hidden'
  }
}

interface HeadingInfo {
  lineIndex: number
  level: number
  number: string
  title: string
  raw: string
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function clipText(value: string, cap: number): string {
  if (value.length <= cap) return value
  return `${value.slice(0, Math.max(0, cap - 1)).trimEnd()}…`
}

function tableCellsRaw(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function rewriteExplicitLine(line: string, id: string, text: string): string | null {
  const match = line.match(EXPLICIT_LINE)
  if (!match || match[2].toUpperCase() !== id) return null
  const head = match[1]
  const tail = match[3]
  if (/^\s*\|/.test(line) || /\|\s*$/.test(line)) {
    const indent = line.match(/^\s*/)?.[0] ?? ''
    const columns = Math.max(2, tableCellsRaw(line).length)
    const cells = [id, text, ...Array.from({ length: columns - 2 }, () => '')]
    return `${indent}| ${cells.join(' | ')} |`
  }
  const style = tail.match(/^[*_`]*/)?.[0] ?? ''
  const afterStyle = tail.slice(style.length)
  const sep =
    afterStyle.match(/^\s*[:.\-–—|)]\s*/)?.[0] ??
    afterStyle.match(/^\s+/)?.[0] ??
    ': '
  return `${head}${style}${sep}${text}`
}

function rewriteBulletLine(line: string, text: string): string | null {
  const match = line.match(/^(\s*[-*+]\s+(?:\[[ xX]\]\s+)?)(.*)$/)
  if (!match) return null
  return `${match[1]}${text}`
}

function rewriteTableLine(line: string, text: string, cells: string[]): string | null {
  const indent = line.match(/^\s*/)?.[0] ?? ''
  const parts = text
    .split(/\s+[—–-]\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (cells.length >= 2 && parts.length === cells.length) {
    return `${indent}| ${parts.join(' | ')} |`
  }
  if (cells.length >= 2) {
    const prefix = `${cells[0]} — `
    const rest = text.startsWith(prefix) ? text.slice(prefix.length) : text
    const row = [cells[0], rest, ...cells.slice(2).map(() => '')]
    return `${indent}| ${row.join(' | ')} |`
  }
  return `${indent}| ${text} |`
}

export function applyAcceptanceTextEdit(
  doc: string,
  target: AcceptanceTextTarget,
  newText: string
): string | null {
  if (typeof target.sourceLine !== 'number' || target.sourceLine < 0) return null
  const text = cleanText(newText)
  if (!text) return null
  const source = String(doc ?? '')
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  const line = lines[target.sourceLine]
  if (line === undefined) return null
  let rewritten: string | null = null
  if (target.sourceKind === 'explicit') {
    rewritten = rewriteExplicitLine(line, target.requirementId, text)
  } else if (target.sourceKind === 'bullet') {
    rewritten = rewriteBulletLine(line, text)
  } else if (target.sourceKind === 'table') {
    rewritten = rewriteTableLine(line, text, target.sourceCells ?? [])
  }
  if (rewritten === null) return null
  lines[target.sourceLine] = rewritten
  return lines.join(eol)
}

export function applyAcceptanceLineDelete(
  doc: string,
  target: AcceptanceTextTarget
): string | null {
  if (typeof target.sourceLine !== 'number' || target.sourceLine < 0) return null
  const source = String(doc ?? '')
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  const line = lines[target.sourceLine]
  if (line === undefined) return null
  if (target.sourceKind === 'explicit') {
    const match = line.match(EXPLICIT_LINE)
    if (!match || match[2].toUpperCase() !== target.requirementId) return null
  } else if (target.sourceKind === 'bullet') {
    if (!/^\s*[-*+]\s+/.test(line)) return null
  } else if (target.sourceKind === 'table') {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null
  } else {
    return null
  }
  lines.splice(target.sourceLine, 1)
  if (target.sourceKind === 'explicit') removeEmptyAcceptanceHeading(lines, target.sourceLine)
  return lines.join(eol)
}

function removeEmptyAcceptanceHeading(lines: string[], removedIndex: number): void {
  const headings = collectHeadings(lines)
  const heading = [...headings]
    .reverse()
    .find((candidate) => candidate.lineIndex < removedIndex)
  if (!heading || !/^acceptance\s+criteria$/i.test(heading.title)) return
  const next = headings.find(
    (candidate) => candidate.lineIndex > heading.lineIndex && candidate.level <= heading.level
  )
  const end = next ? next.lineIndex : lines.length
  for (let index = heading.lineIndex + 1; index < end; index += 1) {
    if (lines[index].trim() !== '') return
  }
  const remove = heading.lineIndex > 0 && lines[heading.lineIndex - 1].trim() === ''
    ? [heading.lineIndex - 1, heading.lineIndex]
    : [heading.lineIndex]
  for (let index = remove.length - 1; index >= 0; index -= 1) lines.splice(remove[index], 1)
}

export function requirementPrefix(kind: RequirementKind): string {
  switch (kind) {
    case 'functional':
      return 'FR'
    case 'non-functional':
      return 'NFR'
    case 'security':
      return 'SEC'
    case 'evaluation':
      return 'EVAL'
    default:
      return 'REQ'
  }
}

function kindFromPrefix(id: string): RequirementKind {
  const prefix = id.split('-')[0].toUpperCase()
  if (prefix === 'FR') return 'functional'
  if (prefix === 'NFR') return 'non-functional'
  if (prefix === 'SEC') return 'security'
  if (prefix === 'EVAL') return 'evaluation'
  return 'other'
}

export function inferAcceptanceKind(text: string): RequirementKind {
  const value = cleanText(text)
  if (EVAL_PATTERN.test(value)) return 'evaluation'
  if (SECURITY_PATTERN.test(value)) return 'security'
  if (NON_FUNCTIONAL_PATTERN.test(value)) return 'non-functional'
  return 'functional'
}

export function composeAcceptanceCriterion(raw: string, kind: RequirementKind): string {
  const text = cleanText(raw)
  if (!text) return ''
  if (
    /\b(?:functional|non-functional|business impact)\s*:/i.test(text) &&
    /\bimpact\s+if\s+omitted\s*:/i.test(text)
  ) {
    return clipText(text, MAX_CRITERION_CHARS)
  }
  const guidance = GUIDANCE[kind]
  const tail = ` Functional: ${guidance.functional}. Non-functional: ${guidance.nonFunctional}. Business impact if omitted: ${guidance.business}.`
  const askBudget = Math.max(40, MAX_CRITERION_CHARS - tail.length)
  const ask = clipText(text, askBudget)
  const base = /[.!?…]$/.test(ask) ? ask : `${ask}.`
  const composed = `${base}${tail}`
  if (composed.length <= MAX_CRITERION_CHARS) return composed
  return `${composed.slice(0, MAX_CRITERION_CHARS - 1).trimEnd()}…`
}

function parseHeading(line: string, lineIndex: number): HeadingInfo | null {
  const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
  if (!match) return null
  const level = match[1].length
  const raw = match[2]
    .replace(/\*\*|__/g, '')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const numbered = raw.match(/^(\d+(?:\.\d+)*)\.?\s+(.+)$/)
  if (numbered) {
    return {
      lineIndex,
      level,
      number: numbered[1],
      title: cleanText(numbered[2]),
      raw
    }
  }
  return { lineIndex, level, number: '', title: raw, raw }
}

function kindFromHeadingTitle(title: string): RequirementKind {
  if (/non[- ]functional requirements?/i.test(title)) return 'non-functional'
  if (/functional requirements?/i.test(title)) return 'functional'
  if (/\bsecurity\b|guardrail|threat model/i.test(title)) return 'security'
  if (/\bevaluat|\bevals?\b/i.test(title)) return 'evaluation'
  return 'other'
}

function sectionOf(heading: HeadingInfo | null): { section: string; sectionTitle: string } {
  if (!heading) return { section: '', sectionTitle: 'Design document' }
  return {
    section: heading.number ? `§${heading.number}` : heading.title,
    sectionTitle: heading.title
  }
}

function collectHeadings(lines: string[]): HeadingInfo[] {
  const headings: HeadingInfo[] = []
  let inFence = false
  lines.forEach((line, index) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    const heading = parseHeading(line, index)
    if (heading) headings.push(heading)
  })
  return headings
}

function explicitIdsInDoc(lines: string[]): string[] {
  const ids: string[] = []
  for (const line of lines) {
    const match = line.match(EXPLICIT_LINE)
    if (match) ids.push(match[2].toUpperCase())
  }
  return ids
}

function suffixNumber(id: string, prefix: string): number | null {
  const match = id.toUpperCase().match(new RegExp(`^${prefix}-(\\d+)(?:\\.\\d+)*$`))
  return match ? Number(match[1]) : null
}

function nextExplicitId(
  prefix: string,
  lines: string[],
  existing: AcceptanceInsertExisting[]
): string {
  const used = new Set<string>()
  let max = 0
  for (const id of explicitIdsInDoc(lines)) {
    used.add(id)
    const n = suffixNumber(id, prefix)
    if (n !== null && n > max) max = n
  }
  for (const row of existing) {
    const id = row.requirementId.toUpperCase()
    used.add(id)
    const n = suffixNumber(id, prefix)
    if (n !== null && n > max) max = n
  }
  let candidate = max + 1
  while (used.has(`${prefix}-${candidate}`)) candidate += 1
  return `${prefix}-${candidate}`
}

function nextAutoId(prefix: string, existing: AcceptanceInsertExisting[]): string {
  const count = existing.filter(
    (row) =>
      !row.orphan &&
      row.sourceKind !== 'explicit' &&
      row.requirementId.toUpperCase().split('-')[0] === prefix
  ).length
  return `${prefix}-${count + 1}`
}

function sectionBounds(
  lines: string[],
  headings: HeadingInfo[],
  heading: HeadingInfo
): { start: number; end: number } {
  const next = headings.find(
    (candidate) => candidate.lineIndex > heading.lineIndex && candidate.level <= heading.level
  )
  return { start: heading.lineIndex + 1, end: next ? next.lineIndex : lines.length }
}

function insertIntoExistingAcceptanceSection(
  lines: string[],
  headings: HeadingInfo[],
  requirementLine: string
): { lineIndex: number; heading: HeadingInfo | null } {
  const candidates = headings.filter((heading) =>
    /\bacceptance\s+criteria\b/i.test(heading.title)
  )
  const heading = candidates.length ? candidates[candidates.length - 1] : null
  if (!heading) {
    let end = lines.length
    while (end > 0 && lines[end - 1].trim() === '') end -= 1
    if (end === 0) {
      const docLines = ['## Acceptance criteria', requirementLine]
      lines.splice(0, lines.length, ...docLines)
      return { lineIndex: 1, heading: parseHeading('## Acceptance criteria', 0) }
    }
    const insertion = ['', '## Acceptance criteria', requirementLine]
    lines.splice(end, 0, ...insertion)
    return { lineIndex: end + 2, heading: parseHeading('## Acceptance criteria', end + 1) }
  }
  const bounds = sectionBounds(lines, headings, heading)
  let insertAt = heading.lineIndex + 1
  for (let index = bounds.end - 1; index > heading.lineIndex; index -= 1) {
    if (lines[index].trim() !== '') {
      insertAt = index + 1
      break
    }
  }
  lines.splice(insertAt, 0, requirementLine)
  return { lineIndex: insertAt, heading }
}

function insertIntoAutoSection(
  lines: string[],
  headings: HeadingInfo[],
  kind: RequirementKind,
  format: 'bullet' | 'table',
  requirementLine: string
): { lineIndex: number; heading: HeadingInfo } | null {
  const candidates = headings.filter(
    (heading) => heading.level === 2 && kindFromHeadingTitle(heading.title) === kind
  )
  const heading = candidates.length ? candidates[candidates.length - 1] : null
  if (!heading) return null
  const bounds = sectionBounds(lines, headings, heading)
  let insertAt = heading.lineIndex + 1
  if (format === 'bullet') {
    for (let index = bounds.end - 1; index > heading.lineIndex; index -= 1) {
      if (/^\s*[-*+]\s+/.test(lines[index])) {
        insertAt = index + 1
        break
      }
    }
  } else {
    for (let index = bounds.end - 1; index > heading.lineIndex; index -= 1) {
      const trimmed = lines[index].trim()
      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        insertAt = index + 1
        break
      }
    }
  }
  lines.splice(insertAt, 0, requirementLine)
  return { lineIndex: insertAt, heading }
}

function sanitizeLineText(text: string): string {
  return cleanText(text).replace(/\|/g, '·')
}

export function insertAcceptanceCriterion(
  doc: string,
  request: AcceptanceInsertRequest
): AcceptanceInsertResult | null {
  const cleaned = sanitizeLineText(request.text)
  if (!cleaned) return null
  const source = String(doc ?? '')
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  const headings = collectHeadings(lines)
  const prefix = requirementPrefix(request.kind)
  const existing = request.existing ?? []
  const docIds = explicitIdsInDoc(lines)
  const hasExplicitPrefix = docIds.some((id) => kindFromPrefix(id) === request.kind)
  const rowsForPrefix = existing.filter(
    (row) => row.requirementId.toUpperCase().split('-')[0] === prefix
  )
  const explicitRows = rowsForPrefix.filter(
    (row) => !row.orphan && row.sourceKind === 'explicit'
  )
  const autoRows = rowsForPrefix.filter(
    (row) => !row.orphan && row.sourceKind !== undefined && row.sourceKind !== 'explicit'
  )
  const autoMode = !hasExplicitPrefix && explicitRows.length === 0 && autoRows.length > 0

  if (autoMode) {
    const format = autoRows.some((row) => row.sourceKind === 'table') ? 'table' : 'bullet'
    const requirementId = nextAutoId(prefix, existing)
    if (format === 'table') {
      const label = kindLabel(request.kind)
      const cellText = clipText(cleaned, MAX_CRITERION_CHARS - label.length - 4)
      const inserted = insertIntoAutoSection(
        lines,
        headings,
        request.kind,
        'table',
        `| ${label} | ${cellText} |`
      )
      if (!inserted) return null
      const text = `${label} — ${cellText}`
      return {
        doc: lines.join(eol),
        lineIndex: inserted.lineIndex,
        requirementId,
        kind: request.kind,
        text: clipText(text, MAX_CRITERION_CHARS),
        sourceKind: 'table',
        sourceCells: [label, cellText],
        ...sectionOf(inserted.heading)
      }
    }
    const text = clipText(cleaned, MAX_CRITERION_CHARS)
    const inserted = insertIntoAutoSection(lines, headings, request.kind, 'bullet', `- ${text}`)
    if (!inserted) return null
    return {
      doc: lines.join(eol),
      lineIndex: inserted.lineIndex,
      requirementId,
      kind: request.kind,
      text,
      sourceKind: 'bullet',
      ...sectionOf(inserted.heading)
    }
  }

  const requirementId = nextExplicitId(prefix, lines, existing)
  const text = clipText(cleaned, MAX_CRITERION_CHARS)
  const inserted = insertIntoExistingAcceptanceSection(lines, headings, `- ${requirementId}: ${text}`)
  return {
    doc: lines.join(eol),
    lineIndex: inserted.lineIndex,
    requirementId,
    kind: request.kind,
    text,
    sourceKind: 'explicit',
    ...sectionOf(inserted.heading)
  }
}

function kindLabel(kind: RequirementKind): string {
  switch (kind) {
    case 'functional':
      return 'Functional'
    case 'non-functional':
      return 'Non-functional'
    case 'security':
      return 'Security'
    case 'evaluation':
      return 'Evaluation'
    default:
      return 'Acceptance'
  }
}
