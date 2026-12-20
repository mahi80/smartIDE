import { app, net } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  parseCatalog,
  parsePluginManifest,
  renderSkillMarkdown,
  type PluginCatalogResult,
  type PluginManifest
} from '../shared/pluginCore'
import { checkExternalUrl, isLocalHost } from '../shared/urlPolicy'
import { logError, logLine } from './log'
import { BUNDLED_CATALOG } from './pluginCatalog'
import { resolveUrlAllowlist } from './settings'
import { clearSkillsCache } from './skills'

interface RegistryState {
  enabled: Record<string, boolean>
  installedAt: Record<string, number>
}

interface CachedCatalog {
  fetchedAt: number
  url: string
  plugins: PluginManifest[]
}

function pluginsRoot(): string {
  return join(app.getPath('userData'), 'plugins')
}

function registryPath(): string {
  return join(pluginsRoot(), 'registry.json')
}

function cachePath(): string {
  return join(pluginsRoot(), 'catalog-cache.json')
}

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/

function isValidPluginId(id: unknown): id is string {
  return typeof id === 'string' && PLUGIN_ID_RE.test(id)
}

function pluginDir(id: string): string {
  if (!isValidPluginId(id)) throw new Error('Unknown plugin.')
  return join(pluginsRoot(), id)
}

function readRegistry(): RegistryState {
  try {
    const parsed = JSON.parse(readFileSync(registryPath(), 'utf8')) as Partial<RegistryState>
    const enabled: Record<string, boolean> = {}
    const installedAt: Record<string, number> = {}
    if (parsed.enabled && typeof parsed.enabled === 'object') {
      for (const [id, value] of Object.entries(parsed.enabled)) {
        if (isValidPluginId(id)) enabled[id] = value !== false
      }
    }
    if (parsed.installedAt && typeof parsed.installedAt === 'object') {
      for (const [id, value] of Object.entries(parsed.installedAt)) {
        if (isValidPluginId(id) && typeof value === 'number' && Number.isFinite(value)) {
          installedAt[id] = value
        }
      }
    }
    return { enabled, installedAt }
  } catch {
    return { enabled: {}, installedAt: {} }
  }
}

function removePath(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    /* best effort */
  }
}

function writeFileAtomic(path: string, content: string): void {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temp, content, 'utf8')
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

function writeRegistry(state: RegistryState): void {
  mkdirSync(pluginsRoot(), { recursive: true })
  writeFileAtomic(registryPath(), JSON.stringify(state, null, 2))
}

/** Finish or roll back an install that was interrupted between renames. */
function recoverInterruptedInstalls(): void {
  const root = pluginsRoot()
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  for (const entry of entries) {
    const path = join(root, entry)
    if (entry.startsWith('.staging-')) {
      removePath(path)
      continue
    }
    if (!entry.startsWith('.backup-')) continue
    let id = ''
    try {
      id = parsePluginManifest(JSON.parse(readFileSync(join(path, 'plugin.json'), 'utf8'))).id
    } catch {
      removePath(path)
      continue
    }
    const target = pluginDir(id)
    if (existsSync(target)) {
      removePath(path)
      continue
    }
    try {
      renameSync(path, target)
      logLine('plugins', `restored ${id} after interrupted install`)
    } catch {
      /* leave the backup for manual recovery */
    }
  }
}

function readManifest(id: string): PluginManifest | null {
  try {
    return parsePluginManifest(JSON.parse(readFileSync(join(pluginDir(id), 'plugin.json'), 'utf8')))
  } catch {
    return null
  }
}

function listInstalledIds(): string[] {
  const registry = readRegistry()
  return Object.keys(registry.installedAt).filter(
    (id) => isValidPluginId(id) && existsSync(join(pluginDir(id), 'plugin.json'))
  )
}

export function listInstalledPlugins(): PluginCatalogResult['installed'] {
  recoverInterruptedInstalls()
  const registry = readRegistry()
  const installed: PluginCatalogResult['installed'] = []
  for (const id of listInstalledIds()) {
    const manifest = readManifest(id)
    if (!manifest) continue
    installed.push({
      ...manifest,
      enabled: registry.enabled[id] !== false,
      installedAt: registry.installedAt[id] ?? 0,
      source: BUNDLED_CATALOG.some((item) => item.id === id) ? 'bundled' : 'registry'
    })
  }
  installed.sort((left, right) => left.name.localeCompare(right.name))
  return installed
}

export function pluginSkillDirs(): string[] {
  recoverInterruptedInstalls()
  const registry = readRegistry()
  const dirs: string[] = []
  for (const id of listInstalledIds()) {
    if (registry.enabled[id] === false) continue
    const dir = join(pluginDir(id), 'skills')
    if (existsSync(dir)) dirs.push(dir)
  }
  return dirs
}

