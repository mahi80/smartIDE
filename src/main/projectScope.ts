import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const WINDOWS = process.platform === 'win32'

export function normalizeRoot(root: string | null | undefined): string | null {
  if (typeof root !== 'string') return null
  const trimmed = root.trim()
  if (!trimmed) return null
  return resolve(trimmed)
}

export function rootKey(root: string | null | undefined): string | null {
  const normalized = normalizeRoot(root)
  if (!normalized) return null
  return WINDOWS ? normalized.toLowerCase() : normalized
}

export function sameRoot(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = rootKey(a)
  const right = rootKey(b)
  return Boolean(left && right && left === right)
}

export function scopeDirName(root: string): string {
  return createHash('sha256').update(rootKey(root) ?? root).digest('hex').slice(0, 24)
}
