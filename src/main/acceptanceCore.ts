import type {
  AcceptanceEvidence,
  AcceptanceMatrix,
  AcceptanceRow,
  AcceptanceSourceKind,
  AcceptanceStatus,
  AcceptanceWalkthrough,
  DesignRequirement,
  GateCheck,
  PlanInfo,
  RequirementKind,
  RunInfo,
  VerifyStatus
} from '../shared/types.ts'
import { normalizeRequirementIds } from '../shared/plan.ts'
import { walkthroughFrameImageKey } from '../shared/walkthroughCore.ts'

const MAX_REQUIREMENTS = 80
const MAX_TEXT = 400

interface Heading {
  level: number
  number: string
  title: string
  raw: string
}

interface DocEntry {
  line: string
  heading: Heading | null
  headingLine: boolean
  top: Heading | null
  skip: boolean
}

function cleanInline(value: string): string {
  return value
    .replace(/\*\*|__/g, '')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseHeading(line: string): Heading | null {
  const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
  if (!match) return null
  const level = match[1].length
  const raw = cleanInline(match[2])
  const numbered = raw.match(/^(\d+(?:\.\d+)*)\.?\s+(.+)$/)
  if (numbered) {
    return { level, number: numbered[1], title: cleanInline(numbered[2]), raw }
  }
  return { level, number: '', title: raw, raw }
}

function sectionOf(heading: Heading | null): { section: string; sectionTitle: string } {
  if (!heading) return { section: '', sectionTitle: 'Design document' }
  return {
    section: heading.number ? `§${heading.number}` : heading.title,
    sectionTitle: heading.title
  }
}

function kindFromId(id: string): RequirementKind {
  const prefix = id.split('-')[0]
  if (prefix === 'FR') return 'functional'
  if (prefix === 'NFR') return 'non-functional'
  if (prefix === 'SEC') return 'security'
  if (prefix === 'EVAL') return 'evaluation'
  return 'other'
}

function kindFromHeading(heading: Heading | null): RequirementKind {
  const title = heading?.title ?? ''
  if (/non[- ]functional requirements?/i.test(title)) return 'non-functional'
  if (/functional requirements?/i.test(title)) return 'functional'
  if (/\bsecurity\b|guardrail|threat model/i.test(title)) return 'security'
  if (/\bevaluat|\bevals?\b/i.test(title)) return 'evaluation'
  return 'other'
}

function prefixForKind(kind: RequirementKind): string {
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

function cleanRequirementText(value: string): string {
  const text = value
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
    .replace(/^[*_`]+/, '')
    .replace(/[*_`]+$/, '')
    .replace(/\*\*|__/g, '')
    .replace(/`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < 4) return ''
  // Template placeholders such as "- Input guardrails (PII):" have no content yet.
  if (/:\s*$/.test(text)) return ''
  return text.slice(0, MAX_TEXT)
}

function parseExplicitLine(
  line: string
): { id: string; kind: RequirementKind; text: string } | null {
  const match = line.match(
    /^\s*(?:[-*+]\s+|\d+[.)]\s+|\|\s*)?(?:[*_`]{0,2})\s*((?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*)\b(.*)$/i
  )
  if (!match) return null
  const id = match[1].toUpperCase()
  let rest = match[2]
    .replace(/^[*_`]+/, '')
    .replace(/^\s*[:.\-–—|)]\s*/, '')
    .replace(/[|*_`]+\s*$/, '')
    .replace(/\s*\|\s*/g, ' · ')
  rest = cleanRequirementText(rest.replace(/^[:.\-–—)\s]+/, ''))
  if (!rest) return null
  return { id, kind: kindFromId(id), text: rest }
}

interface AutoCandidate {
  index: number
  kind: RequirementKind
  prefix: string
  text: string
  format: 'bullet' | 'table'
  cells?: string[]
  heading: Heading | null
  top: Heading | null
}

interface ParsedRequirement {
  requirement: DesignRequirement
  index: number
  sourceKind: AcceptanceSourceKind
  sourceCells?: string[]
}

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cleanInline(cell))
    .filter(Boolean)
}

