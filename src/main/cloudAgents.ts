import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_CLOUD_ENDPOINT,
  isSafeCloudJobId,
  normalizeCloudEndpoint,
  validateCloudJobInput,
  type CloudAgentConnection,
  type CloudAgentConnectionInput,
  type CloudAgentJob,
  type CloudAgentJobInput,
  type CloudAgentSnapshot,
  type CloudAgentTestResult
} from '../shared/cloudAgentCore'
import { logLine } from './log'

const API_TIMEOUT_MS = 20_000

interface StoredCloudAgents {
  endpoint?: string
  tokenEnc?: string
}

function storePath(): string {
  return join(app.getPath('userData'), 'cloudAgents.json')
}

function readStored(): StoredCloudAgents {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const value = parsed as Record<string, unknown>
    return {
      endpoint: typeof value.endpoint === 'string' ? value.endpoint : undefined,
      tokenEnc: typeof value.tokenEnc === 'string' ? value.tokenEnc : undefined
    }
  } catch {
    return {}
  }
}

function writeStored(value: StoredCloudAgents): void {
  const file = storePath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

function storedEndpoint(): string {
  const raw = readStored().endpoint
  if (!raw) return DEFAULT_CLOUD_ENDPOINT
  try {
    return normalizeCloudEndpoint(raw)
  } catch {
    return DEFAULT_CLOUD_ENDPOINT
  }
}

function storedToken(): string | null {
  const tokenEnc = readStored().tokenEnc
  if (!tokenEnc) return null
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.decryptString(Buffer.from(tokenEnc, 'base64')) || null
  } catch {
    return null
  }
}

export function getCloudAgentConnection(): CloudAgentConnection {
  return { endpoint: storedEndpoint(), tokenSet: Boolean(storedToken()) }
}

export function saveCloudAgentConnection(
  input: CloudAgentConnectionInput
): CloudAgentConnection {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const stored = readStored()
  const endpoint = normalizeCloudEndpoint(
    typeof raw.endpoint === 'string' ? raw.endpoint : storedEndpoint()
  )
  const token = typeof raw.token === 'string' ? raw.token.trim() : ''
  if (token) {
    if (token.length < 12) throw new Error('That daemon token looks too short.')
    if (/\s/.test(token) || token.length > 500) {
      throw new Error('The daemon token must not contain spaces and is limited to 500 characters.')
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Encrypted credential storage is unavailable on this system.')
    }
    stored.tokenEnc = safeStorage.encryptString(token).toString('base64')
  }
  stored.endpoint = endpoint
  writeStored(stored)
  logLine('cloud', `saved endpoint ${endpoint} (token ${token ? 'updated' : 'kept'})`)
  return getCloudAgentConnection()
}

interface CloudFetchOptions {
  method?: string
  body?: unknown
  endpoint?: string
  token?: string | null
}

