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
      if (SKIP_DIRS.has(dirent.name) || PRIVATE_DIRS.has(dirent.name.toLowerCase())) continue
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
  const lower = name.toLowerCase().replace(/[. ]+$/, '')
  if (lower === '.env' || lower === '.envrc') return true
  if (
    (lower.startsWith('.env.') || lower.endsWith('.env')) &&
    !/\.(example|sample|template)$/.test(lower)
  ) {
    return true
  }
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(lower)) return true
  if (/\.(pem|key|pfx|p12|ppk|kdbx|jks|keystore|ovpn|tfvars)$/.test(lower)) return true
  if (/\.tfvars\.json$/.test(lower)) return true
  if (/^credentials(\..+)?$/.test(lower)) return true
  if (/^auth\.json$/.test(lower)) return true
  if (/^(service[-_]?account|gcp[-_]?credentials|firebase[-_]?adminsdk)[^/]*\.json$/i.test(lower)) {
    return true
  }
  if (/^secrets?\.(json|ya?ml|toml|env|txt|ini)$/i.test(lower)) return true
  if (SECRET_FILES.has(lower)) return true
  return false
}

const SECRET_FILES = new Set([
  '.npmrc',
  '.netrc',
  '_netrc',
  '.git-credentials',
  '.pypirc',
  '.pgpass',
  '.my.cnf',
  '.dockerconfigjson',
  '.htpasswd'
])

export const PRIVATE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.azure'])
