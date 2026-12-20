import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { app } from 'electron'
import { IPC } from '../shared/ipc'
import {
  buildQaFixTask,
  buildUiQaChecks,
  deriveQaStatus,
  detectQaProfile,
  mapQaRequirements,
  redactQaText,
  renderQaReportHtml,
  renderQaReportMarkdown,
  stripAnsiText,
  summarizeQaRun,
  truncateQaOutput,
  withIsolatedPort,
  type QaFile
} from '../shared/qaCore.ts'
import type {
  DemoRecipe,
  DesignRequirement,
  QaCheck,
  QaEvent,
  QaIsolation,
  QaProfile,
  QaRun,
  RunInfo,
  VerifyReport
} from '../shared/types.ts'
import { parseDesignRequirements } from './acceptanceCore.ts'
import { cleanChildEnv } from './childEnv.ts'
import { detectDemoRecipe } from './demoCore.ts'
import {
  gitAddWorktree,
  gitDeleteBranch,
  gitHasCommits,
  gitIsRepo,
  gitRemoveWorktree,
  gitStatus
} from './git.ts'
import { logError, logLine } from './log.ts'
import { killProcessTree } from './processTree.ts'
import { PRIVATE_DIRS, isSecretName } from './project.ts'
import type { RunManager } from './runs.ts'
import { verifyArtifactsDir } from './verifier.ts'

const MAX_CONCURRENT = 2
const MAX_COLLECTED_FILES = 120
const MAX_COPY_FILES = 20_000
const MAX_COPY_BYTES = 1024 * 1024 * 1024
const MAX_QA_OUTPUT = 12_000

const COMMAND_TIMEOUTS: Record<string, number> = {
  test: 300_000,
  typecheck: 180_000,
  lint: 180_000,
  build: 300_000
}

const COPY_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '.tox',
  '.nox',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '__pycache__',
  '.smartide',
  '.cache',
  'target',
  '.parcel-cache',
  '.svelte-kit',
  '.angular',
  '.pnpm-store'
])

const LINK_DEPENDENCY_NAMES = new Set(['node_modules', '.venv', 'venv'])

const ROOT_CONTENT_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements-test.txt',
  'requirements.in',
  'pipfile',
  'setup.cfg',
  'pytest.ini',
  'tox.ini',
  'ruff.toml',
  '.ruff.toml',
  'mypy.ini',
  'setup.py',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'index.html',
  'vite.config.ts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'next.config.js',
  'next.config.mjs',
  'next.config.ts',
  'tailwind.config.js',
  'tailwind.config.ts',
  'conftest.py',
  'main.py',
  'app.py',
  'server.py'
])

const ROOT_MARKER_FILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'tsconfig.json'
])

const TEST_FILE_NAME = /(^|[./\\])([^/\\]+\.(test|spec)\.[cm]?[jt]sx?|test_[^/\\]+\.py|[^/\\]+_test\.py)$/i

const PROJECT_DESIGN_FILES = [
  'design.md',
  'DESIGN.md',
  'PRD.md',
  'prd.md',
  'SPEC.md',
  'spec.md',
  'docs/design.md',
  'docs/PRD.md',
  'docs/prd.md',
  'docs/requirements.md'
]

export interface QaVerifier {
  verify(job: {
    id: string
    root: string
    dir: string
    signal?: AbortSignal
    audit?: boolean
    port?: number
    recipe?: DemoRecipe | null
    startTimeoutMs?: number
  }): Promise<VerifyReport | null>
}

export type QaSend = (channel: string, ...args: unknown[]) => void

interface QaRecord {
  run: QaRun
  controller: AbortController
  child: ChildProcess | null
  workDir: string | null
  repoRoot: string | null
  branch: string | null
  links: string[]
}

interface CommandResult {
  status: 'passed' | 'failed'
  detail: string
  output: string
  durationMs: number
  cancelled: boolean
}

class CancelledError extends Error {
  constructor() {
    super('QA run cancelled.')
    this.name = 'CancelledError'
  }
}

function snapshotRun(run: QaRun): QaRun {
  return JSON.parse(JSON.stringify(run)) as QaRun
}

