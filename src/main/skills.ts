import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface SkillEntry {
  name: string
  description: string
  body: string
  source: string
}

const MAX_SELECTED = 2
const MAX_SKILL_CHARS = 6000
const MAX_TOTAL_CHARS = 12000
const MIN_SCORE = 2.2
const SECOND_SCORE_RATIO = 0.45
const CACHE_MS = 30_000

// Two-letter words are filler in prose but meaningful in this domain.
const SHORT_TOKENS = new Set(['ai', 'ui', 'ux', 'ci', 'cd', 'db', 'js', 'ts', 'go', 'ml', 'qa', 'os', 'id', 'ip', 'pr'])

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'you', 'are',
  'was', 'were', 'use', 'using', 'used', 'when', 'what', 'why', 'how', 'not', 'but',
  'all', 'any', 'can', 'could', 'should', 'would', 'will', 'than', 'then', 'there',
  'their', 'them', 'they', 'has', 'have', 'had', 'its', 'our', 'out', 'about', 'after',
  'before', 'over', 'under', 'more', 'most', 'some', 'such', 'only', 'also', 'just',
  'one', 'two', 'who', 'whom', 'does', 'did', 'doing', 'been', 'being', 'each', 'other'
])

let cache: { at: number; key: string; skills: SkillEntry[] } | null = null

function skillDirs(roots: string[]): string[] {
  const home = homedir()
  const dirs = [join(home, '.claude', 'skills'), join(home, '.agents', 'skills')]
  for (const root of roots) {
    dirs.push(join(root, '.claude', 'skills'), join(root, '.agents', 'skills'))
  }
  return [...new Set(dirs)]
}

export function clearSkillsCache(): void {
  cache = null
}

export async function discoverSkills(roots: string[], extraDirs: string[] = []): Promise<SkillEntry[]> {
  const extras = extraDirs.filter((dir) => typeof dir === 'string' && dir.trim().length > 0)
  const key = `${roots.join('|')}::${extras.join('|')}`
  if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.skills

  const skills: SkillEntry[] = []
  const seen = new Set<string>()
  for (const dir of [...skillDirs(roots), ...extras]) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const file = join(dir, entry.name, 'SKILL.md')
      let raw: string
      try {
        raw = await readFile(file, 'utf8')
      } catch {
        continue
      }
      const skill = parseSkillFile(raw, entry.name, file)
      if (!skill || seen.has(skill.name)) continue
      seen.add(skill.name)
      skills.push(skill)
    }
  }
  cache = { at: Date.now(), key, skills }
  return skills
}

export function parseSkillFile(raw: string, fallbackName: string, source = ''): SkillEntry | null {
  const text = raw.replace(/^\uFEFF/, '')
  let meta: Record<string, string> = {}
  let body = text
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3)
    if (end !== -1) {
      meta = parseFrontmatter(text.slice(3, end))
      body = text.slice(end + 4).replace(/^(?:\r?\n)+/, '')
    }
  }
  const name = (meta.name || fallbackName).trim()
  if (!name) return null
  let description = (meta.description || '').trim()
  if (!description) {
    const firstLine = body
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find(Boolean)
    description = firstLine ?? ''
  }
  if (!description) return null
  return { name, description, body, source }
}

function parseFrontmatter(block: string): Record<string, string> {
  const meta: Record<string, string> = {}
  for (const rawLine of block.split(/\r?\n/)) {
    // A CRLF file leaves a bare \r on the last frontmatter line; "." does not
    // match it, so the anchored value regex would fail without this trim.
    const line = rawLine.trim()
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (!match) continue
    let value = match[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    meta[match[1].toLowerCase()] = value
  }
  return meta
}

function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (
    token.length > 3 &&
    token.endsWith('s') &&
    !token.endsWith('ss') &&
    !token.endsWith('us') &&
    !token.endsWith('is')
  ) {
    return token.slice(0, -1)
  }
  return token
}

