import type {
  AcceptanceMatrix,
  AcceptanceRow,
  CodeGraph,
  CodeGraphRequirement,
  ProjectMemoryEntry,
  QaRun
} from './types.ts'
import { redactQaText } from './qaCore.ts'

export const OKF_VERSION = '0.2'

const MAX_QA_RUNS = 50
const MAX_MEMORY_ENTRIES = 200
const MAX_EDGE_LINES = 1000
const MAX_REQUIREMENT_TEXT = 800
const MAX_SUMMARY = 2400
const MAX_MEMORY_TEXT = 2400

export interface KnowledgeBundleInput {
  graph: CodeGraph
  matrix?: AcceptanceMatrix | null
  qaRuns?: QaRun[]
  memory?: ProjectMemoryEntry[]
  projectName?: string
  designPath?: string | null
  appVersion?: string
  generatedAt?: number
}

export interface KnowledgeBundleFile {
  path: string
  content: string
}

export interface KnowledgeBundleStats {
  files: number
  concepts: number
  modules: number
  requirements: number
  qaRuns: number
  memory: number
  edges: number
}

export interface KnowledgeBundleResult {
  generatedAt: string
  project: string
  stats: KnowledgeBundleStats
  notes: string[]
  files: KnowledgeBundleFile[]
}

type FrontmatterValue =
  | string
  | number
  | boolean
  | string[]
  | Record<string, string>
  | Array<Record<string, string>>

