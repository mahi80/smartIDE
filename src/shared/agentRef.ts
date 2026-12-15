export type AgentAction = 'steer' | 'pause' | 'resume' | 'cancel' | 'status'

export const AGENT_ACTIONS: AgentAction[] = ['steer', 'pause', 'resume', 'cancel', 'status']

export function isAgentAction(value: unknown): value is AgentAction {
  return typeof value === 'string' && (AGENT_ACTIONS as string[]).includes(value)
}

export interface AgentRef {
  all: boolean
  labels: string[]
}

const MAX_AGENT = 10
const SINGLE = /^#?\s*(?:agent\s*)?#?\s*(\d{1,2})$/
const RANGE = /^#?\s*(?:agent\s*)?#?\s*(\d{1,2})\s*[-–—]\s*#?\s*(?:agent\s*)?#?\s*(\d{1,2})$/

/** Parses "#3", "#agent3", "agent 3", "#2-4" or "all" into canonical "#N" labels. */
export function parseAgentRef(input: unknown): AgentRef | null {
  const raw = String(input ?? '')
    .trim()
    .toLowerCase()
  if (!raw) return null
  if (raw === 'all') return { all: true, labels: [] }
  const single = raw.match(SINGLE)
  if (single) {
    const n = Number(single[1])
    return n >= 1 && n <= MAX_AGENT ? { all: false, labels: [`#${n}`] } : null
  }
  const range = raw.match(RANGE)
  if (range) {
    const start = Number(range[1])
    const end = Number(range[2])
    if (start < 1 || end > MAX_AGENT || start > end) return null
    const labels: string[] = []
    for (let n = start; n <= end; n += 1) labels.push(`#${n}`)
    return { all: false, labels }
  }
  return null
}

export interface LabeledRun {
  id: string
  label: string | null
  planId?: string | null
  status?: string
}

export interface AgentRunResolution<T extends LabeledRun> {
  targets: T[]
  missing: string[]
}

const FINISHED = new Set(['done', 'failed', 'cancelled'])

/** Resolves parsed agent labels to runs, preferring the given plan and active runs. */
export function resolveAgentRuns<T extends LabeledRun>(
  ref: AgentRef,
  runs: ReadonlyArray<T>,
  planId?: string | null
): AgentRunResolution<T> {
  const labeled = runs.filter((run) => typeof run.label === 'string' && run.label.length > 0)
  const pool = planId ? labeled.filter((run) => run.planId === planId) : labeled
  const ordered = [...pool].sort(
    (a, b) => Number(FINISHED.has(a.status ?? '')) - Number(FINISHED.has(b.status ?? ''))
  )
  if (ref.all) return { targets: ordered, missing: [] }
  const targets: T[] = []
  const missing: string[] = []
  for (const label of ref.labels) {
    const match = ordered.find((run) => run.label === label)
    if (match) targets.push(match)
    else missing.push(label)
  }
  return { targets, missing }
}
