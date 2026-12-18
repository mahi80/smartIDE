import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type {
  CheckpointChange,
  CheckpointRestoreResult,
  WorkspaceCheckpoint
} from '../shared/types'

const SKIP_DIRS = new Set([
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
  'coverage'
])

const SKIP_REL_PREFIXES = ['.smartide/artifacts', '.smartide/browser']
const SECRET_NAMES = new Set([
  '.env',
  '.netrc',
  '.npmrc',
  '.git-credentials',
  'credentials.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'license.json'
])
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'])

const MAX_FILES = 2_000
const MAX_FILE_BYTES = 1_000_000
const MAX_TOTAL_BYTES = 25_000_000
const MAX_CHECKPOINTS = 25
const MAX_ROOTS = 8
const MAX_DEPTH = 12

interface ManifestFile {
  hash: string
  size: number
}

interface RootSnapshot {
  root: string
  name: string
  files: Record<string, ManifestFile>
  complete: boolean
}

interface CheckpointRecord {
  id: string
  label: string
  prompt: string
  createdAt: number
  finalizedAt: number | null
  complete: boolean
  roots: RootSnapshot[]
  changes: CheckpointChange[]
}

function hashOf(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function isSecretFile(name: string): boolean {
  const lower = name.toLowerCase()
  if (SECRET_NAMES.has(lower)) return true
  if (lower.startsWith('.env.')) return true
  const dot = lower.lastIndexOf('.')
  return dot >= 0 && SECRET_EXTENSIONS.has(lower.slice(dot))
}

function inside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel))
}

function normRoot(root: string): string {
  const resolved = resolve(root)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function publicCheckpoint(record: CheckpointRecord): WorkspaceCheckpoint {
  return {
    id: record.id,
    label: record.label,
    prompt: record.prompt,
    createdAt: record.createdAt,
    finalizedAt: record.finalizedAt,
    complete: record.complete,
    roots: record.roots.map((item) => item.root),
    fileCount: record.roots.reduce((sum, item) => sum + Object.keys(item.files).length, 0),
    changes: record.changes
  }
}

interface WalkResult {
  files: Record<string, ManifestFile>
  contents: Map<string, Buffer>
  complete: boolean
}

async function walkRoot(root: string): Promise<WalkResult> {
  const files: Record<string, ManifestFile> = {}
  const contents = new Map<string, Buffer>()
  let totalBytes = 0
  let count = 0
  let complete = true
  let realRoot = root
  try {
    realRoot = await realpath(root)
  } catch {
    return { files, contents, complete: false }
  }
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (!complete) return
    if (depth > MAX_DEPTH) {
      complete = false
      return
    }
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      complete = false
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        const rel = relative(root, full).replace(/\\/g, '/')
        if (SKIP_REL_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) continue
        await walk(full, depth + 1)
        if (!complete) return
        continue
      }
      if (!entry.isFile()) continue
      if (isSecretFile(entry.name)) continue
      if (count >= MAX_FILES) {
        complete = false
        return
      }
      let content: Buffer
      try {
        const info = await stat(full)
        if (!info.isFile()) continue
        if (info.size > MAX_FILE_BYTES) {
          complete = false
          return
        }
        if (!inside(realRoot, await realpath(full).catch(() => full))) continue
        content = await readFile(full)
      } catch {
        continue
      }
      if (totalBytes + content.length > MAX_TOTAL_BYTES) {
        complete = false
        return
      }
      const rel = relative(root, full).replace(/\\/g, '/')
      files[rel] = { hash: hashOf(content), size: content.length }
      contents.set(rel, content)
      count += 1
      totalBytes += content.length
    }
  }
  await walk(root, 0)
  return { files, contents, complete }
}

function diffFiles(before: Record<string, ManifestFile>, after: Record<string, ManifestFile>, root: string): CheckpointChange[] {
  const changes: CheckpointChange[] = []
  const paths = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const path of [...paths].sort()) {
    const a = before[path]
    const b = after[path]
    if (!a && b) changes.push({ root, path, status: 'added' })
    else if (a && !b) changes.push({ root, path, status: 'deleted' })
    else if (a && b && (a.hash !== b.hash || a.size !== b.size)) changes.push({ root, path, status: 'modified' })
  }
  return changes
}