interface BundleRequirement {
  id: string
  kind: string
  text: string
  status: string
  files: string[]
  steps: string[]
  matchedBy: string | null
  row: AcceptanceRow | null
  graphReq: CodeGraphRequirement | null
  slug: string
  path: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sanitizeText(value: string, roots: string[]): string {
  let text = redactQaText(String(value ?? ''))
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
  const patterns = roots
    .map((root) => root.replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter((root) => root.length > 1)
    .sort((a, b) => b.length - a.length)
  for (const root of patterns) {
    const pattern = escapeRegExp(root).replace(/\//g, '[\\\\/]')
    text = text.replace(new RegExp(pattern, 'gi'), '[project]')
  }
  text = text
    .replace(/\b[A-Za-z]:[\\/](?:[^\s<>"'`|]+)/g, '[local-path]')
    .replace(/\b(?:file:\/\/\/|file:\/\/)[^\s<>"'`)\]]+/gi, '[local-path]')
    .replace(/\\\\[^\s\\<>"'`|]+\\[^\s\\<>"'`|]+(?:\\[^\s<>"'`|]*)?/g, '[local-path]')
    .replace(/(^|[\s(`'"=[])\/(?:Users|home|tmp|private|Volumes|var\/folders|var\/tmp|mnt\/[A-Za-z]|opt|root|srv)\/[^\s<>"'`)\]]+/g, '$1[local-path]')
  return text
}

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function escapeMd(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([`*_[\]])/g, '\\$1')
}

function plainText(value: string, roots: string[], limit = 240): string {
  const clean = sanitizeText(value, roots).replace(/\s+/g, ' ').trim()
  return clip(clean, limit)
}

function inlineText(value: string, roots: string[], limit = 240): string {
  return escapeMd(plainText(value, roots, limit))
}

function blockText(value: string, roots: string[], limit = MAX_SUMMARY): string {
  const clean = sanitizeText(value, roots).trim()
  if (!clean) return ''
  return escapeMd(clip(clean, limit))
}

function codeText(value: string, roots: string[], limit = 240): string {
  const clean = sanitizeText(value, roots).replace(/\s+/g, ' ').trim().replace(/`/g, "'")
  return clip(clean, limit)
}

function codeSpan(value: string, roots: string[], limit = 240): string {
  const clean = codeText(value, roots, limit)
  return clean ? `\`${clean}\`` : '`—`'
}

function roundTrip(path: string): string {
  return String(path ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
}

function normalizeRoot(value: string): string {
  const cleaned = roundTrip(value).replace(/\/+$/, '')
  if (/^[A-Za-z]:\//.test(cleaned) || cleaned.startsWith('//')) return cleaned.toLowerCase()
  return cleaned
}

function sameProjectRoot(a: string, b: string): boolean {
  const na = normalizeRoot(a)
  const nb = normalizeRoot(b)
  return Boolean(na && nb) && na === nb
}

function projectRelativePath(value: string, root: string): string | null {
  const clean = roundTrip(value)
  if (!clean) return null
  if (clean.startsWith('/') || /^[A-Za-z]:\//.test(clean)) {
    const rootClean = roundTrip(root).replace(/\/+$/, '')
    if (rootClean) {
      const prefix = `${rootClean}/`
      if (clean.toLowerCase().startsWith(prefix.toLowerCase())) {
        const rel = clean.slice(prefix.length)
        return rel && !rel.split('/').includes('..') ? rel : null
      }
    }
    const marker = '/.smartide/'
    const index = clean.toLowerCase().indexOf(marker)
    if (index >= 0) return clean.slice(index + 1)
    return null
  }
  return clean.split('/').includes('..') ? null : clean
}

function safeFileReference(value: string, root: string, roots: string[]): string {
  return projectRelativePath(value, root) ?? sanitizeText(value, roots)
}

function isoOrEmpty(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function yamlScalar(value: string | number | boolean): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return JSON.stringify(String(value))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function renderFrontmatter(entries: Array<[string, FrontmatterValue | undefined | null]>): string {
  const lines = ['---']
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      lines.push(`${key}: ${yamlScalar(value)}`)
      continue
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`)
        continue
      }
      lines.push(`${key}:`)
      for (const item of value) {
        if (typeof item === 'string') {
          lines.push(`  - ${yamlScalar(item)}`)
          continue
        }
        const entriesOfItem = Object.entries(item).filter(([, itemValue]) => itemValue !== undefined)
        entriesOfItem.forEach(([itemKey, itemValue], index) => {
          lines.push(`  ${index === 0 ? '-' : ' '} ${itemKey}: ${yamlScalar(itemValue)}`)
        })
      }
      continue
    }
    const objectEntries = Object.entries(value)
    if (!objectEntries.length) {
      lines.push(`${key}: {}`)
      continue
    }
    lines.push(`${key}:`)
    for (const [itemKey, itemValue] of objectEntries) {
      lines.push(`  ${itemKey}: ${yamlScalar(itemValue)}`)
    }
  }
  lines.push('---', '')
  return lines.join('\n')
}

function slugify(value: string): string {
  const slug = String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
  return slug || 'item'
}

function uniqueSlug(base: string, used: Set<string>): string {
  const first = slugify(base)
  let candidate = first
  let counter = 2
  while (used.has(candidate)) {
    candidate = `${first}-${counter}`
    counter += 1
  }
  used.add(candidate)
  return candidate
}

function markdownLink(path: string, label: string): string {
  return `[${label}](/${path})`
}

function conceptLink(
  path: string,
  label: string,
  roots: string[]
): string {
  return markdownLink(path, inlineText(label, roots, 160))
}

function titleFromText(value: string, roots: string[], limit = 90): string {
  return plainText(value, roots, limit) || 'Untitled'
}

function describeRequirement(req: BundleRequirement, roots: string[]): string {
  const kind = plainText(req.kind, roots, 60) || 'other'
  const status = plainText(req.status, roots, 60) || 'uncovered'
  const matchedBy = req.matchedBy ? plainText(req.matchedBy, roots, 60) : ''
  return `${kind} requirement · ${status}${matchedBy ? ` · matched by ${matchedBy}` : ''}`
}

function buildRequirements(
  graph: CodeGraph,
  matrix: AcceptanceMatrix | null | undefined
): BundleRequirement[] {
  const map = new Map<string, BundleRequirement>()
  const root = graph.root
  const roots = [root]
  const ensure = (id: string): BundleRequirement => {
    const existing = map.get(id)
    if (existing) return existing
    const created: BundleRequirement = {
      id,
      kind: 'other',
      text: '',
      status: 'uncovered',
      files: [],
      steps: [],
      matchedBy: null,
      row: null,
      graphReq: null,
      slug: '',
      path: ''
    }
    map.set(id, created)
    return created
  }

  const matrixRows = matrix?.requirements ?? []
  for (const row of matrixRows) {
    const item = ensure(row.requirementId)
    item.kind = row.kind
    item.text = row.text
    item.status = row.status
    item.row = row
  }

  for (const req of graph.requirements) {
    const item = ensure(req.id)
    item.kind = req.kind
    if (!item.text) item.text = req.text
    item.status = req.status
    item.matchedBy = req.matchedBy
    item.graphReq = req
  }

  for (const item of map.values()) {
    const graphReq = item.graphReq
    const row = item.row
    item.files = graphReq
      ? graphReq.files.map((file) => safeFileReference(file, root, roots))
      : [...new Set((row?.steps ?? []).flatMap((step) => step.files))].map((file) =>
          safeFileReference(file, root, roots)
        )
    item.steps = graphReq
      ? [...graphReq.steps]
      : [...new Set((row?.steps ?? []).map((step) => step.stepLabel).filter(Boolean))]
  }

  return [...map.values()].sort((a, b) => compareText(a.id, b.id))
}

function renderRequirementConcept(
  req: BundleRequirement,
  nodePathById: Map<string, string>,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const text = blockText(req.text, roots, MAX_REQUIREMENT_TEXT) || 'No description captured.'
  const reqId = plainText(req.id, roots, 80) || 'Requirement'
  const reqKind = plainText(req.kind, roots, 60) || 'other'
  const reqStatus = plainText(req.status, roots, 40) || 'uncovered'
  const matchedBy = req.matchedBy ? plainText(req.matchedBy, roots, 60) : undefined
  const files = req.files
  const sortedFiles = [...new Set(files)].sort(compareText)
  const sortedSteps = [...new Set(req.steps)]
    .map((step) => plainText(step, roots, 120))
    .filter(Boolean)
    .sort(compareText)
    .slice(0, 80)
  const frontmatter = renderFrontmatter([
    ['type', 'Requirement'],
    ['title', `${reqId}: ${plainText(req.text, roots, 80)}`.trim()],
    ['description', describeRequirement(req, roots)],
    ['tags', ['requirement', reqKind, reqStatus]],
    ['requirement_id', reqId],
    ['requirement_kind', reqKind],
    ['acceptance_status', reqStatus],
    ['matched_by', matchedBy],
    ['files', sortedFiles],
    ['steps', sortedSteps],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])
  const lines: string[] = [frontmatter, `# ${codeSpan(reqId, roots)}`, '', text, '']
  lines.push('## Coverage', '')
  lines.push(`- Kind: ${inlineText(reqKind, roots, 60)}`)
  lines.push(`- Acceptance status: ${inlineText(reqStatus, roots, 60)}`)
  if (matchedBy) lines.push(`- Matched by: ${inlineText(matchedBy, roots, 60)}`)
  if (sortedSteps.length) {
    lines.push(`- Plan steps: ${sortedSteps.map((step) => inlineText(step, roots, 120)).join(', ')}`)
  }
  lines.push('')

  lines.push('## Implementing files', '')
  if (sortedFiles.length) {
    for (const file of sortedFiles) {
      const nodePath = nodePathById.get(file)
      lines.push(
        nodePath
          ? `* ${markdownLink(nodePath, codeSpan(file, roots, 160))}`
          : `* ${codeSpan(file, roots, 160)}`
      )
    }
  } else {
    lines.push('- No existing source file is mapped yet.')
  }
  lines.push('')

  const row = req.row
  const steps = row?.steps ?? []
  if (steps.length) {
    lines.push('## Evidence', '')
    for (const step of steps) {
      const heading = [step.planTitle, step.stepLabel || step.stepId, step.stepTitle]
        .filter(Boolean)
        .map((part) => inlineText(part, roots, 100))
        .join(' / ')
      lines.push(`### ${heading || 'Plan step'}`, '')
      if (step.stepStatus) lines.push(`- Step status: ${inlineText(step.stepStatus, roots, 60)}`)
      if (step.runId) lines.push(`- Run: ${codeSpan(step.runId, roots, 120)}`)
      if (step.runStatus) lines.push(`- Run status: ${inlineText(step.runStatus, roots, 60)}`)
      if (step.verifyId) lines.push(`- Verification: ${codeSpan(step.verifyId, roots, 120)}`)
      if (step.verificationStatus) {
        lines.push(`- Verification status: ${inlineText(step.verificationStatus, roots, 60)}`)
      }
      if (step.verificationSummary) {
        lines.push(`- Verification summary: ${inlineText(step.verificationSummary, roots, 500)}`)
      }
      if (step.gateStatus) lines.push(`- Gate status: ${inlineText(step.gateStatus, roots, 60)}`)
      if (step.checks.length) {
        const checks = step.checks
          .map((check) => `${inlineText(check.name, roots, 80)} (${check.status})`)
          .join(', ')
        lines.push(`- Checks: ${checks}`)
      }
      if (step.files.length) {
        lines.push(
          `- Step files: ${step.files.map((file) => codeSpan(file, roots, 160)).join(', ')}`
        )
      }
      if (step.screenshots.length) {
        lines.push(
          `- Screenshots: ${step.screenshots.map((name) => codeSpan(name, roots, 120)).join(', ')}`
        )
      }
      lines.push('')
    }
  }

  const walkthroughs = row?.walkthroughs ?? []
  if (walkthroughs.length) {
    lines.push('## Walkthroughs', '')
    for (const walkthrough of walkthroughs) {
      const title = inlineText(walkthrough.title || walkthrough.id, roots, 120)
      lines.push(
        `### ${title}`,
        '',
        `- Events: ${walkthrough.eventCount} · URLs: ${walkthrough.urlCount} · Frames: ${walkthrough.frames.length}`
      )
      const artifact = projectRelativePath(walkthrough.artifact, '') ?? ''
      if (artifact) lines.push(`- Artifact: ${codeSpan(artifact, roots, 200)}`)
      if (walkthrough.frames.length) {
        const frames = walkthrough.frames
          .slice(0, 20)
          .map((frame) => frame.name)
          .map((name) => codeSpan(name, roots, 80))
        lines.push(`- Frames: ${frames.join(', ')}${walkthrough.frames.length > 20 ? ', …' : ''}`)
      }
      for (const frame of walkthrough.frames.slice(0, 8)) {
        const detail = [frame.url, frame.title, frame.detail]
          .filter((part): part is string => Boolean(part && part.trim()))
          .map((part) => inlineText(part, roots, 160))
          .join(' — ')
        if (detail) lines.push(`- Frame ${frame.index}: ${detail}`)
      }
      lines.push('')
    }
  }

  if (row?.citation) {
    lines.push('## Citation', '', `- ${inlineText(row.citation, roots, 300)}`, '')
  }

  return lines.join('\n')
}

function renderModuleConcept(
  node: CodeGraph['nodes'][number],
  nodePathById: Map<string, string>,
  requirementPathById: Map<string, string>,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const description = `${node.language} module · ${node.loc} lines · ${
    node.requirements.length ? `${node.requirements.length} linked requirement(s)` : 'no linked requirements'
  }`
  const frontmatter = renderFrontmatter([
    ['type', 'Code Module'],
    ['title', plainText(node.id, roots, 240)],
    ['description', description],
    ['tags', ['code', node.language, `status:${node.status}`]],
    ['module_path', plainText(node.id, roots, 240)],
    ['language', node.language],
    ['loc', node.loc],
    ['acceptance_status', node.status],
    ['changed', node.changed],
    ['symbol_count', node.symbols.length],
    ['import_count', node.imports.length],
    ['imported_by_count', node.importedBy.length],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])
  const lines: string[] = [frontmatter, `# ${codeSpan(node.id, roots, 240)}`, '']
  lines.push('## Overview', '')
  lines.push(`- Language: ${inlineText(node.language, roots, 60)}`)
  lines.push(`- Lines: ${node.loc}`)
  lines.push(`- Directory: ${codeSpan(node.dir || '.', roots, 160)}`)
  lines.push(`- Acceptance status: ${inlineText(node.status, roots, 60)}`)
  lines.push(`- Changed by runner: ${node.changed ? 'yes' : 'no'}`)
  lines.push('')

  lines.push('## Symbols', '')
  if (node.symbols.length) {
    for (const symbol of node.symbols) lines.push(`- ${codeSpan(symbol, roots, 160)}`)
  } else {
    lines.push('- No top-level symbols detected.')
  }
  lines.push('')

  lines.push('## Imports', '')
  if (node.imports.length) {
    for (const id of node.imports) {
      const path = nodePathById.get(id)
      lines.push(path ? `* ${markdownLink(path, codeSpan(id, roots, 160))}` : `* ${codeSpan(id, roots, 160)}`)
    }
  } else {
    lines.push('- No internal imports.')
  }
  lines.push('')

  lines.push('## Imported by', '')
  if (node.importedBy.length) {
    for (const id of node.importedBy) {
      const path = nodePathById.get(id)
      lines.push(path ? `* ${markdownLink(path, codeSpan(id, roots, 160))}` : `* ${codeSpan(id, roots, 160)}`)
    }
  } else {
    lines.push('- No internal dependents.')
  }
  lines.push('')

  lines.push('## Requirements', '')
  if (node.requirements.length) {
    for (const id of node.requirements) {
      const path = requirementPathById.get(id)
      lines.push(path ? `* ${markdownLink(path, codeSpan(id, roots, 160))}` : `* ${codeSpan(id, roots, 160)}`)
    }
  } else {
    lines.push('- No requirements linked to this module.')
  }
  lines.push('')

  if (node.steps.length) {
    lines.push('## Plan steps', '')
    for (const step of node.steps) lines.push(`- ${inlineText(step, roots, 160)}`)
    lines.push('')
  }

  return lines.join('\n')
}

function renderQaConcept(
  run: QaRun,
  root: string,
  requirementPathById: Map<string, string>,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const title = plainText(run.title || run.id, roots, 100) || codeText(run.id, roots)
  const summary = blockText(run.summary, roots, MAX_SUMMARY)
  const verifiedAt = isoOrEmpty(run.finishedAt ?? run.createdAt)
  const frontmatter = renderFrontmatter([
    ['type', 'QA Run'],
    ['title', title],
    ['description', `${run.status} QA run · ${run.checks.length} checks · ${run.requirements.length} requirements`],
    ['tags', ['qa', run.status]],
    ['qa_run_id', run.id],
    ['qa_status', run.status],
    ['isolation', run.isolation ?? undefined],
    ['created_at', isoOrEmpty(run.createdAt) || undefined],
    ['started_at', isoOrEmpty(run.startedAt) || undefined],
    ['finished_at', isoOrEmpty(run.finishedAt) || undefined],
    [
      'verified',
      run.status === 'passed' && verifiedAt
        ? [{ by: 'process:smartide-qa', at: verifiedAt }]
        : undefined
    ],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])

  const lines: string[] = [frontmatter, `# QA run: ${inlineText(title, roots, 120)}`, '']
  lines.push('## Summary', '')
  if (summary) {
    lines.push(`- Status: ${inlineText(run.status, roots, 60)}`)
    if (run.isolation) lines.push(`- Isolation: ${inlineText(run.isolation, roots, 60)}`)
    if (run.createdAt) lines.push(`- Created: ${isoOrEmpty(run.createdAt)}`)
    if (run.finishedAt) lines.push(`- Finished: ${isoOrEmpty(run.finishedAt)}`)
    lines.push('', summary, '')
  } else {
    lines.push(`- Status: ${inlineText(run.status, roots, 60)}`)
    lines.push('- No summary was recorded.')
    lines.push('')
  }

  if (run.error) {
    lines.push('## Error', '', blockText(run.error, roots, 1200), '')
  }

  if (run.profile) {
    const profile = run.profile
    lines.push('## Profile', '')
    lines.push(`- Name: ${inlineText(profile.name, roots, 100)}`)
    if (profile.stacks.length) {
      lines.push(`- Stacks: ${profile.stacks.map((stack) => inlineText(stack, roots, 60)).join(', ')}`)
    }
    if (profile.packageManager) {
      lines.push(`- Package manager: ${inlineText(profile.packageManager, roots, 60)}`)
    }
    lines.push(`- UI capable: ${profile.uiCapable ? 'yes' : 'no'}`)
    if (profile.commands.length) {
      lines.push('', '### Commands', '')
      for (const command of profile.commands) {
        lines.push(
          `- **${inlineText(command.kind, roots, 40)}**: ${inlineText(command.title, roots, 100)} — ${codeSpan(command.command, roots, 240)}`
        )
      }
    }
    if (profile.notes.length) {
      lines.push('', '### Profile notes', '')
      for (const note of profile.notes) lines.push(`- ${inlineText(note, roots, 300)}`)
    }
    lines.push('')
  }

  lines.push('## Checks', '')
  if (run.checks.length) {
    for (const check of run.checks) {
      const parts = [
        `**${inlineText(check.title || check.id, roots, 120)}**`,
        `(${inlineText(check.kind, roots, 40)} · ${inlineText(check.status, roots, 40)})`
      ]
      if (check.detail) parts.push(`— ${inlineText(check.detail, roots, 400)}`)
      if (check.command) parts.push(`— ${codeSpan(check.command, roots, 200)}`)
      lines.push(`- ${parts.join(' ')}`)
    }
  } else {
    lines.push('- No checks were recorded.')
  }
  lines.push('')

  if (run.requirements.length) {
    lines.push('## Requirement results', '')
    for (const result of run.requirements) {
      const path = requirementPathById.get(result.requirementId)
      const idLabel = path
        ? markdownLink(path, codeSpan(result.requirementId, roots, 120))
        : codeSpan(result.requirementId, roots, 120)
      const parts = [idLabel, `— ${inlineText(result.status, roots, 40)}`]
      if (result.text) parts.push(`— ${inlineText(result.text, roots, 240)}`)
      lines.push(`* ${parts.join(' ')}`)
      if (result.evidence.length) {
        lines.push(
          `  - Evidence: ${result.evidence.map((item) => inlineText(item, roots, 240)).join('; ')}`
        )
      }
    }
    lines.push('')
  }

  if (run.audit) {
    const audit = run.audit
    lines.push('## UI audit', '')
    lines.push(`- Language: ${inlineText(audit.lang || 'unset', roots, 40)}`)
    lines.push(
      `- Images: ${audit.images} (${audit.imagesMissingAlt} missing alt)`
    )
    lines.push(`- Unlabeled inputs: ${audit.unlabeledInputs}`)
    lines.push(`- Unnamed buttons: ${audit.unnamedButtons}`)
    lines.push(`- Unnamed links: ${audit.unnamedLinks}`)
    lines.push(`- Headings: ${audit.h1Count} h1, ${audit.headingJumps} jumps`)
    lines.push(`- Landmarks: ${audit.landmarks} · Focusable elements: ${audit.focusable}`)
    lines.push(
      `- Overflow: desktop ${audit.desktopOverflow ? 'yes' : 'no'} · mobile ${audit.mobileOverflow ? 'yes' : 'no'}`
    )
    lines.push(`- Small tap targets: ${audit.smallTapTargets} · Tiny text: ${audit.tinyTextCount}`)
    lines.push('')
  }

  if (run.screenshots.length) {
    lines.push('## Screenshots', '')
    for (const name of run.screenshots) {
      const base = String(name ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
      if (base) lines.push(`- ${codeSpan(base, roots, 120)}`)
    }
    lines.push('')
  }

  const files: string[] = []
  for (const [label, reportPath] of [
    ['Markdown report', run.reportPath],
    ['HTML report', run.reportHtmlPath]
  ] as const) {
    if (!reportPath) continue
    const relative = projectRelativePath(reportPath, root)
    if (relative) files.push(`- ${label}: ${codeSpan(relative, roots, 240)}`)
  }
  if (run.fixRunId) files.push(`- Fix handoff run: ${codeSpan(run.fixRunId, roots, 120)}`)
  if (files.length) {
    lines.push('## Evidence files', '', ...files, '')
  }

  return lines.join('\n')
}

function renderMemoryConcept(
  entry: ProjectMemoryEntry,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const title = titleFromText(entry.text, roots, 80)
  const text = blockText(entry.text, roots, MAX_MEMORY_TEXT) || '(empty)'
  const createdAt = isoOrEmpty(entry.createdAt)
  const frontmatter = renderFrontmatter([
    ['type', 'Project Memory'],
    ['title', title],
    ['description', `${entry.kind} note from ${entry.source}`],
    ['tags', ['memory', entry.kind, entry.source]],
    ['memory_id', entry.id],
    ['memory_kind', entry.kind],
    ['memory_source', entry.source],
    ['created_at', createdAt || undefined],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])
  return [
    frontmatter,
    `# ${inlineText(`${entry.kind}: ${title}`, roots, 120)}`,
    '',
    text,
    '',
    '## Metadata',
    '',
    `- Kind: ${inlineText(entry.kind, roots, 40)}`,
    `- Source: ${inlineText(entry.source, roots, 40)}`,
    createdAt ? `- Created: ${createdAt}` : '- Created: unknown',
    ''
  ].join('\n')
}

function renderCodeGraphConcept(
  graph: CodeGraph,
  nodePathById: Map<string, string>,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const notes = graph.notes.map((note) => inlineText(note, roots, 300)).filter(Boolean)
  const edges = graph.edges.slice().sort((a, b) => {
    const left = `${a.from}->${a.to}`
    const right = `${b.from}->${b.to}`
    return compareText(left, right)
  })
  const shownEdges = edges.slice(0, MAX_EDGE_LINES)
  const frontmatter = renderFrontmatter([
    ['type', 'Code Graph'],
    ['title', 'Code graph'],
    ['description', `Import dependency graph for ${inlineText(graph.name, roots, 80)}`],
    ['tags', ['code-graph', 'architecture']],
    ['module_count', graph.stats.files],
    ['edge_count', graph.stats.edges],
    ['mapped_requirements', graph.stats.mappedRequirements],
    ['truncated', graph.truncated],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])
  const lines: string[] = [frontmatter, '# Code graph', '']
  lines.push('## Snapshot', '')
  lines.push(`- Modules: ${graph.stats.files}`)
  lines.push(`- Import edges: ${graph.stats.edges}`)
  lines.push(`- Mapped requirements: ${graph.stats.mappedRequirements}/${graph.requirements.length}`)
  const languages = Object.entries(graph.stats.languages).sort((a, b) => compareText(a[0], b[0]))
  if (languages.length) {
    lines.push(`- Languages: ${languages.map(([name, count]) => `${inlineText(name, roots, 40)} ${count}`).join(', ')}`)
  }
  lines.push(`- Partial graph: ${graph.truncated ? 'yes' : 'no'}`)
  lines.push('')

  if (notes.length) {
    lines.push('## Notes', '')
    for (const note of notes) lines.push(`- ${note}`)
    lines.push('')
  }

  lines.push('## Import edges', '')
  if (shownEdges.length) {
    for (const edge of shownEdges) {
      const fromPath = nodePathById.get(edge.from)
      const toPath = nodePathById.get(edge.to)
      const from = fromPath
        ? markdownLink(fromPath, codeSpan(edge.from, roots, 160))
        : codeSpan(edge.from, roots, 160)
      const to = toPath
        ? markdownLink(toPath, codeSpan(edge.to, roots, 160))
        : codeSpan(edge.to, roots, 160)
      lines.push(`* ${from} imports ${to}`)
    }
    if (edges.length > shownEdges.length) {
      lines.push(`* … ${edges.length - shownEdges.length} more edges omitted.`)
    }
  } else {
    lines.push('- No internal import edges were detected.')
  }
  lines.push('')
  return lines.join('\n')
}

function renderProjectConcept(
  projectName: string,
  graph: CodeGraph,
  matrix: AcceptanceMatrix | null | undefined,
  stats: KnowledgeBundleStats,
  notes: string[],
  designPath: string | null,
  roots: string[],
  generatedBy: string,
  generatedAt: string
): string {
  const frontmatter = renderFrontmatter([
    ['type', 'Project Overview'],
    ['title', projectName],
    ['description', 'SmartIDE knowledge bundle generated from the code graph, acceptance matrix, QA evidence and project memory.'],
    ['tags', ['smartide', 'project', 'knowledge-bundle']],
    [
      'sources',
      designPath && !designPath.startsWith('/') && !/^[A-Za-z]:\//.test(designPath) && !designPath.split('/').includes('..')
        ? [{ resource: designPath, title: 'Design document' }]
        : undefined
    ],
    ['generated', { by: generatedBy, at: generatedAt }]
  ])
  const lines: string[] = [frontmatter, `# ${inlineText(projectName, roots, 120)}`, '']
  lines.push(
    'This bundle packages repository structure, requirement coverage, QA evidence and project memory in the Open Knowledge Format (OKF).',
    ''
  )
  lines.push('## Snapshot', '')
  lines.push(`- Source modules: ${stats.modules}`)
  lines.push(`- Import edges: ${stats.edges}`)
  lines.push(
    `- Requirements: ${stats.requirements}${
      matrix ? ` · ${matrix.covered}/${matrix.total} covered · ${matrix.verified} verified` : ''
    }`
  )
  lines.push(`- QA runs: ${stats.qaRuns}`)
  lines.push(`- Project memory entries: ${stats.memory}`)
  if (designPath) lines.push(`- Design document: ${codeSpan(designPath, roots, 200)}`)
  lines.push('')
  if (notes.length) {
    lines.push('## Notes', '')
    for (const note of notes) lines.push(`- ${note}`)
    lines.push('')
  }
  lines.push('## Sections', '')
  lines.push('* [Code graph](/code-graph.md) - Module and import overview')
  lines.push('* [Bundle index](/index.md) - Full concept listing')
  lines.push('* [Bundle log](/log.md) - Chronological history')
  lines.push('')
  return lines.join('\n')
}

function renderIndex(
  projectName: string,
  graph: CodeGraph,
  requirements: BundleRequirement[],
  qaRuns: QaRun[],
  qaPaths: Map<string, string>,
  memory: ProjectMemoryEntry[],
  memoryPaths: Map<string, string>,
  nodePathById: Map<string, string>,
  roots: string[]
): string {
  const lines = [renderFrontmatter([['okf_version', OKF_VERSION]]), `# Knowledge bundle: ${inlineText(projectName, roots, 120)}`, '']
  lines.push('## Project', '')
  lines.push(`* [${inlineText(projectName, roots, 100)}](/project.md) - Project overview and bundle snapshot`)
  lines.push('* [Code graph](/code-graph.md) - Module dependencies and import edges')
  lines.push('* [Bundle log](/log.md) - Chronological history')
  lines.push('')

  lines.push(`## Modules (${graph.nodes.length})`, '')
  if (graph.nodes.length) {
    for (const node of graph.nodes.slice().sort((a, b) => compareText(a.id, b.id))) {
      const path = nodePathById.get(node.id)
      if (!path) continue
      lines.push(
        `* ${markdownLink(path, codeSpan(node.id, roots, 160))} - ${inlineText(node.language, roots, 40)}, ${node.loc} lines, ${inlineText(node.status, roots, 40)}`
      )
    }
  } else {
    lines.push('* No source modules were captured.')
  }
  lines.push('')

  lines.push(`## Requirements (${requirements.length})`, '')
  if (requirements.length) {
    for (const req of requirements) {
      lines.push(
        `* ${markdownLink(req.path, inlineText(`${req.id}: ${plainText(req.text, roots, 90)}`, roots, 140))} - ${describeRequirement(req, roots)}`
      )
    }
  } else {
    lines.push('* No requirements were captured.')
  }
  lines.push('')

  lines.push(`## QA evidence (${qaRuns.length})`, '')
  if (qaRuns.length) {
    for (const run of qaRuns) {
      const path = qaPaths.get(run.id)
      if (!path) continue
      lines.push(
        `* ${markdownLink(path, inlineText(run.title || run.id, roots, 120))} - ${inlineText(run.status, roots, 40)}`
      )
    }
  } else {
    lines.push('* No QA runs were recorded for this project.')
  }
  lines.push('')

  lines.push(`## Project memory (${memory.length})`, '')
  if (memory.length) {
    for (const entry of memory) {
      const path = memoryPaths.get(entry.id)
      if (!path) continue
      lines.push(
        `* ${markdownLink(path, inlineText(`${entry.kind}: ${plainText(entry.text, roots, 70)}`, roots, 120))} - ${inlineText(entry.source, roots, 40)} note`
      )
    }
  } else {
    lines.push('* No project memory entries were recorded.')
  }
  lines.push('')
  return lines.join('\n')
}

function renderLog(
  projectName: string,
  graph: CodeGraph,
  qaRuns: QaRun[],
  qaPaths: Map<string, string>,
  memory: ProjectMemoryEntry[],
  memoryPaths: Map<string, string>,
  stats: KnowledgeBundleStats,
  roots: string[],
  generatedAtMs: number
): string {
  interface LogEvent {
    at: number
    line: string
  }
  const events: LogEvent[] = []
  const add = (at: number, line: string): void => {
    if (Number.isFinite(at) && at > 0) events.push({ at, line })
  }
  add(
    generatedAtMs,
    `* **Bundle**: Exported knowledge bundle for ${inlineText(projectName, roots, 80)} (${stats.concepts} concepts).`
  )
  add(
    graph.generatedAt,
    `* **Code graph**: Indexed ${graph.stats.files} modules and ${graph.stats.edges} import edges.`
  )
  for (const run of qaRuns) {
    const path = qaPaths.get(run.id)
    if (!path) continue
    const at = run.finishedAt ?? run.startedAt ?? run.createdAt
    add(
      at,
      `* **QA run**: ${conceptLink(path, run.title || run.id, roots)} — ${inlineText(run.status, roots, 40)}.`
    )
  }
  for (const entry of memory) {
    const path = memoryPaths.get(entry.id)
    if (!path) continue
    add(
      entry.createdAt,
      `* **Memory**: ${conceptLink(path, `${entry.kind}: ${plainText(entry.text, roots, 60)}`, roots)}.`
    )
  }
  events.sort((a, b) => b.at - a.at)
  const byDate = new Map<string, string[]>()
  for (const event of events) {
    const date = new Date(event.at).toISOString().slice(0, 10)
    if (!byDate.has(date)) byDate.set(date, [])
    byDate.get(date)!.push(event.line)
  }
  const lines = ['# Knowledge bundle log', '']
  for (const date of [...byDate.keys()].sort((a, b) => compareText(b, a))) {
    lines.push(`## ${date}`, '')
    for (const line of byDate.get(date)!) lines.push(line)
    lines.push('')
  }
  return lines.join('\n')
}

export function generateKnowledgeBundle(input: KnowledgeBundleInput): KnowledgeBundleResult {
  const graph = input.graph
  const roots = [graph.root, ...(input.qaRuns ?? []).map((run) => run.root)].filter(
    (root): root is string => Boolean(root)
  )
  const projectName =
    plainText(input.projectName || graph.name || 'Project', roots, 100) || 'Project'
  const generatedAtMs =
    typeof input.generatedAt === 'number' && Number.isFinite(input.generatedAt)
      ? input.generatedAt
      : Date.now()
  const generatedAt = new Date(generatedAtMs).toISOString()
  const version = String(input.appVersion ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '')
  const generatedBy = `smartide/${version || '0.0.0'}`
  const notes: string[] = []

  const requirements = buildRequirements(graph, input.matrix)
  const usedRequirementSlugs = new Set<string>()
  const requirementPathById = new Map<string, string>()
  for (const req of requirements) {
    req.slug = uniqueSlug(req.id, usedRequirementSlugs)
    req.path = `requirements/${req.slug}.md`
    requirementPathById.set(req.id, req.path)
  }

  const sortedNodes = graph.nodes.slice().sort((a, b) => compareText(a.id, b.id))
  const usedNodeSlugs = new Set<string>()
  const nodePathById = new Map<string, string>()
  for (const node of sortedNodes) {
    const slug = uniqueSlug(node.id, usedNodeSlugs)
    nodePathById.set(node.id, `code/${slug}.md`)
  }

  const allRuns = (input.qaRuns ?? []).filter((run) =>
    graph.root ? sameProjectRoot(run.root, graph.root) : false
  )
  const sortedRuns = allRuns
    .slice()
    .sort(
      (a, b) =>
        (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt) ||
        compareText(a.id, b.id)
    )
  const qaRuns = sortedRuns.slice(0, MAX_QA_RUNS)
  if (sortedRuns.length > qaRuns.length) {
    notes.push(`QA evidence includes the ${MAX_QA_RUNS} most recent of ${sortedRuns.length} runs.`)
  }
  const usedQaSlugs = new Set<string>()
  const qaPaths = new Map<string, string>()
  for (const run of qaRuns) {
    qaPaths.set(run.id, `qa/${uniqueSlug(run.id, usedQaSlugs)}.md`)
  }

  const allMemory = input.memory ?? []
  const sortedMemory = allMemory
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt || compareText(a.id, b.id))
  const memory = sortedMemory.slice(-MAX_MEMORY_ENTRIES)
  if (sortedMemory.length > memory.length) {
    notes.push(
      `Project memory includes the ${MAX_MEMORY_ENTRIES} newest of ${sortedMemory.length} entries.`
    )
  }
  const memoryPaths = new Map<string, string>()
  const usedMemorySlugs = new Set<string>()
  for (const entry of memory) {
    memoryPaths.set(entry.id, `memory/${uniqueSlug(`${entry.kind}-${entry.id}`, usedMemorySlugs)}.md`)
  }

  const designPath = input.designPath
    ? projectRelativePath(input.designPath, graph.root)
    : null
  const allNotes = [
    ...graph.notes.map((note) => inlineText(note, roots, 300)).filter(Boolean),
    ...notes.map((note) => inlineText(note, roots, 300)).filter(Boolean)
  ]

  const files: KnowledgeBundleFile[] = []
  const statsBase = {
    modules: sortedNodes.length,
    requirements: requirements.length,
    qaRuns: qaRuns.length,
    memory: memory.length,
    edges: graph.edges.length
  }
  // Concept count is fixed before rendering the overview/log so their text is deterministic.
  const conceptCount =
    2 + sortedNodes.length + requirements.length + qaRuns.length + memory.length
  const stats: KnowledgeBundleStats = {
    ...statsBase,
    concepts: conceptCount,
    files: conceptCount + 2
  }

  for (const node of sortedNodes) {
    const path = nodePathById.get(node.id)!
    files.push({
      path,
      content: renderModuleConcept(
        node,
        nodePathById,
        requirementPathById,
        roots,
        generatedBy,
        generatedAt
      )
    })
  }
  for (const req of requirements) {
    files.push({
      path: req.path,
      content: renderRequirementConcept(req, nodePathById, roots, generatedBy, generatedAt)
    })
  }
  for (const run of qaRuns) {
    files.push({
      path: qaPaths.get(run.id)!,
      content: renderQaConcept(
        run,
        graph.root,
        requirementPathById,
        roots,
        generatedBy,
        generatedAt
      )
    })
  }
  for (const entry of memory) {
    files.push({
      path: memoryPaths.get(entry.id)!,
      content: renderMemoryConcept(entry, roots, generatedBy, generatedAt)
    })
  }
  files.push({
    path: 'project.md',
    content: renderProjectConcept(
      projectName,
      graph,
      input.matrix,
      stats,
      allNotes,
      designPath,
      roots,
      generatedBy,
      generatedAt
    )
  })
  files.push({
    path: 'code-graph.md',
    content: renderCodeGraphConcept(graph, nodePathById, roots, generatedBy, generatedAt)
  })
  files.push({
    path: 'index.md',
    content: renderIndex(
      projectName,
      graph,
      requirements,
      qaRuns,
      qaPaths,
      memory,
      memoryPaths,
      nodePathById,
      roots
    )
  })
  files.push({
    path: 'log.md',
    content: renderLog(
      projectName,
      graph,
      qaRuns,
      qaPaths,
      memory,
      memoryPaths,
      stats,
      roots,
      generatedAtMs
    )
  })

  return {
    generatedAt,
    project: projectName,
    stats,
    notes: allNotes,
    files
  }
}
