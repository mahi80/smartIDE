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
import { normalizeEnterpriseUrl } from '../shared/cloudHostCore'

const DEFAULT_MODEL = 'claude-sonnet-5-5'
const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:8080/v1'
const DEFAULT_LOCAL_MODEL = 'local-model'
const DEFAULT_QODER_MODEL = 'Auto'
const DEFAULT_CLAUDE_CLI_MODEL = 'sonnet'
const DEFAULT_OPENROUTER_MODEL = 'openrouter/auto'
const DEFAULT_OPENCODE_MODEL = 'big-pickle'
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'
const DEFAULT_OPENAI_MODEL = 'gpt-4.1'
const DEFAULT_COPILOT_MODEL = 'gpt-4o'
const DEFAULT_VERTEX_MODEL = 'google/gemini-2.5-flash'
const DEFAULT_VERTEX_LOCATION = 'us-central1'
const DEFAULT_BEDROCK_MODEL = 'amazon.nova-pro-v1:0'

interface StoredSettings {
  apiKeyEnc?: string
  openRouterKeyEnc?: string
  openRouterModel?: string
  interviewOpenRouterModel?: string
  openCodeKeyEnc?: string
  geminiKeyEnc?: string
  openAiKeyEnc?: string
  vertexCredsEnc?: string
  bedrockCredsEnc?: string
  groqKeyEnc?: string
  atlassianEnc?: Record<string, string>
  githubTokenEnc?: string
  gitlabTokenEnc?: string
  githubEnterpriseUrl?: string
  githubEnterpriseTokenEnc?: string
  gitlabEnterpriseUrl?: string
  gitlabEnterpriseTokenEnc?: string
  pgUrlEnc?: string
  mayaPgHistory?: boolean
  mcpServersEnc?: string
  provider?: Provider
  secondaryProvider?: Provider
  model?: string
  localBaseUrl?: string
  localModel?: string
  qoderModel?: string
  claudeModel?: string
  openCodeModel?: string
  geminiModel?: string
  openAiModel?: string
  copilotModel?: string
  vertexProject?: string
  vertexLocation?: string
  vertexModel?: string
  bedrockRegion?: string
  bedrockModel?: string
  privacyShield?: boolean
  urlAllowlist?: string[]
  otelEndpoint?: string
  runtime?: RuntimeKind
  wslDistro?: string
  overlayClickThrough?: boolean
  teamLeadReview?: boolean
  sessionMemory?: boolean
  interviewAssistant?: boolean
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

export function isProvider(value: unknown): value is Provider {
  return (
    value === 'local' ||
    value === 'anthropic' ||
    value === 'qoder' ||
    value === 'claude-cli' ||
    value === 'opencode' ||
    value === 'gemini' ||
    value === 'openai' ||
    value === 'copilot' ||
    value === 'bedrock' ||
    value === 'vertex'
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
  return isProvider(stored) ? stored : 'local'
}

export function resolveSecondaryProvider(): Provider | null {
  const stored = readSettings().secondaryProvider
  if (!isProvider(stored)) return null
  const primary = resolveProvider()
  return stored === primary ? null : stored
}

export function resolveModel(): string {
  return process.env.SMARTIDE_MODEL?.trim() || readSettings().model?.trim() || DEFAULT_MODEL
}

export function resolveLocalBaseUrl(): string {
  const raw =
    process.env.SMARTIDE_LOCAL_BASE_URL?.trim() ||
    readSettings().localBaseUrl?.trim() ||
    DEFAULT_LOCAL_BASE_URL
  return raw.replace(/\/+$/, '')
}

export function resolveLocalModel(): string {
  return (
    process.env.SMARTIDE_LOCAL_MODEL?.trim() ||
    readSettings().localModel?.trim() ||
    DEFAULT_LOCAL_MODEL
  )
}

export function resolveLocalThinkingEnabled(): boolean {
  const raw = process.env.SMARTIDE_LOCAL_THINKING?.trim().toLowerCase()
  return ['on', 'true', '1', 'yes'].includes(raw ?? '')
}

export function saveLocalBaseUrl(url: string): SettingsStatus {
  const settings = readSettings()
  const trimmed = String(url ?? '').trim().replace(/\/+$/, '')
  if (trimmed && !/^https?:\/\/[^\s/]+/i.test(trimmed)) {
    throw new Error('Use an http:// or https:// URL for the local model server, for example http://127.0.0.1:8080/v1.')
  }
  if (trimmed) settings.localBaseUrl = trimmed.slice(0, 500)
  else delete settings.localBaseUrl
  writeSettings(settings)
  return getSettingsStatus()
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

function decryptStored(encrypted: string | undefined): string | null {
  if (!encrypted) return null
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  } catch {
    return null
  }
}

export function resolveOpenAiKey(): string | null {
  const fromEnv = process.env.OPENAI_API_KEY?.trim()
  if (fromEnv) return fromEnv
  return decryptStored(readSettings().openAiKeyEnc)
}

export function resolveOpenAiModel(): string {
  return (
    process.env.SMARTIDE_OPENAI_MODEL?.trim() ||
    readSettings().openAiModel?.trim() ||
    DEFAULT_OPENAI_MODEL
  )
}

export function resolveOpenAiBaseUrl(): string {
  const raw = process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1'
  return raw.replace(/\/+$/, '')
}

export function resolveCopilotModel(): string {
  return (
    process.env.SMARTIDE_COPILOT_MODEL?.trim() ||
    readSettings().copilotModel?.trim() ||
    DEFAULT_COPILOT_MODEL
  )
}

export function resolveVertexAccessTokenEnv(): string | null {
  return (
    process.env.VERTEX_ACCESS_TOKEN?.trim() ||
    process.env.GOOGLE_OAUTH_ACCESS_TOKEN?.trim() ||
    null
  )
}

export function resolveVertexServiceAccountJson(): string | null {
  const fromEnv = process.env.VERTEX_SERVICE_ACCOUNT_JSON?.trim()
  if (fromEnv) return fromEnv
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  if (credentialsPath) {
    try {
      const content = readFileSync(credentialsPath, 'utf8').trim()
      if (content) return content
    } catch {
      /* fall through to stored credentials */
    }
  }
  return decryptStored(readSettings().vertexCredsEnc)
}

export function resolveVertexProject(): string {
  return (
    process.env.VERTEX_PROJECT?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    readSettings().vertexProject?.trim() ||
    ''
  )
}

export function resolveVertexLocation(): string {
  return (
    process.env.VERTEX_LOCATION?.trim() ||
    readSettings().vertexLocation?.trim() ||
    DEFAULT_VERTEX_LOCATION
  )
}

export function resolveVertexModel(): string {
  return (
    process.env.SMARTIDE_VERTEX_MODEL?.trim() ||
    readSettings().vertexModel?.trim() ||
    DEFAULT_VERTEX_MODEL
  )
}

export function resolveBedrockCredentials(): {
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
} | null {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim()
  if (accessKeyId && secretAccessKey) {
    const sessionToken = process.env.AWS_SESSION_TOKEN?.trim()
    return sessionToken ? { accessKeyId, secretAccessKey, sessionToken } : { accessKeyId, secretAccessKey }
  }
  const stored = decryptStored(readSettings().bedrockCredsEnc)
  if (!stored) return null
  try {
    const parsed = JSON.parse(stored) as { accessKeyId?: unknown; secretAccessKey?: unknown; sessionToken?: unknown }
    if (typeof parsed.accessKeyId !== 'string' || typeof parsed.secretAccessKey !== 'string') return null
    if (!parsed.accessKeyId || !parsed.secretAccessKey) return null
    if (typeof parsed.sessionToken === 'string' && parsed.sessionToken) {
      return { accessKeyId: parsed.accessKeyId, secretAccessKey: parsed.secretAccessKey, sessionToken: parsed.sessionToken }
    }
    return { accessKeyId: parsed.accessKeyId, secretAccessKey: parsed.secretAccessKey }
  } catch {
    return null
  }
}

export function resolveBedrockRegion(): string {
  return (
    process.env.AWS_REGION?.trim() ||
    process.env.AWS_DEFAULT_REGION?.trim() ||
    readSettings().bedrockRegion?.trim() ||
    'us-east-1'
  )
}

export function resolveBedrockModel(): string {
  return (
    process.env.SMARTIDE_BEDROCK_MODEL?.trim() ||
    readSettings().bedrockModel?.trim() ||
    DEFAULT_BEDROCK_MODEL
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

export function resolveInterviewOpenRouterModel(): string | undefined {
  const settings = readSettings()
  if (settings.interviewAssistant === false) return undefined
  return settings.interviewOpenRouterModel === 'openai/gpt-5.4-mini'
    ? settings.interviewOpenRouterModel
    : undefined
}

export function resolveOpenRouterModel(): string {
  return (
    process.env.SMARTIDE_OPENROUTER_MODEL?.trim() ||
    readSettings().openRouterModel?.trim() ||
    DEFAULT_OPENROUTER_MODEL
  )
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

export function readTracker(scope: string): import('./atlassian').TrackerAccount | null {
  const encrypted = readSettings().atlassianEnc?.[scope]
  if (!encrypted) return null
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, 'base64')))
  } catch {
    throw new Error('Unable to unlock Atlassian credentials. Reconnect this workspace.')
  }
}

export function saveTracker(scope: string, account: import('./atlassian').TrackerAccount | null): void {
  const settings = readSettings()
  const accounts = settings.atlassianEnc ??= {}
  if (account) {
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('Encrypted credential storage is unavailable on this system.')
    }
    accounts[scope] = safeStorage.encryptString(JSON.stringify(account)).toString('base64')
  } else delete accounts[scope]
  writeSettings(settings)
}

