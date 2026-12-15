import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { commandEnv } from './toolPolicy.ts'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  '.cra',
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
  'site-packages'
])

const MAX_SCAN_FILES = 8_000
const RUN_TIMEOUT_MS = 120_000
const MAX_STDOUT = 400_000
const MAX_STDERR = 20_000

export type GraphCommand = 'map' | 'explain' | 'impact'

export interface CraRunOptions {
  python: string
  packageDir: string
  root: string
  dbPath: string
  command: GraphCommand
  targets: string[]
  remove?: boolean
  depth?: number
  timeoutMs?: number
}

export interface CraRunResult {
  ok: boolean
  text: string
  timedOut: boolean
}

export async function hasGraphCode(root: string): Promise<boolean> {
  let visited = 0
  const queue = [root]
  while (queue.length) {
    const dir = queue.shift()!
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        queue.push(join(dir, entry.name))
        continue
      }
      visited += 1
      const name = entry.name.toLowerCase()
      if (name.endsWith('.py') || name.endsWith('.java')) return true
      if (visited >= MAX_SCAN_FILES) return false
    }
  }
  return false
}

export function cleanGraphTarget(raw: unknown): string | null {
  const text = String(raw ?? '').trim()
  if (!text || text.length > 200 || /[\r\n]/.test(text) || text.startsWith('-')) return null
  return text
}

export function buildCraArgs(
  command: GraphCommand,
  targets: string[],
  options: { remove?: boolean; depth?: number } = {}
): string[] {
  const args = [command, ...targets, '-f', 'md']
  if (command === 'impact') {
    args.push('--limit', '25')
    if (options.remove) args.push('--remove')
    if (options.depth) args.push('--depth', String(options.depth))
  } else if (command === 'explain') {
    args.push('--limit', '30')
  } else {
    args.push('--limit', '12')
  }
  return args
}

export function runCra(options: CraRunOptions): Promise<CraRunResult> {
  const args = [
    '-m',
    'coderepoanalyzer',
    ...buildCraArgs(options.command, options.targets, options),
    '-C',
    options.root,
    '--db',
    options.dbPath
  ]
  const pythonPath = [options.packageDir, process.env.PYTHONPATH]
    .filter(Boolean)
    .join(process.platform === 'win32' ? ';' : ':')

  return new Promise<CraRunResult>((resolvePromise) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    // cwd is the bundled package folder: `python -m` imports from cwd first, so running inside the
    // analysed repo would let a repo-local coderepoanalyzer/ package run instead. The repo goes in via -C.
    const child = spawn(options.python, args, {
      cwd: options.packageDir,
      windowsHide: true,
      env: {
        ...commandEnv(process.env),
        PYTHONPATH: pythonPath,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, options.timeoutMs ?? RUN_TIMEOUT_MS)

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_STDERR) stderr += chunk.toString()
    })

    const finish = (code: number | null, spawnError?: Error): void => {
      clearTimeout(timer)
      const body = stdout.trim()
      const notes = stderr.trim()
      if (timedOut) {
        resolvePromise({
          ok: false,
          timedOut,
          text: `Repository analysis timed out after ${Math.round(
            (options.timeoutMs ?? RUN_TIMEOUT_MS) / 1000
          )} seconds.`
        })
        return
      }
      if (spawnError) {
        resolvePromise({
          ok: false,
          timedOut,
          text: `Could not start Python (${options.python}): ${spawnError.message}. Set SMARTIDE_PYTHON to an interpreter path.`
        })
        return
      }
      if (code !== 0) {
        resolvePromise({
          ok: false,
          timedOut,
          text: notes || body || `Repository analysis exited with code ${code ?? 'unknown'}.`
        })
        return
      }
      const warnings = notes
        .split(/\r?\n/)
        .filter((line) => /warning/i.test(line))
        .join('\n')
      const text = [body, warnings ? `(${warnings})` : ''].filter(Boolean).join('\n\n')
      resolvePromise({ ok: true, timedOut, text: text || '(no output)' })
    }

    child.on('error', (error) => finish(null, error))
    child.on('close', (code) => finish(code))
  })
}