function qaRoot(): string {
  return join(app.getPath('userData'), 'qa')
}

function qaDirectory(id: string): string {
  return join(qaRoot(), id)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function pathExists(target: string): Promise<boolean> {
  return lstat(target)
    .then(() => true)
    .catch(() => false)
}

async function removeSymlinkOnly(target: string): Promise<void> {
  try {
    const info = await lstat(target)
    if (!info.isSymbolicLink()) return
    if (process.platform === 'win32') {
      try {
        await unlink(target)
      } catch {
        await rmdir(target)
      }
    } else {
      await unlink(target)
    }
  } catch {
    /* link already gone */
  }
}

async function removeTreeSafely(target: string): Promise<void> {
  let info
  try {
    info = await lstat(target)
  } catch {
    return
  }
  if (info.isSymbolicLink()) {
    await removeSymlinkOnly(target)
    return
  }
  if (info.isDirectory()) {
    const entries = await readdir(target).catch(() => [] as string[])
    for (const entry of entries) await removeTreeSafely(join(target, entry))
    try {
      await rmdir(target)
    } catch {
      try {
        await rmdir(target)
      } catch {
        /* best effort */
      }
    }
    return
  }
  try {
    await unlink(target)
  } catch {
    /* best effort */
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer()
    server.unref()
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      server.close(() => {
        if (port >= 1024 && port <= 65535) resolvePort(port)
        else rejectPort(new Error('Could not allocate a local port for the QA browser check.'))
      })
    })
  })
}

function testFileName(name: string): boolean {
  return TEST_FILE_NAME.test(name) || /^(test_.+|.+_test)\.py$/i.test(name)
}

export async function collectQaFiles(root: string): Promise<QaFile[]> {
  const files: QaFile[] = []
  const seen = new Set<string>()
  const add = (name: string, content?: string): void => {
    const normalized = name.replace(/\\/g, '/')
    const key = normalized.toLowerCase()
    if (seen.has(key) || files.length >= MAX_COLLECTED_FILES) return
    seen.add(key)
    files.push(content === undefined ? { name: normalized } : { name: normalized, content })
  }
  const readCapped = (absolute: string): Promise<string> =>
    readFile(absolute, 'utf8')
      .then((text) => text.slice(0, 64_000))
      .catch(() => '')

  const walk = async (relDir: string, depth: number): Promise<void> => {
    if (files.length >= MAX_COLLECTED_FILES) return
    const absolute = join(root, relDir)
    const entries = await readdir(absolute, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (files.length >= MAX_COLLECTED_FILES) return
      if (entry.isSymbolicLink()) continue
      const rel = `${relDir}/${entry.name}`
      const lower = entry.name.toLowerCase()
      if (entry.isDirectory()) {
        if (COPY_SKIP_DIRS.has(lower)) continue
        if (lower === 'tests' || lower === 'test') {
          add(`${rel}/`)
          continue
        }
        if (depth > 0) await walk(rel, depth - 1)
        continue
      }
      if (!entry.isFile()) continue
      const normalizedRel = rel.toLowerCase()
      if (
        lower === 'package.json' ||
        normalizedRel === 'app/main.py' ||
        normalizedRel === 'src/main.py'
      ) {
        add(rel)
      } else if (lower === 'pytest.ini' || lower === 'conftest.py') add(rel)
      else if (testFileName(entry.name)) add(rel)
    }
  }

  const top = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of top) {
    if (entry.isSymbolicLink()) continue
    const lower = entry.name.toLowerCase()
    if (entry.isFile()) {
      if (ROOT_CONTENT_FILES.has(lower)) {
        add(entry.name, await readCapped(join(root, entry.name)))
      } else if (ROOT_MARKER_FILES.has(lower)) {
        add(entry.name)
      } else if (testFileName(entry.name)) {
        add(entry.name)
      }
      continue
    }
    if (!entry.isDirectory()) continue
    if (COPY_SKIP_DIRS.has(lower)) continue
    if (lower === 'tests' || lower === 'test') {
      add(`${entry.name}/`)
      continue
    }
    await walk(entry.name, 1)
  }
  return files
}

