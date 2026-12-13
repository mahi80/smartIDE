import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { resolvePython } from './pythonPath'
import { cleanGraphTarget, hasGraphCode, runCra, type GraphCommand } from './repoGraphCore'

const queues = new Map<string, Promise<unknown>>()

export interface GraphToolResult {
  text: string
  summary: string
  isError: boolean
}

function packageDir(): string {
  const candidates = [
    join(app.getAppPath(), 'resources', 'cra'),
    join(process.resourcesPath, 'cra')
  ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error('Repository analysis is unavailable in this build.')
  return found
}

function dbPath(root: string): string {
  const hash = createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 16)
  return join(app.getPath('userData'), 'repograph', `${hash}.db`)
}

function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  queues.set(key, next)
  next.finally(() => {
    if (queues.get(key) === next) queues.delete(key)
  })
  return next
}

export async function analyzableRoots(roots: string[]): Promise<string[]> {
  const checks = await Promise.all(
    roots.map(async (root) => ((await hasGraphCode(root).catch(() => false)) ? root : null))
  )
  return checks.filter((root): root is string => root !== null)
}

async function execute(
  root: string,
  command: GraphCommand,
  targets: string[],
  options: { remove?: boolean; depth?: number } = {}
): Promise<GraphToolResult> {
  const db = dbPath(root)
  await mkdir(join(db, '..'), { recursive: true })
  return serialized(db, async () => {
    const result = await runCra({
      python: resolvePython(),
      packageDir: packageDir(),
      root,
      dbPath: db,
      command,
      targets,
      ...options
    })
    return {
      text: result.text,
      summary: result.ok ? summaryOf(command, targets) : result.timedOut ? 'timeout' : 'failed',
      isError: !result.ok
    }
  })
}

function summaryOf(command: GraphCommand, targets: string[]): string {
  if (command === 'map') return 'project map'
  if (command === 'explain') return targets[0] ?? 'symbol'
  return `${targets.length} target${targets.length === 1 ? '' : 's'}`
}

export function graphMap(root: string): Promise<GraphToolResult> {
  return execute(root, 'map', [])
}

export function graphExplain(root: string, symbol: unknown): Promise<GraphToolResult> {
  const target = cleanGraphTarget(symbol)
  if (!target) {
    return Promise.resolve({
      text: 'explain needs a symbol name (function, class, method or file path).',
      summary: 'bad input',
      isError: true
    })
  }
  return execute(root, 'explain', [target])
}

export function graphImpact(
  root: string,
  symbols: unknown,
  options: { remove?: boolean; depth?: number } = {}
): Promise<GraphToolResult> {
  const list = Array.isArray(symbols) ? symbols : [symbols]
  const targets = list
    .map((item) => cleanGraphTarget(item))
    .filter((item): item is string => item !== null)
    .slice(0, 8)
  if (!targets.length) {
    return Promise.resolve({
      text: 'impact needs at least one symbol or file path.',
      summary: 'bad input',
      isError: true
    })
  }
  return execute(root, 'impact', targets, options)
}
