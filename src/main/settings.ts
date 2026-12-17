import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  McpServerConfig,
  McpServerView,
  Provider,
  RuntimeKind,
  SettingsStatus
} from '../shared/types'
import { claudeCliAvailable } from './claudeCli'
import type { PermissionPreset } from '../shared/sandboxCore'
import { parsePermissionPreset } from '../shared/sandboxCore'

const DEFAULT_MODEL = 'claude-sonnet-5-5'
const DEFAULT_QODER_MODEL = 'Auto'
const DEFAULT_CLAUDE_CLI_MODEL = 'sonnet'
const DEFAULT_OPENROUTER_MODEL = 'openrouter/auto'
const DEFAULT_OPENCODE_MODEL = 'big-pickle'
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'

interface StoredSettings {
  apiKeyEnc?: string
  openRouterKeyEnc?: string
  openCodeKeyEnc?: string
  geminiKeyEnc?: string
  groqKeyEnc?: string
  githubTokenEnc?: string
  gitlabTokenEnc?: string
  pgUrlEnc?: string
  mcpServersEnc?: string
  provider?: Provider
  model?: string
  qoderModel?: string
  claudeModel?: string
  openCodeModel?: string
  geminiModel?: string
  privacyShield?: boolean
  urlAllowlist?: string[]
  otelEndpoint?: string
  runtime?: RuntimeKind
  wslDistro?: string
  overlayClickThrough?: boolean
  teamLeadReview?: boolean
  permissionPreset?: PermissionPreset
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function readSettings(): StoredSettings {
  try {
    return JSON.parse(readFileSync(settingsPath(), 'utf8')) as StoredSettings
  } catch {
    return {}
  }
}

function writeSettings(settings: StoredSettings): void {
  const file = settingsPath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(settings, null, 2), { mode: 0o600 })
}

function isProvider(value: unknown): value is Provider {
  return (
    value === 'anthropic' ||
    value === 'qoder' ||
    value === 'claude-cli' ||
    value === 'opencode' ||
    value === 'gemini'
  )
}

