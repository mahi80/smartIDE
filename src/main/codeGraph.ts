import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  AcceptanceMatrix,
  CodeGraph,
  CodeGraphDiffLine,
  CodeGraphFileChange,
  CodeGraphFileChangeStatus,
  PlanInfo,
  RunInfo
} from '../shared/types'
import {
  assembleCodeGraph,
  codeLanguageOf,
  normalizePosixPath,
  type CodeFileRecord,
  type PlanStepHint
} from '../shared/codeGraphCore'
import { normalizeRequirementIds } from '../shared/plan'
import { gitBinary } from './binaries'
import { cleanChildEnv } from './childEnv'
import { isSecretName, PRIVATE_DIRS } from './project'

const execFileAsync = promisify(execFile)
const GIT_TIMEOUT_MS = 15_000
const MAX_DIFF_LINES = 140
const MAX_DIFF_LINE_LENGTH = 300
const MAX_GIT_BUFFER = 4 * 1024 * 1024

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

interface RepoStatusEntry {
  path: string
  oldPath?: string
  xy: string
}

function gitReadEnv(root: string): NodeJS.ProcessEnv {
  const base = cleanChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0' })
  const ceiling = [dirname(resolve(root)), base.GIT_CEILING_DIRECTORIES]
    .filter(Boolean)
    .join(delimiter)
  return { ...base, GIT_CEILING_DIRECTORIES: ceiling }
}

async function runGit(root: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      gitBinary(),
      ['-c', 'core.quotepath=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: root,
        env: gitReadEnv(root),
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: MAX_GIT_BUFFER
      }
    )
    return stdout
  } catch {
    return null
  }
}

export async function reviewDiff(root: string): Promise<string> {
  const args = ['--literal-pathspecs', 'diff', '--relative', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames']
  const names = await runGit(root, [...args, '--name-only', '-z', 'HEAD', '--', '.'])
  if (names === null) throw new Error('Cannot read a Git baseline. Use Review code for folders or repositories without a commit.')
  const paths = names.split('\0').filter((path) => codeLanguageOf(path) && !/[\x00-\x1f]/.test(path) &&
    !path.split('/').some((part) => isSecretName(part) || PRIVATE_DIRS.has(part.toLowerCase()) || SKIP_DIRS.has(part)))
  if (!paths.length) throw new Error('No tracked source changes against HEAD. Use Review code for untracked files or other languages.')
  const diff = await runGit(root, [...args, 'HEAD', '--', ...paths.slice(0, 20)])
  if (!diff?.trim()) throw new Error('Cannot preview this diff. Try reviewing a specific file with Review code.')
  const partial = paths.length > 20 || diff.length > 24_000
  return `Tracked source changes against HEAD only (no untracked files)${partial ? ' · partial diff' : ''}\n${diff.slice(0, 24_000)}`
}

function parsePorcelainV1Z(out: string): RepoStatusEntry[] {
  const entries: RepoStatusEntry[] = []
  const tokens = out.split('\0')
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index++]
    if (!token || token.length < 4) continue
    const xy = token.slice(0, 2)
    const path = token.slice(3)
    let oldPath: string | undefined
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      const previous = tokens[index++] ?? ''
      if (previous) oldPath = normalizePosixPath(previous)
    }
    if (!path) continue
    entries.push({ path: normalizePosixPath(path), oldPath, xy })
  }
  return entries
}

function repoChangeStatus(xy: string): CodeGraphFileChangeStatus {
  if (xy === '??') return 'untracked'
  if (xy.includes('U')) return 'conflict'
  const letter = xy[0] !== ' ' ? xy[0] : xy[1]
  switch (letter) {
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'added'
    case 'M':
    case 'T':
      return 'modified'
    default:
      return 'changed'
  }
}

function clampDiffLine(text: string): string {
  return text.length > MAX_DIFF_LINE_LENGTH
    ? `${text.slice(0, MAX_DIFF_LINE_LENGTH - 1)}…`
    : text
}