function collectAutoCandidates(
  entries: DocEntry[],
  explicitPrefixes: Set<string>
): AutoCandidate[] {
  const tops: Heading[] = []
  const seenTops = new Set<Heading>()
  for (const entry of entries) {
    if (entry.top && !seenTops.has(entry.top)) {
      seenTops.add(entry.top)
      tops.push(entry.top)
    }
  }
  const candidates: AutoCandidate[] = []
  for (const top of tops) {
    const kind = kindFromHeading(top)
    if (kind === 'other') continue
    const prefix = prefixForKind(kind)
    if (explicitPrefixes.has(prefix)) continue
    const group = entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.top === top && !entry.skip && !entry.headingLine)

    const bullets: AutoCandidate[] = []
    for (const { entry, index } of group) {
      if (!/^\s*[-*+]\s+/.test(entry.line)) continue
      if (/^\s*[-*+]\s*\[[ xX]\]\s*/.test(entry.line)) {
        const text = cleanRequirementText(entry.line.replace(/^(\s*[-*+]\s*)\[[ xX]\]\s*/, '$1'))
        if (text) {
          bullets.push({ index, kind, prefix, text, format: 'bullet', heading: entry.heading, top })
        }
        continue
      }
      const text = cleanRequirementText(entry.line)
      if (!text) continue
      bullets.push({ index, kind, prefix, text, format: 'bullet', heading: entry.heading, top })
    }
    if (bullets.length) {
      candidates.push(...bullets)
      continue
    }

    const rows: AutoCandidate[] = []
    let inTable = false
    let rowIndex = 0
    for (const { entry, index } of group) {
      const trimmed = entry.line.trim()
      if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
        inTable = false
        rowIndex = 0
        continue
      }
      if (!inTable) {
        inTable = true
        rowIndex = 0
      }
      const current = rowIndex
      rowIndex += 1
      if (/^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('-')) continue
      if (current === 0) continue
      const cells = tableCells(trimmed)
      if (cells.length < 2) continue
      const text = cleanRequirementText(cells.join(' — '))
      if (!text) continue
      rows.push({ index, kind, prefix, text, format: 'table', cells, heading: entry.heading, top })
    }
    if (rows.length) candidates.push(...rows)
  }
  return candidates
}

function parseDesignRequirementEntries(doc: string): ParsedRequirement[] {
  const lines = String(doc ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const entries: DocEntry[] = []
  let top: Heading | null = null
  let nearest: Heading | null = null
  let inFence = false
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      entries.push({ line, heading: null, headingLine: false, top, skip: true })
      continue
    }
    if (inFence) {
      entries.push({ line, heading: null, headingLine: false, top, skip: true })
      continue
    }
    const heading = parseHeading(line)
    if (heading) {
      if (heading.level === 1) {
        top = null
        nearest = null
      } else if (heading.level === 2) {
        top = heading
        nearest = heading
      } else {
        nearest = heading
      }
      entries.push({ line, heading, headingLine: true, top, skip: false })
      continue
    }
    entries.push({ line, heading: nearest, headingLine: false, top, skip: false })
  }

  const found: ParsedRequirement[] = []
  const explicitIds = new Set<string>()
  const explicitPrefixes = new Set<string>()
  entries.forEach((entry, index) => {
    if (entry.skip || entry.headingLine) return
    const parsed = parseExplicitLine(entry.line)
    if (!parsed || explicitIds.has(parsed.id)) return
    explicitIds.add(parsed.id)
    explicitPrefixes.add(parsed.id.split('-')[0])
    found.push({
      index,
      sourceKind: 'explicit',
      requirement: {
        id: parsed.id,
        kind: parsed.kind,
        text: parsed.text,
        ...sectionOf(entry.heading ?? entry.top)
      }
    })
  })

  const counters = new Map<string, number>()
  for (const candidate of collectAutoCandidates(entries, explicitPrefixes)) {
    const next = (counters.get(candidate.prefix) ?? 0) + 1
    counters.set(candidate.prefix, next)
    const id = `${candidate.prefix}-${next}`
    if (explicitIds.has(id)) continue
    explicitIds.add(id)
    found.push({
      index: candidate.index,
      sourceKind: candidate.format === 'table' ? 'table' : 'bullet',
      ...(candidate.cells ? { sourceCells: candidate.cells } : {}),
      requirement: {
        id,
        kind: candidate.kind,
        text: candidate.text,
        ...sectionOf(candidate.heading ?? candidate.top)
      }
    })
  }

  found.sort((a, b) => a.index - b.index)
  return found.slice(0, MAX_REQUIREMENTS)
}

