import { createHash, createSign } from 'node:crypto'
import { net } from 'electron'
import type { Provider } from '../shared/types'
import {
  GEMINI_CHAT_URL,
  OPENCODE_CHAT_URL,
  compatHttpError,
  geminiHeaders,
  openCodeHeaders,
  readOpenRouterStream,
  type OpenRouterChatMessage
} from './openRouterCore'
import {
  resolveCopilotModel,
  resolveGeminiKey,
  resolveGeminiModel,
  resolveGithubToken,
  resolveOpenAiBaseUrl,
  resolveOpenAiKey,
  resolveLocalBaseUrl,
  resolveLocalModel,
  resolveLocalThinkingEnabled,
  resolveOpenAiModel,
  resolveOpenCodeKey,
  resolveOpenCodeModel,
  resolveVertexAccessTokenEnv,
  resolveVertexLocation,
  resolveVertexModel,
  resolveVertexProject,
  resolveVertexServiceAccountJson
} from './settings'

export type CompatProvider = 'local' | 'opencode' | 'gemini' | 'openai' | 'copilot' | 'vertex'

export const COMPAT_PROVIDERS: CompatProvider[] = [
  'local',
  'opencode',
  'gemini',
  'openai',
  'copilot',
  'vertex'
]

export function isCompatProvider(provider: Provider): provider is CompatProvider {
  return (COMPAT_PROVIDERS as Provider[]).includes(provider)
}

export function compatProviderLabel(provider: CompatProvider): string {
  if (provider === 'local') return 'Local Qwen'
  if (provider === 'opencode') return 'OpenCode'
  if (provider === 'gemini') return 'Gemini'
  if (provider === 'openai') return 'OpenAI'
  if (provider === 'copilot') return 'GitHub Copilot'
  return 'Vertex AI'
}

export interface CompatTarget {
  provider: Provider | 'openrouter'
  endpoint: string
  headers: Record<string, string>
  model: string
  label: string
  host: string
  includeUsage?: boolean
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  chatTemplateKwargs?: Record<string, unknown>
}

export const COPILOT_DEFAULT_API_BASE = 'https://api.githubcopilot.com'
const COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token'

interface CopilotTokenCache {
  sourceKey: string
  token: string
  expiresAt: number
  apiBase: string
}

let copilotCache: CopilotTokenCache | null = null