async function cloudFetch(path: string, options: CloudFetchOptions = {}): Promise<Response> {
  const endpoint = options.endpoint ?? storedEndpoint()
  const token = options.token !== undefined ? options.token : storedToken()
  const headers: Record<string, string> = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  try {
    return await fetch(`${endpoint}${path}`, {
      method: options.method ?? 'GET',
      headers,
      redirect: 'error',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(API_TIMEOUT_MS)
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not reach the cloud agent at ${endpoint}: ${reason}`)
  }
}

async function responseJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const text = await response.text()
    if (!text) return {}
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function responseError(response: Response, data: Record<string, unknown>): Error {
  const message = typeof data.error === 'string' ? data.error : ''
  if (response.status === 401) {
    return new Error(
      'The cloud agent rejected the token. Check SMARTIDE_CLOUD_TOKEN on the daemon and save it here.'
    )
  }
  if (response.status === 404) return new Error(message || 'The cloud agent could not find that job.')
  return new Error(message || `The cloud agent returned HTTP ${response.status}.`)
}

export async function getCloudAgentSnapshot(): Promise<CloudAgentSnapshot> {
  const connection = getCloudAgentConnection()
  const endpoint = connection.endpoint
  const token = storedToken()
  const snapshot: CloudAgentSnapshot = {
    configured: Boolean(connection.endpoint && connection.tokenSet),
    endpoint,
    tokenSet: connection.tokenSet,
    reachable: false,
    version: null,
    jobs: [],
    error: null
  }
  try {
    const healthResponse = await cloudFetch('/health', { endpoint, token: null })
    const health = await responseJson(healthResponse)
    if (!healthResponse.ok) {
      snapshot.error = `The cloud agent health check returned HTTP ${healthResponse.status}.`
      return snapshot
    }
    snapshot.reachable = true
    snapshot.version = typeof health.version === 'string' ? health.version : null
  } catch (error) {
    snapshot.error = error instanceof Error ? error.message : String(error)
    return snapshot
  }
  if (!token) {
    snapshot.error = 'Save the daemon token to list cloud agent jobs.'
    return snapshot
  }
  try {
    const jobsResponse = await cloudFetch('/v1/jobs', { endpoint, token })
    const data = await responseJson(jobsResponse)
    if (!jobsResponse.ok) {
      snapshot.error = responseError(jobsResponse, data).message
      return snapshot
    }
    snapshot.jobs = Array.isArray(data.jobs) ? (data.jobs as CloudAgentJob[]) : []
  } catch (error) {
    snapshot.reachable = false
    snapshot.error = error instanceof Error ? error.message : String(error)
  }
  return snapshot
}

export async function testCloudAgentConnection(
  input?: CloudAgentConnectionInput
): Promise<CloudAgentTestResult> {
  let endpoint = storedEndpoint()
  let token = storedToken()
  try {
    const raw = (input && typeof input === 'object' ? input : {}) as CloudAgentConnectionInput
    if (typeof raw.endpoint === 'string' && raw.endpoint.trim()) {
      endpoint = normalizeCloudEndpoint(raw.endpoint)
    }
    if (typeof raw.token === 'string' && raw.token.trim()) {
      token = raw.token.trim()
    }
  } catch (error) {
    return {
      ok: false,
      version: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
  try {
    const healthResponse = await cloudFetch('/health', { endpoint, token: null })
    if (!healthResponse.ok) {
      return {
        ok: false,
        version: null,
        error: `The cloud agent health check returned HTTP ${healthResponse.status}.`
      }
    }
    const health = await responseJson(healthResponse)
    const version = typeof health.version === 'string' ? health.version : null
    if (!token) {
      return {
        ok: false,
        version,
        error: 'Enter the daemon token to test authenticated access.'
      }
    }
    const jobsResponse = await cloudFetch('/v1/jobs', { endpoint, token })
    if (!jobsResponse.ok) {
      const data = await responseJson(jobsResponse)
      return { ok: false, version, error: responseError(jobsResponse, data).message }
    }
    return { ok: true, version, error: null }
  } catch (error) {
    return {
      ok: false,
      version: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function createCloudAgentJob(input: CloudAgentJobInput): Promise<CloudAgentJob> {
  const token = storedToken()
  if (!token) throw new Error('Save the cloud agent daemon token before starting a job.')
  const clean = validateCloudJobInput(input)
  const response = await cloudFetch('/v1/jobs', { method: 'POST', body: clean, token })
  const data = await responseJson(response)
  if (!response.ok) throw responseError(response, data)
  if (!data.job || typeof data.job !== 'object') {
    throw new Error('The cloud agent returned an unexpected response.')
  }
  return data.job as CloudAgentJob
}

function requireJobId(id: unknown): string {
  const clean = typeof id === 'string' ? id.trim() : ''
  if (!isSafeCloudJobId(clean)) throw new Error('Invalid cloud agent job id.')
  return clean
}

export async function cancelCloudAgentJob(id: unknown): Promise<CloudAgentJob> {
  const jobId = requireJobId(id)
  const token = storedToken()
  if (!token) throw new Error('Save the cloud agent daemon token first.')
  const response = await cloudFetch(`/v1/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    token
  })
  const data = await responseJson(response)
  if (!response.ok) throw responseError(response, data)
  if (!data.job || typeof data.job !== 'object') {
    throw new Error('The cloud agent returned an unexpected response.')
  }
  return data.job as CloudAgentJob
}

export async function deleteCloudAgentJob(id: unknown): Promise<void> {
  const jobId = requireJobId(id)
  const token = storedToken()
  if (!token) throw new Error('Save the cloud agent daemon token first.')
  const response = await cloudFetch(`/v1/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
    token
  })
  if (!response.ok) {
    throw responseError(response, await responseJson(response))
  }
}