export function parseDesignRequirements(doc: string): DesignRequirement[] {
  return parseDesignRequirementEntries(doc).map((item) => item.requirement)
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)]
}

function testCheckPassed(evidence: AcceptanceEvidence[]): boolean {
  const checks = evidence.flatMap((item) => item.checks)
  const tests = checks.filter((check) => /^(test|pytest|vitest|jest)$/i.test(check.name))
  return tests.length > 0 && tests.every((check) => check.status === 'passed')
}

function evidenceFiles(evidence: AcceptanceEvidence[]): string[] {
  return unique(evidence.flatMap((item) => item.files))
}

export function deriveAcceptanceStatus(
  evidence: AcceptanceEvidence[],
  walkthroughs: AcceptanceWalkthrough[] = []
): AcceptanceStatus {
  if (!evidence.length) return walkthroughs.length ? 'walked' : 'uncovered'
  const failed = evidence.some(
    (item) =>
      item.stepStatus === 'failed' ||
      item.stepStatus === 'cancelled' ||
      item.gateStatus === 'failed' ||
      item.runStatus === 'failed' ||
      item.runStatus === 'cancelled' ||
      item.verificationStatus === 'failed' ||
      item.verificationStatus === 'error'
  )
  if (failed) return 'failed'
  if (evidence.every((item) => item.stepStatus === 'done')) {
    if (evidence.every((item) => item.verificationStatus === 'passed')) return 'verified'
    if (evidence.every((item) => item.gateStatus === 'passed' || item.verificationStatus === 'passed')) {
      return 'tested'
    }
    return walkthroughs.length ? 'walked' : 'implemented'
  }
  if (
    evidence.some(
      (item) =>
        item.stepStatus === 'done' ||
        item.stepStatus === 'running' ||
        item.stepStatus === 'interrupted' ||
        item.runStatus === 'running' ||
        item.runStatus === 'queued' ||
        item.gateStatus === 'running'
    )
  ) {
    return 'in_progress'
  }
  return 'pending'
}

function stepLabels(evidence: AcceptanceEvidence[]): string {
  return unique(evidence.map((item) => item.stepLabel || item.stepId)).join(', ')
}

function walkthroughBit(walkthroughs: AcceptanceWalkthrough[]): string {
  const first = walkthroughs[0]
  const title =
    (first.title || first.id).replace(/\s+/g, ' ').trim().slice(0, 80) || first.id
  const extra = walkthroughs.length > 1 ? ` (+${walkthroughs.length - 1} more)` : ''
  return `browser walkthrough "${title}" captured (${first.frames.length} frames, ${first.urlCount} URLs)${extra}`
}

