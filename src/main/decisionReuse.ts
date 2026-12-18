export interface ReusableToolResult {
  text: string
  summary: string
  isError?: boolean
}

export interface FileGuard {
  path: string
  mtimeMs: number
  size: number
}

export interface DecisionReuseStats {
  enabled: boolean
  hits: number
  misses: number
  invalidations: number
  guardFailures: number
  savedChars: number
  estimatedTokensSaved: number
  hitsByTool: Record<string, number>
}

export const REUSABLE_TOOLS: ReadonlySet<string> = new Set([
  'list_files',
  'search_files',
  'read_file',
  'repo_map',
  'repo_explain',
  'repo_impact'
])

export function isReusableTool(name: string): boolean {
  return REUSABLE_TOOLS.has(name)
}

export function isDecisionReuseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.SMARTIDE_DECISION_REUSE ?? '')
    .trim()
    .toLowerCase()
  return !(raw === '0' || raw === 'off' || raw === 'false' || raw === 'no')
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

function sameGuard(a: FileGuard | undefined, b: FileGuard | undefined): boolean {
  if (!a || !b) return !a && !b
  return a.path === b.path && a.mtimeMs === b.mtimeMs && a.size === b.size
}

interface CacheEntry {
  tool: string
  result: ReusableToolResult
  guard?: FileGuard
  chars: number
}

export class DecisionReuseCache {
  private epoch = 0
  private entries = new Map<string, CacheEntry>()
  private readonly counters: DecisionReuseStats
  private readonly enabled: boolean

  constructor(enabled = true) {
    this.enabled = enabled
    this.counters = {
      enabled,
      hits: 0,
      misses: 0,
      invalidations: 0,
      guardFailures: 0,
      savedChars: 0,
      estimatedTokensSaved: 0,
      hitsByTool: {}
    }
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  get currentEpoch(): number {
    return this.epoch
  }

  private key(tool: string, input: Record<string, unknown>): string {
    return `${this.epoch}:${tool}:${canonicalJson(input)}`
  }

  lookup(
    tool: string,
    input: Record<string, unknown>,
    guard?: FileGuard
  ): ReusableToolResult | null {
    if (!this.enabled || !isReusableTool(tool)) return null
    const key = this.key(tool, input)
    const entry = this.entries.get(key)
    if (!entry) {
      this.counters.misses += 1
      return null
    }
    if (!sameGuard(entry.guard, guard)) {
      this.entries.delete(key)
      this.counters.guardFailures += 1
      this.counters.misses += 1
      return null
    }
    this.counters.hits += 1
    this.counters.savedChars += entry.chars
    this.counters.estimatedTokensSaved += Math.max(1, Math.ceil(entry.chars / 4))
    this.counters.hitsByTool[tool] = (this.counters.hitsByTool[tool] ?? 0) + 1
    return { ...entry.result }
  }

  store(
    tool: string,
    input: Record<string, unknown>,
    result: ReusableToolResult,
    guard?: FileGuard
  ): void {
    if (!this.enabled || !isReusableTool(tool) || result.isError) return
    const key = this.key(tool, input)
    if (this.entries.has(key)) return
    this.entries.set(key, {
      tool,
      result: { text: result.text, summary: result.summary },
      guard: guard ? { ...guard } : undefined,
      chars: result.text.length
    })
  }

  taint(): void {
    if (!this.enabled) return
    this.epoch += 1
    if (this.entries.size) {
      this.counters.invalidations += 1
      this.entries.clear()
    }
  }

  stats(): DecisionReuseStats {
    return {
      ...this.counters,
      hitsByTool: { ...this.counters.hitsByTool }
    }
  }
}

export function formatDecisionReuseStats(stats: DecisionReuseStats): string {
  const checks = stats.hits + stats.misses
  const rate = checks ? Math.round((stats.hits / checks) * 100) : 0
  const tools = Object.entries(stats.hitsByTool)
    .map(([tool, count]) => `${tool}=${count}`)
    .join(',')
  return (
    `decision reuse: ${stats.hits}/${checks} hits (${rate}%), ` +
    `${stats.invalidations} invalidations, ${stats.guardFailures} guard fallbacks, ` +
    `~${stats.estimatedTokensSaved} tokens saved` +
    (tools ? ` [${tools}]` : '')
  )
}