function parseUnifiedDiff(out: string): Pick<CodeGraphFileChange, 'added' | 'deleted' | 'lines' | 'truncated'> {
  const lines: CodeGraphDiffLine[] = []
  let added = 0
  let deleted = 0
  let truncated = false
  if (!out) return { added, deleted, lines, truncated }
  for (const raw of out.replace(/\r\n?/g, '\n').split('\n')) {
    if (
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode') ||
      raw.startsWith('deleted file mode') ||
      raw.startsWith('old mode') ||
      raw.startsWith('new mode') ||
      raw.startsWith('similarity index') ||
      raw.startsWith('dissimilarity index') ||
      raw.startsWith('rename from') ||
      raw.startsWith('rename to') ||
      raw.startsWith('copy from') ||
      raw.startsWith('copy to') ||
      raw.startsWith('Binary files ') ||
      raw.startsWith('\\ No newline')
    ) {
      continue
    }
    let item: CodeGraphDiffLine | null = null
    if (raw.startsWith('@@')) {
      item = { kind: 'hunk', text: clampDiffLine(raw) }
    } else if (raw.startsWith('+')) {
      added += 1
      item = { kind: 'add', text: clampDiffLine(raw.slice(1)) }
    } else if (raw.startsWith('-')) {
      deleted += 1
      item = { kind: 'del', text: clampDiffLine(raw.slice(1)) }
    } else if (raw.startsWith(' ')) {
      item = { kind: 'ctx', text: clampDiffLine(raw.slice(1)) }
    } else if (!raw) {
      continue
    }
    if (!item) continue
    if (lines.length >= MAX_DIFF_LINES) {
      truncated = true
      continue
    }
    lines.push(item)
  }
  return { added, deleted, lines, truncated }
}

async function readNewFileDiff(root: string, rel: string): Promise<Pick<CodeGraphFileChange, 'added' | 'deleted' | 'lines' | 'truncated'>> {
  const abs = join(root, rel.split('/').join(sep))
  const content = await readFile(abs, 'utf8').catch(() => null)
  if (content === null || content.includes('\u0000')) {
    return { added: 0, deleted: 0, lines: [], truncated: false }
  }
  const rawLines = content.replace(/\r\n?/g, '\n').split('\n')
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop()
  return {
    added: rawLines.length,
    deleted: 0,
    lines: rawLines.slice(0, MAX_DIFF_LINES).map((text) => ({ kind: 'add', text: clampDiffLine(text) })),
    truncated: rawLines.length > MAX_DIFF_LINES
  }
}

async function collectRepoChanges(root: string): Promise<Map<string, CodeGraphFileChange>> {
  const changes = new Map<string, CodeGraphFileChange>()
  const inside = await runGit(root, ['rev-parse', '--is-inside-work-tree'])
  if (inside?.trim() !== 'true') return changes
  const statusOut = await runGit(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (statusOut === null) return changes
  const entries = parsePorcelainV1Z(statusOut).filter((entry) => codeLanguageOf(entry.path))
  if (!entries.length) return changes
  const hasHead = (await runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) !== null
  for (const entry of entries) {
    const status = repoChangeStatus(entry.xy)
    const staged = entry.xy[0] !== ' ' && entry.xy[0] !== '?'
    let parsed: Pick<CodeGraphFileChange, 'added' | 'deleted' | 'lines' | 'truncated'>
    if (!hasHead && status !== 'deleted') {
      parsed = await readNewFileDiff(root, entry.path)
    } else if (status === 'untracked') {
      parsed = await readNewFileDiff(root, entry.path)
    } else {
      const args = ['diff', '--no-color', '--unified=3', '--find-renames', 'HEAD', '--', entry.path]
      if (entry.oldPath) args.push(entry.oldPath)
      const diffOut = await runGit(root, args)
      parsed = parseUnifiedDiff(diffOut ?? '')
      if (!diffOut && status !== 'deleted') {
        parsed = { added: 0, deleted: 0, lines: [], truncated: false }
      }
    }
    changes.set(entry.path, {
      status,
      staged,
      oldPath: entry.oldPath,
      ...parsed
    })
  }
  return changes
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
  const [allPaths, changes] = await Promise.all([
    collectSourcePaths(root),
    collectRepoChanges(root)
  ])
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
  const existingCount = files.length
  for (const [path, change] of changes) {
    if (change.status !== 'deleted') continue
    if (files.some((file) => file.path === path)) continue
    const language = codeLanguageOf(path)
    if (!language) continue
    files.push({ path, language, content: '', loc: 0 })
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
  for (const node of model.nodes) {
    const live = changes.get(node.id)
    if (!live) continue
    node.changed = true
    node.change = live
  }
  if (allPaths.length > existingCount) {
    model.truncated = true
    if (!model.notes.some((note) => note.includes('source files'))) {
      model.notes.push(`Graph shows ${existingCount} of ${allPaths.length} source files.`)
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
