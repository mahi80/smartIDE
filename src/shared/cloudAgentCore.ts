import { isCommandAutoApproved } from '../main/commandPolicy.ts'

export type CloudAgentProvider = 'anthropic' | 'openai'

export type CloudAgentJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export type CloudAgentEventKind = 'log' | 'assistant' | 'tool' | 'error'

export interface CloudAgentEvent {
  at: number
  kind: CloudAgentEventKind
  text: string
  tool?: string
}

export interface CloudAgentJobInput {
  title?: string
  task: string
  repo: string
  provider?: CloudAgentProvider
  model?: string
}

export interface CloudAgentJob {
  id: string
  title: string
  task: string
  repo: string
  provider: CloudAgentProvider | null
  model: string | null
  status: CloudAgentJobStatus
  createdAt: number
  startedAt: number | null
  endedAt: number | null
  error: string | null
  events: CloudAgentEvent[]
  branch: string | null
  commit: string | null
  changedFiles: string[]
  result: string | null
}

export interface CloudAgentConnection {
  endpoint: string
  tokenSet: boolean
}

export interface CloudAgentConnectionInput {
  endpoint?: string
  token?: string
}

export interface CloudAgentSnapshot {
  configured: boolean
  endpoint: string
  tokenSet: boolean
  reachable: boolean
  version: string | null
  jobs: CloudAgentJob[]
  error: string | null
}

export interface CloudAgentTestResult {
  ok: boolean
  version: string | null
  error: string | null
}

export const DEFAULT_CLOUD_PORT = 8791
export const DEFAULT_CLOUD_ENDPOINT = `http://127.0.0.1:${DEFAULT_CLOUD_PORT}`
export const MAX_CLOUD_TASK_CHARS = 12_000
export const MAX_CLOUD_EVENTS = 160
export const MAX_CLOUD_EVENT_TEXT = 4_000
export const MAX_CLOUD_RESULT_CHARS = 12_000
export const MAX_CLOUD_FILE_READ_BYTES = 64 * 1024
export const MAX_CLOUD_FILE_WRITE_BYTES = 200 * 1024
export const MAX_CLOUD_COMMAND_CHARS = 2_000
export const CLOUD_DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-5'
export const CLOUD_DEFAULT_OPENAI_MODEL = 'gpt-4o-mini'
export const CLOUD_DEFAULT_OPENROUTER_MODEL = 'openai/gpt-4o-mini'
export const CLOUD_DEFAULT_OPENCODE_MODEL = 'gpt-5-nano'
const CLOUD_JOB_ID_PATTERN = /^job-[a-z0-9-]+$/
const CLOUD_JOB_STATUSES: CloudAgentJobStatus[] = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled'
]

export function isSafeCloudJobId(id: unknown): id is string {
  return typeof id === 'string' && CLOUD_JOB_ID_PATTERN.test(id) && id.length <= 80
}

export function cloudJobBranch(id: string): string {
  if (!isSafeCloudJobId(id)) throw new Error('Invalid cloud agent job id.')
  return `smartide-cloud/${id}`
}

function isLoopbackEndpointHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1'
}