export function resolveApiKey(): string | null {
  const fromEnv = process.env.ANTHROPIC_API_KEY?.trim()
  if (fromEnv) return fromEnv

  const encrypted = readSettings().apiKeyEnc
  if (!encrypted) return null

  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveProvider(): Provider {
  const fromEnv = process.env.SMARTIDE_PROVIDER?.trim().toLowerCase()
  if (isProvider(fromEnv)) return fromEnv
  const stored = readSettings().provider
  return isProvider(stored) ? stored : 'anthropic'
}

export function resolveModel(): string {
  return process.env.SMARTIDE_MODEL?.trim() || readSettings().model?.trim() || DEFAULT_MODEL
}

export function resolveQoderModel(): string {
  return (
    process.env.SMARTIDE_QODER_MODEL?.trim() ||
    readSettings().qoderModel?.trim() ||
    DEFAULT_QODER_MODEL
  )
}

export function resolveClaudeCliModel(): string {
  return (
    process.env.SMARTIDE_CLAUDE_MODEL?.trim() ||
    readSettings().claudeModel?.trim() ||
    DEFAULT_CLAUDE_CLI_MODEL
  )
}

export function resolveRuntime(): RuntimeKind {
  if (process.platform !== 'win32') return 'host'
  const fromEnv = process.env.SMARTIDE_RUNTIME?.trim().toLowerCase()
  if (fromEnv === 'wsl') return 'wsl'
  if (fromEnv === 'host') return 'host'
  return readSettings().runtime === 'wsl' ? 'wsl' : 'host'
}

export function resolveWslDistro(): string {
  return (
    process.env.SMARTIDE_WSL_DISTRO?.trim() || readSettings().wslDistro?.trim() || 'Ubuntu'
  )
}

export function resolveGroqKey(): string | null {
  const fromEnv = process.env.GROQ_API_KEY?.trim()
  if (fromEnv) return fromEnv

  const encrypted = readSettings().groqKeyEnc
  if (!encrypted) return null

  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveOpenCodeKey(): string | null {
  const fromEnv = process.env.OPENCODE_API_KEY?.trim()
  if (fromEnv) return fromEnv

  const encrypted = readSettings().openCodeKeyEnc
  if (!encrypted) return null

  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveOpenCodeModel(): string {
  return (
    process.env.SMARTIDE_OPENCODE_MODEL?.trim() ||
    readSettings().openCodeModel?.trim() ||
    DEFAULT_OPENCODE_MODEL
  )
}

export function resolveGeminiKey(): string | null {
  const fromEnv =
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()
  if (fromEnv) return fromEnv

  const encrypted = readSettings().geminiKeyEnc
  if (!encrypted) return null

  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveGeminiModel(): string {
  return (
    process.env.SMARTIDE_GEMINI_MODEL?.trim() ||
    readSettings().geminiModel?.trim() ||
    DEFAULT_GEMINI_MODEL
  )
}

export function resolveOpenRouterKey(): string | null {
  const fromEnv = process.env.OPENROUTER_API_KEY?.trim()
  if (fromEnv) return fromEnv

  const encrypted = readSettings().openRouterKeyEnc
  if (!encrypted) return null

  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveOpenRouterModel(): string {
  return process.env.SMARTIDE_OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
}

function resolveGitToken(envNames: string[], stored: string | undefined): string | null {
  for (const name of envNames) {
    const value = process.env[name]?.trim()
    if (value) return value
  }
  if (!stored) return null
  try {
    return safeStorage.decryptString(Buffer.from(stored, 'base64'))
  } catch {
    return null
  }
}

export function resolveGithubToken(): string | null {
  return resolveGitToken(['GITHUB_TOKEN', 'GH_TOKEN'], readSettings().githubTokenEnc)
}

export function resolveGitlabToken(): string | null {
  return resolveGitToken(['GITLAB_TOKEN', 'GL_TOKEN'], readSettings().gitlabTokenEnc)
}

export function resolvePgUrl(): string | null {
  const fromEnv = process.env.SMARTIDE_PG_URL?.trim()
  if (fromEnv) return fromEnv
  const encrypted = readSettings().pgUrlEnc
  if (!encrypted) return null
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function savePgUrl(url: string): SettingsStatus {
  const trimmed = url.trim()
  const settings = readSettings()
  if (!trimmed) {
    delete settings.pgUrlEnc
    writeSettings(settings)
    return getSettingsStatus()
  }
  if (!/^postgres(ql)?:\/\//i.test(trimmed)) {
    throw new Error('Use a postgres:// or postgresql:// connection URL.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  settings.pgUrlEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

function saveGitToken(field: 'githubTokenEnc' | 'gitlabTokenEnc', key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That token looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings[field] = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveGithubToken(token: string): SettingsStatus {
  return saveGitToken('githubTokenEnc', token)
}

export function saveGitlabToken(token: string): SettingsStatus {
  return saveGitToken('gitlabTokenEnc', token)
}

export function resolveOverlayClickThrough(): boolean {
  return readSettings().overlayClickThrough === true
}

export function resolveTeamLeadReview(): boolean {
  const fromEnv = process.env.SMARTIDE_TEAM_LEAD?.trim().toLowerCase()
  if (['off', 'false', '0', 'no'].includes(fromEnv ?? '')) return false
  if (['on', 'true', '1', 'yes'].includes(fromEnv ?? '')) return true
  return readSettings().teamLeadReview !== false
}

export function saveTeamLeadReview(value: boolean): SettingsStatus {
  const settings = readSettings()
  if (value) delete settings.teamLeadReview
  else settings.teamLeadReview = false
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveOverlayClickThrough(value: boolean): SettingsStatus {
  const settings = readSettings()
  if (value) settings.overlayClickThrough = true
  else delete settings.overlayClickThrough
  writeSettings(settings)
  return getSettingsStatus()
}

export function getSettingsStatus(): SettingsStatus {
  const hasGithubEnv = Boolean(process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim())
  const hasGitlabEnv = Boolean(process.env.GITLAB_TOKEN?.trim() || process.env.GL_TOKEN?.trim())
  const hasEnv = Boolean(process.env.ANTHROPIC_API_KEY?.trim())
  const hasStored = Boolean(readSettings().apiKeyEnc)
  const groqEnv = Boolean(process.env.GROQ_API_KEY?.trim())
  const groqStored = Boolean(readSettings().groqKeyEnc)
  const openRouterEnv = Boolean(process.env.OPENROUTER_API_KEY?.trim())
  const openRouterStored = Boolean(readSettings().openRouterKeyEnc)
  const openCodeEnv = Boolean(process.env.OPENCODE_API_KEY?.trim())
  const openCodeStored = Boolean(readSettings().openCodeKeyEnc)
  const geminiEnv = Boolean(
    process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()
  )
  const geminiStored = Boolean(readSettings().geminiKeyEnc)
  const githubStored = Boolean(readSettings().githubTokenEnc)
  const gitlabStored = Boolean(readSettings().gitlabTokenEnc)
  const pgEnv = Boolean(process.env.SMARTIDE_PG_URL?.trim())
  const pgStored = Boolean(readSettings().pgUrlEnc)
  return {
    hasKey: hasEnv || hasStored,
    keySource: hasEnv ? 'env' : hasStored ? 'stored' : 'none',
    provider: resolveProvider(),
    model: resolveModel(),
    qoderModel: resolveQoderModel(),
    claudeModel: resolveClaudeCliModel(),
    claudeCliAvailable: claudeCliAvailable(),
    openCodeKeySource: openCodeEnv ? 'env' : openCodeStored ? 'stored' : 'none',
    openCodeModel: resolveOpenCodeModel(),
    geminiKeySource: geminiEnv ? 'env' : geminiStored ? 'stored' : 'none',
    geminiModel: resolveGeminiModel(),
    groqKeySource: groqEnv ? 'env' : groqStored ? 'stored' : 'none',
    openRouterKeySource: openRouterEnv ? 'env' : openRouterStored ? 'stored' : 'none',
    githubTokenSource: hasGithubEnv ? 'env' : githubStored ? 'stored' : 'none',
    gitlabTokenSource: hasGitlabEnv ? 'env' : gitlabStored ? 'stored' : 'none',
    pgUrlSource: pgEnv ? 'env' : pgStored ? 'stored' : 'none',
    runtime: resolveRuntime(),
    wslDistro: resolveWslDistro(),
    overlayClickThrough: resolveOverlayClickThrough(),
    teamLeadReview: resolveTeamLeadReview(),
    privacyShield: resolvePrivacyShield(),
    urlAllowlist: resolveUrlAllowlist(),
    otelEndpoint: resolveOtelEndpoint(),
    permissionPreset: resolvePermissionPreset()
  }
}

export function saveRuntime(runtime: RuntimeKind, distro: string): SettingsStatus {
  const settings = readSettings()
  if (runtime === 'wsl') settings.runtime = 'wsl'
  else delete settings.runtime
  const trimmed = distro.trim()
  if (trimmed) settings.wslDistro = trimmed
  else delete settings.wslDistro
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveApiKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.apiKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveGroqKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.groqKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveOpenRouterKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.openRouterKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveGeminiKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.geminiKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveOpenCodeKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.openCodeKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

function sanitizeMcpServers(value: unknown): McpServerConfig[] {
  if (!Array.isArray(value)) return []
  const servers: McpServerConfig[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name) || !command) continue
    const args = Array.isArray(raw.args)
      ? raw.args.filter((arg): arg is string => typeof arg === 'string')
      : []
    const env: Record<string, string> = {}
    if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
      for (const [key, entry] of Object.entries(raw.env as Record<string, unknown>)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof entry === 'string') env[key] = entry
      }
    }
    servers.push({
      name,
      command,
      args,
      env,
      enabled: raw.enabled !== false
    })
  }
  return servers
}

export function resolveMcpServers(): McpServerConfig[] {
  const encrypted = readSettings().mcpServersEnc
  if (!encrypted) return []
  try {
    const raw = safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
    return sanitizeMcpServers(JSON.parse(raw))
  } catch {
    return []
  }
}

function mcpView(server: McpServerConfig): McpServerView {
  return {
    name: server.name,
    command: server.command,
    args: server.args,
    envKeys: Object.keys(server.env ?? {}),
    enabled: server.enabled
  }
}

export function listMcpServers(): McpServerView[] {
  return resolveMcpServers().map(mcpView)
}

export function resolveClaudeMcpServers(): Record<
  string,
  { command: string; args: string[]; env: Record<string, string> }
> {
  const map: Record<string, { command: string; args: string[]; env: Record<string, string> }> = {}
  for (const server of resolveMcpServers()) {
    if (!server.enabled) continue
    map[server.name] = { command: server.command, args: server.args, env: server.env ?? {} }
  }
  return map
}

export function saveMcpServers(inputs: McpServerConfig[]): McpServerView[] {
  const existing = new Map(resolveMcpServers().map((server) => [server.name, server]))
  const cleaned = sanitizeMcpServers(inputs)
  const seen = new Set<string>()
  const servers: McpServerConfig[] = []
  for (const server of cleaned) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(server.name)) {
      throw new Error('MCP server names use letters, numbers, dashes or underscores (max 40).')
    }
    if (seen.has(server.name)) throw new Error(`Duplicate MCP server name "${server.name}".`)
    seen.add(server.name)
    const keepEnv = (inputs.find((input) => input?.name === server.name)?.keepEnv ?? false) === true
    const env = keepEnv ? existing.get(server.name)?.env ?? {} : server.env ?? {}
    servers.push({ ...server, env })
  }
  if (servers.length && !safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  if (servers.length) {
    settings.mcpServersEnc = safeStorage
      .encryptString(JSON.stringify(servers))
      .toString('base64')
  } else {
    delete settings.mcpServersEnc
  }
  writeSettings(settings)
  return servers.map(mcpView)
}

export function saveProvider(provider: Provider): SettingsStatus {
  const settings = readSettings()
  settings.provider = provider
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveModel(model: string, provider: Provider = resolveProvider()): SettingsStatus {
  const settings = readSettings()
  const trimmed = model.trim()
  if (provider === 'qoder') {
    if (trimmed) settings.qoderModel = trimmed
    else delete settings.qoderModel
  } else if (provider === 'claude-cli') {
    if (trimmed) settings.claudeModel = trimmed
    else delete settings.claudeModel
  } else if (provider === 'opencode') {
    if (trimmed) settings.openCodeModel = trimmed
    else delete settings.openCodeModel
  } else if (provider === 'gemini') {
    if (trimmed) settings.geminiModel = trimmed
    else delete settings.geminiModel
  } else {
    if (trimmed) settings.model = trimmed
    else delete settings.model
  }
  writeSettings(settings)
  return getSettingsStatus()
}

export function resolvePrivacyShield(): boolean {
  const fromEnv = process.env.SMARTIDE_PRIVACY_SHIELD?.trim().toLowerCase()
  if (['off', 'false', '0', 'no'].includes(fromEnv ?? '')) return false
  if (['on', 'true', '1', 'yes'].includes(fromEnv ?? '')) return true
  return readSettings().privacyShield === true
}

export function savePrivacyShield(value: boolean): SettingsStatus {
  const settings = readSettings()
  if (value) settings.privacyShield = true
  else delete settings.privacyShield
  writeSettings(settings)
  return getSettingsStatus()
}

export function resolveUrlAllowlist(): string[] {
  const fromEnv = process.env.SMARTIDE_URL_ALLOWLIST?.trim()
  if (fromEnv) {
    return fromEnv
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  }
  const stored = readSettings().urlAllowlist
  return Array.isArray(stored)
    ? stored.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean)
    : []
}

export function saveUrlAllowlist(entries: string[]): SettingsStatus {
  const settings = readSettings()
  const cleaned = entries
    .map((entry) => String(entry).trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 200)
  if (cleaned.length) settings.urlAllowlist = cleaned
  else delete settings.urlAllowlist
  writeSettings(settings)
  return getSettingsStatus()
}

export function resolveOtelEndpoint(): string {
  return process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || readSettings().otelEndpoint?.trim() || ''
}

export function saveOtelEndpoint(endpoint: string): SettingsStatus {
  const settings = readSettings()
  const trimmed = endpoint.trim()
  if (trimmed && !/^https?:\/\//i.test(trimmed)) {
    throw new Error('Use an http:// or https:// OTLP endpoint URL.')
  }
  if (trimmed) settings.otelEndpoint = trimmed.slice(0, 500)
  else delete settings.otelEndpoint
  writeSettings(settings)
  return getSettingsStatus()
}

export function resolvePermissionPreset(): PermissionPreset {
  const fromEnv = process.env.SMARTIDE_PERMISSION_PRESET?.trim().toLowerCase()
  if (fromEnv === 'read-only' || fromEnv === 'workspace' || fromEnv === 'unrestricted') return fromEnv
  return parsePermissionPreset(readSettings().permissionPreset)
}

export function savePermissionPreset(value: unknown): SettingsStatus {
  if (value !== 'read-only' && value !== 'workspace' && value !== 'unrestricted') {
    throw new Error('Unknown permission preset.')
  }
  const settings = readSettings()
  if (value === 'workspace') delete settings.permissionPreset
  else settings.permissionPreset = value
  writeSettings(settings)
  return getSettingsStatus()
}
