import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import { isSecretName, PRIVATE_DIRS } from './project.ts'

const MAX_FILE_BYTES = 1_200_000
const MAX_DATA_FILE_BYTES = 512_000
const MAX_FILES = 50_000
const MAX_EXCERPT_FILES = 14
const MAX_OUTLINE_CHARS = 7_000
const DEFAULT_CONTEXT_CHARS = 30_000

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  '.smartide',
  'node_modules',
  'bower_components',
  'jspm_packages',
  'dist',
  'out',
  'build',
  'release',
  'releases',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.gradle',
  '.venv',
  'venv',
  'env',
  'target',
  '__pycache__',
  'site-packages',
  'vendor',
  'Pods',
  'DerivedData',
  'qa-shots'
])

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.tif',
  '.tiff',
  '.psd',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.tar',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.flac',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.class',
  '.jar',
  '.war',
  '.pyc',
  '.pyo',
  '.o',
  '.obj',
  '.a',
  '.lib',
  '.wasm',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.eot',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.lockb',
  '.map'
])

const DATA_EXTENSIONS = new Set(['.csv', '.tsv', '.tab', '.jsonl', '.ndjson'])
const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'poetry.lock',
  'pipfile.lock',
  'cargo.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum'
])

const STOPWORDS = new Set([
  'about',
  'across',
  'after',
  'all',
  'also',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'between',
  'both',
  'but',
  'by',
  'can',
  'check',
  'code',
  'codebase',
  'complete',
  'could',
  'describe',
  'design',
  'did',
  'do',
  'does',
  'each',
  'entire',
  'explain',
  'file',
  'files',
  'find',
  'for',
  'from',
  'get',
  'give',
  'has',
  'have',
  'here',
  'how',
  'implementation',
  'implemented',
  'in',
  'into',
  'is',
  'it',
  'its',
  'list',
  'make',
  'me',
  'more',
  'my',
  'need',
  'not',
  'of',
  'on',
  'or',
  'our',
  'please',
  'project',
  'repo',
  'repository',
  'show',
  'should',
  'so',
  'some',
  'tell',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'trace',
  'used',
  'uses',
  'using',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'work',
  'works',
  'would',
  'you',
  'your'
])

export interface IndexedCodeFile {
  path: string
  abs: string
  size: number
  mtimeMs: number
  text: string
  lower: string
  terms: Map<string, number>
}

export interface SkippedCodeFile {
  path: string
  size: number
  reason: 'large' | 'data' | 'lockfile' | 'secret' | 'binary'
}

export interface CodebaseContextResult {
  root: string
  filesIndexed: number
  filesSkipped: number
  truncatedScan: boolean
  selectedPaths: string[]
  prompt: string
  summary: string
}

export interface CodebaseContextOptions {
  maxChars?: number
}

function extensionOf(name: string): string {
  return extname(name).toLowerCase()
}

function posixRelative(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/')
}

function splitIdentifier(raw: string): string[] {
  const parts = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
  const out: string[] = []
  for (const part of parts) {
    if (part.length >= 2) out.push(part)
  }
  const whole = raw.toLowerCase()
  if (whole.length >= 2 && whole.length <= 64 && !out.includes(whole)) out.push(whole)
  return out
}

export function codeTokens(value: string): string[] {
  const raw = String(value ?? '').match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []
  const out: string[] = []
  for (const word of raw) out.push(...splitIdentifier(word))
  return out
}

