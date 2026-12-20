import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { isSecretName, PRIVATE_DIRS, SKIP_DIRS } from '../project.ts'

export const MAX_ZIP_BYTES = 100 * 1024 * 1024
export const MAX_ZIP_CHUNK = 512 * 1024
const MAX_FILES = 60_000

interface FileSpec {
  entry: string
  path: string
  mtime: Date
  size?: number
}

function safeZipEntry(entry: string): string | null {
  if (!entry || /[\u0000-\u001f\u007f]/.test(entry)) return null
  if (entry.includes('\\')) return null
  if (entry.startsWith('/') || /^[a-zA-Z]:/.test(entry)) return null
  const segments = entry.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null
  if (segments.some((segment) => segment.includes(':'))) return null
  if (segments.some((segment) => isSecretName(segment))) return null
  return entry
}

export interface ProjectZip {
  data: Buffer
  name: string
  files: number
}

export function safeArchiveName(raw: string): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
  const stem = cleaned.replace(/\.zip$/i, '').replace(/[. ]+$/g, '') || 'project'
  const safeStem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? `_${stem}` : stem
  return `${safeStem.slice(0, 100)}.zip`
}

export async function buildProjectZip(roots: string[]): Promise<ProjectZip> {
  const folders = zipFolders(roots)
  const specs: FileSpec[] = []
  let total = 0

  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index]
    await walk(root, folders[index], '', async (spec) => {
      const entry = safeZipEntry(spec.entry)
      if (!entry) return
      total += spec.size
      if (total > MAX_ZIP_BYTES) {
        throw new Error('The shared project is larger than 100 MB. Narrow the shared folders and retry.')
      }
      if (specs.length >= MAX_FILES) {
        throw new Error('The shared project has too many files to download as one archive.')
      }
      specs.push({ entry, path: spec.path, mtime: spec.mtime, size: spec.size })
    })
  }

  specs.sort((a, b) => a.entry.localeCompare(b.entry))
  const data = await writeZip(specs)
  return {
    data,
    name: roots.length === 1 ? safeArchiveName(folders[0]) : 'workspace.zip',
    files: specs.length
  }
}

function zipFolders(roots: string[]): string[] {
  const seen = new Map<string, number>()
  return roots.map((root) => {
    const base = basename(root) || 'project'
    const key = base.toLowerCase()
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return count === 1 ? base : `${base} (${count})`
  })
}

async function walk(
  dir: string,
  top: string,
  relative: string,
  add: (spec: FileSpec & { size: number }) => Promise<void>
): Promise<void> {
  let dirents
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  dirents.sort((a, b) => a.name.localeCompare(b.name))
  for (const dirent of dirents) {
    if (
      SKIP_DIRS.has(dirent.name) ||
      SKIP_DIRS.has(dirent.name.toLowerCase()) ||
      PRIVATE_DIRS.has(dirent.name.toLowerCase())
    ) {
      continue
    }
    if (/[\\/\u0000-\u001f\u007f]/.test(dirent.name) || dirent.name.includes(':')) continue
    const full = join(dir, dirent.name)
    const rel = relative ? `${relative}/${dirent.name}` : dirent.name
    const info = await lstat(full).catch(() => null)
    if (!info) continue
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      await walk(full, top, rel, add)
      continue
    }
    if (!info.isFile() || isSecretName(dirent.name)) continue
    await add({ entry: `${top}/${rel}`, path: full, mtime: info.mtime, size: info.size })
  }
}

async function writeZip(specs: FileSpec[]): Promise<Buffer> {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  let written = 0

  for (const spec of specs) {
    const before = await lstat(spec.path).catch(() => null)
    if (!before || !before.isFile() || before.isSymbolicLink()) continue
    if (typeof spec.size === 'number' && before.size !== spec.size) continue
    if (before.size > MAX_ZIP_BYTES || written + before.size > MAX_ZIP_BYTES) {
      throw new Error('The shared project is larger than 100 MB. Narrow the shared folders and retry.')
    }
    const raw = await readFile(spec.path).catch(() => null)
    if (!raw || raw.length !== before.size) continue
    if (raw.length > MAX_ZIP_BYTES || written + raw.length > MAX_ZIP_BYTES) {
      throw new Error('The shared project is larger than 100 MB. Narrow the shared folders and retry.')
    }
    written += raw.length
    const crc = crc32(raw)
    let method = 8
    let body = deflateRawSync(raw)
    if (body.length >= raw.length) {
      method = 0
      body = raw
    }
    const name = Buffer.from(spec.entry, 'utf8')
    const { time, date } = dosStamp(spec.mtime)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, name, body)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(body.length, 20)
    entry.writeUInt32LE(raw.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)

    offset += local.length + name.length + body.length
  }

  const directory = Buffer.concat(central)
  const count = Math.min(central.length / 2, 0xffff)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(count, 8)
  end.writeUInt16LE(count, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directory, end])
}

function dosStamp(date: Date): { time: number; date: number } {
  const year = Math.max(date.getFullYear(), 1980)
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