export function buildAcceptanceCitation(
  requirement: Pick<DesignRequirement, 'id' | 'section'>,
  evidence: AcceptanceEvidence[],
  walkthroughs: AcceptanceWalkthrough[] = []
): string {
  const base = requirement.section
    ? `Design ${requirement.section} ${requirement.id}`
    : `Design ${requirement.id}`
  const walked = walkthroughs.length > 0
  if (!evidence.length) {
    return walked
      ? `${base}, ${walkthroughBit(walkthroughs)}`
      : `${base}, not yet covered by a plan step`
  }
  const labels = stepLabels(evidence)
  const status = deriveAcceptanceStatus(evidence)
  let citation: string
  if (status === 'failed') {
    if (evidence.some((item) => item.verificationStatus === 'failed' || item.verificationStatus === 'error')) {
      citation = `${base}, implemented in step ${labels}, demo verification failed`
    } else if (evidence.some((item) => item.gateStatus === 'failed')) {
      citation = `${base}, implemented in step ${labels}, gate failing`
    } else {
      citation = `${base}, step ${labels} failed`
    }
  } else if (status === 'verified') {
    const testBit = testCheckPassed(evidence) ? 'test passing' : 'gate passing'
    citation = `${base}, implemented in step ${labels}, ${testBit}, demo verified`
  } else if (status === 'tested') {
    const testBit = testCheckPassed(evidence) ? 'test passing' : 'gate passing'
    citation = `${base}, implemented in step ${labels}, ${testBit}, demo not verified`
  } else if (status === 'implemented') {
    citation = `${base}, implemented in step ${labels}, not yet verified`
  } else if (status === 'in_progress') {
    citation = `${base}, mapped to step ${labels}, in progress`
  } else if (status === 'pending') {
    citation = `${base}, planned in step ${labels}, pending`
  } else {
    citation = `${base}, not yet covered by a plan step`
  }
  if (!walked) return citation
  if (status === 'implemented') {
    return `${base}, implemented in step ${labels}, ${walkthroughBit(walkthroughs)}`
  }
  return `${citation}, ${walkthroughBit(walkthroughs)}`
}

function buildEvidence(
  plan: PlanInfo,
  step: PlanInfo['steps'][number],
  runsById: Map<string, RunInfo>,
  allRuns: RunInfo[]
): AcceptanceEvidence {
  const run =
    (step.runId ? runsById.get(step.runId) : undefined) ??
    allRuns.find((candidate) => candidate.planId === plan.id && candidate.stepId === step.id) ??
    null
  const verification = run?.verification ?? null
  return {
    planId: plan.id,
    planTitle: plan.title,
    stepId: step.id,
    stepLabel: step.label || step.id,
    stepTitle: step.title,
    stepStatus: step.status,
    runId: run?.id ?? step.runId ?? null,
    verifyId: verification?.id ?? null,
    runStatus: run?.status ?? null,
    gateStatus: step.gate?.status ?? null,
    checks: (step.gate?.checks ?? []).map((check) => ({ ...check })),
    files: unique((run?.changedFiles ?? []).map((change) => change.path).filter(Boolean)),
    verificationStatus: (verification?.status ?? null) as VerifyStatus | null,
    verificationSummary: verification?.summary ?? null,
    screenshots: [...(verification?.screenshots ?? [])]
  }
}