export function queryTerms(question: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of codeTokens(question)) {
    if (STOPWORDS.has(token) || token.length < 2 || seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

function extractPhrases(question: string, terms: string[]): string[] {
  const phrases = new Set<string>()
  for (const match of String(question ?? '').matchAll(/`([^`\n]{2,120})`/g)) {
    const phrase = match[1].trim().toLowerCase()
    if (phrase) phrases.add(phrase)
  }
  for (const match of String(question ?? '').matchAll(
    /\b(?:[\w.-]+[\\/])*[\w.-]+\.[A-Za-z0-9]{1,10}\b/g
  )) {
    const phrase = match[0].trim().toLowerCase()
    if (phrase.length >= 3) phrases.add(phrase)
  }
  const lower = String(question ?? '').toLowerCase()
  if (terms.length >= 2) {
    const joined = terms.slice(0, 5).join(' ')
    if (lower.includes(joined)) phrases.add(joined)
  }
  return [...phrases].slice(0, 8)
}

function tokenizeFile(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  const raw = text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []
  for (const word of raw) {
    for (const token of splitIdentifier(word)) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }
  return counts
}

interface CachedFile {
  mtimeMs: number
  size: number
  text: string
  lower: string
  terms: Map<string, number>
}

const fileCache = new Map<string, CachedFile>()

function cacheKey(abs: string): string {
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

async function loadIndexedFile(abs: string, size: number, mtimeMs: number): Promise<CachedFile | null> {
  const key = cacheKey(abs)
  const cached = fileCache.get(key)
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached
  let raw: string
  try {
    raw = await readFile(abs, 'utf8')
  } catch {
    return null
  }
  if (raw.includes('\u0000')) return null
  const entry: CachedFile = {
    mtimeMs,
    size,
    text: raw,
    lower: raw.toLowerCase(),
    terms: tokenizeFile(raw)
  }
  fileCache.set(key, entry)
  if (fileCache.size > 30_000) {
    const first = fileCache.keys().next().value
    if (first !== undefined) fileCache.delete(first)
  }
  return entry
}

async function walkRepository(
  root: string
): Promise<{ files: IndexedCodeFile[]; skipped: SkippedCodeFile[]; truncatedScan: boolean }> {
  const files: IndexedCodeFile[] = []
  const skipped: SkippedCodeFile[] = []
  const stack: string[] = [root]
  let visited = 0
  let truncatedScan = false

  while (stack.length) {
    const dir = stack.pop()!
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const abs = join(dir, entry.name)
      const rel = posixRelative(root, abs)
      if (entry.isDirectory()) {
        const lower = entry.name.toLowerCase()
        if (SKIP_DIRS.has(entry.name) || PRIVATE_DIRS.has(lower) || SKIP_DIRS.has(lower)) continue
        stack.push(abs)
        continue
      }
      if (!entry.isFile()) continue
      visited += 1
      if (visited > MAX_FILES * 4 || files.length >= MAX_FILES) {
        truncatedScan = true
        break
      }
      const lowerName = entry.name.toLowerCase()
      if (isSecretName(entry.name)) {
        skipped.push({ path: rel, size: 0, reason: 'secret' })
        continue
      }
      if (LOCK_FILES.has(lowerName)) {
        skipped.push({ path: rel, size: 0, reason: 'lockfile' })
        continue
      }
      if (lowerName.includes('.min.') || lowerName.endsWith('.bundle.js')) {
        skipped.push({ path: rel, size: 0, reason: 'binary' })
        continue
      }
      const ext = extensionOf(entry.name)
      if (BINARY_EXTENSIONS.has(ext)) continue
      const info = await stat(abs).catch(() => null)
      if (!info?.isFile()) continue
      if (info.size <= 0) continue
      if (DATA_EXTENSIONS.has(ext) && info.size > MAX_DATA_FILE_BYTES) {
        skipped.push({ path: rel, size: info.size, reason: 'data' })
        continue
      }
      if (info.size > MAX_FILE_BYTES) {
        skipped.push({ path: rel, size: info.size, reason: 'large' })
        continue
      }
      const loaded = await loadIndexedFile(abs, info.size, info.mtimeMs)
      if (!loaded) continue
      files.push({
        path: rel,
        abs,
        size: info.size,
        mtimeMs: info.mtimeMs,
        text: loaded.text,
        lower: loaded.lower,
        terms: loaded.terms
      })
    }
    if (truncatedScan) break
  }
  return { files, skipped, truncatedScan }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function buildOutline(files: IndexedCodeFile[], skipped: SkippedCodeFile[]): string {
  const paths = files.map((file) => file.path).sort()
  const full = paths.join('\n')
  let outline: string
  if (full.length <= MAX_OUTLINE_CHARS) {
    outline = full
  } else {
    const dirs = new Map<string, { count: number; sample: string[] }>()
    for (const path of paths) {
      const parts = path.split('/')
      const group = parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join('/') : '(root)'
      const entry = dirs.get(group) ?? { count: 0, sample: [] }
      entry.count += 1
      if (entry.sample.length < 6) entry.sample.push(path)
      dirs.set(group, entry)
    }
    const lines = [`${paths.length} files indexed (outline compacted by directory).`]
    for (const [group, entry] of [...dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      lines.push(`- ${group}: ${entry.count} file${entry.count === 1 ? '' : 's'} (e.g. ${entry.sample.join(', ')})`)
    }
    outline = lines.join('\n')
  }
  const large = skipped
    .filter((item) => item.reason === 'large' || item.reason === 'data')
    .sort((a, b) => b.size - a.size)
    .slice(0, 20)
  if (large.length) {
    outline += `\n\nLarge or data files present but not loaded into this prompt (${large.length}):\n${large
      .map((item) => `- ${item.path} (${formatSize(item.size)}; ${item.reason === 'data' ? 'dataset' : 'large file'})`)
      .join('\n')}`
  }
  return outline
}

interface ScoredFile {
  file: IndexedCodeFile
  score: number
}

function scoreFiles(
  files: IndexedCodeFile[],
  terms: string[],
  phrases: string[],
  markdownFiles: Set<string>
): ScoredFile[] {
  if (!terms.length && !phrases.length) return []
  const df = new Map<string, number>()
  for (const term of terms) {
    let count = 0
    for (const file of files) if ((file.terms.get(term) ?? 0) > 0) count += 1
    df.set(term, count)
  }
  const idf = (term: string): number => {
    const n = files.length || 1
    const d = df.get(term) ?? 0
    return Math.log((n + 1) / (d + 1)) + 1
  }
  const scored: ScoredFile[] = []
  for (const file of files) {
    const pathLower = file.path.toLowerCase()
    const pathTokens = new Set(codeTokens(file.path))
    let score = 0
    for (const term of terms) {
      const weight = idf(term)
      const count = file.terms.get(term) ?? 0
      if (count > 0) score += Math.min(count, 12) * weight
      if (pathTokens.has(term)) score += 7 * weight
      else if (pathLower.includes(term)) score += 3 * weight
    }
    for (const phrase of phrases) {
      if (pathLower.includes(phrase)) score += 16
      if (file.lower.includes(phrase)) score += 10
    }
    if (score > 0) {
      if (markdownFiles.has(file.path.toLowerCase()) || /readme/i.test(file.path)) score *= 1.08
      if (/\.(test|spec)\.[cm]?[jt]sx?$/i.test(file.path) || /(^|\/)tests?\//i.test(file.path)) {
        score *= 0.85
      }
    }
    scored.push({ file, score })
  }
  return scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.file.path.localeCompare(b.file.path)
  })
}

function fallbackFiles(files: IndexedCodeFile[]): IndexedCodeFile[] {
  const wanted = [
    'readme.md',
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'cargo.toml',
    'go.mod',
    'pom.xml',
    'build.gradle',
    'makefile',
    'docker-compose.yml',
    'design.md',
    'task.md'
  ]
  const picked: IndexedCodeFile[] = []
  for (const name of wanted) {
    const found = files.find((file) => file.path.toLowerCase() === name)
    if (found) picked.push(found)
  }
  for (const file of files) {
    if (picked.length >= 8) break
    if (!picked.includes(file) && /^(src|app|lib|main|server|client)\//i.test(file.path)) {
      picked.push(file)
    }
  }
  return picked.slice(0, 8)
}

function linesOf(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n')
}

function pickExcerpts(
  file: IndexedCodeFile,
  terms: string[],
  phrases: string[],
  budget: number
): { text: string; hits: number } {
  const lines = linesOf(file.text)
  const lineCount = lines.length
  if (!lineCount) return { text: '', hits: 0 }
  const lowerLines = lines.map((line) => line.toLowerCase())
  const termSet = new Set(terms)
  const ranked: Array<{ index: number; score: number }> = []
  for (let index = 0; index < lineCount; index += 1) {
    const lower = lowerLines[index]
    let score = 0
    for (const phrase of phrases) if (lower.includes(phrase)) score += 5
    if (score === 0 && terms.length) {
      const chunks = lower.match(/[a-z0-9_]+/g) ?? []
      for (const chunk of chunks) {
        if (termSet.has(chunk)) score += 2
        else {
          for (const part of splitIdentifier(chunk)) {
            if (termSet.has(part)) {
              score += 1
              break
            }
          }
        }
      }
    }
    if (score > 0) {
      if (/^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|def|const|let|var|struct|enum|public|private|protected|async def)\b/.test(lines[index])) {
        score += 0.5
      }
      ranked.push({ index, score })
    }
  }
  const windows: Array<{ start: number; end: number }> = []
  ranked.sort((a, b) => b.score - a.score || a.index - b.index)
  for (const hit of ranked) {
    if (windows.length >= 5) break
    const start = Math.max(0, hit.index - 2)
    const end = Math.min(lineCount - 1, hit.index + 4)
    if (windows.some((window) => start <= window.end + 2 && end >= window.start - 2)) continue
    windows.push({ start, end })
  }
  if (!windows.length) {
    windows.push({ start: 0, end: Math.min(lineCount - 1, 39) })
  }
  windows.sort((a, b) => a.start - b.start)
  const out: string[] = []
  let used = 0
  let hits = 0
  for (const window of windows) {
    const block = [`@@ ${file.path}:${window.start + 1}-${window.end + 1}`]
    for (let index = window.start; index <= window.end; index += 1) {
      const line = lines[index].replace(/\t/g, '  ')
      block.push(`${String(index + 1).padStart(5, ' ')}: ${line.slice(0, 260)}`)
    }
    const text = block.join('\n')
    if (used + text.length > budget && out.length) break
    out.push(text)
    used += text.length + 2
    hits += 1
  }
  return { text: out.join('\n\n'), hits }
}

export async function buildCodebaseContext(
  root: string | null | undefined,
  question: string,
  options: CodebaseContextOptions = {}
): Promise<CodebaseContextResult> {
  const empty: CodebaseContextResult = {
    root: root ?? '',
    filesIndexed: 0,
    filesSkipped: 0,
    truncatedScan: false,
    selectedPaths: [],
    prompt: '',
    summary: 'No project folder is open.'
  }
  if (!root) return empty
  const rootInfo = await stat(root).catch(() => null)
  if (!rootInfo?.isDirectory()) return empty
  const { files, skipped, truncatedScan } = await walkRepository(root)
  if (!files.length) {
    return {
      ...empty,
      filesSkipped: skipped.length,
      truncatedScan,
      summary: 'No readable text files were found in the workspace.'
    }
  }

  const terms = queryTerms(question)
  const phrases = extractPhrases(question, terms)
  const markdownFiles = new Set(
    files.filter((file) => /\.(md|markdown|mdx)$/i.test(file.path)).map((file) => file.path.toLowerCase())
  )
  const ranked = scoreFiles(files, terms, phrases, markdownFiles)
  const selected: IndexedCodeFile[] = []
  for (const entry of ranked) {
    if (entry.score <= 0 || selected.length >= MAX_EXCERPT_FILES) break
    selected.push(entry.file)
  }
  if (!selected.length) selected.push(...fallbackFiles(files))

  const outline = buildOutline(files, skipped)
  const maxChars = Math.max(4_000, options.maxChars ?? DEFAULT_CONTEXT_CHARS)
  const excerptBudget = Math.max(4_000, maxChars - outline.length - 1_200)
  let remaining = excerptBudget
  const excerpts: string[] = []
  const selectedPaths: string[] = []
  for (const file of selected) {
    if (remaining < 500) break
    const perFile = Math.min(Math.max(1_200, Math.floor(excerptBudget / Math.max(1, selected.length))), 4_200)
    const { text } = pickExcerpts(file, terms, phrases, Math.min(perFile, remaining))
    if (!text) continue
    selectedPaths.push(file.path)
    excerpts.push(`### ${file.path}\n~~~text\n${text}\n~~~`)
    remaining -= text.length + 80
  }

  const skippedSummary =
    skipped.length > 0
      ? `Skipped ${skipped.length} non-code/secret/generated files${
          skipped.some((item) => item.reason === 'large' || item.reason === 'data')
            ? '; large or data files are listed by path without their contents'
            : ''
        }.`
      : ''
  const prompt = [
    `## Complete workspace index`,
    `Root: ${root}`,
    `Indexed ${files.length} readable workspace files${truncatedScan ? ' (scan reached its safety limit)' : ''}. ${skippedSummary}`.trim(),
    '',
    `### Repository outline (paths)`,
    outline,
    '',
    `### Relevant code excerpts (cite as path:line or path:start-end)`,
    excerpts.length ? excerpts.join('\n\n') : '(No excerpts matched the question; the outline lists the workspace files.)'
  ].join('\n')

  return {
    root,
    filesIndexed: files.length,
    filesSkipped: skipped.length,
    truncatedScan,
    selectedPaths,
    prompt,
    summary: `Indexed ${files.length} files; selected ${selectedPaths.length} excerpt file${selectedPaths.length === 1 ? '' : 's'}`
  }
}
