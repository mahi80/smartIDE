export interface PluginSkill {
  name: string
  description: string
  body: string
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author: string
  homepage: string
  keywords: string[]
  skills: PluginSkill[]
}

export interface InstalledPlugin extends PluginManifest {
  enabled: boolean
  installedAt: number
  source: 'bundled' | 'registry'
}

export interface PluginCatalogResult {
  plugins: PluginManifest[]
  installed: InstalledPlugin[]
  source: 'bundled' | 'registry' | 'cache'
  fetchedAt: number | null
  skipped: number
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

function cleanLine(value: unknown, cap: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, cap) : ''
}

export function parsePluginManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Plugin manifest must be a JSON object.')
  const record = raw as Record<string, unknown>
  const id = String(record.id ?? '').trim().toLowerCase()
  if (!ID_PATTERN.test(id)) throw new Error('Plugin id must be 2-48 lowercase letters, digits or dashes.')
  const name = cleanLine(record.name, 80)
  if (name.length < 2) throw new Error('Plugin name is required (2-80 characters).')
  const version = String(record.version ?? '').trim()
  if (!VERSION_PATTERN.test(version)) throw new Error('Plugin version must look like 1.0.0.')
  const description = cleanLine(record.description, 500)
  const author = cleanLine(record.author, 80)
  const homepageRaw = typeof record.homepage === 'string' ? record.homepage.trim() : ''
  let homepage = ''
  if (homepageRaw) {
    if (!/^https?:\/\//i.test(homepageRaw)) throw new Error('Plugin homepage must be an http(s) URL.')
    homepage = homepageRaw.slice(0, 400)
  }
  const keywords = Array.isArray(record.keywords)
    ? record.keywords
        .map((keyword) => cleanLine(keyword, 24).toLowerCase())
        .filter(Boolean)
        .slice(0, 10)
    : []
  const rawSkills = Array.isArray(record.skills) ? record.skills : []
  if (rawSkills.length > 20) throw new Error('A plugin can bundle at most 20 skills.')
  const skills: PluginSkill[] = []
  const seen = new Set<string>()
  for (const item of rawSkills) {
    if (!item || typeof item !== 'object') continue
    const skill = item as Record<string, unknown>
    const skillName = String(skill.name ?? '').trim().toLowerCase()
    if (!ID_PATTERN.test(skillName)) throw new Error(`Skill name "${skillName || '?'}" must be 2-48 lowercase letters, digits or dashes.`)
    if (seen.has(skillName)) continue
    const body = typeof skill.body === 'string' ? skill.body.replace(/\r\n/g, '\n').trim() : ''
    if (body.length < 10) throw new Error(`Skill "${skillName}" needs a body of at least 10 characters.`)
    if (body.length > 20_000) throw new Error(`Skill "${skillName}" body is too long.`)
    seen.add(skillName)
    skills.push({ name: skillName, description: cleanLine(skill.description, 300), body })
  }
  return { id, name, version, description, author, homepage, keywords, skills }
}

export function parseCatalog(raw: unknown): { plugins: PluginManifest[]; skipped: number } {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { plugins?: unknown }).plugins)
      ? ((raw as { plugins: unknown[] }).plugins)
      : null
  if (!list) throw new Error('Catalog JSON must be an array or an object with a "plugins" array.')
  const plugins: PluginManifest[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const item of list) {
    try {
      const manifest = parsePluginManifest(item)
      if (seen.has(manifest.id)) continue
      seen.add(manifest.id)
      plugins.push(manifest)
    } catch {
      skipped += 1
    }
  }
  return { plugins, skipped }
}

export function renderSkillMarkdown(skill: PluginSkill): string {
  const description = skill.description.replace(/\r?\n/g, ' ')
  return `---\nname: ${skill.name}\ndescription: ${description}\n---\n\n${skill.body.trim()}\n`
}

export function searchPlugins(plugins: PluginManifest[], query: string): PluginManifest[] {
  const text = query.trim().toLowerCase()
  if (!text) return plugins
  const terms = text.split(/\s+/).filter(Boolean)
  return plugins.filter((plugin) => {
    const haystack = [
      plugin.id,
      plugin.name,
      plugin.description,
      plugin.author,
      plugin.keywords.join(' '),
      plugin.skills.map((skill) => `${skill.name} ${skill.description}`).join(' ')
    ]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
