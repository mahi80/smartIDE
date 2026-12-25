import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DesignSource } from '../shared/types.ts'
import {
  DESIGN_SOURCE_TEXT_EXTENSIONS,
  cleanDesignSourceText,
  stripHtmlToText
} from '../shared/designSources.ts'

const AUTO_TASK_FILES = [
  'task.md',
  'brief.md',
  'assignment.md',
  'requirements.md',
  'spec.md',
  'prompt.md'
]
const WORKSPACE_TEXT_EXTENSIONS = new Set([
  ...DESIGN_SOURCE_TEXT_EXTENSIONS,
  '.rst',
  '.adoc',
  '.tsv'
])
const MAX_WORKSPACE_FILES = 6
const MAX_WORKSPACE_FILE_BYTES = 2 * 1024 * 1024
const REFERENCED_FILE =
  /(?<![A-Za-z0-9_:/\\])(?:[A-Za-z0-9_.@+-]+[\\/])*[A-Za-z0-9_.@+-]+\.(?:markdown|jsonl|json|ya?ml|html?|eml|vtt|srt|csv|tsv|rst|adoc|txt|log|md)\b/gi

function extensionOf(name: string): string {
  return extname(name).toLowerCase()
}

function isAllowedTextFile(name: string): boolean {
  return WORKSPACE_TEXT_EXTENSIONS.has(extensionOf(name))
}

function withPosixPath(root: string, file: string): string | null {
  const rel = relative(root, file)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

async function resolveInsideRoot(root: string, ref: string): Promise<string | null> {
  const cleaned = ref
    .trim()
    .replace(/^["'`([{]+/, '')
    .replace(/["'`)\]}]+$/, '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
  if (!cleaned || isAbsolute(cleaned) || cleaned.includes(':')) return null
  const segments = cleaned.split('/').filter((segment) => segment && segment !== '.')
  if (!segments.length || segments.some((segment) => segment === '..')) return null
  let current = root
  for (const segment of segments) {
    const direct = join(current, segment)
    const directInfo = await stat(direct).catch(() => null)
    if (directInfo) {
      current = direct
      continue
    }
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    const match = entries.find(
      (entry) => entry.name.toLowerCase() === segment.toLowerCase()
    )
    if (!match) return null
    current = join(current, match.name)
  }
  const info = await stat(current).catch(() => null)
  if (!info?.isFile() || !isAllowedTextFile(current)) return null
  const real = await realpath(current).catch(() => null)
  if (!real) return null
  return withPosixPath(root, real) ? real : null
}

function referencedFiles(prompt: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const match of prompt.matchAll(REFERENCED_FILE)) {
    const before = prompt.slice(Math.max(0, match.index - 3), match.index)
    if (/:\/\/$/.test(before)) continue
    const ref = match[0]
    const key = ref.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

async function readWorkspaceText(
  root: string,
  file: string
): Promise<DesignSource | null> {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile() || info.size <= 0 || info.size > MAX_WORKSPACE_FILE_BYTES) return null
  const raw = await readFile(file, 'utf8').catch(() => null)
  if (raw === null || raw.includes('\u0000')) return null
  const rel = withPosixPath(root, file)
  if (!rel) return null
  const ext = extensionOf(file)
  const plain = ext === '.html' || ext === '.htm' ? stripHtmlToText(raw) : raw
  const text = cleanDesignSourceText(plain.replace(/^\uFEFF/, ''))
  if (!text) return null
  return {
    id: `workspace:${rel}`,
    name: rel,
    text,
    chars: text.length,
    truncated: false,
    ocr: false
  }
}

function sourceKey(source: DesignSource): string {
  return source.name.replace(/\\/g, '/').toLowerCase()
}

export async function workspaceDesignSources(
  prompt: string,
  root?: string | null,
  existing: ReadonlyArray<DesignSource> = []
): Promise<DesignSource[]> {
  if (!root) return []
  const rootReal = await realpath(root).catch(() => null)
  if (!rootReal) return []
  const rootInfo = await stat(rootReal).catch(() => null)
  if (!rootInfo?.isDirectory()) return []

  const skipKeys = new Set(existing.flatMap((source) => {
    const key = sourceKey(source)
    const leaf = basename(key)
    return leaf && leaf !== key ? [key, leaf] : [key]
  }))
  const out: DesignSource[] = []
  const seenFiles = new Set<string>()

  const add = async (file: string | null): Promise<void> => {
    if (!file || out.length >= MAX_WORKSPACE_FILES) return
    const key = file.toLowerCase()
    if (seenFiles.has(key)) return
    seenFiles.add(key)
    const source = await readWorkspaceText(rootReal, file)
    if (!source) return
    const pathKey = sourceKey(source)
    const leaf = basename(pathKey)
    if (skipKeys.has(pathKey) || skipKeys.has(leaf)) return
    skipKeys.add(pathKey)
    skipKeys.add(leaf)
    out.push(source)
  }

  for (const ref of referencedFiles(String(prompt ?? ''))) {
    await add(await resolveInsideRoot(rootReal, ref))
  }

  const rootEntries = await readdir(rootReal, { withFileTypes: true }).catch(() => [])
  for (const wanted of AUTO_TASK_FILES) {
    const entry = rootEntries.find(
      (candidate) => candidate.isFile() && candidate.name.toLowerCase() === wanted
    )
    if (entry) await add(join(rootReal, entry.name))
  }

  return out
}