export function resolveGithubToken(): string | null {
  return resolveGitToken(['GITHUB_TOKEN', 'GH_TOKEN'], readSettings().githubTokenEnc)
}

export function resolveGitlabToken(): string | null {
  return resolveGitToken(['GITLAB_TOKEN', 'GL_TOKEN'], readSettings().gitlabTokenEnc)
}

function resolveEnterpriseUrl(envName: string, stored: string | undefined): string {
  const raw = process.env[envName]?.trim() || stored?.trim() || ''
  if (!raw) return ''
  try {
    return normalizeEnterpriseUrl(raw)
  } catch {
    return ''
  }
}

export function resolveGithubEnterpriseUrl(): string {
  return resolveEnterpriseUrl('GITHUB_ENTERPRISE_URL', readSettings().githubEnterpriseUrl)
}

export function resolveGithubEnterpriseToken(): string | null {
  return resolveGitToken(
    ['GITHUB_ENTERPRISE_TOKEN', 'GH_ENTERPRISE_TOKEN'],
    readSettings().githubEnterpriseTokenEnc
  )
}

export function resolveGitlabEnterpriseUrl(): string {
  return resolveEnterpriseUrl('GITLAB_ENTERPRISE_URL', readSettings().gitlabEnterpriseUrl)
}

export function resolveGitlabEnterpriseToken(): string | null {
  return resolveGitToken(['GITLAB_ENTERPRISE_TOKEN'], readSettings().gitlabEnterpriseTokenEnc)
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

export function resolveMayaPgUrl(): string | null {
  return readSettings().mayaPgHistory ? resolvePgUrl() : null
}

export function saveMayaPgHistory(enabled: boolean): SettingsStatus {
  const settings = readSettings()
  settings.mayaPgHistory = enabled && Boolean(resolvePgUrl())
  writeSettings(settings)
  return getSettingsStatus()
}

export function savePgUrl(url: string): SettingsStatus {
  const trimmed = url.trim()
  const settings = readSettings()
  delete settings.mayaPgHistory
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

function saveGitToken(
  field:
    | 'githubTokenEnc'
    | 'gitlabTokenEnc'
    | 'githubEnterpriseTokenEnc'
    | 'gitlabEnterpriseTokenEnc',
  key: string
): SettingsStatus {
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

function saveEnterpriseUrl(
  field: 'githubEnterpriseUrl' | 'gitlabEnterpriseUrl',
  rawUrl: string
): SettingsStatus {
  const settings = readSettings()
  if (!rawUrl.trim()) {
    delete settings[field]
    writeSettings(settings)
    return getSettingsStatus()
  }
  settings[field] = normalizeEnterpriseUrl(rawUrl)
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveGithubEnterpriseUrl(url: string): SettingsStatus {
  return saveEnterpriseUrl('githubEnterpriseUrl', url)
}

export function saveGithubEnterpriseToken(token: string): SettingsStatus {
  return saveGitToken('githubEnterpriseTokenEnc', token)
}

export function saveGitlabEnterpriseUrl(url: string): SettingsStatus {
  return saveEnterpriseUrl('gitlabEnterpriseUrl', url)
}

export function saveGitlabEnterpriseToken(token: string): SettingsStatus {
  return saveGitToken('gitlabEnterpriseTokenEnc', token)
}

export function resolveOverlayClickThrough(): boolean {
  return readSettings().overlayClickThrough === true
}

export function resolveSessionMemoryEnabled(): boolean {
  return readSettings().sessionMemory !== false
}

export function saveSessionMemoryEnabled(enabled: boolean): boolean {
  const settings = readSettings()
  if (enabled) delete settings.sessionMemory
  else settings.sessionMemory = false
  writeSettings(settings)
  return enabled
}

export function resolveInterviewAssistantEnabled(): boolean {
  return readSettings().interviewAssistant !== false
}

export function saveInterviewAssistantEnabled(enabled: boolean): boolean {
  const settings = readSettings()
  if (enabled) delete settings.interviewAssistant
  else settings.interviewAssistant = false
  writeSettings(settings)
  return enabled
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
  const stored = readSettings()
  const openAiEnv = Boolean(process.env.OPENAI_API_KEY?.trim())
  const openAiStored = Boolean(stored.openAiKeyEnc)
  const vertexEnv = Boolean(
    process.env.VERTEX_ACCESS_TOKEN?.trim() ||
      process.env.GOOGLE_OAUTH_ACCESS_TOKEN?.trim() ||
      process.env.VERTEX_SERVICE_ACCOUNT_JSON?.trim() ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  )
  const vertexStored = Boolean(stored.vertexCredsEnc)
  const bedrockEnv = Boolean(
    process.env.AWS_ACCESS_KEY_ID?.trim() && process.env.AWS_SECRET_ACCESS_KEY?.trim()
  )
  const bedrockStored = Boolean(stored.bedrockCredsEnc)
  const githubStored = Boolean(readSettings().githubTokenEnc)
  const gitlabStored = Boolean(readSettings().gitlabTokenEnc)
  const hasGithubEnterpriseEnv = Boolean(
    process.env.GITHUB_ENTERPRISE_TOKEN?.trim() || process.env.GH_ENTERPRISE_TOKEN?.trim()
  )
  const hasGitlabEnterpriseEnv = Boolean(process.env.GITLAB_ENTERPRISE_TOKEN?.trim())
  const githubEnterpriseStored = Boolean(stored.githubEnterpriseTokenEnc)
  const gitlabEnterpriseStored = Boolean(stored.gitlabEnterpriseTokenEnc)
  const pgEnv = Boolean(process.env.SMARTIDE_PG_URL?.trim())
  const pgStored = Boolean(readSettings().pgUrlEnc)
  return {
    hasKey: hasEnv || hasStored,
    keySource: hasEnv ? 'env' : hasStored ? 'stored' : 'none',
    provider: resolveProvider(),
    secondaryProvider: resolveSecondaryProvider(),
    model: resolveModel(),
    localModel: resolveLocalModel(),
    localBaseUrl: resolveLocalBaseUrl(),
    qoderModel: resolveQoderModel(),
    claudeModel: resolveClaudeCliModel(),
    claudeCliAvailable: claudeCliAvailable(),
    openCodeKeySource: openCodeEnv ? 'env' : openCodeStored ? 'stored' : 'none',
    openCodeModel: resolveOpenCodeModel(),
    geminiKeySource: geminiEnv ? 'env' : geminiStored ? 'stored' : 'none',
    geminiModel: resolveGeminiModel(),
    openAiKeySource: openAiEnv ? 'env' : openAiStored ? 'stored' : 'none',
    openAiModel: resolveOpenAiModel(),
    copilotModel: resolveCopilotModel(),
    bedrockCredsSource: bedrockEnv ? 'env' : bedrockStored ? 'stored' : 'none',
    bedrockRegion: resolveBedrockRegion(),
    bedrockModel: resolveBedrockModel(),
    vertexCredsSource: vertexEnv ? 'env' : vertexStored ? 'stored' : 'none',
    vertexProject: resolveVertexProject(),
    vertexLocation: resolveVertexLocation(),
    vertexModel: resolveVertexModel(),
    groqKeySource: groqEnv ? 'env' : groqStored ? 'stored' : 'none',
    openRouterKeySource: openRouterEnv ? 'env' : openRouterStored ? 'stored' : 'none',
    openRouterModel: resolveOpenRouterModel(),
    githubTokenSource: hasGithubEnv ? 'env' : githubStored ? 'stored' : 'none',
    gitlabTokenSource: hasGitlabEnv ? 'env' : gitlabStored ? 'stored' : 'none',
    githubEnterpriseUrl: resolveGithubEnterpriseUrl(),
    githubEnterpriseTokenSource: hasGithubEnterpriseEnv
      ? 'env'
      : githubEnterpriseStored
        ? 'stored'
        : 'none',
    gitlabEnterpriseUrl: resolveGitlabEnterpriseUrl(),
    gitlabEnterpriseTokenSource: hasGitlabEnterpriseEnv
      ? 'env'
      : gitlabEnterpriseStored
        ? 'stored'
        : 'none',
    pgUrlSource: pgEnv ? 'env' : pgStored ? 'stored' : 'none',
    mayaPgHistory: Boolean(stored.mayaPgHistory),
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

export function saveOpenRouterModel(model: string): SettingsStatus {
  const settings = readSettings()
  const trimmed = model.trim()
  if (trimmed) settings.openRouterModel = trimmed
  else delete settings.openRouterModel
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

export function saveOpenAiKey(key: string): SettingsStatus {
  const trimmed = key.trim()
  if (trimmed.length < 10) {
    throw new Error('That key looks too short.')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Encrypted credential storage is unavailable on this system.')
  }
  const settings = readSettings()
  settings.openAiKeyEnc = safeStorage.encryptString(trimmed).toString('base64')
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveVertexCreds(
  serviceAccountJson: string,
  project: string,
  location: string
): SettingsStatus {
  const raw = serviceAccountJson.trim()
  const settings = readSettings()
  if (raw) {
    let parsed: { client_email?: unknown; private_key?: unknown; project_id?: unknown }
    try {
      parsed = JSON.parse(raw) as typeof parsed
    } catch {
      throw new Error('Vertex credentials must be the service account JSON key file contents.')
    }
    if (
      typeof parsed.client_email !== 'string' ||
      typeof parsed.private_key !== 'string' ||
      !parsed.private_key.includes('PRIVATE KEY')
    ) {
      throw new Error('That JSON is missing client_email or private_key for a Google service account.')
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Encrypted credential storage is unavailable on this system.')
    }
    settings.vertexCredsEnc = safeStorage.encryptString(raw).toString('base64')
  }
  const cleanProject = project.trim()
  if (cleanProject && !/^[a-z0-9.:-]+$/i.test(cleanProject)) {
    throw new Error('Vertex project id contains unexpected characters.')
  }
  const cleanLocation = location.trim()
  if (cleanLocation && !/^[a-z0-9-]+$/i.test(cleanLocation)) {
    throw new Error('Vertex location must look like us-central1.')
  }
  if (cleanProject) settings.vertexProject = cleanProject
  else delete settings.vertexProject
  if (cleanLocation) settings.vertexLocation = cleanLocation
  else delete settings.vertexLocation
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveBedrockCreds(
  accessKeyId: string,
  secretAccessKey: string,
  sessionToken: string,
  region: string
): SettingsStatus {
  const id = accessKeyId.trim()
  const secret = secretAccessKey.trim()
  const session = sessionToken.trim()
  const settings = readSettings()
  if (id || secret) {
    if (id.length < 16 || secret.length < 16) {
      throw new Error('Enter both the AWS access key id and the secret access key.')
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Encrypted credential storage is unavailable on this system.')
    }
    const payload = JSON.stringify({
      accessKeyId: id,
      secretAccessKey: secret,
      ...(session ? { sessionToken: session } : {})
    })
    settings.bedrockCredsEnc = safeStorage.encryptString(payload).toString('base64')
  }
  const cleanRegion = region.trim()
  if (cleanRegion && !/^[a-z0-9-]+$/i.test(cleanRegion)) {
    throw new Error('AWS region must look like us-east-1.')
  }
  if (cleanRegion) settings.bedrockRegion = cleanRegion
  else delete settings.bedrockRegion
  writeSettings(settings)
  return getSettingsStatus()
}

function sanitizeMcpUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw || raw.length > 2048) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password) return ''
    return url.toString()
  } catch {
    return ''
  }
}

function sanitizeMcpHeaders(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {}
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/^[A-Za-z0-9-]{1,80}$/.test(key) && typeof entry === 'string') headers[key] = entry
    }
  }
  return headers
}

function sanitizeMcpServers(value: unknown): McpServerConfig[] {
  if (!Array.isArray(value)) return []
  const servers: McpServerConfig[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) continue
    const transport = raw.transport === 'http' ? 'http' : 'stdio'
    const command = typeof raw.command === 'string' ? raw.command.trim() : ''
    const url = transport === 'http' ? sanitizeMcpUrl(raw.url) : ''
    if (transport === 'stdio' && !command) continue
    if (transport === 'http' && !url) continue
    const args = Array.isArray(raw.args)
      ? raw.args.filter((arg): arg is string => typeof arg === 'string')
      : []
    const env: Record<string, string> = {}
    if (transport === 'stdio' && raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
      for (const [key, entry] of Object.entries(raw.env as Record<string, unknown>)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof entry === 'string') env[key] = entry
      }
    }
    const headers = transport === 'http' ? sanitizeMcpHeaders(raw.headers) : {}
    servers.push({
      name,
      command,
      args,
      env,
      transport,
      ...(url ? { url } : {}),
      ...(transport === 'http' ? { headers } : {}),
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
    transport: server.transport === 'http' ? 'http' : 'stdio',
    ...(server.url ? { url: server.url } : {}),
    headerKeys: Object.keys(server.headers ?? {}),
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
    if (!server.enabled || server.transport === 'http' || !server.command) continue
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
    const previous = existing.get(server.name)
    const submitted = inputs.find((input) => input?.name === server.name)
    const keepEnv = (submitted?.keepEnv ?? false) === true
    const keepHeaders = (submitted?.keepHeaders ?? false) === true
    const env = keepEnv ? previous?.env ?? {} : server.env ?? {}
    if (server.transport === 'http') {
      const headers = keepHeaders ? previous?.headers ?? {} : server.headers ?? {}
      servers.push({ ...server, env: {}, headers })
    } else {
      servers.push({ ...server, env })
    }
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
  if (settings.secondaryProvider === provider) delete settings.secondaryProvider
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveSecondaryProvider(provider: Provider | null): SettingsStatus {
  const settings = readSettings()
  if (provider != null) {
    if (!isProvider(provider)) throw new Error('Unknown provider.')
    if (provider === resolveProvider()) {
      throw new Error('The secondary provider must be different from the primary provider.')
    }
    settings.secondaryProvider = provider
  } else {
    delete settings.secondaryProvider
  }
  writeSettings(settings)
  return getSettingsStatus()
}

export function saveModel(model: string, provider: Provider = resolveProvider()): SettingsStatus {
  const settings = readSettings()
  const trimmed = model.trim()
  if (provider === 'local') {
    if (trimmed) settings.localModel = trimmed
    else delete settings.localModel
  } else if (provider === 'qoder') {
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
  } else if (provider === 'openai') {
    if (trimmed) settings.openAiModel = trimmed
    else delete settings.openAiModel
  } else if (provider === 'copilot') {
    if (trimmed) settings.copilotModel = trimmed
    else delete settings.copilotModel
  } else if (provider === 'bedrock') {
    if (trimmed) settings.bedrockModel = trimmed
    else delete settings.bedrockModel
  } else if (provider === 'vertex') {
    if (trimmed) settings.vertexModel = trimmed
    else delete settings.vertexModel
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