export function tokenize(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((token) => token.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((token) => token.length >= 3 || SHORT_TOKENS.has(token))
    .filter((token) => !STOPWORDS.has(token))
    .map(stem)
  return [...new Set(tokens)]
}

interface ScoredSkill {
  skill: SkillEntry
  score: number
}

// Morphology is inconsistent across authors ("debug" vs "debugging"), so a
// shared prefix of five or more characters counts as the same token.
function tokenMatches(queryToken: string, docTokens: Set<string>): boolean {
  if (docTokens.has(queryToken)) return true
  if (queryToken.length < 5) return false
  for (const token of docTokens) {
    if (token.length >= 5 && (token.startsWith(queryToken) || queryToken.startsWith(token))) {
      return true
    }
  }
  return false
}

export function matchSkills(skills: SkillEntry[], query: string): SkillEntry[] {
  if (!skills.length) return []
  const queryTokens = tokenize(query.slice(0, 4000))
  if (!queryTokens.length) return []

  const explicitNames = [...query.matchAll(/[@/]([a-zA-Z0-9][\w-]*)/g)].map((match) =>
    match[1].toLowerCase()
  )
  const tokenSets = skills.map((skill) => new Set(tokenize(`${skill.name} ${skill.description}`)))
  const nameSets = skills.map((skill) => new Set(tokenize(skill.name.replace(/-/g, ' '))))
  const total = skills.length
  const documentFrequency = new Map<string, number>()
  for (const queryToken of queryTokens) {
    let df = 0
    for (const set of tokenSets) if (tokenMatches(queryToken, set)) df += 1
    documentFrequency.set(queryToken, df)
  }

  const scored: ScoredSkill[] = []
  skills.forEach((skill, index) => {
    const set = tokenSets[index]
    const isExplicit = explicitNames.includes(skill.name.toLowerCase())
    let score = 0
    let hits = 0
    let nameHit = false
    for (const token of queryTokens) {
      if (!tokenMatches(token, set)) continue
      hits += 1
      const df = documentFrequency.get(token) || 1
      const inName = tokenMatches(token, nameSets[index])
      if (inName) nameHit = true
      score += Math.log(1 + total / df) * (inName ? 1.5 : 1)
    }
    // "time"/"error" alone is noise; a lone hit only counts when it names the skill.
    if (!isExplicit && hits < 2 && !(hits === 1 && nameHit)) return
    if (isExplicit) score += 100
    if (score > 0) scored.push({ skill, score })
  })

  scored.sort((a, b) => b.score - a.score)
  const top = scored[0]
  if (!top || top.score < MIN_SCORE) return []
  const picked = [top.skill]
  const second = scored[1]
  if (second && second.score >= Math.max(MIN_SCORE, top.score * SECOND_SCORE_RATIO)) {
    picked.push(second.skill)
  }
  return picked.slice(0, MAX_SELECTED)
}

export function formatSkillsForPrompt(skills: SkillEntry[]): string {
  if (!skills.length) return ''
  let budget = MAX_TOTAL_CHARS
  const parts: string[] = []
  for (const skill of skills) {
    let body = skill.body.trim()
    if (body.length > MAX_SKILL_CHARS) body = `${body.slice(0, MAX_SKILL_CHARS)}\n…(skill truncated)`
    if (body.length > budget) break
    budget -= body.length
    parts.push(`### Skill: ${skill.name}\n${body}`)
  }
  if (!parts.length) return ''
  return (
    'The user installed these engineering skills and they match the current request. ' +
    'Follow their process and quality gates where relevant:\n\n' +
    parts.join('\n\n')
  )
}

export async function resolveSkillsForPrompt(roots: string[], query: string, extraDirs: string[] = []): Promise<SkillEntry[]> {
  const skills = await discoverSkills(roots, extraDirs)
  return matchSkills(skills, query)
}