export function buildAcceptanceMatrix(
  doc: string,
  plans: PlanInfo[],
  runs: RunInfo[],
  now = Date.now(),
  walkthroughs: AcceptanceWalkthrough[] = []
): AcceptanceMatrix {
  const parsedRequirements = parseDesignRequirementEntries(doc)
  const requirementIds = new Set(parsedRequirements.map((item) => item.requirement.id))
  const runsById = new Map(runs.map((run) => [run.id, run]))
  const byRequirement = new Map<string, AcceptanceEvidence[]>()
  const walkthroughsByRequirement = new Map<string, AcceptanceWalkthrough[]>()
  const orphanIds: string[] = []

  for (const plan of plans) {
    for (const step of plan.steps) {
      for (const id of normalizeRequirementIds(step.requirements)) {
        if (!byRequirement.has(id)) byRequirement.set(id, [])
        byRequirement.get(id)!.push(buildEvidence(plan, step, runsById, runs))
        if (!requirementIds.has(id) && !orphanIds.includes(id)) orphanIds.push(id)
      }
    }
  }
  for (const walkthrough of walkthroughs) {
    for (const id of normalizeRequirementIds(walkthrough.requirements)) {
      if (!walkthroughsByRequirement.has(id)) walkthroughsByRequirement.set(id, [])
      const list = walkthroughsByRequirement.get(id)!
      if (!list.some((item) => item.id === walkthrough.id)) list.push(walkthrough)
    }
  }

  const rows: AcceptanceRow[] = parsedRequirements.map(({ requirement, index, sourceKind, sourceCells }) => {
    const evidence = byRequirement.get(requirement.id) ?? []
    const tagged = walkthroughsByRequirement.get(requirement.id) ?? []
    return {
      requirementId: requirement.id,
      kind: requirement.kind,
      text: requirement.text,
      section: requirement.section,
      sectionTitle: requirement.sectionTitle,
      status: deriveAcceptanceStatus(evidence, tagged),
      steps: evidence,
      ...(tagged.length ? { walkthroughs: tagged } : {}),
      citation: buildAcceptanceCitation(requirement, evidence, tagged),
      sourceLine: index,
      sourceKind,
      ...(sourceCells ? { sourceCells } : {})
    }
  })

  for (const id of orphanIds) {
    const evidence = byRequirement.get(id) ?? []
    const tagged = walkthroughsByRequirement.get(id) ?? []
    const row: DesignRequirement = {
      id,
      kind: 'other',
      text: 'Declared by a plan step but not found in the saved design document.',
      section: '',
      sectionTitle: 'Not in saved design'
    }
    rows.push({
      requirementId: id,
      kind: row.kind,
      text: row.text,
      section: row.section,
      sectionTitle: row.sectionTitle,
      status: deriveAcceptanceStatus(evidence, tagged),
      steps: evidence,
      ...(tagged.length ? { walkthroughs: tagged } : {}),
      citation: buildAcceptanceCitation(row, evidence, tagged).replace('Design', 'Plan'),
      orphan: true
    })
  }

  const total = rows.length
  const covered = rows.filter((row) => row.status !== 'uncovered').length
  const verified = rows.filter((row) => row.status === 'verified').length
  const walked = rows.filter((row) => row.status === 'walked').length
  const failed = rows.filter((row) => row.status === 'failed').length
  const parts = [`${covered}/${total} requirements covered`, `${verified} verified`]
  if (walked) parts.push(`${walked} walked`)
  if (failed) parts.push(`${failed} failing`)
  return {
    generatedAt: now,
    requirements: rows,
    total,
    covered,
    verified,
    walked,
    summary: parts.join(' · ')
  }
}

function clip(text: string, cap: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= cap ? clean : `${clean.slice(0, cap - 1).trimEnd()}…`
}

