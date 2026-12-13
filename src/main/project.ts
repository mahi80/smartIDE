import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { ProjectEntry, ProjectTree } from '../shared/types'

export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'out',
  'dist',
  'build',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.pytest_cache',
  '.mypy_cache'
])

export const MAX_PROJECT_ENTRIES = 3000

export async function scanProject(root: string, skipSecrets = false): Promise<ProjectTree> {
  const entries: ProjectEntry[] = []
  let count = 0

  const walk = async (dir: string, depth: number, relative: string): Promise<void> => {
    if (count >= MAX_PROJECT_ENTRIES) return
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    dirents.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    for (const dirent of dirents) {
      if (count >= MAX_PROJECT_ENTRIES) return
      if (SKIP_DIRS.has(dirent.name)) continue
      if (skipSecrets && !dirent.isDirectory() && isSecretName(dirent.name)) continue
      const full = join(dir, dirent.name)
      const rel = relative ? `${relative}/${dirent.name}` : dirent.name
      const isDir = dirent.isDirectory()
      entries.push({ name: dirent.name, path: full, relative: rel, isDir, depth })
      count += 1
      if (isDir && depth < 6) await walk(full, depth + 1, rel)
    }
  }

  await walk(root, 0, '')
  return { root, name: basename(root), entries }
}

export function isSecretName(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower === '.env') return true
  if (lower.startsWith('.env.') && !/\.(example|sample|template)$/.test(lower)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(lower)) return true
  if (/\.(pem|key|pfx|p12)$/.test(lower)) return true
  if (/^credentials(\..+)?$/.test(lower)) return true
  return false
}