async function readProjectDesignDoc(root: string): Promise<{ path: string; text: string }> {
  for (const relative of PROJECT_DESIGN_FILES) {
    const absolute = join(root, relative)
    try {
      const info = await stat(absolute)
      if (!info.isFile() || info.size <= 0) continue
      const text = await readFile(absolute, 'utf8')
      if (text.trim()) return { path: absolute, text: text.slice(0, 200_000) }
    } catch {
      /* try next candidate */
    }
  }
  return { path: '', text: '' }
}

function detectQaRecipe(files: QaFile[], designText: string): DemoRecipe | null {
  const primary = detectDemoRecipe(files, designText)
  if (!primary) return null
  if (primary.kind === 'docker' || primary.kind === 'compose') {
    const localFiles = files.filter((file) => {
      const name = file.name.replace(/\\/g, '/').toLowerCase()
      return !/^(docker-)?compose\.ya?ml$/.test(name) && name !== 'dockerfile'
    })
    const local = detectDemoRecipe(localFiles, '')
    if (local) return local
    if (localFiles.some((file) => file.name.toLowerCase() === 'index.html')) return null
  }
  return primary
}

async function copyProjectSnapshot(
  source: string,
  destination: string,
  signal: AbortSignal,
  budget = { files: 0, bytes: 0 }
): Promise<void> {
  if (signal.aborted) throw new CancelledError()
  await mkdir(destination, { recursive: true })
  const entries = await readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    if (signal.aborted) throw new CancelledError()
    if (entry.isSymbolicLink()) continue
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) {
      const lower = entry.name.toLowerCase()
      if (COPY_SKIP_DIRS.has(lower) || PRIVATE_DIRS.has(lower)) continue
      await copyProjectSnapshot(from, to, signal, budget)
      continue
    }
    if (!entry.isFile()) continue
    if (isSecretName(entry.name)) continue
    const info = await stat(from).catch(() => null)
    if (!info || !info.isFile()) continue
    budget.files += 1
    budget.bytes += info.size
    if (budget.files > MAX_COPY_FILES || budget.bytes > MAX_COPY_BYTES) {
      throw new Error(
        'Project is too large to snapshot for QA (limit: 20,000 files or 1 GB, excluding dependency and build folders).'
      )
    }
    await copyFile(from, to)
  }
}

async function linkDependencies(
  sourceRoot: string,
  workDir: string,
  record: QaRecord
): Promise<void> {
  const found: string[] = []
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    if (found.length >= 8) return
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (found.length >= 8) return
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const lower = entry.name.toLowerCase()
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (LINK_DEPENDENCY_NAMES.has(lower)) {
        found.push(childRel)
        continue
      }
      if (COPY_SKIP_DIRS.has(lower) || depth <= 0) continue
      await walk(join(dir, entry.name), childRel, depth - 1)
    }
  }
  await walk(sourceRoot, '', 2)
  for (const rel of found) {
    const source = join(sourceRoot, rel)
    const destination = join(workDir, rel)
    if (await pathExists(destination)) continue
    try {
      await mkdir(dirname(destination), { recursive: true })
      await symlink(source, destination, process.platform === 'win32' ? 'junction' : 'dir')
      record.links.push(destination)
    } catch (error) {
      logError('qa link dependencies', error)
    }
  }
}

