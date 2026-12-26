import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatHarnessSummary, type HarnessSummary } from '../../shared/harnessEvalCore'
import type { ReactElement } from 'react'
import type {
  CollabState,
  LicenseStatus,
  McpServerConfig,
  McpServerView,
  ModelOption,
  PhonePairing,
  PermissionPreset,
  PhoneStatus,
  Provider,
  RuntimeKind,
  SettingsStatus,
  UpdateStatus,
  WslStatus
} from '../../shared/types'
import { describePermissionPreset } from '../../shared/sandboxCore'
import { cleanError } from './errors'
import { highlightToHtml } from './highlight'
import { IS_LINUX, IS_MAC, IS_WIN, MOD_ALT } from './platform'
import { useTheme } from './theme'

interface Props {
  status: SettingsStatus | null
  onClose: () => void
  onStatus: (status: SettingsStatus) => void
}

const KEY_HINTS: Record<SettingsStatus['keySource'], string> = {
  env: 'Using ANTHROPIC_API_KEY from the environment. It overrides any saved key.',
  stored: 'A key is saved and encrypted for this user account.',
  none: 'No key set yet.'
}

const GROQ_HINTS: Record<SettingsStatus['groqKeySource'], string> = {
  env: 'Using GROQ_API_KEY from the environment. It overrides any saved key.',
  stored:
    'Groq is the primary speech-to-text provider and is saved encrypted for this user account. Local Whisper is the fallback.',
  none:
    'Recommended for interview transcription. Without a Groq key, SmartIDE uses local Whisper only. With a key, Groq transcribes first and local Whisper is the fallback.'
}

const OPENROUTER_HINTS: Record<SettingsStatus['openRouterKeySource'], string> = {
  env: 'Using OPENROUTER_API_KEY from the environment. It overrides any saved key.',
  stored:
    'OpenRouter fallback key is saved and encrypted for this user account. Chat, planner, design docs, inline completion and MCP sampling use it when Claude is unavailable.',
  none:
    'Optional. If the primary LLM fails — or no Anthropic key is set — chat, planner, design docs, inline completion and MCP sampling are retried through OpenRouter with the model selected below (default openrouter/auto).'
}

const GITHUB_HINTS: Record<SettingsStatus['githubTokenSource'], string> = {
  env: 'Using GITHUB_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitHub token is saved and encrypted for this user account.',
  none: 'Optional. Needed to browse and clone private repos, push, and open pull requests.'
}

const GITLAB_HINTS: Record<SettingsStatus['gitlabTokenSource'], string> = {
  env: 'Using GITLAB_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitLab token is saved and encrypted for this user account.',
  none: 'Optional. Needed to browse and clone private projects, push, and open merge requests.'
}

const GITHUB_ENTERPRISE_HINTS: Record<SettingsStatus['githubEnterpriseTokenSource'], string> = {
  env: 'Using GITHUB_ENTERPRISE_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitHub Enterprise token is saved and encrypted for this user account.',
  none:
    'Optional. Needed to list, create and push GitHub Enterprise repositories through the API. Git can still use credentials already saved on this PC.'
}

const GITLAB_ENTERPRISE_HINTS: Record<SettingsStatus['gitlabEnterpriseTokenSource'], string> = {
  env: 'Using GITLAB_ENTERPRISE_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitLab Enterprise token is saved and encrypted for this user account.',
  none:
    'Optional. Needed to list, create and push GitLab Enterprise projects through the API. Git can still use credentials already saved on this PC.'
}

const PG_HINTS: Record<SettingsStatus['pgUrlSource'], string> = {
  env: 'Using SMARTIDE_PG_URL from the environment. It overrides any saved URL.',
  stored:
    'A PostgreSQL URL is saved and encrypted on this device. Plans checkpoint to it when it is reachable, with a local file as fallback.',
  none: 'Optional. Without PostgreSQL, plan checkpoints are kept in a local file under the app data folder.'
}

const OPENCODE_HINTS: Record<SettingsStatus['openCodeKeySource'], string> = {
  env: 'Using OPENCODE_API_KEY from the environment. It overrides any saved key.',
  stored: 'An OpenCode Console key is saved and encrypted for this user account.',
  none:
    'Add an OpenCode Console key (opencode.ai) for the OpenCode backend. Free models are listed first, but opencode.ai only serves them to OpenCode clients and OpenCode Console / Go accounts.'
}

const GEMINI_HINTS: Record<SettingsStatus['geminiKeySource'], string> = {
  env: 'Using GEMINI_API_KEY (or GOOGLE_API_KEY) from the environment. It overrides any saved key.',
  stored: 'A Gemini API key is saved and encrypted for this user account.',
  none:
    'Add a personal Gemini API key from Google AI Studio (aistudio.google.com/apikey) for the Gemini backend. Flash models have a free tier.'
}

const PROVIDER_HINTS: Record<Provider, string> = {
  local:
    'Runs a local Qwen model through an OpenAI-compatible llama-server on this machine or a LAN/tunnel URL. Default server: http://127.0.0.1:8080/v1. The model is text-only, so screenshots are skipped; replies use fast mode without thinking unless SMARTIDE_LOCAL_THINKING=on.',
  anthropic:
    'Claude models are read from your Anthropic key. The key stays encrypted on this device.',
  qoder:
    'Runs through the Qoder CLI signed in on this device, using your Qoder plan. No Anthropic key is needed.',
  'claude-cli':
    'Runs through the Claude Code CLI signed in with your Claude subscription seat. No Anthropic key is needed.',
  opencode:
    'Runs through OpenCode (opencode.ai) with an OpenAI-compatible API key. 130+ models are listed with the free ones first; chat, planner, design docs, runs and tests all use the selected model.',
  gemini:
    'Runs through the Gemini API with your own Google AI Studio key. Gemini 4 / 2.5 family models are listed with the free-tier Flash models marked; chat, planner, design docs and runs all use the selected model.',
  openai:
    'Runs through the OpenAI API with your own API key (or OPENAI_API_KEY). Uses Chat Completions, so streaming, tools and usage work across chat, planner, design docs and runs.',
  copilot:
    'Uses your GitHub token (from the GitHub section) to exchange a short-lived Copilot API token. Requires an active GitHub Copilot subscription; the GitHub token is never shown or logged.',
  bedrock:
    'Calls Amazon Bedrock through the Converse API with SigV4 request signing. Save an AWS access key pair (and optional session token) plus region; credentials stay encrypted on this device.',
  vertex:
    'Calls Vertex AI through its OpenAI-compatible endpoint using a Google service account. Save the service account JSON (with Vertex AI User role) plus project and location; the private key stays encrypted on this device.'
}

const PROVIDER_ORDER: Provider[] = [
  'local',
  'anthropic',
  'qoder',
  'claude-cli',
  'opencode',
  'gemini',
  'openai',
  'copilot',
  'bedrock',
  'vertex'
]

const PROVIDER_LABELS: Record<Provider, string> = {
  local: 'Local Qwen',
  anthropic: 'Claude API',
  qoder: 'Qoder CLI',
  'claude-cli': 'Claude CLI',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  openai: 'OpenAI',
  copilot: 'GitHub Copilot',
  bedrock: 'Amazon Bedrock',
  vertex: 'Google Vertex AI'
}

function providerModel(status: SettingsStatus, target: Provider): string {
  switch (target) {
    case 'local':
      return status.localModel
    case 'qoder':
      return status.qoderModel
    case 'claude-cli':
      return status.claudeModel
    case 'opencode':
      return status.openCodeModel
    case 'gemini':
      return status.geminiModel
    case 'openai':
      return status.openAiModel
    case 'copilot':
      return status.copilotModel
    case 'bedrock':
      return status.bedrockModel
    case 'vertex':
      return status.vertexModel
    default:
      return status.model
  }
}

function modelLoadingHint(target: Provider): string {
  switch (target) {
    case 'local':
      return 'Reading the local llama-server model list…'
    case 'qoder':
      return 'Reading your Qoder account…'
    case 'claude-cli':
      return 'Using Claude Code model aliases…'
    case 'opencode':
      return 'Reading the OpenCode model list…'
    case 'gemini':
      return 'Reading the Gemini model list…'
    case 'openai':
      return 'Reading the OpenAI model list…'
    case 'copilot':
      return 'Exchanging the GitHub token for a Copilot model list…'
    case 'bedrock':
      return 'Listing Bedrock foundation models…'
    case 'vertex':
      return 'Listing Vertex AI Gemini models…'
    default:
      return 'Reading your Anthropic account…'
  }
}

function parseMcpArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) args.push(current)
  return args
}

function parseMcpEnv(raw: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) env[key] = line.slice(index + 1)
  }
  return env
}

function parseMcpHeaders(raw: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    if (/^[A-Za-z0-9-]{1,80}$/.test(key)) headers[key] = line.slice(index + 1).trim()
  }
  return headers
}

function readStoredRoots(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem('smartide.projects') ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((root): root is string => typeof root === 'string' && root.length > 0)
      : []
  } catch {
    return []
  }
}