export function formatAcceptanceSummary(matrix: AcceptanceMatrix, maxLength = 2_200): string {
  if (!matrix.requirements.length) return ''
  const lines = [`Acceptance matrix (${matrix.summary}):`]
  for (const row of matrix.requirements) {
    const line = `- ${row.citation}${row.text ? ` — ${clip(row.text, 110)}` : ''}`
    if (lines.join('\n').length + line.length + 1 > maxLength) {
      lines.push('…(acceptance matrix truncated)')
      break
    }
    lines.push(line)
  }
  return lines.join('\n')
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function statusLabel(status: AcceptanceStatus): string {
  switch (status) {
    case 'verified':
      return 'Verified'
    case 'tested':
      return 'Tested'
    case 'walked':
      return 'Walked'
    case 'implemented':
      return 'Implemented'
    case 'in_progress':
      return 'In progress'
    case 'pending':
      return 'Pending'
    case 'failed':
      return 'Failed'
    case 'uncovered':
      return 'Uncovered'
  }
}

function checksLabel(checks: GateCheck[]): string {
  return checks
    .map((check) => `${check.name}: ${check.status}${check.detail ? ` — ${clip(check.detail, 180)}` : ''}`)
    .join('\n')
}

function evidenceCell(evidence: AcceptanceEvidence): string {
  const parts: string[] = [
    `${evidence.stepLabel} ${evidence.stepTitle} (${evidence.stepStatus})`
  ]
  if (evidence.runStatus) parts.push(`run: ${evidence.runStatus}`)
  if (evidence.gateStatus) parts.push(`gate: ${evidence.gateStatus}`)
  if (evidence.checks.length) parts.push(checksLabel(evidence.checks))
  if (evidence.verificationStatus) {
    parts.push(
      `verify: ${evidence.verificationStatus}${
        evidence.verificationSummary ? ` — ${clip(evidence.verificationSummary, 200)}` : ''
      }`
    )
  }
  return parts.map((part) => escapeHtml(part)).join('\n')
}

export function renderAcceptanceHtml(
  matrix: AcceptanceMatrix,
  title = 'Acceptance Matrix',
  images: Record<string, string> = {}
): string {
  const generated = new Date(matrix.generatedAt).toISOString()
  const rows = matrix.requirements
    .map((row) => {
      const requirement = `<span class="req-id">${escapeHtml(row.requirementId)}</span> <span class="kind">${escapeHtml(row.kind)}</span>${
        row.section ? ` <span class="section">${escapeHtml(row.section)}</span>` : ''
      }<div class="req-text">${escapeHtml(row.text)}</div>`
      const steps = row.steps.length
        ? row.steps.map((evidence) => `<div class="evidence">${evidenceCell(evidence)}</div>`).join('')
        : '<span class="muted">No plan step declares this requirement.</span>'
      const files = evidenceFiles(row.steps)
      const checks = row.steps.flatMap((evidence) => evidence.checks)
      const shots = row.steps.flatMap((evidence) =>
        evidence.screenshots.map((name) => ({ evidence, name }))
      )
      const shotsHtml = shots.length
        ? shots
            .map(({ evidence, name }) => {
              const source = images[`${evidence.verifyId ?? evidence.runId ?? ''}/${name}`]
              const label = `<code>${escapeHtml(name)}</code>`
              return source
                ? `<div class="shot-wrap"><img class="shot" src="${escapeHtml(source)}" alt="${escapeHtml(name)}">${label}</div>`
                : label
            })
            .join('<br>')
        : ''
      const walkthroughs = row.walkthroughs ?? []
      const walkthroughsHtml = walkthroughs
        .map((walkthrough) => {
          const frames = walkthrough.frames.slice(0, 12)
          const frameHtml = frames
            .map((frame) => {
              const source = images[walkthroughFrameImageKey(walkthrough.id, frame.name)]
              const label = `<code>${escapeHtml(frame.name)}</code>${
                frame.detail ? `<div class="muted">${escapeHtml(clip(frame.detail, 100))}</div>` : ''
              }`
              return source
                ? `<div class="shot-wrap"><img class="shot" src="${escapeHtml(source)}" alt="${escapeHtml(frame.name)}">${label}</div>`
                : label
            })
            .join('')
          const hidden =
            walkthrough.frames.length > frames.length
              ? `<div class="muted">+${walkthrough.frames.length - frames.length} more frames</div>`
              : ''
          return `<div class="walkthrough-block"><strong>Walkthrough: ${escapeHtml(walkthrough.title)}</strong><div class="muted">${walkthrough.frames.length} frames · ${walkthrough.urlCount} URLs${walkthrough.requirements.length ? ` · ${escapeHtml(walkthrough.requirements.join(', '))}` : ''}</div>${frameHtml}${hidden}</div>`
        })
        .join('')
      const screenshotsHtml =
        shotsHtml || walkthroughsHtml
          ? `${shotsHtml}${shotsHtml && walkthroughsHtml ? '<br>' : ''}${walkthroughsHtml}`
          : '<span class="muted">—</span>'
      return `<tr>
        <td>${requirement}</td>
        <td><span class="badge ${escapeHtml(row.status)}">${escapeHtml(statusLabel(row.status))}</span></td>
        <td>${steps}</td>
        <td>${files.length ? files.map((file) => `<code>${escapeHtml(file)}</code>`).join('<br>') : '<span class="muted">—</span>'}</td>
        <td>${checks.length ? `<pre>${escapeHtml(checksLabel(checks))}</pre>` : '<span class="muted">—</span>'}</td>
        <td>${screenshotsHtml}</td>
        <td class="citation">${escapeHtml(row.citation)}</td>
      </tr>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; font: 11px/1.45 -apple-system, "Segoe UI", Arial, sans-serif; color: #172033; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  .meta { margin: 0 0 16px; color: #5b6578; font-size: 11px; }
  .stats { display: flex; gap: 14px; margin: 0 0 16px; }
  .stat { padding: 8px 12px; border: 1px solid #d8deea; border-radius: 8px; background: #f6f8fc; }
  .stat b { display: block; font-size: 16px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #d8deea; padding: 6px 7px; vertical-align: top; text-align: left; word-break: break-word; }
  th { background: #eef2f9; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
  th:nth-child(1) { width: 17%; }
  th:nth-child(2) { width: 8%; }
  th:nth-child(3) { width: 17%; }
  th:nth-child(4) { width: 13%; }
  th:nth-child(5) { width: 15%; }
  th:nth-child(6) { width: 9%; }
  th:nth-child(7) { width: 21%; }
  .req-id { font-weight: 700; font-family: ui-monospace, Consolas, monospace; }
  .kind, .section { color: #5b6578; font-size: 9.5px; text-transform: uppercase; }
  .req-text { margin-top: 3px; color: #364055; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 999px; font-size: 9.5px; font-weight: 700; border: 1px solid #c9d2e3; background: #eef2f9; }
  .badge.verified { color: #0b6b3a; background: #e3f6eb; border-color: #a6dfbc; }
  .badge.tested, .badge.implemented { color: #1d4ed8; background: #e8efff; border-color: #b6c8ff; }
  .badge.walked { color: #0f5f6b; background: #e1f5f7; border-color: #9fd6df; }
  .badge.in_progress, .badge.pending { color: #8a5a00; background: #fff5dc; border-color: #ecd193; }
  .badge.failed { color: #a11d1d; background: #fde8e8; border-color: #f0b0b0; }
  .badge.uncovered { color: #5b6578; background: #f0f2f6; }
  .evidence { margin-bottom: 5px; white-space: pre-wrap; }
  pre { margin: 0; font: 9.5px/1.4 ui-monospace, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
  code { font: 9.5px/1.4 ui-monospace, Consolas, monospace; }
  .citation { font-size: 10px; color: #24304a; }
  .muted { color: #7a8496; }
  tr { break-inside: avoid; }
  .shot-wrap { margin-bottom: 4px; }
  .shot { display: block; max-width: 130px; max-height: 90px; border: 1px solid #c9d2e3; border-radius: 4px; margin-bottom: 2px; }
  .walkthrough-block { margin-top: 4px; padding: 4px; border: 1px dashed #b9c6da; border-radius: 4px; }
  .walkthrough-block strong { display: block; margin-bottom: 1px; }
</style>
</head>
<body>
  <h1>${escapeHtml(title)}</h1>
  <p class="meta">Generated ${escapeHtml(generated)} · design requirement → plan step → files → tests → demo verification</p>
  <div class="stats">
    <div class="stat"><b>${matrix.total}</b>requirements</div>
    <div class="stat"><b>${matrix.covered}</b>covered by plan steps</div>
    <div class="stat"><b>${matrix.verified}</b>demo verified</div>
    ${matrix.requirements.some((row) => row.status === 'walked') ? `<div class="stat"><b>${matrix.requirements.filter((row) => row.status === 'walked').length}</b>walkthrough</div>` : ''}
    <div class="stat"><b>${matrix.requirements.filter((row) => row.status === 'failed').length}</b>failing</div>
    <div class="stat"><b>${matrix.requirements.filter((row) => row.status === 'uncovered').length}</b>uncovered</div>
  </div>
  <table>
    <thead>
      <tr><th>Requirement</th><th>Status</th><th>Plan step / gate / verification</th><th>Files</th><th>Tests &amp; gate checks</th><th>Screenshots</th><th>Citation</th></tr>
    </thead>
    <tbody>
${rows || '<tr><td colspan="7" class="muted">No requirements were found in the saved design document.</td></tr>'}
    </tbody>
  </table>
</body>
</html>`
}