export function normalizeCloudEndpoint(raw: unknown): string {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) throw new Error('Enter the cloud agent endpoint URL.')
  if (text.length > 300) throw new Error('That endpoint URL is too long.')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.startsWith('[')
      ? text.slice(1, text.indexOf(']') >= 0 ? text.indexOf(']') : undefined)
      : (text.split(/[/:?#]/)[0] ?? '')
    text = `${isLoopbackEndpointHost(host) ? 'http' : 'https'}://${text}`
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('Enter a valid http:// or https:// endpoint URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('The cloud agent endpoint must use http:// or https://.')
  }
  if (url.username || url.password) {
    throw new Error('Do not put credentials in the endpoint URL; save the token separately.')
  }
  if (!url.hostname) throw new Error('Enter a valid http:// or https:// endpoint URL.')
  if (url.search || url.hash) {
    throw new Error('The cloud agent endpoint must not include a query string or fragment.')
  }
  if (url.protocol === 'http:' && !isLoopbackEndpointHost(url.hostname)) {
    throw new Error(
      'The cloud agent endpoint must use https:// (plain http:// is only allowed for localhost).'
    )
  }
  let pathname = url.pathname.replace(/\/+$/, '')
  if (/\/v1$/i.test(pathname)) pathname = pathname.slice(0, -3)
  pathname = pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host}${pathname}`
}

export function validateCloudRepo(raw: unknown): string {
  const repo = typeof raw === 'string' ? raw.trim() : ''
  if (!repo) throw new Error('Enter a Git repository URL or a local repository path.')
  if (repo.length > 500) throw new Error('That repository path or URL is too long.')
  if (/[\0\r\n]/.test(repo)) throw new Error('The repository path contains invalid characters.')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(repo)) {
    let url: URL
    try {
      url = new URL(repo)
    } catch {
      throw new Error('Enter a valid https:// repository URL or a local path.')
    }
    if (url.protocol !== 'https:') {
      throw new Error('Cloud agent repositories must use an https:// URL or a local path.')
    }
    if (url.username || url.password) {
      throw new Error(
        'Repository URLs must not contain credentials; use a local checkout or a repository the daemon can read.'
      )
    }
    if (!url.hostname) throw new Error('Enter a valid https:// repository URL or a local path.')
    return repo
  }
  if (/^[^/\\\s]+@[^/\\:\s]+:/.test(repo)) {
    throw new Error('SSH repository addresses are not supported; use an https:// URL or a local path.')
  }
  const absolute = /^[A-Za-z]:[\\/]/.test(repo) || /^[\\/]/.test(repo)
  if (!absolute) throw new Error('Local repository paths must be absolute.')
  return repo
}

export function isCloudRepoUrl(repo: string): boolean {
  return /^https:\/\//i.test(repo.trim())
}

export function validateCloudJobInput(raw: unknown): CloudAgentJobInput {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rawTask = typeof input.task === 'string' ? input.task.replace(/\r\n?/g, '\n').trim() : ''
  if (!rawTask) throw new Error('Describe the task for the cloud agent.')
  if (rawTask.length > MAX_CLOUD_TASK_CHARS) {
    throw new Error(`Cloud agent tasks are limited to ${MAX_CLOUD_TASK_CHARS} characters.`)
  }
  if (rawTask.includes('\0')) throw new Error('The task contains invalid characters.')
  const repo = validateCloudRepo(input.repo)
  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  const title = (rawTitle || rawTask.split('\n')[0]).replace(/\s+/g, ' ').trim().slice(0, 120)
  let provider: CloudAgentProvider | undefined
  if (input.provider !== undefined && input.provider !== null && input.provider !== '') {
    if (input.provider !== 'anthropic' && input.provider !== 'openai') {
      throw new Error('The cloud agent provider must be "anthropic" or "openai".')
    }
    provider = input.provider
  }
  let model: string | undefined
  if (input.model !== undefined && input.model !== null && input.model !== '') {
    if (typeof input.model !== 'string') throw new Error('The model name must be text.')
    const trimmed = input.model.trim()
    if (trimmed) {
      if (trimmed.length > 120 || /[^\w.:/@-]/.test(trimmed)) {
        throw new Error('The model name contains unsupported characters.')
      }
      model = trimmed
    }
  }
  return {
    title: title || 'Cloud agent task',
    task: rawTask,
    repo,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {})
  }
}

export function normalizeStoredCloudJob(raw: unknown): CloudAgentJob | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (!isSafeCloudJobId(value.id)) return null
  const task = typeof value.task === 'string' ? value.task.trim() : ''
  const repo = typeof value.repo === 'string' ? value.repo.trim() : ''
  if (!task || !repo) return null
  const status = typeof value.status === 'string' ? value.status : ''
  if (!CLOUD_JOB_STATUSES.includes(status as CloudAgentJobStatus)) return null
  const events: CloudAgentEvent[] = []
  if (Array.isArray(value.events)) {
    for (const item of value.events) {
      if (!item || typeof item !== 'object') continue
      const event = item as Record<string, unknown>
      const kind = event.kind
      if (kind !== 'log' && kind !== 'assistant' && kind !== 'tool' && kind !== 'error') continue
      const text = typeof event.text === 'string' ? event.text.slice(0, MAX_CLOUD_EVENT_TEXT) : ''
      if (!text) continue
      events.push({
        at: Number(event.at) || 0,
        kind,
        text,
        ...(typeof event.tool === 'string' && event.tool ? { tool: event.tool.slice(0, 60) } : {})
      })
    }
  }
  const stringOrNull = (input: unknown): string | null =>
    typeof input === 'string' && input ? input : null
  const numberOrNull = (input: unknown): number | null =>
    typeof input === 'number' && Number.isFinite(input) ? input : null
  const changedFiles = Array.isArray(value.changedFiles)
    ? value.changedFiles.filter((item): item is string => typeof item === 'string').slice(0, 200)
    : []
  const rawTitle = typeof value.title === 'string' ? value.title.trim() : ''
  return {
    id: value.id,
    title: (rawTitle || task.split('\n')[0]).replace(/\s+/g, ' ').trim().slice(0, 120) || 'Cloud agent task',
    task: task.slice(0, MAX_CLOUD_TASK_CHARS),
    repo,
    provider:
      value.provider === 'anthropic' || value.provider === 'openai' ? value.provider : null,
    model: stringOrNull(value.model),
    status: status as CloudAgentJobStatus,
    createdAt: Number(value.createdAt) || 0,
    startedAt: numberOrNull(value.startedAt),
    endedAt: numberOrNull(value.endedAt),
    error: stringOrNull(value.error),
    events: events.slice(-MAX_CLOUD_EVENTS),
    branch: stringOrNull(value.branch),
    commit: stringOrNull(value.commit),
    changedFiles,
    result: stringOrNull(value.result)
  }
}

export function appendCloudEvent(job: CloudAgentJob, event: CloudAgentEvent): void {
  const text = String(event.text ?? '')
    .replace(/\r\n?/g, '\n')
    .slice(0, MAX_CLOUD_EVENT_TEXT)
  if (!text) return
  job.events.push({
    at: event.at,
    kind: event.kind,
    text,
    ...(event.tool ? { tool: event.tool.slice(0, 60) } : {})
  })
  if (job.events.length > MAX_CLOUD_EVENTS) {
    job.events.splice(0, job.events.length - MAX_CLOUD_EVENTS)
  }
}

export function cloudJobIsActive(job: Pick<CloudAgentJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running'
}

export interface CloudProviderConfig {
  provider: CloudAgentProvider
  apiKey: string
  baseUrl: string
  model: string
}

export function normalizeCloudProviderBaseUrl(raw: string, name = 'Base URL'): string {
  const text = String(raw ?? '').trim()
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`${name} must be a valid http:// or https:// URL.`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must use http:// or https://.`)
  }
  if (url.username || url.password) {
    throw new Error(`${name} must not contain credentials.`)
  }
  const pathname = url.pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host}${pathname}`
}

export function cloudAnthropicMessagesUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  return /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`
}

