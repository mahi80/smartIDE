import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Provider, RuntimeKind, SettingsStatus } from '../shared/types'
import { claudeCliAvailable } from './claudeCli'

const DEFAULT_MODEL = 'claude-sonnet-5-5'
const DEFAULT_QODER_MODEL = 'Auto'
const DEFAULT_CLAUDE_CLI_MODEL = 'sonnet'
const DEFAULT_OPENROUTER_MODEL = 'openrouter/auto'

interface StoredSettings {
  apiKeyEnc?: string
  openRouterKeyEnc?: string
  groqKeyEnc?: string
  githubTokenEnc?: string
  gitlabTokenEnc?: string
  pgUrlEnc?: string
  provider?: Provider
  model?: string
  qoderModel?: string
  claudeModel?: string
  runtime?: RuntimeKind
  wslDistro?: string
  overlayClickThrough?: boolean
  teamLeadReview?: boolean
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
  return value === 'anthropic' || value === 'qoder' || value === 'claude-cli'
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
  if (fromEnv === 'anthropic' || fromEnv === 'qoder' || fromEnv === 'claude-cli') return fromEnv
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
    groqKeySource: groqEnv ? 'env' : groqStored ? 'stored' : 'none',
    openRouterKeySource: openRouterEnv ? 'env' : openRouterStored ? 'stored' : 'none',
    githubTokenSource: hasGithubEnv ? 'env' : githubStored ? 'stored' : 'none',
    gitlabTokenSource: hasGitlabEnv ? 'env' : gitlabStored ? 'stored' : 'none',
    pgUrlSource: pgEnv ? 'env' : pgStored ? 'stored' : 'none',
    runtime: resolveRuntime(),
    wslDistro: resolveWslDistro(),
    overlayClickThrough: resolveOverlayClickThrough(),
    teamLeadReview: resolveTeamLeadReview()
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
  } else {
    if (trimmed) settings.model = trimmed
    else delete settings.model
  }
  writeSettings(settings)
  return getSettingsStatus()
}