export function installPlugin(raw: unknown): PluginCatalogResult['installed'] {
  const manifest = parsePluginManifest(raw)
  const root = pluginsRoot()
  mkdirSync(root, { recursive: true })
  recoverInterruptedInstalls()
  const target = pluginDir(manifest.id)
  const stamp = `${process.pid}-${Date.now()}`
  const staging = join(root, `.staging-${manifest.id}-${stamp}`)
  const backup = join(root, `.backup-${manifest.id}-${stamp}`)
  let movedOld = false
  let placedNew = false
  try {
    mkdirSync(join(staging, 'skills'), { recursive: true })
    writeFileSync(join(staging, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf8')
    for (const skill of manifest.skills) {
      const skillDir = join(staging, 'skills', skill.name)
      mkdirSync(skillDir, { recursive: true })
      writeFileSync(join(skillDir, 'SKILL.md'), renderSkillMarkdown(skill), 'utf8')
    }
    if (existsSync(target)) {
      renameSync(target, backup)
      movedOld = true
    }
    renameSync(staging, target)
    placedNew = true
    const registry = readRegistry()
    registry.enabled[manifest.id] = true
    registry.installedAt[manifest.id] = Date.now()
    writeRegistry(registry)
  } catch (error) {
    removePath(staging)
    if (placedNew) removePath(target)
    if (movedOld && !existsSync(target)) {
      try {
        renameSync(backup, target)
        movedOld = false
      } catch {
        /* keep the backup so the previous version is not lost */
      }
    }
    logError('plugins', error)
    throw error
  }
  if (movedOld) removePath(backup)
  clearSkillsCache()
  logLine('plugins', `installed ${manifest.id}@${manifest.version} skills=${manifest.skills.length}`)
  return listInstalledPlugins()
}

export function uninstallPlugin(id: unknown): PluginCatalogResult['installed'] {
  const clean = String(id ?? '').trim().toLowerCase()
  if (!clean || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(clean)) throw new Error('Unknown plugin.')
  rmSync(pluginDir(clean), { recursive: true, force: true })
  const registry = readRegistry()
  delete registry.enabled[clean]
  delete registry.installedAt[clean]
  writeRegistry(registry)
  clearSkillsCache()
  logLine('plugins', `uninstalled ${clean}`)
  return listInstalledPlugins()
}

export function setPluginEnabled(id: unknown, enabled: unknown): PluginCatalogResult['installed'] {
  const clean = String(id ?? '').trim().toLowerCase()
  if (!isValidPluginId(clean) || !existsSync(join(pluginDir(clean), 'plugin.json'))) {
    throw new Error('Plugin is not installed.')
  }
  const registry = readRegistry()
  registry.enabled[clean] = enabled !== false
  writeRegistry(registry)
  clearSkillsCache()
  return listInstalledPlugins()
}

function readCachedCatalog(): CachedCatalog | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), 'utf8')) as Partial<CachedCatalog>
    if (!parsed || !Array.isArray(parsed.plugins)) return null
    return {
      fetchedAt: Number(parsed.fetchedAt) || 0,
      url: String(parsed.url ?? ''),
      plugins: parseCatalog({ plugins: parsed.plugins }).plugins
    }
  } catch {
    return null
  }
}

export function listMarketplace(installedOnly = false): PluginCatalogResult {
  const installed = listInstalledPlugins()
  if (installedOnly) return { plugins: BUNDLED_CATALOG, installed, source: 'bundled', fetchedAt: null, skipped: 0 }
  const cached = readCachedCatalog()
  if (cached && cached.plugins.length) {
    return { plugins: cached.plugins, installed, source: 'cache', fetchedAt: cached.fetchedAt, skipped: 0 }
  }
  return { plugins: BUNDLED_CATALOG, installed, source: 'bundled', fetchedAt: null, skipped: 0 }
}

function isPrivateCatalogHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || isLocalHost(host) || host.endsWith('.localhost')) return true
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map(Number)
    if (parts.some((part) => part < 0 || part > 255)) return true
    return (
      parts[0] === 0 ||
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    )
  }
  if (host.includes(':')) {
    return host === '::' || host === '::1' || /^f[cd]/.test(host) || /^fe[89ab]/.test(host)
  }
  return false
}

export async function refreshMarketplace(url: unknown): Promise<PluginCatalogResult> {
  const value = String(url ?? '').trim()
  if (!value) {
    try {
      rmSync(cachePath(), { force: true })
    } catch {
      /* ignore */
    }
    return { ...listMarketplace(), source: 'bundled' }
  }
  let catalogUrl: URL
  try {
    catalogUrl = new URL(value)
  } catch {
    throw new Error('Enter a valid https:// catalog URL.')
  }
  if (catalogUrl.protocol !== 'https:') {
    throw new Error('Plugin catalog URLs must use https://.')
  }
  if (catalogUrl.username || catalogUrl.password) {
    throw new Error('Plugin catalog URLs must not contain credentials.')
  }
  if (isPrivateCatalogHost(catalogUrl.hostname)) {
    throw new Error('Plugin catalog URLs must not point at local or private network hosts.')
  }
  const decision = checkExternalUrl(catalogUrl.toString(), resolveUrlAllowlist())
  if (!decision.allowed) throw new Error(decision.reason ?? 'That catalog URL is blocked by policy.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await net.fetch(catalogUrl.toString(), {
      signal: controller.signal,
      redirect: 'error',
      headers: { Accept: 'application/json' }
    })
    if (!response.ok) throw new Error(`Catalog request failed (HTTP ${response.status}).`)
    const body = (await response.json()) as unknown
    const parsed = parseCatalog(body)
    if (!parsed.plugins.length) throw new Error('The catalog has no valid plugins.')
    const state: CachedCatalog = {
      fetchedAt: Date.now(),
      url: catalogUrl.toString(),
      plugins: parsed.plugins
    }
    mkdirSync(pluginsRoot(), { recursive: true })
    writeFileAtomic(cachePath(), JSON.stringify(state, null, 2))
    logLine('plugins', `catalog refreshed plugins=${parsed.plugins.length} skipped=${parsed.skipped}`)
    return {
      plugins: parsed.plugins,
      installed: listInstalledPlugins(),
      source: 'registry',
      fetchedAt: state.fetchedAt,
      skipped: parsed.skipped
    }
  } catch (error) {
    logError('plugins', error)
    throw error
  } finally {
    clearTimeout(timer)
  }
}