export function cloudOpenAiChatUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(base)) return base
  return /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`
}

export function resolveCloudProviderConfig(
  env: Record<string, string | undefined>,
  requestedProvider?: string | null,
  requestedModel?: string | null
): CloudProviderConfig {
  const read = (key: string): string => {
    const value = env[key]
    return typeof value === 'string' ? value.trim() : ''
  }
  const envProvider = read('SMARTIDE_CLOUD_PROVIDER').toLowerCase()
  const wanted =
    requestedProvider === 'anthropic' || requestedProvider === 'openai'
      ? requestedProvider
      : envProvider === 'anthropic' || envProvider === 'openai'
        ? envProvider
        : ''
  const anthropicKey = read('ANTHROPIC_API_KEY')
  const openAiKey = read('OPENAI_API_KEY')
  const openRouterKey = read('OPENROUTER_API_KEY')
  const openCodeKey = read('OPENCODE_API_KEY')
  const provider: CloudAgentProvider | '' =
    wanted ||
    (anthropicKey ? 'anthropic' : openAiKey || openRouterKey || openCodeKey ? 'openai' : '')
  if (!provider) {
    throw new Error(
      'No model provider is configured on the cloud agent daemon. Set ANTHROPIC_API_KEY or an OpenAI-compatible key (OPENAI_API_KEY, OPENROUTER_API_KEY or OPENCODE_API_KEY).'
    )
  }
  const model = (typeof requestedModel === 'string' ? requestedModel.trim() : '') || read('SMARTIDE_CLOUD_MODEL')
  if (provider === 'anthropic') {
    if (!anthropicKey) {
      throw new Error('ANTHROPIC_API_KEY is not configured on the cloud agent daemon.')
    }
    return {
      provider: 'anthropic',
      apiKey: anthropicKey,
      baseUrl: normalizeCloudProviderBaseUrl(
        read('ANTHROPIC_BASE_URL') || 'https://api.anthropic.com',
        'ANTHROPIC_BASE_URL'
      ),
      model: model || CLOUD_DEFAULT_ANTHROPIC_MODEL
    }
  }
  if (openAiKey) {
    return {
      provider: 'openai',
      apiKey: openAiKey,
      baseUrl: normalizeCloudProviderBaseUrl(
        read('OPENAI_BASE_URL') || 'https://api.openai.com/v1',
        'OPENAI_BASE_URL'
      ),
      model: model || CLOUD_DEFAULT_OPENAI_MODEL
    }
  }
  if (openRouterKey) {
    return {
      provider: 'openai',
      apiKey: openRouterKey,
      baseUrl: normalizeCloudProviderBaseUrl(
        read('OPENROUTER_BASE_URL') || 'https://openrouter.ai/api/v1',
        'OPENROUTER_BASE_URL'
      ),
      model: model || CLOUD_DEFAULT_OPENROUTER_MODEL
    }
  }
  if (openCodeKey) {
    return {
      provider: 'openai',
      apiKey: openCodeKey,
      baseUrl: normalizeCloudProviderBaseUrl(
        read('OPENCODE_BASE_URL') || 'https://opencode.ai/zen/v1',
        'OPENCODE_BASE_URL'
      ),
      model: model || CLOUD_DEFAULT_OPENCODE_MODEL
    }
  }
  throw new Error('No OpenAI-compatible API key is configured on the cloud agent daemon.')
}

export const CLOUD_AGENT_TOOL_NAMES = ['list_files', 'read_file', 'write_file', 'run_command'] as const

export type CloudAgentToolName = (typeof CLOUD_AGENT_TOOL_NAMES)[number]

export interface CloudAgentToolSpec {
  name: CloudAgentToolName
  description: string
  inputSchema: Record<string, unknown>
}

export const CLOUD_AGENT_TOOLS: CloudAgentToolSpec[] = [
  {
    name: 'list_files',
    description:
      'List files and folders in the repository workspace. Paths are relative to the repository root.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional relative directory; defaults to the repository root.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'read_file',
    description:
      'Read a UTF-8 text file from the repository workspace. Paths are relative to the repository root.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the repository.' }
      },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'write_file',
    description:
      'Create or overwrite a text file in the repository workspace. Paths are relative to the repository root.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside the repository.' },
        content: { type: 'string', description: 'Complete UTF-8 file contents.' }
      },
      required: ['path', 'content'],
      additionalProperties: false
    }
  },
  {
    name: 'run_command',
    description:
      'Run an allowed development command in the repository workspace (tests, linters, builds, read-only git or simple relative file commands).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run in the workspace root.' }
      },
      required: ['command'],
      additionalProperties: false
    }
  }
]

export function isCloudToolName(name: unknown): name is CloudAgentToolName {
  return typeof name === 'string' && (CLOUD_AGENT_TOOL_NAMES as readonly string[]).includes(name)
}

export function isCloudCommandAllowed(command: unknown): boolean {
  const text = typeof command === 'string' ? command.trim() : ''
  if (!text || text.length > MAX_CLOUD_COMMAND_CHARS) return false
  if (text.includes('\0')) return false
  return isCommandAutoApproved(text)
}

function looksAbsolute(input: string): boolean {
  return (
    input.startsWith('/') ||
    input.startsWith('\\') ||
    input.startsWith('~') ||
    /^[A-Za-z]:/.test(input)
  )
}

export function normalizeWorkspaceRelative(input: unknown): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw || raw === '.' || raw === './') return ''
  if (raw.length > 400) throw new Error('Path is too long.')
  if (raw.includes('\0')) throw new Error('Path contains invalid characters.')
  if (looksAbsolute(raw)) throw new Error('Use a path relative to the repository.')
  const parts: string[] = []
  for (const part of raw.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') throw new Error('Path must stay inside the repository.')
    if (part.toLowerCase() === '.git') throw new Error('The .git directory is off limits.')
    parts.push(part)
  }
  if (parts.length > 40) throw new Error('Path is too deep.')
  return parts.join('/')
}

export interface WorkspacePath {
  relative: string
  absolute: string
}

export function resolveWorkspacePath(root: string, input: unknown): WorkspacePath {
  const base = String(root ?? '').replace(/[\\/]+$/, '')
  if (!base) throw new Error('Workspace root is missing.')
  const relative = normalizeWorkspaceRelative(input)
  return { relative, absolute: relative ? `${base}/${relative}` : base }
}

export function redactCloudText(
  text: string,
  secrets: Array<string | null | undefined> = []
): string {
  let out = String(text ?? '')
  for (const secret of secrets) {
    const clean = typeof secret === 'string' ? secret.trim() : ''
    if (clean.length >= 4) out = out.split(clean).join('[redacted]')
  }
  out = out.replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
  return out
}