function runShellCommand(
  dir: string,
  command: string,
  timeoutMs: number,
  signal: AbortSignal,
  cacheDir: string,
  record: QaRecord
): Promise<CommandResult> {
  return new Promise((resolveCommand) => {
    if (signal.aborted) {
      resolveCommand({ status: 'failed', detail: 'Cancelled.', output: '', durationMs: 0, cancelled: true })
      return
    }
    const started = Date.now()
    const env = cleanChildEnv(process.env, {
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      CI: '1',
      BROWSER: 'none',
      GIT_TERMINAL_PROMPT: '0',
      NEXT_TELEMETRY_DISABLED: '1',
      npm_config_cache: join(cacheDir, 'npm'),
      PIP_CACHE_DIR: join(cacheDir, 'pip'),
      XDG_CACHE_HOME: join(cacheDir, 'xdg')
    })
    let child: ChildProcess
    try {
      child =
        process.platform === 'win32'
          ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
              cwd: dir,
              env,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true
            })
          : spawn(process.env.SHELL || '/bin/sh', ['-lc', command], {
              cwd: dir,
              env,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              detached: true
            })
    } catch (error) {
      resolveCommand({
        status: 'failed',
        detail: `Could not start command: ${errorMessage(error)}`,
        output: '',
        durationMs: Date.now() - started,
        cancelled: false
      })
      return
    }
    record.child = child
    let raw = ''
    let settled = false
    let timedOut = false
    let cancelled = false
    let spawnError: string | null = null
    const append = (chunk: Buffer): void => {
      raw += stripAnsiText(chunk.toString('utf8'))
      if (raw.length > 200_000) raw = raw.slice(-180_000)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)

    const finish = (code: number | null, exitSignal: NodeJS.Signals | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (record.child === child) record.child = null
      const durationMs = Date.now() - started
      const seconds = Math.max(1, Math.round(durationMs / 1000))
      let status: 'passed' | 'failed' = 'passed'
      let detail: string
      if (cancelled) {
        status = 'failed'
        detail = 'Cancelled.'
      } else if (timedOut) {
        status = 'failed'
        detail = `Timed out after ${Math.round(timeoutMs / 1000)}s.`
      } else if (spawnError) {
        status = 'failed'
        detail = `Could not start command: ${spawnError}`
      } else if (code === 0) {
        detail = `Passed in ${seconds}s.`
      } else {
        status = 'failed'
        detail = `Exited with code ${code ?? 'null'}${exitSignal ? ` (${exitSignal})` : ''} after ${seconds}s.`
      }
      resolveCommand({
        status,
        detail,
        output: truncateQaOutput(raw, MAX_QA_OUTPUT),
        durationMs,
        cancelled
      })
    }
    const onAbort = (): void => {
      cancelled = true
      killProcessTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
    }, timeoutMs)
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      spawnError = errorMessage(error)
      finish(null, null)
    })
    child.on('close', (code, exitSignal) => finish(code, exitSignal))
  })
}

export class QaManager {
  private readonly records = new Map<string, QaRecord>()
  private queue: string[] = []
  private activeCount = 0
  private readonly ready: Promise<void>

  constructor(
    private readonly send: QaSend,
    private readonly verifier: QaVerifier,
    private readonly runManager: RunManager | null
  ) {
    this.ready = this.initialize()
  }

  private async initialize(): Promise<void> {
    await this.sweepStaleWorkspaces()
    await this.loadPersisted()
  }

  private async sweepStaleWorkspaces(): Promise<void> {
    const entries = await readdir(qaRoot(), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      await removeTreeSafely(join(qaRoot(), entry.name, 'work'))
    }
  }

