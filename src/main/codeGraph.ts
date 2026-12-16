import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { AcceptanceMatrix, CodeGraph, PlanInfo, RunInfo } from '../shared/types'
import {
  assembleCodeGraph,
  codeLanguageOf,
  normalizePosixPath,
  type CodeFileRecord,
  type PlanStepHint
} from '../shared/codeGraphCore'
import { normalizeRequirementIds } from '../shared/plan'

const SKIP_DIRS = new Set([
  '.smartide',
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'out',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.idea',
  '.vscode',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.turbo',
  '.cache',
  'coverage',
  'vendor',
  'Pods',
  'site-packages',
  'release'
])

const MAX_SCAN_FILES = 6_000
const MAX_GRAPH_NODES = 320
const MAX_FILE_BYTES = 300_000

async function collectSourcePaths(root: string): Promise<string[]> {
  const found: string[] = []
  const stack = [root]
  let visited = 0
  while (stack.length && found.length < MAX_SCAN_FILES) {
    const dir = stack.pop()!
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        stack.push(join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      if (visited > MAX_SCAN_FILES * 4) return found
      if (entry.name.toLowerCase().includes('.min.')) continue
      const abs = join(dir, entry.name)
      const rel = normalizePosixPath(relative(root, abs))
      if (!codeLanguageOf(rel)) continue
      found.push(rel)
      if (found.length >= MAX_SCAN_FILES) break
    }
  }
  return found
}

function ownsCovers(owns: string, relPath: string): boolean {
  let clean = normalizePosixPath(String(owns ?? '').trim())
  clean = clean.replace(/\/?\*\*?$/, '').replace(/\/$/, '')
  if (!clean) return false
  if (clean.includes('*')) {
    const head = clean.split('*')[0].replace(/\/$/, '')
    return Boolean(head) && (relPath === head || relPath.startsWith(`${head}/`))
  }
  return relPath === clean || relPath.startsWith(`${clean}/`)
}

function prioritizePaths(
  paths: string[],
  plans: PlanInfo[],
  runs: RunInfo[],
  matrix: AcceptanceMatrix
): string[] {
  const exact = new Set<string>()
  const prefixes: string[] = []
  for (const run of runs) {
    for (const change of run.changedFiles) exact.add(normalizePosixPath(change.path))
  }
  for (const plan of plans) {
    for (const step of plan.steps) {
      for (const own of step.owns) {
        const clean = normalizePosixPath(own).replace(/\/?\*\*?$/, '').replace(/\/$/, '')
        if (clean && !clean.includes('*')) prefixes.push(clean)
      }
    }
  }
  for (const row of matrix.requirements) {
    for (const evidence of row.steps) {
      for (const file of evidence.files) exact.add(normalizePosixPath(file))
    }
  }
  const score = (path: string): number => {
    if (exact.has(path)) return 0
    if (prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return 1
    return 2
  }
  return [...paths].sort((a, b) => {
    const delta = score(a) - score(b)
    if (delta !== 0) return delta
    const depthA = a.split('/').length
    const depthB = b.split('/').length
    if (depthA !== depthB) return depthA - depthB
    return a.localeCompare(b)
  })
}

export async function buildCodeGraphView(
  requestedRoot: unknown,
  matrix: AcceptanceMatrix,
  plans: PlanInfo[],
  runs: RunInfo[]
): Promise<CodeGraph> {
  const rawRoot = String(requestedRoot ?? '').trim()
  if (!rawRoot) throw new Error('Open a project folder before building the code graph.')
  const root = resolve(rawRoot)
  const info = await stat(root).catch(() => null)
  if (!info?.isDirectory()) {
    throw new Error('Open a project folder before building the code graph.')
  }
  const allPaths = await collectSourcePaths(root)
  const ordered = prioritizePaths(allPaths, plans, runs, matrix)
  const selected = ordered.slice(0, MAX_GRAPH_NODES)
  const files: CodeFileRecord[] = []
  for (const rel of selected) {
    const abs = join(root, rel.split('/').join(sep))
    const fileInfo = await stat(abs).catch(() => null)
    if (!fileInfo?.isFile() || fileInfo.size > MAX_FILE_BYTES) continue
    const content = await readFile(abs, 'utf8').catch(() => null)
    if (content === null || content.includes('\u0000')) continue
    const language = codeLanguageOf(rel)
    if (!language) continue
    files.push({
      path: rel,
      language,
      content,
      loc: content.split('\n').length
    })
  }
  const planSteps: PlanStepHint[] = plans.flatMap((plan) =>
    plan.steps.map((step) => ({
      id: step.id,
      label: step.label || step.id,
      requirements: normalizeRequirementIds(step.requirements),
      owns: step.owns ?? [],
      status: step.status
    }))
  )
  const changedFiles = runs.flatMap((run) => run.changedFiles.map((change) => change.path))
  const model = assembleCodeGraph({
    files,
    requirements: matrix.requirements,
    planSteps,
    changedFiles,
    maxNodes: MAX_GRAPH_NODES
  })
  if (allPaths.length > files.length) {
    model.truncated = true
    if (!model.notes.some((note) => note.includes('source files'))) {
      model.notes.push(`Graph shows ${files.length} of ${allPaths.length} source files.`)
    }
  }
  if (!files.length) {
    model.notes.push('No supported source files were found (JS, TS, Python or Java).')
  }
  return {
    root,
    name: basename(root),
    generatedAt: Date.now(),
    ...model
  }
}