export class CheckpointManager {
  private readonly baseDir: string
  private loaded = false
  private records = new Map<string, CheckpointRecord>()

  constructor(baseDir: string) {
    this.baseDir = baseDir
  }

  private recordDir(id: string): string {
    return join(this.baseDir, id)
  }

  private filesDir(id: string, rootIndex: number): string {
    return join(this.recordDir(id), 'roots', String(rootIndex), 'files')
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = await readdir(this.baseDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      try {
        const raw = JSON.parse(
          await readFile(join(this.baseDir, entry.name, 'meta.json'), 'utf8')
        ) as CheckpointRecord
        if (!raw || typeof raw.id !== 'string' || !Array.isArray(raw.roots)) continue
        this.records.set(raw.id, {
          id: raw.id,
          label: typeof raw.label === 'string' ? raw.label : 'Checkpoint',
          prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
          createdAt: Number(raw.createdAt) || Date.now(),
          finalizedAt: typeof raw.finalizedAt === 'number' ? raw.finalizedAt : null,
          complete: raw.complete !== false,
          roots: raw.roots,
          changes: Array.isArray(raw.changes) ? raw.changes : []
        })
      } catch {
        /* ignore incomplete or foreign directory */
      }
    }
  }

  private async saveMeta(record: CheckpointRecord): Promise<void> {
    const dir = this.recordDir(record.id)
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'meta.json')
    const temp = `${file}.${randomBytes(2).toString('hex')}.tmp`
    await writeFile(temp, JSON.stringify(record), 'utf8')
    await rename(temp, file)
  }

  private async prune(): Promise<void> {
    if (this.records.size <= MAX_CHECKPOINTS) return
    const removable = [...this.records.values()]
      .filter((record) => record.finalizedAt !== null)
      .sort((a, b) => a.createdAt - b.createdAt)
    while (this.records.size > MAX_CHECKPOINTS && removable.length) {
      const oldest = removable.shift()
      if (!oldest) break
      this.records.delete(oldest.id)
      await rm(this.recordDir(oldest.id), { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async capture(rootsInput: string[], label: string, prompt: string): Promise<WorkspaceCheckpoint> {
    await this.ensureLoaded()
    const seen = new Set<string>()
    const roots: string[] = []
    for (const root of rootsInput) {
      if (typeof root !== 'string' || !root.trim()) continue
      const resolved = resolve(root)
      const key = normRoot(resolved)
      if (seen.has(key)) continue
      seen.add(key)
      try {
        if (!(await stat(resolved)).isDirectory()) continue
      } catch {
        continue
      }
      roots.push(resolved)
      if (roots.length >= MAX_ROOTS) break
    }
    if (!roots.length) throw new Error('Open a project folder before creating a checkpoint.')
    const id = `cp-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
    const snapshots: RootSnapshot[] = []
    let complete = true
    for (let index = 0; index < roots.length; index += 1) {
      const root = roots[index]
      const walk = await walkRoot(root)
      if (!walk.complete) complete = false
      const targetDir = this.filesDir(id, index)
      for (const [rel, content] of walk.contents) {
        const target = resolve(targetDir, rel)
        if (!inside(resolve(targetDir), target)) {
          complete = false
          continue
        }
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content)
      }
      snapshots.push({
        root,
        name: basename(root) || root,
        files: walk.files,
        complete: walk.complete
      })
    }
    const record: CheckpointRecord = {
      id,
      label: label.trim().slice(0, 140) || 'Before agent turn',
      prompt: prompt.trim().slice(0, 2_000),
      createdAt: Date.now(),
      finalizedAt: null,
      complete,
      roots: snapshots,
      changes: []
    }
    this.records.set(id, record)
    await this.saveMeta(record)
    await this.prune()
    return publicCheckpoint(record)
  }

  async finalize(id: string): Promise<WorkspaceCheckpoint | null> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) return null
    if (record.finalizedAt !== null) return publicCheckpoint(record)
    const changes: CheckpointChange[] = []
    let complete = record.complete
    for (const snapshot of record.roots) {
      const walk = await walkRoot(snapshot.root)
      if (!walk.complete) complete = false
      changes.push(...diffFiles(snapshot.files, walk.files, snapshot.root))
    }
    record.changes = changes
    record.complete = complete
    record.finalizedAt = Date.now()
    await this.saveMeta(record)
    return publicCheckpoint(record)
  }

  async list(roots?: string[]): Promise<WorkspaceCheckpoint[]> {
    await this.ensureLoaded()
    const filter = roots && roots.length ? new Set(roots.map(normRoot)) : null
    return [...this.records.values()]
      .filter((record) => !filter || record.roots.some((item) => filter.has(normRoot(item.root))))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(publicCheckpoint)
  }

  async restore(id: string, currentRoots: string[]): Promise<CheckpointRestoreResult> {
    await this.ensureLoaded()
    const record = this.records.get(id)
    if (!record) return { ok: false, restored: 0, deleted: 0, error: 'Checkpoint not found.' }
    const allowed = new Set(currentRoots.map(normRoot))
    const targets = record.roots.filter((snapshot) => allowed.has(normRoot(snapshot.root)))
    if (!targets.length) {
      return {
        ok: false,
        restored: 0,
        deleted: 0,
        error: 'None of the checkpoint project folders are open right now.',
        paths: []
      }
    }
    let restored = 0
    let deleted = 0
    const errors: string[] = []
    const paths: string[] = []
    if (targets.some((snapshot) => !snapshot.complete) || !record.complete) {
      return {
        ok: false,
        restored: 0,
        deleted: 0,
        error: 'Checkpoint snapshot is incomplete and cannot be restored safely.',
        paths: []
      }
    }
    for (const snapshot of targets) {
      const root = snapshot.root
      let realRoot = root
      try {
        realRoot = await realpath(root)
        if (!(await stat(realRoot)).isDirectory()) continue
      } catch {
        errors.push(`Project folder is missing: ${root}`)
        continue
      }
      const before = await walkRoot(root)
      if (!before.complete) {
        errors.push(`Workspace is too large or unreadable to rewind safely: ${root}`)
        continue
      }
      if (snapshot.complete && before.complete) {
        for (const rel of Object.keys(before.files)) {
          if (snapshot.files[rel]) continue
          const target = resolve(root, rel)
          if (!inside(root, target)) continue
          try {
            const realTarget = await realpath(target).catch(() => target)
            if (!inside(realRoot, realTarget)) continue
            await unlink(target)
            deleted += 1
            paths.push(target)
          } catch (error) {
            errors.push(`Could not remove ${rel}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      const rootIndex = record.roots.indexOf(snapshot)
      const sourceDir = this.filesDir(id, rootIndex)
      for (const rel of Object.keys(snapshot.files).sort()) {
        const source = resolve(sourceDir, rel)
        if (!inside(resolve(sourceDir), source)) continue
        let content: Buffer
        try {
          content = await readFile(source)
        } catch {
          errors.push(`Checkpoint snapshot is missing ${rel}.`)
          continue
        }
        const target = resolve(root, rel)
        if (!inside(root, target)) continue
        try {
          const current = await readFile(target).catch(() => null)
          if (current && hashOf(current) === snapshot.files[rel].hash) continue
          const realParent = await realpath(dirname(target)).catch(async () => {
            await mkdir(dirname(target), { recursive: true })
            return realpath(dirname(target)).catch(() => dirname(target))
          })
          if (!inside(realRoot, realParent)) {
            errors.push(`Refused to write outside the project: ${rel}`)
            continue
          }
          await mkdir(dirname(target), { recursive: true })
          const temp = `${target}.${randomBytes(2).toString('hex')}.tmp`
          await writeFile(temp, content)
          await rename(temp, target)
          restored += 1
          paths.push(target)
        } catch (error) {
          errors.push(`Could not restore ${rel}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    if (errors.length) {
      return {
        ok: false,
        restored,
        deleted,
        error: errors.slice(0, 6).join(' '),
        message: `Restored ${restored} file(s), deleted ${deleted} file(s) with ${errors.length} problem(s).`,
        paths
      }
    }
    return {
      ok: true,
      restored,
      deleted,
      message: `Restored ${restored} file(s) and removed ${deleted} added file(s).`,
      paths
    }
  }
}