export async function resolveCopilotAuth(): Promise<{ token: string; apiBase: string }> {
  const githubToken = resolveGithubToken()
  if (!githubToken) {
    throw new Error(
      'The assistant is set to GitHub Copilot, but no GitHub token is saved. Add one in Settings and make sure the account has Copilot access.'
    )
  }
  const sourceKey = createHash('sha256').update(githubToken).digest('hex').slice(0, 24)
  if (copilotCache && copilotCache.sourceKey === sourceKey && copilotCache.expiresAt - 120_000 > Date.now()) {
    return { token: copilotCache.token, apiBase: copilotCache.apiBase }
  }
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(COPILOT_TOKEN_URL, {
      headers: {
        Authorization: `token ${githubToken}`,
        Accept: 'application/json',
        'User-Agent': 'SmartIDE',
        'X-Title': 'SmartIDE'
      },
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach api.github.com to exchange the Copilot token: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    throw new Error('GitHub did not authorize Copilot for this token. Check that the account has an active Copilot plan.')
  }
  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status} while exchanging the Copilot token.`)
  }
  const body = (await response.json().catch(() => null)) as {
    token?: unknown
    expires_at?: unknown
    endpoints?: { api?: unknown }
  } | null
  const token = typeof body?.token === 'string' ? body.token.trim() : ''
  if (!token) throw new Error('GitHub returned no Copilot token for this account.')
  const expiresAtRaw = Number(body?.expires_at)
  const expiresAt = Number.isFinite(expiresAtRaw) && expiresAtRaw > 0
    ? expiresAtRaw > 1e12
      ? expiresAtRaw
      : expiresAtRaw * 1000
    : Date.now() + 10 * 60_000
  const rawApi = typeof body?.endpoints?.api === 'string' && body.endpoints.api.trim()
    ? body.endpoints.api.trim()
    : COPILOT_DEFAULT_API_BASE
  const apiBase = rawApi.replace(/\/chat\/completions\/?$/i, '').replace(/\/+$/, '')
  copilotCache = { sourceKey, token, expiresAt, apiBase }
  return { token, apiBase }
}

export function copilotHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'Editor-Version': 'vscode/1.99.0',
    'Copilot-Integration-Id': 'vscode-chat',
    'Openai-Intent': 'conversation-panel',
    'X-Title': 'SmartIDE'
  }
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
}

interface VertexServiceAccount {
  client_email?: unknown
  private_key?: unknown
  project_id?: unknown
  token_uri?: unknown
}

let vertexTokenCache: { key: string; token: string; expiresAt: number } | null = null

async function vertexTokenFromServiceAccount(rawJson: string): Promise<{ token: string; projectId: string }> {
  let account: VertexServiceAccount
  try {
    account = JSON.parse(rawJson) as VertexServiceAccount
  } catch {
    throw new Error('The saved Vertex service account is not valid JSON. Save it again in Settings.')
  }
  if (typeof account.client_email !== 'string' || typeof account.private_key !== 'string') {
    throw new Error('The saved Vertex service account is missing client_email or private_key.')
  }
  const key = createHash('sha256').update(rawJson).digest('hex').slice(0, 24)
  const projectId = typeof account.project_id === 'string' ? account.project_id.trim() : ''
  if (vertexTokenCache && vertexTokenCache.key === key && vertexTokenCache.expiresAt - 60_000 > Date.now()) {
    return { token: vertexTokenCache.token, projectId }
  }
  const tokenUri =
    typeof account.token_uri === 'string' && account.token_uri.trim()
      ? account.token_uri.trim()
      : 'https://oauth2.googleapis.com/token'
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: tokenUri,
      iat: now,
      exp: now + 3600
    })
  )
  let signature: Buffer
  try {
    const signer = createSign('RSA-SHA256')
    signer.update(`${header}.${claims}`)
    signer.end()
    signature = signer.sign(account.private_key)
  } catch {
    throw new Error('The Vertex service account private key could not sign a token request.')
  }
  const assertion = `${header}.${claims}.${base64Url(signature)}`
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`,
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach ${tokenUri} to authorize Vertex AI: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new Error('Google rejected the Vertex service account. Check the key and that the Vertex AI API is enabled.')
    }
    throw compatHttpError('Google OAuth', response.status, detail)
  }
  const body = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null
  const token = typeof body?.access_token === 'string' ? body.access_token.trim() : ''
  if (!token) throw new Error('Google returned no access token for the Vertex service account.')
  const expiresIn = Number(body?.expires_in)
  const expiresAt = Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000
  vertexTokenCache = { key, token, expiresAt }
  return { token, projectId }
}

export async function resolveVertexAuth(): Promise<{
  token: string
  project: string
  location: string
}> {
  const location = resolveVertexLocation()
  let token = resolveVertexAccessTokenEnv()
  let project = resolveVertexProject()
  if (!token) {
    const raw = resolveVertexServiceAccountJson()
    if (!raw) {
      throw new Error(
        'The assistant is set to Vertex AI, but no Google credentials are saved. Add a service account JSON key and project id in Settings, or set VERTEX_ACCESS_TOKEN.'
      )
    }
    const resolved = await vertexTokenFromServiceAccount(raw)
    token = resolved.token
    if (!project) project = resolved.projectId
  }
  if (!project) {
    throw new Error('Set the Google Cloud project id for Vertex AI in Settings.')
  }
  return { token, project, location }
}

export function vertexOpenAiEndpoint(project: string, location: string): string {
  return `https://${location}-aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/endpoints/openapi/chat/completions`
}

export function vertexModelsUrl(project: string, location: string): string {
  return `https://${location}-aiplatform.googleapis.com/v1beta1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/publishers/google/models?pageSize=100`
}

export function vertexHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-Title': 'SmartIDE'
  }
}

export { base64Url }