  private async loadPersisted(): Promise<void> {
    const entries = await readdir(qaRoot(), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-z0-9]+$/i.test(entry.name)) continue
      const raw = await readFile(join(qaRoot(), entry.name, 'run.json'), 'utf8').catch(() => '')
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw) as QaRun
        if (!parsed || parsed.id !== entry.name || typeof parsed.root !== 'string') continue
        if (this.records.has(parsed.id)) continue
        if (parsed.status === 'queued' || parsed.status === 'running') {
          parsed.status = 'error'
          parsed.error = 'The QA run was interrupted when SmartIDE closed.'
          parsed.finishedAt = parsed.finishedAt ?? Date.now()
          parsed.summary = summarizeQaRun(parsed)
        }
        this.records.set(parsed.id, {
          run: parsed,
          controller: new AbortController(),
          child: null,
          workDir: null,
          repoRoot: null,
          branch: null,
          links: []
        })
      } catch {
        /* ignore corrupt records */
      }
    }
  }

  private emit(run: QaRun): void {
    const event: QaEvent = { type: 'status', run: snapshotRun(run) }
    this.send(IPC.qaEvent, event)
  }

  async list(): Promise<QaRun[]> {
    await this.ready
    return [...this.records.values()]
      .map((record) => snapshotRun(record.run))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  async start(rootInput: string): Promise<QaRun> {
    await this.ready
    const root = resolve(String(rootInput ?? '').trim() || '.')
    if (!String(rootInput ?? '').trim()) throw new Error('Choose a project folder first.')
    let info
    try {
      info = await stat(root)
    } catch {
      throw new Error('That project folder does not exist.')
    }
    if (!info.isDirectory()) throw new Error('Choose a project folder, not a file.')

    const id = `q${Date.now().toString(36)}${randomBytes(3).toString('hex')}`
    const run: QaRun = {
      id,
      title: basename(root) || root,
      root,
      status: 'queued',
      isolation: null,
      profile: null,
      requirements: [],
      checks: [],
      audit: null,
      screenshots: [],
      verifyId: null,
      reportPath: null,
      reportHtmlPath: null,
      summary: 'Queued…',
      error: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      fixRunId: null
    }
    this.records.set(id, {
      run,
      controller: new AbortController(),
      child: null,
      workDir: null,
      repoRoot: null,
      branch: null,
      links: []
    })
    this.queue.push(id)
    this.emit(run)
    this.pump()
    return snapshotRun(run)
  }

  async cancel(idInput: string): Promise<QaRun | null> {
    await this.ready
    const id = String(idInput ?? '')
    const record = this.records.get(id)
    if (!record) return null
    const { run } = record
    if (run.status === 'queued') {
      record.controller.abort()
      this.queue = this.queue.filter((queued) => queued !== id)
      run.status = 'cancelled'
      run.finishedAt = Date.now()
      run.summary = summarizeQaRun(run)
      this.emit(run)
      return snapshotRun(run)
    }
    if (run.status === 'running') {
      record.controller.abort()
      if (record.child) killProcessTree(record.child)
    }
    return snapshotRun(run)
  }

  async fixHandoff(idInput: string): Promise<QaRun> {
    await this.ready
    const record = this.records.get(String(idInput ?? ''))
    if (!record) throw new Error('QA run not found.')
    const { run } = record
    if (run.fixRunId) return snapshotRun(run)
    if (run.status !== 'failed' && run.status !== 'error') {
      throw new Error('Only failed QA runs can be handed off for fixes.')
    }
    if (!this.runManager) throw new Error('Runs are not ready.')
    const task = buildQaFixTask(run)
    let created: RunInfo
    try {
      created = await this.runManager.create({
        task,
        root: run.root,
        title: `Fix QA failures: ${run.title}`,
        verify: true,
        autoApprove: false
      })
    } catch (error) {
      const message = errorMessage(error)
      if (/Git repository|initial commit/i.test(message)) {
        throw new Error(
          `QA ran without requiring Git, but fix handoff creates an isolated Git worktree. ${message}`
        )
      }
      throw new Error(message)
    }
    run.fixRunId = created.id
    try {
      await this.writeEvidence(record)
    } catch (error) {
      logError('qa evidence handoff', error)
    }
    this.emit(run)
    return snapshotRun(run)
  }

  async image(idInput: string, nameInput: string): Promise<string | null> {
    await this.ready
    const id = String(idInput ?? '')
    const name = String(nameInput ?? '')
    if (!/^[a-z0-9]+$/i.test(id) || !/^[a-z0-9][a-z0-9._-]*\.png$/i.test(name)) return null
    const record = this.records.get(id)
    if (!record || !record.run.screenshots.includes(name)) return null
    const candidates = [join(verifyArtifactsDir(id), name)]
    if (record.run.reportPath) candidates.push(join(dirname(record.run.reportPath), name))
    candidates.push(join(qaDirectory(id), name))
    for (const candidate of candidates) {
      try {
        const data = await readFile(candidate)
        return `data:image/png;base64,${data.toString('base64')}`
      } catch {
        /* try next location */
      }
    }
    return null
  }

  dispose(): void {
    for (const record of this.records.values()) {
      record.controller.abort()
      if (record.child) killProcessTree(record.child)
    }
    this.queue = []
  }

  private pump(): void {
    while (this.activeCount < MAX_CONCURRENT && this.queue.length) {
      const id = this.queue.shift() as string
      const record = this.records.get(id)
      if (!record || record.run.status !== 'queued') continue
      this.activeCount += 1
      void this.runRecord(record)
        .catch((error) => logError('qa', error))
        .finally(() => {
          this.activeCount -= 1
          this.pump()
        })
    }
  }

  private async runRecord(record: QaRecord): Promise<void> {
    const { run } = record
    const signal = record.controller.signal
    if (signal.aborted) {
      run.status = 'cancelled'
      run.finishedAt = Date.now()
      run.summary = summarizeQaRun(run)
      this.emit(run)
      return
    }
    const qaDir = qaDirectory(run.id)
    const cacheDir = join(qaDir, 'cache')
    let designRequirements: DesignRequirement[] = []
    let runError: string | null = null

    run.status = 'running'
    run.startedAt = Date.now()
    run.summary = 'Preparing the isolated QA workspace…'
    this.emit(run)

    try {
      logLine('qa', `start id=${run.id} root=${run.root}`)
      const files = await collectQaFiles(run.root)
      if (signal.aborted) throw new CancelledError()
      const design = await readProjectDesignDoc(run.root)
      designRequirements = parseDesignRequirements(design.text)
      const recipe = detectQaRecipe(files, design.text)
      const profile = detectQaProfile({ root: run.root, name: run.title, files, recipe })
      await mkdir(cacheDir, { recursive: true })
      await this.prepareWorkspace(record, profile, signal)
      run.profile = profile
      run.isolation = record.run.isolation
      run.checks = profile.commands.map((command) => ({
        id: command.id,
        kind: command.kind,
        title: command.title,
        command: command.command,
        status: 'pending',
        detail: 'Not started.',
        output: '',
        durationMs: null
      }))
      if (profile.uiCapable) {
        run.checks.push(
          {
            id: 'ui',
            kind: 'ui',
            title: 'Browser smoke flow',
            command: profile.appRecipe?.command ?? 'static preview (built-in server)',
            status: 'pending',
            detail: 'Not started.',
            output: '',
            durationMs: null
          },
          {
            id: 'a11y',
            kind: 'accessibility',
            title: 'Accessibility basics',
            command: null,
            status: 'pending',
            detail: 'Waiting for the browser audit.',
            output: '',
            durationMs: null
          },
          {
            id: 'responsive',
            kind: 'responsive',
            title: 'Responsive layout',
            command: null,
            status: 'pending',
            detail: 'Waiting for the browser audit.',
            output: '',
            durationMs: null
          }
        )
      }
      run.summary = summarizeQaRun(run)
      this.emit(run)

      if (!profile.commands.length && !profile.uiCapable) {
        throw new Error(
          profile.notes[0] ||
            'No runnable tests, build/typecheck/lint script, or web entry point were detected in this folder.'
        )
      }

      const workDir = record.workDir as string
      for (const command of profile.commands) {
        if (signal.aborted) throw new CancelledError()
        const check = run.checks.find((item) => item.id === command.id)
        if (!check) continue
        check.status = 'running'
        check.detail = `Running \`${command.command}\`…`
        run.summary = summarizeQaRun(run)
        this.emit(run)
        const result = await runShellCommand(
          workDir,
          command.command,
          COMMAND_TIMEOUTS[command.kind] ?? 240_000,
          signal,
          cacheDir,
          record
        )
        if (result.cancelled || signal.aborted) {
          check.status = 'skipped'
          check.detail = 'Cancelled.'
          check.durationMs = result.durationMs
          throw new CancelledError()
        }
        check.status = result.status
        check.detail = result.detail
        check.output = result.output
        check.durationMs = result.durationMs
        run.summary = summarizeQaRun(run)
        this.emit(run)
      }

      if (profile.uiCapable) {
        if (signal.aborted) throw new CancelledError()
        const port = await freePort()
        let verifyRecipe: DemoRecipe | null = null
        let verifyPort: number | undefined
        if (profile.appRecipe) {
          if (profile.appRecipe.kind === 'compose') {
            verifyRecipe = profile.appRecipe
          } else {
            const isolated = withIsolatedPort(profile.appRecipe, files, port) ?? profile.appRecipe
            verifyRecipe = isolated
            verifyPort =
              isolated.port === port && isolated.url === `http://127.0.0.1:${port}` ? port : undefined
          }
        } else {
          verifyPort = port
        }
        const uiCheck = run.checks.find((item) => item.id === 'ui')
        if (uiCheck) {
          uiCheck.status = 'running'
          uiCheck.command = verifyRecipe?.command ?? 'static preview (built-in server)'
          uiCheck.detail = 'Starting the app and running browser checks…'
        }
        run.summary = summarizeQaRun(run)
        this.emit(run)
        const report = await this.verifier.verify({
          id: run.id,
          root: run.root,
          dir: workDir,
          audit: true,
          port: verifyPort,
          recipe: verifyRecipe,
          startTimeoutMs: 120_000,
          signal
        })
        if (signal.aborted) throw new CancelledError()
        const uiChecks: QaCheck[] = report
          ? buildUiQaChecks(report)
          : [
              {
                id: 'ui',
                kind: 'ui',
                title: 'Browser smoke flow',
                command: uiCheck?.command ?? null,
                status: 'skipped',
                detail: 'No runnable web recipe or index.html was found in the isolated workspace.',
                output: '',
                durationMs: null
              },
              {
                id: 'a11y',
                kind: 'accessibility',
                title: 'Accessibility basics',
                command: null,
                status: 'skipped',
                detail: 'Browser audit did not run.',
                output: '',
                durationMs: null
              },
              {
                id: 'responsive',
                kind: 'responsive',
                title: 'Responsive layout',
                command: null,
                status: 'skipped',
                detail: 'Browser audit did not run.',
                output: '',
                durationMs: null
              }
            ]
        run.checks = run.checks.filter((item) => !['ui', 'a11y', 'responsive'].includes(item.id)).concat(uiChecks)
        if (report) {
          run.verifyId = run.id
          run.audit = report.audit ?? null
          run.screenshots = [...report.screenshots]
        }
        run.summary = summarizeQaRun(run)
        this.emit(run)
      }
      logLine('qa', `checks done id=${run.id}`)
    } catch (error) {
      if (signal.aborted || error instanceof CancelledError) {
        /* finalized below as cancelled */
      } else {
        runError = errorMessage(error)
        logError('qa', error)
      }
    } finally {
      const cancelled = signal.aborted
      if (cancelled) {
        run.status = 'cancelled'
        run.error = null
        for (const check of run.checks) {
          if (check.status === 'pending' || check.status === 'running') {
            check.status = 'skipped'
            check.detail = 'Cancelled.'
          }
        }
      } else if (runError) {
        run.status = 'error'
        run.error = redactQaText(runError)
      } else {
        run.status = deriveQaStatus(run.checks)
        if (run.status === 'error' && !run.error) {
          run.error = 'No QA checks could be executed.'
        }
      }
      if (designRequirements.length && !run.requirements.length) {
        run.requirements = mapQaRequirements(designRequirements, run.checks)
      }
      run.finishedAt = Date.now()
      run.summary = summarizeQaRun(run)
      try {
        await this.writeEvidence(record)
      } catch (error) {
        logError('qa evidence', error)
        const message = `Evidence report could not be written: ${redactQaText(errorMessage(error))}`
        run.error = run.error ? `${run.error} ${message}` : message
      }
      await this.cleanupWorkspace(record)
      this.emit(run)
      logLine('qa', `done id=${run.id} status=${run.status}`)
    }
  }

  private async prepareWorkspace(record: QaRecord, profile: QaProfile, signal: AbortSignal): Promise<void> {
    const { run } = record
    const workParent = join(qaDirectory(run.id), 'work')
    const safeName = basename(run.root).replace(/[^a-z0-9._-]/gi, '_').slice(0, 60) || 'project'
    const workDir = join(workParent, safeName)
    await mkdir(workParent, { recursive: true })
    record.workDir = workDir
    let isolation: QaIsolation = 'copy'
    let note: string | null = null
    const isRepo = await gitIsRepo(run.root).catch(() => false)
    const hasCommits = isRepo ? await gitHasCommits(run.root).catch(() => false) : false
    if (isRepo && hasCommits) {
      const status = await gitStatus(run.root).catch(() => null)
      const dirty = status
        ? status.changes.some((change) => {
            const path = change.path.replace(/\\/g, '/')
            return path !== '.smartide' && !path.startsWith('.smartide/')
          })
        : true
      if (status && !dirty) {
        const branch = `smartide/qa-${run.id}`
        try {
          await gitAddWorktree(run.root, workDir, branch)
          isolation = 'git-worktree'
          record.repoRoot = run.root
          record.branch = branch
        } catch (error) {
          logError('qa worktree', error)
          await gitRemoveWorktree(run.root, workDir).catch(() => undefined)
          await gitDeleteBranch(run.root, branch).catch(() => undefined)
          await removeTreeSafely(workDir)
          note = 'Could not create a Git worktree; QA ran on an isolated snapshot copy instead.'
        }
      } else {
        note = 'Uncommitted project changes were included in an isolated snapshot copy.'
      }
    } else {
      note = isRepo
        ? 'The Git repository has no commits yet; QA ran on an isolated snapshot copy.'
        : 'Project is not a Git repository; QA ran on an isolated snapshot copy.'
    }
    if (isolation === 'copy') {
      await copyProjectSnapshot(run.root, workDir, signal)
    }
    await mkdir(join(qaDirectory(run.id), 'cache'), { recursive: true })
    if (signal.aborted) throw new CancelledError()
    await linkDependencies(run.root, workDir, record)
    record.run.isolation = isolation
    if (note) profile.notes.push(note)
  }

  private async cleanupWorkspace(record: QaRecord): Promise<void> {
    const links = record.links
    record.links = []
    for (const link of links.reverse()) await removeSymlinkOnly(link)
    const workDir = record.workDir
    record.workDir = null
    if (!workDir) return
    if (record.run.isolation === 'git-worktree' && record.repoRoot) {
      try {
        await gitRemoveWorktree(record.repoRoot, workDir)
      } catch (error) {
        logError('qa cleanup worktree', error)
        await removeTreeSafely(workDir)
      }
      if (record.branch) {
        await gitDeleteBranch(record.repoRoot, record.branch).catch(() => undefined)
      }
    } else {
      await removeTreeSafely(workDir)
    }
    await removeTreeSafely(dirname(workDir))
  }

  private async copyEvidenceScreenshots(
    run: QaRun,
    outDir: string
  ): Promise<Record<string, string>> {
    const verifyDir = verifyArtifactsDir(run.id)
    const images: Record<string, string> = {}
    for (const name of run.screenshots) {
      if (!/^[a-z0-9][a-z0-9._-]*\.png$/i.test(name)) continue
      let data: Buffer | null = await readFile(join(verifyDir, name)).catch(() => null)
      if (!data) data = await readFile(join(qaDirectory(run.id), name)).catch(() => null)
      if (!data) continue
      await writeFile(join(outDir, name), data)
      images[name] = `data:image/png;base64,${data.toString('base64')}`
    }
    return images
  }

  private async writeEvidence(record: QaRecord): Promise<void> {
    const { run } = record
    const qaDir = qaDirectory(run.id)
    await mkdir(qaDir, { recursive: true })
    const markdown = renderQaReportMarkdown(run)
    let images: Record<string, string> = {}
    const artifactDir = join(run.root, '.smartide', 'artifacts', 'qa', run.id)
    try {
      await mkdir(artifactDir, { recursive: true })
      images = await this.copyEvidenceScreenshots(run, artifactDir)
      await writeFile(join(artifactDir, 'report.md'), markdown, 'utf8')
      run.reportPath = join(artifactDir, 'report.md')
    } catch (error) {
      logError('qa artifact report', error)
      await mkdir(qaDir, { recursive: true })
      images = await this.copyEvidenceScreenshots(run, qaDir)
      await writeFile(join(qaDir, 'report.md'), markdown, 'utf8')
      run.reportPath = join(qaDir, 'report.md')
    }
    const htmlPath = join(qaDir, 'report.html')
    await writeFile(htmlPath, renderQaReportHtml(run, images), 'utf8')
    run.reportHtmlPath = htmlPath
    await writeFile(join(qaDir, 'run.json'), JSON.stringify(run, null, 2), 'utf8').catch(() => undefined)
  }
}
