import type { GitChange } from '../shared/types'

export function sanitizeRunId(id: string): string {
  return id.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 12)
}

export function runBranchName(id: string): string {
  return `smartide/run-${sanitizeRunId(id)}`
}

export function runTitle(task: string, max = 52): string {
  const text = task.replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  return `${text.slice(0, max - 1).trimEnd()}…`
}

function kindFromXY(xy: string): string {
  if (xy.includes('U')) return 'conflict'
  const letter = [xy[1], xy[0]].find((c) => c && c !== ' ' && c !== '?') ?? ''
  switch (letter) {
    case 'A':
      return 'added'
    case 'M':
      return 'modified'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    default:
      return letter || 'changed'
  }
}

export function parseWorktreeStatus(out: string, limit = 500): GitChange[] {
  const changes: GitChange[] = []
  for (const line of out.split(/\r?\n/)) {
    if (line.length < 4) continue
    const xy = line.slice(0, 2)
    let path = line.slice(3).trim()
    const arrow = path.indexOf(' -> ')
    if (arrow >= 0) path = path.slice(arrow + 4).trim()
    if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
    if (!path) continue
    changes.push({
      path,
      status: xy === '??' ? 'new' : kindFromXY(xy),
      staged: xy[0] !== ' ' && xy[0] !== '?'
    })
    if (changes.length >= limit) break
  }
  return changes
}

export function truncateText(text: string, cap: number): { text: string; truncated: boolean } {
  if (text.length <= cap) return { text, truncated: false }
  return { text: `${text.slice(0, cap)}\n… output truncated …`, truncated: true }
}

function nameStatusKind(code: string): string {
  switch (code) {
    case 'A':
      return 'added'
    case 'M':
      return 'modified'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    case 'U':
      return 'conflict'
    default:
      return 'changed'
  }
}

export function parseNameStatus(out: string, limit = 500): GitChange[] {
  const changes: GitChange[] = []
  for (const line of out.split(/\r?\n/)) {
    const parts = line.split('\t')
    if (parts.length < 2) continue
    const code = parts[0].charAt(0).toUpperCase()
    const path = parts[parts.length - 1].trim()
    if (!path) continue
    changes.push({ path, status: nameStatusKind(code), staged: true })
    if (changes.length >= limit) break
  }
  return changes
}