export async function resolveCompatTarget(
  provider: CompatProvider,
  modelOverride?: string | null
): Promise<CompatTarget> {
  const model = modelOverride?.trim() || null
  if (provider === 'local') {
    const base = resolveLocalBaseUrl()
    let host = '127.0.0.1:8080'
    try {
      host = new URL(base).host
    } catch {
      // keep default host for error messages
    }
    return {
      provider,
      endpoint: `${base}/chat/completions`,
      headers: { 'Content-Type': 'application/json', 'X-Title': 'SmartIDE' },
      model: model ?? resolveLocalModel(),
      label: 'Local Qwen',
      host,
      includeUsage: true,
      maxTokensField: 'max_completion_tokens',
      // Local models run a few tokens per second; thinking off keeps replies quick.
      ...(resolveLocalThinkingEnabled() ? {} : { chatTemplateKwargs: { enable_thinking: false } })
    }
  }
  if (provider === 'opencode') {
    const key = resolveOpenCodeKey()
    if (!key) {
      throw new Error(
        'The assistant is set to OpenCode, but no OpenCode API key is saved. Add one in Settings.'
      )
    }
    return {
      provider,
      endpoint: OPENCODE_CHAT_URL,
      headers: openCodeHeaders(key),
      model: model ?? resolveOpenCodeModel(),
      label: 'OpenCode',
      host: 'opencode.ai',
      includeUsage: true
    }
  }
  if (provider === 'gemini') {
    const key = resolveGeminiKey()
    if (!key) {
      throw new Error('The assistant is set to Gemini, but no Gemini API key is saved. Add one in Settings.')
    }
    return {
      provider,
      endpoint: GEMINI_CHAT_URL,
      headers: geminiHeaders(key),
      model: model ?? resolveGeminiModel(),
      label: 'Gemini',
      host: 'generativelanguage.googleapis.com'
    }
  }
  if (provider === 'openai') {
    const key = resolveOpenAiKey()
    if (!key) {
      throw new Error('The assistant is set to OpenAI, but no OpenAI API key is saved. Add one in Settings.')
    }
    const base = resolveOpenAiBaseUrl()
    const endpoint = `${base}/chat/completions`
    return {
      provider,
      endpoint,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'X-Title': 'SmartIDE'
      },
      model: model ?? resolveOpenAiModel(),
      label: 'OpenAI',
      host: (() => {
        try {
          return new URL(endpoint).host
        } catch {
          return 'api.openai.com'
        }
      })(),
      includeUsage: true,
      maxTokensField: 'max_completion_tokens'
    }
  }
  if (provider === 'copilot') {
    const auth = await resolveCopilotAuth()
    return {
      provider,
      endpoint: `${auth.apiBase}/chat/completions`,
      headers: copilotHeaders(auth.token),
      model: model ?? resolveCopilotModel(),
      label: 'GitHub Copilot',
      host: (() => {
        try {
          return new URL(auth.apiBase).host
        } catch {
          return 'api.githubcopilot.com'
        }
      })(),
      includeUsage: true
    }
  }
  const auth = await resolveVertexAuth()
  return {
    provider,
    endpoint: vertexOpenAiEndpoint(auth.project, auth.location),
    headers: vertexHeaders(auth.token),
    model: model ?? resolveVertexModel(),
    label: 'Vertex AI',
    host: `${auth.location}-aiplatform.googleapis.com`
  }
}

export interface CompatTextResult {
  text: string
  truncated: boolean
  inputTokens?: number
  outputTokens?: number
}

export async function compatComplete(
  target: CompatTarget,
  options: {
    system?: string
    messages?: OpenRouterChatMessage[]
    prompt?: string
    maxTokens?: number
    stop?: string[]
    signal?: AbortSignal
    onText?: (delta: string) => void
  }
): Promise<CompatTextResult> {
  const messages: OpenRouterChatMessage[] = []
  if (options.system) messages.push({ role: 'system', content: options.system })
  if (options.messages?.length) messages.push(...options.messages)
  if (options.prompt !== undefined) messages.push({ role: 'user', content: options.prompt })
  const tokenField = target.maxTokensField ?? 'max_tokens'
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(target.endpoint, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        [tokenField]: options.maxTokens ?? 4096,
        stream: true,
        ...(options.stop?.length ? { stop: options.stop } : {}),
        ...(target.includeUsage ? { stream_options: { include_usage: true } } : {}),
        ...(target.chatTemplateKwargs ? { chat_template_kwargs: target.chatTemplateKwargs } : {}),
        messages
      }),
      signal: options.signal
    })
  } catch (error) {
    throw new Error(
      `Could not reach ${target.host}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '')
    throw compatHttpError(target.label, response.status, detail)
  }
  const accumulator = await readOpenRouterStream(response.body, options.onText)
  return {
    text: accumulator.textContent,
    truncated: accumulator.finishReason === 'length',
    inputTokens: accumulator.inputTokens ?? undefined,
    outputTokens: accumulator.outputTokens ?? undefined
  }
}