function formatExpiry(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function SettingsPanel({ status, onClose, onStatus }: Props): ReactElement {
  const [keyDraft, setKeyDraft] = useState('')
  const [openRouterDraft, setOpenRouterDraft] = useState('')
  const [openRouterModel, setOpenRouterModel] = useState('')
  const [openRouterModels, setOpenRouterModels] = useState<ModelOption[]>([])
  const [openRouterModelsLoading, setOpenRouterModelsLoading] = useState(false)
  const [openRouterModelsError, setOpenRouterModelsError] = useState<string | null>(null)
  const [openCodeDraft, setOpenCodeDraft] = useState('')
  const [geminiDraft, setGeminiDraft] = useState('')
  const [openAiDraft, setOpenAiDraft] = useState('')
  const [vertexJsonDraft, setVertexJsonDraft] = useState('')
  const [vertexProjectDraft, setVertexProjectDraft] = useState('')
  const [vertexLocationDraft, setVertexLocationDraft] = useState('us-central1')
  const [bedrockAccessDraft, setBedrockAccessDraft] = useState('')
  const [bedrockSecretDraft, setBedrockSecretDraft] = useState('')
  const [bedrockSessionDraft, setBedrockSessionDraft] = useState('')
  const [bedrockRegionDraft, setBedrockRegionDraft] = useState('us-east-1')
  const [hooksDraft, setHooksDraft] = useState('[]')
  const hooksHighlight = useMemo(() => highlightToHtml(hooksDraft, 'json'), [hooksDraft])
  const [hooksMessage, setHooksMessage] = useState<string | null>(null)
  const [hooksBusy, setHooksBusy] = useState(false)
  const [harnessBusy, setHarnessBusy] = useState(false)
  const [harnessSummary, setHarnessSummary] = useState<HarnessSummary | null>(null)
  const [harnessError, setHarnessError] = useState<string | null>(null)
  const [groqDraft, setGroqDraft] = useState('')
  const [mcpServers, setMcpServers] = useState<McpServerView[]>([])
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpName, setMcpName] = useState('')
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio')
  const [mcpCommand, setMcpCommand] = useState('')
  const [mcpArgs, setMcpArgs] = useState('')
  const [mcpEnv, setMcpEnv] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpHeaders, setMcpHeaders] = useState('')
  const [githubDraft, setGithubDraft] = useState('')
  const [gitlabDraft, setGitlabDraft] = useState('')
  const [githubEnterpriseUrlDraft, setGithubEnterpriseUrlDraft] = useState('')
  const [githubEnterpriseTokenDraft, setGithubEnterpriseTokenDraft] = useState('')
  const [gitlabEnterpriseUrlDraft, setGitlabEnterpriseUrlDraft] = useState('')
  const [gitlabEnterpriseTokenDraft, setGitlabEnterpriseTokenDraft] = useState('')
  const [pgDraft, setPgDraft] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [provider, setProvider] = useState<Provider>('anthropic')
  const [secondaryProvider, setSecondaryProvider] = useState<Provider | null>(null)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [selectedModel, setSelectedModel] = useState('')
  const [secondaryModels, setSecondaryModels] = useState<ModelOption[]>([])
  const [secondaryModelsLoading, setSecondaryModelsLoading] = useState(false)
  const [secondaryModelsError, setSecondaryModelsError] = useState<string | null>(null)
  const [secondarySelectedModel, setSecondarySelectedModel] = useState('')
  const [phone, setPhone] = useState<PhoneStatus | null>(null)
  const [pairing, setPairing] = useState<PhonePairing | null>(null)
  const [pairingBusy, setPairingBusy] = useState(false)
  const [collab, setCollab] = useState<CollabState>({ role: 'none' })
  const [collabBusy, setCollabBusy] = useState(false)
  const [collabError, setCollabError] = useState<string | null>(null)
  const [collabCopied, setCollabCopied] = useState(false)
  const [inviteDraft, setInviteDraft] = useState('')
  const [nameDraft, setNameDraft] = useState('Guest')
  const [roots, setRoots] = useState<string[]>(readStoredRoots)
  const [license, setLicense] = useState<LicenseStatus | null>(null)
  const [licenseKey, setLicenseKey] = useState('')
  const [licenseBusy, setLicenseBusy] = useState(false)
  const [licenseMessage, setLicenseMessage] = useState<string | null>(null)
  const [licenseCopied, setLicenseCopied] = useState(false)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateMessage, setUpdateMessage] = useState<string | null>(null)
  const [runtime, setRuntime] = useState<RuntimeKind>('host')
  const [distro, setDistro] = useState('')
  const [wsl, setWsl] = useState<WslStatus | null>(null)
  const [wslBusy, setWslBusy] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const [teamLead, setTeamLead] = useState(true)
  const [privacyShield, setPrivacyShield] = useState(false)
  const [permissionPreset, setPermissionPreset] = useState<PermissionPreset>('workspace')
  const [allowlistDraft, setAllowlistDraft] = useState('')
  const [allowlistDirty, setAllowlistDirty] = useState(false)
  const [otelDraft, setOtelDraft] = useState('')
  const [otelDirty, setOtelDirty] = useState(false)
  const [localUrlDraft, setLocalUrlDraft] = useState('')
  const [localUrlDirty, setLocalUrlDirty] = useState(false)
  const [diagBusy, setDiagBusy] = useState(false)
  const [diagMessage, setDiagMessage] = useState<string | null>(null)
  const [theme, setThemeMode] = useTheme()
  const copiedTimer = useRef<number | null>(null)

  useEffect(() => {
    let alive = true
    void window.smartide
      .updateStatus()
      .then((next) => {
        if (alive) setUpdate(next)
      })
      .catch(() => undefined)
    const off = window.smartide.onUpdateStatus((next) => setUpdate(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide
      .licenseStatus()
      .then((next) => {
        if (alive) setLicense(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide.collab
      .status()
      .then((state) => {
        if (alive) setCollab(state)
      })
      .catch(() => undefined)
    const off = window.smartide.collab.onUpdate((update) => setCollab(update.state))
    return () => {
      alive = false
      off()
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    }
  }, [])

  useEffect(() => {
    let alive = true
    const refresh = async (): Promise<void> => {
      try {
        const next = await window.smartide.phone.status()
        if (alive) setPhone(next)
      } catch {
        // the bridge is optional; keep the rest of Settings usable
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  const activeProvider = status?.provider

  useEffect(() => {
    if (!status) return
    setProvider(status.provider)
    setSelectedModel(providerModel(status, status.provider))
    setOpenRouterModel(status.openRouterModel)
    setSecondaryProvider(status.secondaryProvider)
    setSecondarySelectedModel(
      status.secondaryProvider ? providerModel(status, status.secondaryProvider) : ''
    )
    setRuntime(status.runtime)
    setDistro(status.wslDistro)
    setClickThrough(status.overlayClickThrough)
    setTeamLead(status.teamLeadReview)
    if (status.vertexProject) setVertexProjectDraft(status.vertexProject)
    if (status.vertexLocation) setVertexLocationDraft(status.vertexLocation)
    if (status.bedrockRegion) setBedrockRegionDraft(status.bedrockRegion)
    setGithubEnterpriseUrlDraft(status.githubEnterpriseUrl)
    setGitlabEnterpriseUrlDraft(status.gitlabEnterpriseUrl)
  }, [status])

  useEffect(() => {
    if (!status) return
    setPrivacyShield(status.privacyShield)
    setPermissionPreset(status.permissionPreset)
    if (!allowlistDirty) setAllowlistDraft(status.urlAllowlist.join('\n'))
    if (!otelDirty) setOtelDraft(status.otelEndpoint)
    if (!localUrlDirty) setLocalUrlDraft(status.localBaseUrl)
  }, [status, allowlistDirty, otelDirty, localUrlDirty])

  useEffect(() => window.smartide.onIgnoreMouse((ignored) => setClickThrough(ignored)), [])

  const chooseClickThrough = async (next: boolean): Promise<void> => {
    if (next === clickThrough) return
    try {
      const applied = await window.smartide.toggleClickThrough()
      setClickThrough(applied)
      if (status) onStatus({ ...status, overlayClickThrough: applied })
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const chooseTeamLead = async (next: boolean): Promise<void> => {
    if (next === teamLead) return
    try {
      const result = await window.smartide.settings.saveTeamLead(next)
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the team lead setting.')
        return
      }
      setTeamLead(result.status.teamLeadReview)
      onStatus(result.status)
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const choosePrivacyShield = async (next: boolean): Promise<void> => {
    if (next === privacyShield) return
    try {
      const result = await window.smartide.settings.savePrivacyShield(next)
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the privacy setting.')
        return
      }
      setPrivacyShield(result.status.privacyShield)
      onStatus(result.status)
      setMessage(
        !next
          ? 'Screen-share privacy shield is off.'
          : IS_LINUX
            ? `Screen-share privacy shield saved, but Linux cannot exclude windows from capture. Share a single window or tab, or hide the overlay with ${MOD_ALT}+Shift+Space.`
            : 'Screen-share privacy shield is on: SmartIDE windows are excluded from screen capture.'
      )
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const choosePermissionPreset = async (next: PermissionPreset): Promise<void> => {
    if (next === permissionPreset) return
    try {
      const result = await window.smartide.settings.savePermissionPreset(next)
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the permission preset.')
        return
      }
      setPermissionPreset(result.status.permissionPreset)
      onStatus(result.status)
      setMessage(`Permission preset set to ${next}.`)
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const saveAllowlist = async (): Promise<void> => {
    try {
      const entries = allowlistDraft
        .split(/[\n,]/)
        .map((entry) => entry.trim())
        .filter(Boolean)
      const result = await window.smartide.settings.saveUrlAllowlist(entries)
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the URL allowlist.')
        return
      }
      setAllowlistDirty(false)
      setAllowlistDraft(result.status.urlAllowlist.join('\n'))
      onStatus(result.status)
      setMessage(entries.length ? 'Enterprise URL allowlist saved.' : 'Enterprise URL allowlist cleared.')
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const saveLocalUrl = async (): Promise<void> => {
    try {
      const result = await window.smartide.settings.saveLocalBaseUrl(localUrlDraft.trim())
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the local model server URL.')
        return
      }
      setLocalUrlDirty(false)
      setLocalUrlDraft(result.status.localBaseUrl)
      onStatus(result.status)
      setMessage('Local model server URL saved. Refreshing the model list.')
      void loadModels(provider, true)
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const saveOtel = async (): Promise<void> => {
    try {
      const result = await window.smartide.settings.saveOtelEndpoint(otelDraft.trim())
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the OpenTelemetry endpoint.')
        return
      }
      setOtelDirty(false)
      setOtelDraft(result.status.otelEndpoint)
      onStatus(result.status)
      setMessage(result.status.otelEndpoint ? 'OpenTelemetry export endpoint saved.' : 'OpenTelemetry export disabled.')
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const exportDiagnostics = async (): Promise<void> => {
    setDiagBusy(true)
    setDiagMessage(null)
    try {
      const result = await window.smartide.settings.exportDiagnostics(true)
      if (result.canceled || !result.path) {
        setDiagMessage('Diagnostics export canceled.')
        return
      }
      setDiagMessage(`Saved diagnostics bundle (${Math.max(1, Math.round(result.bytes / 1024))} KB) to ${result.path}`)
    } catch (error) {
      setDiagMessage(cleanError(error))
    } finally {
      setDiagBusy(false)
    }
  }

  const refreshWsl = useCallback(async (): Promise<void> => {
    setWslBusy(true)
    try {
      const next = await window.smartide.wslStatus()
      setWsl(next)
      if (next.defaultDistro) {
        setDistro((current) => current || next.defaultDistro || '')
      }
    } catch (error) {
      setWsl({
        supported: false,
        available: false,
        distros: [],
        defaultDistro: null,
        error: cleanError(error)
      })
    } finally {
      setWslBusy(false)
    }
  }, [])

  useEffect(() => {
    if (!IS_WIN) return
    void refreshWsl()
  }, [refreshWsl])

  const loadModels = useCallback(async (target: Provider, refresh = false): Promise<void> => {
    setModelsLoading(true)
    setModelsError(null)
    try {
      const result = await window.smartide.settings.listModels(target, refresh)
      setModels(result.models)
      if (!result.ok) setModelsError(result.error ?? 'Could not load models.')
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : String(error))
    } finally {
      setModelsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!activeProvider) return
    void loadModels(activeProvider)
  }, [activeProvider, loadModels])

  const loadSecondaryModels = useCallback(
    async (target: Provider, refresh = false): Promise<void> => {
      setSecondaryModelsLoading(true)
      setSecondaryModelsError(null)
      try {
        const result = await window.smartide.settings.listModels(target, refresh)
        setSecondaryModels(result.models)
        if (!result.ok) setSecondaryModelsError(result.error ?? 'Could not load models.')
      } catch (error) {
        setSecondaryModelsError(error instanceof Error ? error.message : String(error))
      } finally {
        setSecondaryModelsLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!secondaryProvider) {
      setSecondaryModels([])
      setSecondaryModelsError(null)
      return
    }
    void loadSecondaryModels(secondaryProvider)
  }, [secondaryProvider, loadSecondaryModels])

  const loadOpenRouterModels = useCallback(async (): Promise<void> => {
    setOpenRouterModelsLoading(true)
    setOpenRouterModelsError(null)
    try {
      const result = await window.smartide.settings.listOpenRouterModels()
      setOpenRouterModels(result.models)
      if (!result.ok) setOpenRouterModelsError(result.error ?? 'Could not load OpenRouter models.')
    } catch (error) {
      setOpenRouterModelsError(error instanceof Error ? error.message : String(error))
    } finally {
      setOpenRouterModelsLoading(false)
    }
  }, [])

  const openRouterKeyConfigured = Boolean(status && status.openRouterKeySource !== 'none')
  useEffect(() => {
    if (openRouterKeyConfigured) void loadOpenRouterModels()
  }, [openRouterKeyConfigured, loadOpenRouterModels])

  useEffect(() => {
    let alive = true
    void window.smartide.settings
      .listMcpServers()
      .then((servers) => {
        if (alive) setMcpServers(servers)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide.settings
      .loadHooks()
      .then((hooks) => {
        if (alive) setHooksDraft(JSON.stringify(hooks, null, 2))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const saveKey = async (): Promise<void> => {
    if (!keyDraft.trim()) {
      setMessage('Paste a key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveKey(keyDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setKeyDraft('')
      setMessage('Key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the key.')
    }
  }

  const saveOpenRouter = async (): Promise<void> => {
    if (!openRouterDraft.trim()) {
      setMessage('Paste an OpenRouter key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveOpenRouterKey(openRouterDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setOpenRouterDraft('')
      setMessage('OpenRouter fallback key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the OpenRouter key.')
    }
  }

  const saveOpenCode = async (): Promise<void> => {
    if (!openCodeDraft.trim()) {
      setMessage('Paste an OpenCode key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveOpenCodeKey(openCodeDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setOpenCodeDraft('')
      setMessage('OpenCode key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the OpenCode key.')
    }
  }

  const saveGemini = async (): Promise<void> => {
    if (!geminiDraft.trim()) {
      setMessage('Paste a Gemini API key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGeminiKey(geminiDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGeminiDraft('')
      setMessage('Gemini API key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the Gemini API key.')
    }
  }

  const saveOpenAi = async (): Promise<void> => {
    if (!openAiDraft.trim()) {
      setMessage('Paste an OpenAI API key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveOpenAiKey(openAiDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setOpenAiDraft('')
      setMessage('OpenAI API key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the OpenAI API key.')
    }
  }

  const saveVertex = async (): Promise<void> => {
    if (!vertexJsonDraft.trim() && (!status || status.vertexCredsSource === 'none')) {
      setMessage('Paste a service-account JSON key first.')
      return
    }
    if (!vertexProjectDraft.trim()) {
      setMessage('Enter the Google Cloud project ID.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveVertexCreds(
      vertexJsonDraft,
      vertexProjectDraft,
      vertexLocationDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      if (result.status.vertexCredsSource !== 'none') setVertexJsonDraft('')
      setMessage('Vertex AI service-account key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the Vertex AI credentials.')
    }
  }

  const saveBedrock = async (): Promise<void> => {
    if (
      (!bedrockAccessDraft.trim() || !bedrockSecretDraft.trim()) &&
      (!status || status.bedrockCredsSource === 'none')
    ) {
      setMessage('Enter an AWS access key ID and secret access key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveBedrockCreds(
      bedrockAccessDraft,
      bedrockSecretDraft,
      bedrockSessionDraft,
      bedrockRegionDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setBedrockAccessDraft('')
      setBedrockSecretDraft('')
      setBedrockSessionDraft('')
      setMessage('Bedrock credentials encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the Bedrock credentials.')
    }
  }

  const saveHooks = async (): Promise<void> => {
    setHooksBusy(true)
    setHooksMessage(null)
    try {
      const result = await window.smartide.settings.saveHooks(hooksDraft)
      if (result.ok) {
        setHooksDraft(JSON.stringify(result.hooks, null, 2))
        setHooksMessage(
          result.hooks.length
            ? `Saved ${result.hooks.length} hook${result.hooks.length === 1 ? '' : 's'}.`
            : 'Hooks cleared.'
        )
      } else {
        setHooksMessage(result.error ?? 'Could not save hooks.')
      }
    } catch (error) {
      setHooksMessage(cleanError(error))
    } finally {
      setHooksBusy(false)
    }
  }

  const reloadHooks = async (): Promise<void> => {
    setHooksBusy(true)
    setHooksMessage(null)
    try {
      const hooks = await window.smartide.settings.loadHooks()
      setHooksDraft(JSON.stringify(hooks, null, 2))
      setHooksMessage(`Loaded ${hooks.length} hook${hooks.length === 1 ? '' : 's'}.`)
    } catch (error) {
      setHooksMessage(cleanError(error))
    } finally {
      setHooksBusy(false)
    }
  }

  const runHarness = async (): Promise<void> => {
    setHarnessBusy(true)
    setHarnessError(null)
    try {
      const summary = await window.smartide.harness.run({
        provider,
        model: selectedModel.trim() || null
      })
      setHarnessSummary(summary)
    } catch (error) {
      setHarnessSummary(null)
      setHarnessError(cleanError(error))
    } finally {
      setHarnessBusy(false)
    }
  }

  const persistMcp = async (
    next: McpServerConfig[],
    okMessage: string
  ): Promise<boolean> => {
    setMcpBusy(true)
    try {
      const result = await window.smartide.settings.saveMcpServers(next)
      if (result.ok) {
        setMcpServers(result.servers)
        setMessage(okMessage)
        return true
      }
      setMessage(result.error ?? 'Could not save the MCP servers.')
      return false
    } catch (error) {
      setMessage(cleanError(error))
      return false
    } finally {
      setMcpBusy(false)
    }
  }

  const mcpConfigFromView = (server: McpServerView): McpServerConfig => ({
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: server.args,
    ...(server.transport === 'http' && server.url ? { url: server.url } : {}),
    enabled: server.enabled,
    keepEnv: true,
    keepHeaders: true
  })

  const addMcpServer = async (): Promise<void> => {
    const name = mcpName.trim()
    const command = mcpCommand.trim()
    const url = mcpUrl.trim()
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) {
      setMessage('MCP server name: letters, numbers, dashes or underscores (max 40).')
      return
    }
    if (mcpTransport === 'stdio' && !command) {
      setMessage('Enter the MCP server command.')
      return
    }
    if (mcpTransport === 'http' && !/^https?:\/\//i.test(url)) {
      setMessage('Enter an http:// or https:// MCP server URL.')
      return
    }
    const saved = await persistMcp(
      [
        ...mcpServers.map(mcpConfigFromView),
        mcpTransport === 'http'
          ? {
              name,
              transport: 'http' as const,
              command: '',
              args: [],
              url,
              headers: parseMcpHeaders(mcpHeaders),
              enabled: true,
              keepEnv: false,
              keepHeaders: false
            }
          : {
              name,
              transport: 'stdio' as const,
              command,
              args: parseMcpArgs(mcpArgs),
              env: parseMcpEnv(mcpEnv),
              enabled: true,
              keepEnv: false,
              keepHeaders: false
            }
      ],
      'MCP server saved.'
    )
    if (saved) {
      setMcpName('')
      setMcpCommand('')
      setMcpArgs('')
      setMcpEnv('')
      setMcpUrl('')
      setMcpHeaders('')
    }
  }

  const toggleMcpServer = async (target: McpServerView): Promise<void> => {
    await persistMcp(
      mcpServers.map((server) => ({
        ...mcpConfigFromView(server),
        enabled: server.name === target.name ? !server.enabled : server.enabled
      })),
      target.enabled ? `Disabled MCP server ${target.name}.` : `Enabled MCP server ${target.name}.`
    )
  }

  const removeMcpServer = async (target: McpServerView): Promise<void> => {
    await persistMcp(
      mcpServers
        .filter((server) => server.name !== target.name)
        .map(mcpConfigFromView),
      `Removed MCP server ${target.name}.`
    )
  }

  const saveGroq = async (): Promise<void> => {    if (!groqDraft.trim()) {
      setMessage('Paste a Groq key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGroqKey(groqDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGroqDraft('')
      setMessage('Groq speech-to-text key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the Groq key.')
    }
  }

  const saveGithub = async (): Promise<void> => {
    if (!githubDraft.trim()) {
      setMessage('Paste a GitHub token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGithubToken(githubDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGithubDraft('')
      setMessage('GitHub token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitHub token.')
    }
  }

  const saveGitlab = async (): Promise<void> => {
    if (!gitlabDraft.trim()) {
      setMessage('Paste a GitLab token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGitlabToken(gitlabDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGitlabDraft('')
      setMessage('GitLab token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitLab token.')
    }
  }

  const saveGithubEnterpriseUrl = async (): Promise<void> => {
    setSaving(true)
    const result = await window.smartide.settings.saveGithubEnterpriseUrl(
      githubEnterpriseUrlDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage(
        result.status.githubEnterpriseUrl
          ? 'GitHub Enterprise URL saved.'
          : 'GitHub Enterprise URL cleared.'
      )
    } else {
      setMessage(result.error ?? 'Could not save the GitHub Enterprise URL.')
    }
  }

  const saveGithubEnterpriseToken = async (): Promise<void> => {
    if (!githubEnterpriseTokenDraft.trim()) {
      setMessage('Paste a GitHub Enterprise token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGithubEnterpriseToken(
      githubEnterpriseTokenDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGithubEnterpriseTokenDraft('')
      setMessage('GitHub Enterprise token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitHub Enterprise token.')
    }
  }

  const saveGitlabEnterpriseUrl = async (): Promise<void> => {
    setSaving(true)
    const result = await window.smartide.settings.saveGitlabEnterpriseUrl(
      gitlabEnterpriseUrlDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage(
        result.status.gitlabEnterpriseUrl
          ? 'GitLab Enterprise URL saved.'
          : 'GitLab Enterprise URL cleared.'
      )
    } else {
      setMessage(result.error ?? 'Could not save the GitLab Enterprise URL.')
    }
  }

  const saveGitlabEnterpriseToken = async (): Promise<void> => {
    if (!gitlabEnterpriseTokenDraft.trim()) {
      setMessage('Paste a GitLab Enterprise token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGitlabEnterpriseToken(
      gitlabEnterpriseTokenDraft
    )
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGitlabEnterpriseTokenDraft('')
      setMessage('GitLab Enterprise token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitLab Enterprise token.')
    }
  }

  const savePg = async (): Promise<void> => {
    setSaving(true)
    const result = await window.smartide.settings.savePgUrl(pgDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setPgDraft('')
      setMessage(
        result.status.pgUrlSource === 'none'
          ? 'PostgreSQL URL cleared. Plans use local file checkpoints.'
          : 'PostgreSQL URL encrypted and saved.'
      )
    } else {
      setMessage(result.error ?? 'Could not save the PostgreSQL URL.')
    }
  }

  const chooseProvider = async (next: Provider): Promise<void> => {
    if (saving || next === provider) return
    setSaving(true)
    const result = await window.smartide.settings.saveProvider(next)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage(
        next === 'local'
          ? 'Using the local Qwen server.'
          : next === 'qoder'
          ? 'Using the Qoder CLI.'
          : next === 'claude-cli'
            ? 'Using the Claude Code CLI.'
            : next === 'opencode'
              ? 'Using OpenCode.'
              : next === 'gemini'
                ? 'Using the Gemini API.'
                : next === 'openai'
                  ? 'Using the OpenAI API.'
                  : next === 'copilot'
                    ? 'Using GitHub Copilot.'
                    : next === 'bedrock'
                      ? 'Using Amazon Bedrock.'
                      : next === 'vertex'
                        ? 'Using Google Vertex AI.'
                        : 'Using the Claude API.'
      )
    } else {
      setMessage(result.error ?? 'Could not switch providers.')
    }
  }

  const openLogs = async (): Promise<void> => {
    const error = await window.smartide.openLogs()
    if (error) setMessage(`Could not open the logs folder: ${error}`)
  }

  const showPairing = async (): Promise<void> => {
    setPairingBusy(true)
    try {
      setPairing(await window.smartide.phone.pairing())
    } catch (error) {
      setPairing({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setPairingBusy(false)
    }
  }

  const startShare = async (): Promise<void> => {
    const current = readStoredRoots()
    setRoots(current)
    if (!current.length) {
      setCollabError('Open a project folder in the IDE first.')
      return
    }
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.startShare(current)
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not start sharing.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const stopShare = async (): Promise<void> => {
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.stopShare()
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not stop sharing.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const joinSession = async (): Promise<void> => {
    if (!inviteDraft.trim()) {
      setCollabError('Paste the invite link first.')
      return
    }
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.join(inviteDraft.trim(), nameDraft.trim() || 'Guest')
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not join the session.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const leaveSession = async (): Promise<void> => {
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.leave()
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not leave the session.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const copyInvite = (invite: string): void => {
    void window.smartide.copy(invite)
    setCollabCopied(true)
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCollabCopied(false), 1800)
  }

  const chooseModel = async (modelId: string): Promise<void> => {
    if (!modelId || saving) return
    setSelectedModel(modelId)
    setSaving(true)
    const result = await window.smartide.settings.saveModel(modelId, provider)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage('Model saved.')
    } else {
      setMessage(result.error ?? 'Could not save the model.')
      if (status) setSelectedModel(providerModel(status, provider))
    }
  }

  const chooseSecondaryProvider = async (next: Provider | ''): Promise<void> => {
    if (saving) return
    const target = next ? (next as Provider) : null
    if (target === secondaryProvider) return
    setSaving(true)
    const result = await window.smartide.settings.saveSecondaryProvider(target)
    setSaving(false)
    if (result.ok) {
      setSecondaryProvider(result.status.secondaryProvider)
      setSecondarySelectedModel(
        result.status.secondaryProvider
          ? providerModel(result.status, result.status.secondaryProvider)
          : ''
      )
      onStatus(result.status)
      setMessage(
        target
          ? `Secondary fallback saved: ${PROVIDER_LABELS[target]}.`
          : 'Secondary fallback cleared.'
      )
    } else {
      setMessage(result.error ?? 'Could not save the secondary provider.')
    }
  }

  const chooseSecondaryModel = async (modelId: string): Promise<void> => {
    if (!modelId || !secondaryProvider || saving) return
    setSecondarySelectedModel(modelId)
    setSaving(true)
    const result = await window.smartide.settings.saveModel(modelId, secondaryProvider)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage('Secondary model saved.')
    } else {
      setMessage(result.error ?? 'Could not save the secondary model.')
      if (status && secondaryProvider) {
        setSecondarySelectedModel(providerModel(status, secondaryProvider))
      }
    }
  }

  const chooseOpenRouterModel = async (modelId: string): Promise<void> => {
    if (!modelId || saving) return
    setOpenRouterModel(modelId)
    setSaving(true)
    const result = await window.smartide.settings.saveOpenRouterModel(modelId)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage('OpenRouter fallback model saved.')
    } else {
      setMessage(result.error ?? 'Could not save the OpenRouter fallback model.')
      if (status) setOpenRouterModel(status.openRouterModel)
    }
  }

  const chooseRuntime = async (next: RuntimeKind, nextDistro?: string): Promise<void> => {
    if (saving) return
    const targetDistro = nextDistro ?? distro ?? wsl?.defaultDistro ?? ''
    if (next === runtime && targetDistro === (status?.wslDistro ?? '')) return
    setSaving(true)
    const result = await window.smartide.settings.saveRuntime(next, targetDistro)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setRuntime(result.status.runtime)
      setDistro(result.status.wslDistro)
      setMessage(
        next === 'wsl'
          ? `Terminal and Python now run in WSL (${result.status.wslDistro}); the kernel was restarted. Reopen the terminal to apply.`
          : 'Terminal and Python run on Windows again; the kernel was restarted. Reopen the terminal to apply.'
      )
    } else {
      setMessage(result.error ?? 'Could not switch runtimes.')
    }
  }

  const options =
    selectedModel && !models.some((model) => model.id === selectedModel)
      ? [{ id: selectedModel, displayName: `${selectedModel} (current)` }, ...models]
      : models
  const secondaryOptions =
    secondarySelectedModel &&
    !secondaryModels.some((model) => model.id === secondarySelectedModel)
      ? [
          { id: secondarySelectedModel, displayName: `${secondarySelectedModel} (current)` },
          ...secondaryModels
        ]
      : secondaryModels
  const openRouterOptions =
    openRouterModel && !openRouterModels.some((model) => model.id === openRouterModel)
      ? [{ id: openRouterModel, displayName: `${openRouterModel} (current)` }, ...openRouterModels]
      : openRouterModels

  const activateLicence = async (): Promise<void> => {
    setLicenseBusy(true)
    setLicenseMessage(null)
    try {
      const result = await window.smartide.activateLicense(licenseKey)
      setLicense(result.status)
      if (result.ok) {
        setLicenseKey('')
        setLicenseMessage('Licence activated on this machine.')
      } else {
        setLicenseMessage(result.error ?? 'That licence key could not be activated.')
      }
    } catch (error) {
      setLicenseMessage(cleanError(error))
    } finally {
      setLicenseBusy(false)
    }
  }

  const copyLicenceId = async (): Promise<void> => {
    if (!license) return
    try {
      await window.smartide.copy(license.machineId)
      setLicenseCopied(true)
      window.setTimeout(() => setLicenseCopied(false), 1500)
    } catch {
      setLicenseMessage('Could not copy the Machine ID.')
    }
  }

  const checkUpdates = async (): Promise<void> => {
    setUpdateBusy(true)
    setUpdateMessage(null)
    try {
      setUpdate(await window.smartide.checkForUpdates())
    } catch (error) {
      setUpdateMessage(cleanError(error))
    } finally {
      setUpdateBusy(false)
    }
  }

  const applyUpdate = async (): Promise<void> => {
    try {
      setUpdate(await window.smartide.installUpdate())
    } catch (error) {
      setUpdateMessage(cleanError(error))
    }
  }

  const updateLine = (state: UpdateStatus | null): string => {
    if (!state) return 'Checking…'
    if (state.state === 'checking') return 'Checking for updates…'
    if (state.state === 'current') return `You are on the latest version (v${state.currentVersion}).`
    if (state.state === 'available') return `Version ${state.latestVersion} is available.`
    if (state.state === 'downloading') {
      return `Downloading v${state.latestVersion ?? ''}… ${state.percent ?? 0}%`
    }
    if (state.state === 'ready') return `Version ${state.latestVersion} is ready.`
    if (state.state === 'error') return `Update check failed: ${state.error ?? 'unknown error'}`
    if (state.state === 'unsupported') return 'In-app updates run in the installed app.'
    return `Current version v${state.currentVersion}.`
  }

  const renderProviderSetup = (target: Provider, role: 'Primary' | 'Secondary'): ReactElement => {
    const heading = (
      <span className="field-label provider-setup-title">
        {role} LLM · {PROVIDER_LABELS[target]} setup
      </span>
    )
    const buttonClass = role === 'Primary' ? 'primary wide' : 'ghost wide'
    let fields: ReactElement
    switch (target) {
      case 'local':
        fields = (
          <>
            <label className="field">
              <span>Local model server URL</span>
              <input
                value={localUrlDraft}
                onChange={(event) => {
                  setLocalUrlDraft(event.target.value)
                  setLocalUrlDirty(true)
                }}
                placeholder="http://127.0.0.1:8080/v1"
                spellCheck={false}
              />
            </label>
            <button className={buttonClass} onClick={() => void saveLocalUrl()}>
              Save local server URL
            </button>
            <p className="hint">
              OpenAI-compatible base URL of llama-server (must include /v1). Env override:
              SMARTIDE_LOCAL_BASE_URL. Start it with -c 24576 --jinja and --host 127.0.0.1; for
              another machine, forward the port with SSH so it stays on localhost.
            </p>
          </>
        )
        break
      case 'anthropic':
        fields = (
          <>
            <label className="field">
              <span>Anthropic API key</span>
              <input
                type="password"
                value={keyDraft}
                onChange={(event) => setKeyDraft(event.target.value)}
                placeholder={status?.hasKey ? 'Paste a new key to replace the saved one' : 'sk-ant-...'}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">{status ? KEY_HINTS[status.keySource] : 'Checking…'}</p>
            <button className={buttonClass} onClick={saveKey} disabled={saving}>
              Save key
            </button>
          </>
        )
        break
      case 'qoder':
        fields = (
          <p className="hint">
            Uses the Qoder CLI signed in on this device — no API key is needed. Select the Qoder
            model below after signing in.
          </p>
        )
        break
      case 'claude-cli':
        fields = (
          <>
            {status && !status.claudeCliAvailable && (
              <p className="hint warn">
                Claude Code CLI not found on this machine. Install it, run "claude" once to sign in
                with the subscription seat, then reopen Settings.
              </p>
            )}
            <p className="hint">
              Uses the Claude Code CLI signed in on this device — no API key is needed.
            </p>
          </>
        )
        break
      case 'opencode':
        fields = (
          <>
            <label className="field">
              <span>OpenCode API key — OpenCode backend (opencode.ai)</span>
              <input
                type="password"
                value={openCodeDraft}
                onChange={(event) => setOpenCodeDraft(event.target.value)}
                placeholder={
                  status && status.openCodeKeySource !== 'none'
                    ? 'Paste a new key to replace the saved one'
                    : 'OpenCode Console key'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">{status ? OPENCODE_HINTS[status.openCodeKeySource] : 'Checking…'}</p>
            <button className={buttonClass} onClick={saveOpenCode} disabled={saving}>
              Save OpenCode key
            </button>
          </>
        )
        break
      case 'gemini':
        fields = (
          <>
            <label className="field">
              <span>Gemini API key — Gemini backend (Google AI Studio)</span>
              <input
                type="password"
                value={geminiDraft}
                onChange={(event) => setGeminiDraft(event.target.value)}
                placeholder={
                  status && status.geminiKeySource !== 'none'
                    ? 'Paste a new key to replace the saved one'
                    : 'AIza...'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">{status ? GEMINI_HINTS[status.geminiKeySource] : 'Checking…'}</p>
            <button className={buttonClass} onClick={saveGemini} disabled={saving}>
              Save Gemini key
            </button>
          </>
        )
        break
      case 'openai':
        fields = (
          <>
            <label className="field">
              <span>OpenAI API key — OpenAI backend</span>
              <input
                type="password"
                value={openAiDraft}
                onChange={(event) => setOpenAiDraft(event.target.value)}
                placeholder={
                  status && status.openAiKeySource !== 'none'
                    ? 'Paste a new key to replace the saved one'
                    : 'sk-...'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">
              {!status
                ? 'Checking…'
                : status.openAiKeySource === 'env'
                  ? 'Using OPENAI_API_KEY from the environment.'
                  : status.openAiKeySource === 'stored'
                    ? 'OpenAI API key saved in encrypted settings.'
                    : 'No OpenAI API key yet. Chat Completions and Responses models work with this key, or OPENAI_API_KEY.'}
            </p>
            <button className={buttonClass} onClick={() => void saveOpenAi()} disabled={saving}>
              Save OpenAI key
            </button>
          </>
        )
        break
      case 'copilot':
        fields = (
          <>
            <p className="hint">
              Copilot exchanges your GitHub personal access token (Copilot scope) for a short-lived
              Copilot API token and refreshes it automatically. Click Refresh models after saving
              the token.
            </p>
            <label className="field">
              <span>GitHub token — repos, push and pull requests</span>
              <input
                type="password"
                value={githubDraft}
                onChange={(event) => setGithubDraft(event.target.value)}
                placeholder={
                  status && status.githubTokenSource !== 'none'
                    ? 'Paste a new token to replace the saved one'
                    : 'ghp_… or github_pat_…'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">{status ? GITHUB_HINTS[status.githubTokenSource] : 'Checking…'}</p>
            <button className={buttonClass} onClick={saveGithub} disabled={saving}>
              Save GitHub token
            </button>
          </>
        )
        break
      case 'bedrock':
        fields = (
          <>
            <label className="field">
              <span>AWS access key ID</span>
              <input
                type="password"
                value={bedrockAccessDraft}
                onChange={(event) => setBedrockAccessDraft(event.target.value)}
                placeholder={
                  status && status.bedrockCredsSource !== 'none'
                    ? 'Saved. Enter both keys to replace.'
                    : 'AKIA...'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>AWS secret access key</span>
              <input
                type="password"
                value={bedrockSecretDraft}
                onChange={(event) => setBedrockSecretDraft(event.target.value)}
                placeholder={
                  status && status.bedrockCredsSource !== 'none'
                    ? 'Saved. Enter both keys to replace.'
                    : 'secret'
                }
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Session token (optional, for temporary credentials)</span>
              <input
                type="password"
                value={bedrockSessionDraft}
                onChange={(event) => setBedrockSessionDraft(event.target.value)}
                placeholder="Optional"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Region</span>
              <input
                value={bedrockRegionDraft}
                onChange={(event) => setBedrockRegionDraft(event.target.value)}
                placeholder="us-east-1"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">
              {!status
                ? 'Checking…'
                : status.bedrockCredsSource === 'env'
                  ? `Using AWS credentials from the environment (${status.bedrockRegion}).`
                  : status.bedrockCredsSource === 'stored'
                    ? `Bedrock credentials saved in encrypted settings (${status.bedrockRegion}).`
                    : 'No AWS credentials yet. Save an access key pair, or set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.'}
            </p>
            <button className={buttonClass} onClick={() => void saveBedrock()} disabled={saving}>
              Save Bedrock credentials
            </button>
          </>
        )
        break
      case 'vertex':
        fields = (
          <>
            <label className="field">
              <span>Service-account JSON key</span>
              <textarea
                rows={3}
                value={vertexJsonDraft}
                onChange={(event) => setVertexJsonDraft(event.target.value)}
                placeholder={
                  status && status.vertexCredsSource !== 'none'
                    ? 'Saved. Paste a new JSON key to replace it (leave empty to keep).'
                    : '{"type":"service_account", ...}'
                }
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Google Cloud project ID</span>
              <input
                value={vertexProjectDraft}
                onChange={(event) => setVertexProjectDraft(event.target.value)}
                placeholder="my-project"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Location</span>
              <input
                value={vertexLocationDraft}
                onChange={(event) => setVertexLocationDraft(event.target.value)}
                placeholder="us-central1"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <p className="hint">
              {!status
                ? 'Checking…'
                : status.vertexCredsSource === 'env'
                  ? 'Using service-account credentials from the environment.'
                  : status.vertexCredsSource === 'stored'
                    ? 'Vertex AI service-account key saved in encrypted settings.'
                    : 'No Vertex AI credentials yet. Paste a service-account JSON key, or set GOOGLE_APPLICATION_CREDENTIALS.'}
            </p>
            <button className={buttonClass} onClick={() => void saveVertex()} disabled={saving}>
              Save Vertex AI credentials
            </button>
          </>
        )
        break
    }
    return (
      <div className="provider-setup" key={`${role}-${target}`}>
        {heading}
        {fields}
      </div>
    )
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close settings">
            Close
          </button>
        </div>

        <span className="field-label">Licence</span>
        {!license ? (
          <p className="hint">Checking…</p>
        ) : (
          <>
            <p className={`license-status ${license.state}`}>
              {license.state === 'licensed'
                ? 'Licensed on this machine.'
                : license.state === 'expired'
                  ? 'The 3-month free trial has ended.'
                  : `Free trial · ${license.daysLeft} day${license.daysLeft === 1 ? '' : 's'} left`}
            </p>
            <div className="license-id-row">
              <code className="license-id">{license.machineId}</code>
              <button className="ghost" onClick={() => void copyLicenceId()} disabled={licenseBusy}>
                {licenseCopied ? 'Copied' : 'Copy ID'}
              </button>
            </div>
            {license.state !== 'licensed' && (
              <>
                <label className="field">
                  <span>Licence key</span>
                  <input
                    value={licenseKey}
                    onChange={(event) => setLicenseKey(event.target.value)}
                    placeholder="SMARTIDE-…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <button
                  className="primary wide"
                  onClick={() => void activateLicence()}
                  disabled={licenseBusy || !licenseKey.trim()}
                >
                  {licenseBusy ? 'Activating…' : 'Activate licence'}
                </button>
                {license.buyUrl && (
                  <button
                    className="ghost wide"
                    onClick={() => void window.smartide.cloud.openUrl(license.buyUrl!)}
                    disabled={licenseBusy}
                  >
                    Buy a licence — $20
                  </button>
                )}
                <p className="hint">
                  One key per machine. Send the Machine ID above to the seller; the $20 key is
                  bound to it.
                </p>
              </>
            )}
            {licenseMessage && <p className="hint">{licenseMessage}</p>}
          </>
        )}

        <span className="field-label">Updates</span>
        <p className="hint">{updateLine(update)}</p>
        {update?.state === 'ready' ? (
          <button className="primary wide" onClick={() => void applyUpdate()}>
            Restart and install v{update.latestVersion}
          </button>
        ) : update?.state === 'available' && !update.canAutoInstall ? (
          <button className="primary wide" onClick={() => void applyUpdate()}>
            Download v{update.latestVersion}
          </button>
        ) : update?.state === 'downloading' ? (
          <button className="ghost wide" disabled>
            {`Downloading ${update.percent ?? 0}%…`}
          </button>
        ) : (
          <button
            className="ghost wide"
            onClick={() => void checkUpdates()}
            disabled={updateBusy || update?.state === 'checking'}
          >
            {updateBusy || update?.state === 'checking' ? 'Checking…' : 'Check for updates'}
          </button>
        )}
        {updateMessage && <p className="hint">{updateMessage}</p>}

        <span className="field-label">Theme</span>
        <div className="segmented" role="group" aria-label="Theme">
          <button
            type="button"
            className={theme === 'dark' ? 'seg on' : 'seg'}
            aria-pressed={theme === 'dark'}
            onClick={() => setThemeMode('dark')}
          >
            Dark
          </button>
          <button
            type="button"
            className={theme === 'light' ? 'seg on' : 'seg'}
            aria-pressed={theme === 'light'}
            onClick={() => setThemeMode('light')}
          >
            Light
          </button>
          <button
            type="button"
            className={theme === 'blue' ? 'seg on' : 'seg'}
            aria-pressed={theme === 'blue'}
            onClick={() => setThemeMode('blue')}
          >
            Blue
          </button>
        </div>
        <p className="hint">
          Light theme uses pale surfaces with darker syntax colors; Blue theme uses dark
          Atlassian-blue surfaces. Your choice applies to the editor, assistant code blocks,
          terminal and every SmartIDE window.
        </p>

        <span className="field-label">Overlay window</span>
        <div className="segmented" role="group" aria-label="Overlay mouse mode">
          <button
            type="button"
            className={clickThrough ? 'seg' : 'seg on'}
            aria-pressed={!clickThrough}
            onClick={() => void chooseClickThrough(false)}
          >
            Interactive
          </button>
          <button
            type="button"
            className={clickThrough ? 'seg on' : 'seg'}
            aria-pressed={clickThrough}
            onClick={() => void chooseClickThrough(true)}
          >
            Click-through
          </button>
        </div>
        <p className="hint">
          {`Click-through lets clicks reach the editor under the floating overlay and is saved across restarts; ${MOD_ALT}+M toggles it anywhere. The overlay is hidden from screen recording on Windows and macOS, and stays visible in Remote Desktop sessions so remote operators can see it.`}
        </p>

        <span className="field-label">Team lead review</span>
        <div className="segmented" role="group" aria-label="Team lead review">
          <button
            type="button"
            className={teamLead ? 'seg on' : 'seg'}
            aria-pressed={teamLead}
            onClick={() => void chooseTeamLead(true)}
          >
            On (default)
          </button>
          <button
            type="button"
            className={teamLead ? 'seg' : 'seg on'}
            aria-pressed={!teamLead}
            onClick={() => void chooseTeamLead(false)}
          >
            Off
          </button>
        </div>
        <p className="hint">
          After every finished run and completed plan, a team lead agent reviews the diff by
          default: it checks the project's ADRs and conventions, blast radius across callers,
          configs and tests, and impact on other code, fixes what breaks the rules, and re-runs
          the checks. It appears as a “lead” run in the runs dock; merge the reviewed run and its
          fixes come along.
        </p>

        <span className="field-label">Screen-share privacy shield</span>
        <div className="segmented" role="group" aria-label="Screen-share privacy shield">
          <button
            type="button"
            className={privacyShield ? 'seg on' : 'seg'}
            aria-pressed={privacyShield}
            onClick={() => void choosePrivacyShield(true)}
          >
            On
          </button>
          <button
            type="button"
            className={privacyShield ? 'seg' : 'seg on'}
            aria-pressed={!privacyShield}
            onClick={() => void choosePrivacyShield(false)}
          >
            Off
          </button>
        </div>
        <p className="hint">
          {IS_LINUX ? (
            <>
              Linux has no OS-level capture exclusion, so the floating overlay and interviewer
              pop-out can still appear in whole-screen shares or recordings. Share a single window
              or tab instead, or hide the overlay with {MOD_ALT}+Shift+Space (the tray icon works if
              the shortcut is unavailable). Env override: SMARTIDE_PRIVACY_SHIELD.
            </>
          ) : (
            <>
              Excludes SmartIDE windows from screen capture and screen sharing (Windows and macOS
              content protection). The floating overlay and interviewer pop-out are always excluded
              from capture. Env override: SMARTIDE_PRIVACY_SHIELD.
            </>
          )}
        </p>

        <span className="field-label">Agent &amp; terminal permission preset</span>
        <div className="segmented" role="group" aria-label="Permission preset">
          {(['read-only', 'workspace', 'unrestricted'] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              className={permissionPreset === preset ? 'seg on' : 'seg'}
              aria-pressed={permissionPreset === preset}
              onClick={() => void choosePermissionPreset(preset)}
              title={describePermissionPreset(preset)}
            >
              {preset === 'read-only' ? 'Read-only' : preset === 'workspace' ? 'Workspace' : 'Unrestricted'}
            </button>
          ))}
        </div>
        <p className="hint">
          {describePermissionPreset(permissionPreset)} Applies to agent file edits, commands, MCP calls and terminal
          input. Env override: SMARTIDE_PERMISSION_PRESET.
        </p>

        <label className="field">
          <span>Enterprise URL allowlist</span>
          <textarea
            rows={3}
            value={allowlistDraft}
            placeholder={'github.com\n*.your-company.com'}
            spellCheck={false}
            onChange={(event) => {
              setAllowlistDraft(event.target.value)
              setAllowlistDirty(true)
            }}
          />
        </label>
        <button className="ghost wide" onClick={() => void saveAllowlist()}>
          Save allowlist
        </button>
        <p className="hint">
          One host per line; *.example.com matches subdomains only. When set, outbound links and
          the built-in browser can only reach listed hosts (localhost is always allowed). Env
          override: SMARTIDE_URL_ALLOWLIST.
        </p>

        <label className="field">
          <span>OpenTelemetry export endpoint (OTLP/HTTP JSON)</span>
          <input
            type="url"
            value={otelDraft}
            placeholder="https://collector.example.com:4318"
            spellCheck={false}
            onChange={(event) => {
              setOtelDraft(event.target.value)
              setOtelDirty(true)
            }}
          />
        </label>
        <button className="ghost wide" onClick={() => void saveOtel()}>
          Save endpoint
        </button>
        <p className="hint">
          Chat usage spans (provider, model, input/output tokens, context usage) are posted to
          /v1/traces. Leave empty to disable. Env override: OTEL_EXPORTER_OTLP_ENDPOINT.
        </p>

        <span className="field-label">Diagnostics bundle</span>
        <button className="ghost wide" onClick={() => void exportDiagnostics()} disabled={diagBusy}>
          {diagBusy ? 'Packaging…' : 'Export diagnostics (.zip)'}
        </button>
        <p className="hint">
          Compressed ZIP with system info, redacted settings status, conversation index and tail
          of the logs. API keys and settings.json are never included.
        </p>
        {diagMessage && <p className="hint">{diagMessage}</p>}

        <span className="field-label">LLM provider</span>
        <label className="field">
          <span>Primary LLM</span>
          <select
            aria-label="Primary LLM"
            value={provider}
            onChange={(event) => void chooseProvider(event.target.value as Provider)}
            disabled={saving}
          >
            {PROVIDER_ORDER.map((target) => (
              <option key={target} value={target}>
                {PROVIDER_LABELS[target]}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">{PROVIDER_HINTS[provider]}</p>

        <label className="field">
          <span>Secondary LLM (fallback)</span>
          <select
            aria-label="Secondary LLM"
            value={secondaryProvider ?? ''}
            onChange={(event) => void chooseSecondaryProvider(event.target.value as Provider | '')}
            disabled={saving}
          >
            <option value="">None — automatic fallback only</option>
            {PROVIDER_ORDER.filter((target) => target !== provider).map((target) => (
              <option key={target} value={target}>
                {PROVIDER_LABELS[target]}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">
          {secondaryProvider
            ? `If the primary LLM fails or is unavailable, SmartIDE tries ${PROVIDER_LABELS[secondaryProvider]} next.`
            : 'Optional. Pick a different provider to fall back to when the primary LLM fails.'}
        </p>

        <span className="field-label">Primary model</span>
        <label className="field">
          <span>Model</span>
          <select
            aria-label="Model"
            value={selectedModel}
            onChange={(event) => void chooseModel(event.target.value)}
            disabled={saving || modelsLoading || options.length === 0}
          >
            {options.length === 0 && <option value="">{modelsLoading ? 'Loading…' : 'No models'}</option>}
            {options.map((model) => (
              <option key={model.id} value={model.id}>
                {model.displayName}
              </option>
            ))}
          </select>
        </label>
        <div className="model-row">
          <button
            className="ghost"
            onClick={() => void loadModels(provider, true)}
            disabled={saving || modelsLoading}
          >
            {modelsLoading ? 'Loading models…' : 'Refresh models'}
          </button>
          <span className="hint">
            {modelsLoading ? modelLoadingHint(provider) : `${models.length} available`}
          </span>
        </div>
        {modelsError && <p className="hint warn">{modelsError}</p>}

        {secondaryProvider && (
          <>
            <span className="field-label">Secondary model · {PROVIDER_LABELS[secondaryProvider]}</span>
            <label className="field">
              <span>Secondary model</span>
              <select
                aria-label="Secondary model"
                value={secondarySelectedModel}
                onChange={(event) => void chooseSecondaryModel(event.target.value)}
                disabled={saving || secondaryModelsLoading || secondaryOptions.length === 0}
              >
                {secondaryOptions.length === 0 && (
                  <option value="">{secondaryModelsLoading ? 'Loading…' : 'No models'}</option>
                )}
                {secondaryOptions.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.displayName}
                  </option>
                ))}
              </select>
            </label>
            <div className="model-row">
              <button
                className="ghost"
                onClick={() => void loadSecondaryModels(secondaryProvider, true)}
                disabled={saving || secondaryModelsLoading}
              >
                {secondaryModelsLoading ? 'Loading secondary models…' : 'Refresh secondary models'}
              </button>
              <span className="hint">
                {secondaryModelsLoading
                  ? modelLoadingHint(secondaryProvider)
                  : `${secondaryModels.length} available`}
              </span>
            </div>
            {secondaryModelsError && <p className="hint warn">{secondaryModelsError}</p>}
          </>
        )}

        <span className="field-label">OpenRouter fallback</span>
        <p className="hint">
          Optional automatic fallback for assistant answers. If the primary or secondary LLM
          fails — or no Anthropic key is set — SmartIDE retries through OpenRouter with the model
          selected here.
        </p>
        <label className="field">
          <span>OpenRouter API key — automatic answer fallback</span>
          <input
            type="password"
            value={openRouterDraft}
            onChange={(event) => setOpenRouterDraft(event.target.value)}
            placeholder={
              status && status.openRouterKeySource !== 'none'
                ? 'Paste a new key to replace the saved one'
                : 'sk-or-...'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? OPENROUTER_HINTS[status.openRouterKeySource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={saveOpenRouter} disabled={saving}>
          Save OpenRouter key
        </button>
        <label className="field">
          <span>OpenRouter fallback model</span>
          <select
            aria-label="OpenRouter fallback model"
            value={openRouterModel}
            onChange={(event) => void chooseOpenRouterModel(event.target.value)}
            disabled={saving || openRouterModelsLoading || openRouterOptions.length === 0}
          >
            {openRouterOptions.length === 0 && (
              <option value="">{openRouterModelsLoading ? 'Loading…' : 'No models'}</option>
            )}
            {openRouterOptions.map((model) => (
              <option key={model.id} value={model.id}>
                {model.displayName}
              </option>
            ))}
          </select>
        </label>
        <div className="model-row">
          <button
            className="ghost"
            onClick={() => void loadOpenRouterModels()}
            disabled={saving || openRouterModelsLoading}
          >
            {openRouterModelsLoading ? 'Loading OpenRouter models…' : 'Refresh OpenRouter models'}
          </button>
          <span className="hint">
            {openRouterModelsLoading
              ? 'Reading the OpenRouter model list…'
              : `${openRouterModels.length} available`}
          </span>
        </div>
        {openRouterModelsError && <p className="hint warn">{openRouterModelsError}</p>}
        <p className="hint">
          Used only by the OpenRouter fallback; the primary and secondary LLMs keep their own
          models. Env override: SMARTIDE_OPENROUTER_MODEL.
        </p>

        <span className="field-label">Provider keys &amp; credentials</span>
        <p className="hint">
          Only the selected primary and secondary LLMs are shown. Paste a key or credential and
          save it; values stay encrypted on this device and are never displayed again.
        </p>
        <div className="provider-keys">
          {renderProviderSetup(provider, 'Primary')}
          {secondaryProvider && renderProviderSetup(secondaryProvider, 'Secondary')}
        </div>

        <details className="settings-advanced">
          <summary>More keys &amp; integrations (Groq, GitHub, GitLab, enterprise Git, PostgreSQL)</summary>

          <label className="field">
            <span>Groq API key — speech-to-text (primary)</span>
            <input
              type="password"
              value={groqDraft}
              onChange={(event) => setGroqDraft(event.target.value)}
              placeholder={
                status && status.groqKeySource !== 'none'
                  ? 'Paste a new key to replace the saved one'
                  : 'gsk_...'
              }
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">{status ? GROQ_HINTS[status.groqKeySource] : 'Checking…'}</p>
          <button className="ghost wide" onClick={saveGroq} disabled={saving}>
            Save Groq key
          </button>

          {provider !== 'copilot' && secondaryProvider !== 'copilot' && (
            <>
              <label className="field">
                <span>GitHub token — repos, push and pull requests</span>
                <input
                  type="password"
                  value={githubDraft}
                  onChange={(event) => setGithubDraft(event.target.value)}
                  placeholder={
                    status && status.githubTokenSource !== 'none'
                      ? 'Paste a new token to replace the saved one'
                      : 'ghp_… or github_pat_…'
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <p className="hint">{status ? GITHUB_HINTS[status.githubTokenSource] : 'Checking…'}</p>
              <button className="ghost wide" onClick={saveGithub} disabled={saving}>
                Save GitHub token
              </button>
            </>
          )}

          <label className="field">
            <span>GitLab token — projects, push and merge requests</span>
            <input
              type="password"
              value={gitlabDraft}
              onChange={(event) => setGitlabDraft(event.target.value)}
              placeholder={
                status && status.gitlabTokenSource !== 'none'
                  ? 'Paste a new token to replace the saved one'
                  : 'glpat-…'
              }
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">{status ? GITLAB_HINTS[status.gitlabTokenSource] : 'Checking…'}</p>
          <button className="ghost wide" onClick={saveGitlab} disabled={saving}>
            Save GitLab token
          </button>

          <span className="field-label">GitHub Enterprise</span>
          <label className="field">
            <span>GitHub Enterprise server URL</span>
            <input
              value={githubEnterpriseUrlDraft}
              onChange={(event) => setGithubEnterpriseUrlDraft(event.target.value)}
              placeholder="https://github.example.com"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">
            {status && status.githubEnterpriseUrl
              ? `Using ${status.githubEnterpriseUrl} for GitHub Enterprise browsing, clone, push and pull requests.`
              : 'Save the server URL shown in your GitHub Enterprise browser address bar. Copying and API actions use <server>/api/v3.'}
          </p>
          <button className="ghost wide" onClick={() => void saveGithubEnterpriseUrl()} disabled={saving}>
            Save GitHub Enterprise URL
          </button>
          <label className="field">
            <span>GitHub Enterprise token — enterprise repos only</span>
            <input
              type="password"
              value={githubEnterpriseTokenDraft}
              onChange={(event) => setGithubEnterpriseTokenDraft(event.target.value)}
              placeholder={
                status && status.githubEnterpriseTokenSource !== 'none'
                  ? 'Paste a new token to replace the saved one'
                  : 'ghp_… or github_pat_…'
              }
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">
            {status
              ? GITHUB_ENTERPRISE_HINTS[status.githubEnterpriseTokenSource]
              : 'Checking…'}
          </p>
          <button
            className="ghost wide"
            onClick={() => void saveGithubEnterpriseToken()}
            disabled={saving}
          >
            Save GitHub Enterprise token
          </button>

          <span className="field-label">GitLab Enterprise</span>
          <label className="field">
            <span>GitLab Enterprise server URL</span>
            <input
              value={gitlabEnterpriseUrlDraft}
              onChange={(event) => setGitlabEnterpriseUrlDraft(event.target.value)}
              placeholder="https://gitlab.example.com"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">
            {status && status.gitlabEnterpriseUrl
              ? `Using ${status.gitlabEnterpriseUrl} for GitLab Enterprise browsing, clone, push and merge requests.`
              : 'Save the server URL shown in your GitLab Enterprise browser address bar. Copying and API actions use <server>/api/v4.'}
          </p>
          <button className="ghost wide" onClick={() => void saveGitlabEnterpriseUrl()} disabled={saving}>
            Save GitLab Enterprise URL
          </button>
          <label className="field">
            <span>GitLab Enterprise token — enterprise projects only</span>
            <input
              type="password"
              value={gitlabEnterpriseTokenDraft}
              onChange={(event) => setGitlabEnterpriseTokenDraft(event.target.value)}
              placeholder={
                status && status.gitlabEnterpriseTokenSource !== 'none'
                  ? 'Paste a new token to replace the saved one'
                  : 'glpat-…'
              }
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">
            {status
              ? GITLAB_ENTERPRISE_HINTS[status.gitlabEnterpriseTokenSource]
              : 'Checking…'}
          </p>
          <button
            className="ghost wide"
            onClick={() => void saveGitlabEnterpriseToken()}
            disabled={saving}
          >
            Save GitLab Enterprise token
          </button>

          <label className="field">
            <span>PostgreSQL URL — plan checkpoints for the orchestrator</span>
            <input
              type="password"
              value={pgDraft}
              onChange={(event) => setPgDraft(event.target.value)}
              placeholder={
                status && status.pgUrlSource !== 'none'
                  ? 'Paste a new URL to replace the saved one, or clear to use file checkpoints'
                  : 'postgres://user:pass@localhost:5432/smartide'
              }
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className="hint">{status ? PG_HINTS[status.pgUrlSource] : 'Checking…'}</p>
          <button className="ghost wide" onClick={() => void savePg()} disabled={saving}>
            Save PostgreSQL URL
          </button>
          <button
            type="button"
            className="ghost wide"
            disabled={saving || !status || status.pgUrlSource === 'none'}
            aria-describedby="maya-history-hint"
            onClick={async () => {
              setSaving(true)
              try {
                const result = await window.smartide.settings.saveMayaPgHistory(!status?.mayaPgHistory)
                if (result.ok) onStatus(result.status)
                else setMessage(result.error ?? 'Could not change Maya history storage.')
              } finally {
                setSaving(false)
              }
            }}
          >
            {status?.mayaPgHistory ? 'Stop archiving Maya sessions' : 'Archive Maya sessions to PostgreSQL'}
          </button>
          <p className="hint" id="maya-history-hint">
            Optional for all projects. On switch or close, copy project paths, request summaries,
            findings and recent activity to this database. Local DuckDB history is kept.
          </p>
        </details>

        <span className="field-label">MCP servers — tools for repo chat and Claude CLI</span>
        <p className="hint">
          STDIO servers are started on demand for chat and passed to the Claude Code CLI. Streamable
          HTTP servers use JSON-RPC over HTTP with optional encrypted headers; resources, prompts,
          progress/cancellation and MCP Apps UI resources are supported. Env values and headers are
          stored encrypted and never shown again; leave those boxes empty when editing to keep the
          saved values. In chat the user approves each MCP tool call with its arguments.
        </p>
        {mcpServers.map((server) => (
          <div className="model-row" key={server.name}>
            <span className="hint">
              {server.transport === 'http'
                ? `${server.name} · HTTP ${server.url ?? ''}${
                    server.headerKeys.length ? ` · headers: ${server.headerKeys.join(', ')}` : ''
                  }`
                : `${server.name} · ${server.command}${server.args.length ? ` ${server.args.join(' ')}` : ''}${
                    server.envKeys.length ? ` · env: ${server.envKeys.join(', ')}` : ''
                  }`}
            </span>
            <button
              className="ghost"
              onClick={() => void toggleMcpServer(server)}
              disabled={mcpBusy}
            >
              {server.enabled ? 'Disable' : 'Enable'}
            </button>
            <button
              className="ghost"
              onClick={() => void removeMcpServer(server)}
              disabled={mcpBusy}
            >
              Remove
            </button>
          </div>
        ))}
        <label className="field">
          <span>MCP server name</span>
          <input
            value={mcpName}
            onChange={(event) => setMcpName(event.target.value)}
            placeholder="filesystem"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>Transport</span>
          <select
            value={mcpTransport}
            onChange={(event) => setMcpTransport(event.target.value === 'http' ? 'http' : 'stdio')}
          >
            <option value="stdio">STDIO (local command)</option>
            <option value="http">Streamable HTTP (remote URL)</option>
          </select>
        </label>
        {mcpTransport === 'http' ? (
          <>
            <label className="field">
              <span>Server URL</span>
              <input
                value={mcpUrl}
                onChange={(event) => setMcpUrl(event.target.value)}
                placeholder="https://mcp.example.com/mcp"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Headers (optional, Name: value per line)</span>
              <input
                type="password"
                value={mcpHeaders}
                onChange={(event) => setMcpHeaders(event.target.value)}
                placeholder="Authorization: Bearer ..."
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span>Command</span>
              <input
                value={mcpCommand}
                onChange={(event) => setMcpCommand(event.target.value)}
                placeholder="npx"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Arguments (quote paths with spaces)</span>
              <input
                value={mcpArgs}
                onChange={(event) => setMcpArgs(event.target.value)}
                placeholder="-y @modelcontextprotocol/server-filesystem &quot;C:\projects\app&quot;"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Environment (optional, KEY=value per line)</span>
              <input
                type="password"
                value={mcpEnv}
                onChange={(event) => setMcpEnv(event.target.value)}
                placeholder="GITHUB_TOKEN=..."
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </>
        )}
        <button className="ghost wide" onClick={() => void addMcpServer()} disabled={mcpBusy}>
          {mcpBusy ? 'Saving MCP server…' : 'Add MCP server'}
        </button>

        <span className="field-label">Hooks — shell scripts around tool calls</span>
        <p className="hint">
          JSON array of hooks fired on PreToolUse or PostToolUse in chat. Each hook receives a JSON
          payload on stdin; exit code 2 (or a JSON decision with block) blocks the tool call for
          pre-hooks. Stored in hooks.json; override the path with SMARTIDE_HOOKS_FILE.
        </p>
        <label className="field">
          <span>Hooks JSON</span>
          <div className="hooks-editor">
            <pre className="hooks-highlight" aria-hidden="true">
              <code dangerouslySetInnerHTML={{ __html: `${hooksHighlight}\n` }} />
            </pre>
            <textarea
              className="hooks-input"
              rows={6}
              value={hooksDraft}
              onChange={(event) => setHooksDraft(event.target.value)}
              onScroll={(event) => {
                const view = event.currentTarget.previousElementSibling as HTMLElement | null
                if (view) {
                  view.scrollTop = event.currentTarget.scrollTop
                  view.scrollLeft = event.currentTarget.scrollLeft
                }
              }}
              placeholder='[{"event":"PreToolUse","matcher":"bash*","command":"node check.js"}]'
              spellCheck={false}
            />
          </div>
        </label>
        <div className="model-row">
          <button className="ghost" onClick={() => void saveHooks()} disabled={hooksBusy}>
            {hooksBusy ? 'Saving…' : 'Save hooks'}
          </button>
          <button className="ghost" onClick={() => void reloadHooks()} disabled={hooksBusy}>
            Reload
          </button>
          <span className="hint">{hooksMessage ?? ''}</span>
        </div>

        <span className="field-label">Harness eval — reproducible agent benchmark</span>
        <p className="hint">
          Runs the built-in task suite against the selected backend and model in a temporary
          workspace, then reports pass rate, tokens, tool calls, duration and estimated cost.
        </p>
        <button className="ghost wide" onClick={() => void runHarness()} disabled={harnessBusy}>
          {harnessBusy ? 'Running harness eval…' : `Run harness eval (${provider})`}
        </button>
        {harnessError && <p className="hint warn">{harnessError}</p>}
        {harnessSummary && (
          <label className="field">
            <span>Harness summary</span>
            <textarea rows={10} value={formatHarnessSummary(harnessSummary)} readOnly spellCheck={false} />
          </label>
        )}

        <span className="field-label">Live sharing — internet workspace</span>
        {collab.role === 'host' && collab.host ? (
          <>
            <label className="field">
              <span>Invite link for other developers</span>
              <div className="path-row">
                <input
                  value={collab.host.invite}
                  readOnly
                  spellCheck={false}
                  onFocus={(event) => event.target.select()}
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => copyInvite(collab.host?.invite ?? '')}
                  disabled={collabBusy}
                >
                  {collabCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </label>
            <p className="hint">
              {`Public address: ${collab.host.url} · invite expires at ${formatExpiry(collab.host.expiresAt)}. Guests paste it in their own SmartIDE.`}
            </p>
            <div className="collab-guests">
              <span className="collab-guests-title">
                {collab.host.guests.length
                  ? `${collab.host.guests.length} connected`
                  : 'No one connected yet'}
              </span>
              {collab.host.guests.map((person) => (
                <span key={person.id} className="collab-guest">
                  {person.name}
                </span>
              ))}
            </div>
            {collabError && <p className="hint warn">{collabError}</p>}
            <button className="ghost wide" onClick={() => void stopShare()} disabled={collabBusy}>
              {collabBusy ? 'Stopping…' : 'Stop sharing'}
            </button>
          </>
        ) : collab.role === 'guest' && collab.guest ? (
          <>
            <p className="hint">
              {collab.guest.reconnecting
                ? `Connection lost. Reconnecting to ${collab.guest.url} — retries continue automatically for about a minute.`
                : `Connected to ${collab.guest.url}. Opened files read and save straight to the host's workspace. The repository chat also runs on the host with its API key; the terminal and git panel stay host-only.`}
            </p>
            {collabError && <p className="hint warn">{collabError}</p>}
            <button className="ghost wide" onClick={() => void leaveSession()} disabled={collabBusy}>
              {collabBusy ? 'Leaving…' : 'Leave session'}
            </button>
          </>
        ) : (
          <>
            <p className="hint">
              Shares the folders open in the IDE through a Cloudflare tunnel so another developer
              can edit them live. API keys, the terminal and the git panel stay on this machine;
              guests can use the repository chat, which runs here with your key.
            </p>
            {roots.length ? (
              <ul className="collab-roots">
                {roots.map((root) => (
                  <li key={root}>{root}</li>
                ))}
              </ul>
            ) : (
              <p className="hint warn">Open a project folder in the IDE first.</p>
            )}
            {collabError && <p className="hint warn">{collabError}</p>}
            <button
              className="primary wide"
              onClick={() => void startShare()}
              disabled={collabBusy || roots.length === 0}
            >
              {collabBusy ? 'Starting…' : 'Start sharing'}
            </button>
            <label className="field">
              <span>Join a shared workspace</span>
              <input
                value={inviteDraft}
                onChange={(event) => setInviteDraft(event.target.value)}
                placeholder="https://….trycloudflare.com/#…"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Your name for the host</span>
              <input
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                placeholder="Guest"
                maxLength={48}
                spellCheck={false}
              />
            </label>
            <button
              className="ghost wide"
              onClick={() => void joinSession()}
              disabled={collabBusy || !inviteDraft.trim()}
            >
              {collabBusy ? 'Joining…' : 'Join session'}
            </button>
          </>
        )}

        <span className="field-label">Phone mirror — LAN prototype</span>
        {!phone ? (
          <p className="hint">Checking the LAN bridge…</p>
        ) : !phone.enabled ? (
          <p className="hint">
            Off. Launch SmartIDE with <code>SMARTIDE_PHONE=1</code> to mirror answers to a
            phone on this Wi-Fi.
          </p>
        ) : !phone.running ? (
          <p className="hint warn">{phone.error ?? 'Starting the LAN bridge…'}</p>
        ) : (
          <>
            <p className="hint">
              {`Listening on ${
                phone.addresses.filter((address) => address !== '127.0.0.1').join(', ') ||
                'this computer'
              }:${phone.port}. ${
                phone.paired === 0
                  ? 'No phones paired yet.'
                  : `${phone.paired} paired, ${phone.clients} connected.`
              }`}
            </p>
            <button
              className="ghost wide"
              onClick={() => void showPairing()}
              disabled={saving || pairingBusy}
            >
              {pairingBusy ? 'Preparing code…' : 'Show pairing code'}
            </button>
            {pairing?.ok && pairing.qrDataUrl && (
              <div className="pair-card">
                {pairing.caQrDataUrl && (
                  <>
                    <span className="pair-step">1 · Install the certificate (first time only)</span>
                    <img
                      className="qr"
                      src={pairing.caQrDataUrl}
                      alt="Certificate install QR code"
                    />
                    <p className="hint">
                      Scan to open <code>{pairing.caUrl}</code>, then trust “SmartIDE Local CA”.
                      Android: install as a CA certificate. iPhone: install the profile, then
                      enable it in Certificate Trust Settings.
                    </p>
                  </>
                )}
                <span className="pair-step">
                  {pairing.caQrDataUrl ? '2 · Pair this phone' : 'Pair this phone'}
                </span>
                <img className="qr" src={pairing.qrDataUrl} alt="Phone pairing QR code" />
                <p className="hint">
                  Scan within two minutes. If it expires while installing the certificate, press
                  Show pairing code again.
                </p>
                <p className="hint pair-url">{pairing.url}</p>
              </div>
            )}
            {pairing && !pairing.ok && <p className="hint warn">{pairing.error}</p>}
            <p className="hint">
              Mirrors answers only. The phone cannot ask questions, capture audio, or see your
              screen. Traffic stays on this Wi-Fi.
            </p>
          </>
        )}

        <button className="ghost wide" onClick={() => void openLogs()} disabled={saving}>
          Open logs
        </button>
        <p className="hint">
          {IS_MAC
            ? 'Opens ~/Library/Application Support/smartide/logs — main.log from the app.'
            : 'Opens %APPDATA%\\smartide\\logs — main.log from the app and setup.log from the installer.'}
        </p>

        {IS_WIN && (
          <>
            <span className="field-label">Runtime</span>
            <div className="segmented" role="group" aria-label="Runtime">
              <button
                type="button"
                className={runtime === 'host' ? 'seg on' : 'seg'}
                aria-pressed={runtime === 'host'}
                onClick={() => void chooseRuntime('host')}
                disabled={saving}
              >
                Local Windows
              </button>
              <button
                type="button"
                className={runtime === 'wsl' ? 'seg on' : 'seg'}
                aria-pressed={runtime === 'wsl'}
                onClick={() => void chooseRuntime('wsl')}
                disabled={saving || (wsl ? !wsl.available : false)}
              >
                WSL (Linux)
              </button>
            </div>
            {!wsl && wslBusy && <p className="hint">Checking for WSL…</p>}
            {wsl && !wsl.available && (
              <p className="hint warn">
                {wsl.supported
                  ? wsl.error ?? 'No WSL distro was found.'
                  : 'WSL is not available here. In an administrator PowerShell run: wsl --install -d Ubuntu, then reboot.'}
              </p>
            )}
            {runtime === 'wsl' && wsl?.available && (
              <>
                <label className="field">
                  <span>Distro</span>
                  <select
                    value={distro || wsl.defaultDistro || ''}
                    onChange={(event) => void chooseRuntime('wsl', event.target.value)}
                    disabled={saving}
                  >
                    {wsl.distros.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="ghost wide"
                  onClick={() => void refreshWsl()}
                  disabled={saving || wslBusy}
                >
                  {wslBusy ? 'Checking…' : 'Detect distros again'}
                </button>
              </>
            )}
            <p className="hint">
              {runtime === 'wsl'
                ? 'Terminal, cells and Docker probe run inside the selected distro. Python comes from uv (or the distro python3), with no venv; !pip install targets that interpreter — separate from Windows Python. Restart the terminal after switching.'
                : 'Terminal and Python cells run on Windows with your user account. Switch to WSL to install Linux packages without touching Windows.'}
            </p>
          </>
        )}

        <button
          className="ghost wide"
          onClick={() => void window.smartide.restartPython()}
          disabled={saving}
        >
          Restart Python kernel
        </button>
        <p className="hint">
          {runtime === 'wsl'
            ? `The IDE runs code in a persistent Linux Python inside ${distro || status?.wslDistro || 'WSL'}, using uv's managed interpreter when available and the distro python3 otherwise. No venv is created. Restart the kernel after installing uv or python3.`
            : 'The IDE runs code in a persistent local Python process with your user account privileges. Install packages from a cell with !pip install <pkg>; they land in the same interpreter the kernel uses.'}
        </p>

        {message && <p className="hint">{message}</p>}

        <div className="sheet-foot">
          <span className="hint">
            {`${MOD_ALT}+Shift+Space summon · ${MOD_ALT}+Enter capture · ${MOD_ALT}+M click-through`}
          </span>
          <button className="danger" onClick={() => void window.smartide.quit()}>
            Quit SmartIDE
          </button>
        </div>
      </div>
    </div>
  )
}
