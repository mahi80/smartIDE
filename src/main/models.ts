import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import type { ModelOption } from '../shared/types'
import {
  GEMINI_MODELS_URL,
  OPENCODE_MODELS_URL,
  OPENROUTER_MODELS_URL,
  geminiHeaders,
  openRouterHeaders,
  parseCopilotModels,
  parseGeminiModels,
  parseOpenAiModels,
  parseOpenRouterModels,
  parseOpenCodeModels,
  parseVertexModels
} from './openRouterCore'
import { listBedrockModels } from './bedrock'
import {
  copilotHeaders,
  resolveCopilotAuth,
  resolveVertexAuth,
  vertexHeaders,
  vertexModelsUrl
} from './providerCompat'
import {
  resolveApiKey,
  resolveBedrockCredentials,
  resolveBedrockRegion,
  resolveGeminiKey,
  resolveLocalBaseUrl,
  resolveLocalModel,
  resolveOpenAiBaseUrl,
  resolveOpenAiKey,
  resolveOpenCodeKey,
  resolveOpenRouterKey
} from './settings'

export async function listAnthropicModels(): Promise<ModelOption[]> {
  const apiKey = resolveApiKey()
  if (!apiKey) {
    throw new Error('Add an Anthropic API key in Settings to load the Claude model list.')
  }

  try {
    const client = new Anthropic({ apiKey })
    const models: ModelOption[] = []
    for await (const model of client.models.list({ lifecycle: ['active'], limit: 100 })) {
      models.push({ id: model.id, displayName: model.display_name || model.id })
    }
    if (!models.length) {
      throw new Error('No active Claude models are available for this API key.')
    }
    return models
  } catch (error) {
    throw new Error(friendlyModelError(error))
  }
}

export async function listOpenCodeModels(): Promise<ModelOption[]> {
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    const key = resolveOpenCodeKey()
    if (key) headers.Authorization = `Bearer ${key}`
    response = await net.fetch(OPENCODE_MODELS_URL, { headers, signal: AbortSignal.timeout(20_000) })
  } catch (error) {
    throw new Error(
      `Could not reach opencode.ai to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    throw new Error(`OpenCode returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseOpenCodeModels(body)
  if (!models.length) throw new Error('OpenCode returned no chat models.')
  return models
}

export async function listGeminiModels(): Promise<ModelOption[]> {
  const key = resolveGeminiKey()
  if (!key) {
    throw new Error('Add a Gemini API key in Settings to load the Gemini model list.')
  }
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(GEMINI_MODELS_URL, {
      headers: { Accept: 'application/json', ...geminiHeaders(key) },
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach generativelanguage.googleapis.com to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new Error('The Gemini API key was rejected. Update it in Settings.')
    }
    if (response.status === 429) {
      throw new Error('Gemini rate limited the model list (429). Try again shortly.')
    }
    throw new Error(`Gemini returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseGeminiModels(body)
  if (!models.length) throw new Error('Gemini returned no chat models.')
  return models
}

export async function listOpenRouterModels(): Promise<ModelOption[]> {
  const key = resolveOpenRouterKey()
  const headers: Record<string, string> = key
    ? { Accept: 'application/json', ...openRouterHeaders(key) }
    : { Accept: 'application/json', 'X-Title': 'SmartIDE' }
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(OPENROUTER_MODELS_URL, {
      headers,
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach openrouter.ai to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('The OpenRouter API key was rejected. Update it in Settings.')
    }
    if (response.status === 429) {
      throw new Error('OpenRouter rate limited the model list (429). Try again shortly.')
    }
    throw new Error(`OpenRouter returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseOpenRouterModels(body)
  if (!models.length) throw new Error('OpenRouter returned no chat models.')
  return models
}

export async function listOpenAiModels(): Promise<ModelOption[]> {
  const key = resolveOpenAiKey()
  if (!key) {
    throw new Error('Add an OpenAI API key in Settings to load the OpenAI model list.')
  }
  const url = `${resolveOpenAiBaseUrl()}/models`
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(url, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach the OpenAI API to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('The OpenAI API key was rejected. Update it in Settings.')
    }
    if (response.status === 429) throw new Error('OpenAI rate limited the model list (429). Try again shortly.')
    throw new Error(`OpenAI returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseOpenAiModels(body)
  if (!models.length) throw new Error('OpenAI returned no chat models.')
  return models
}

export async function listLocalModels(): Promise<ModelOption[]> {
  const base = resolveLocalBaseUrl()
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(`${base}/models`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach the local model server at ${base}: ${error instanceof Error ? error.message : String(error)}. Start llama-server and check the URL.`
    )
  }
  if (!response.ok) {
    throw new Error(`The local model server returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseOpenAiModels(body)
  if (models.length) {
    return models.map((model) => ({
      ...model,
      displayName: model.id.split(/[\\/]/).pop()?.replace(/\.gguf$/i, '') || model.displayName
    }))
  }
  const current = resolveLocalModel()
  return current ? [{ id: current, displayName: current }] : []
}

export async function listCopilotModels(): Promise<ModelOption[]> {
  const auth = await resolveCopilotAuth()
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(`${auth.apiBase}/models`, {
      headers: { ...copilotHeaders(auth.token), Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach GitHub Copilot to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('GitHub Copilot rejected the token while listing models.')
    }
    throw new Error(`GitHub Copilot returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseCopilotModels(body)
  if (!models.length) throw new Error('GitHub Copilot returned no chat models.')
  return models
}

export async function listVertexModels(): Promise<ModelOption[]> {
  const auth = await resolveVertexAuth()
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(vertexModelsUrl(auth.project, auth.location), {
      headers: { ...vertexHeaders(auth.token), Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000)
    })
  } catch (error) {
    throw new Error(
      `Could not reach Vertex AI to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      throw new Error('Vertex AI rejected the credentials, project or location while listing models.')
    }
    throw new Error(`Vertex AI returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  const models = parseVertexModels(body)
  if (!models.length) throw new Error('Vertex AI returned no Gemini models for this project.')
  return models
}

export async function listBedrockModelOptions(): Promise<ModelOption[]> {
  const credentials = resolveBedrockCredentials()
  if (!credentials) {
    throw new Error('Save AWS access keys in Settings to load the Bedrock model list.')
  }
  const models = await listBedrockModels({ region: resolveBedrockRegion(), credentials })
  if (!models.length) throw new Error('Bedrock returned no text models for this account.')
  return models
}

function friendlyModelError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const status = (error as { status?: number }).status
  if (status === 401) return 'The Anthropic API key was rejected (401). Update it in Settings.'
  if (status === 403) return 'This API key cannot list Claude models (403).'
  if (status === 429) return 'Anthropic rate limited the model list (429). Try again shortly.'
  if (error.name === 'APIConnectionError') {
    return 'Could not reach api.anthropic.com to list Claude models. Check your network or proxy.'
  }
  return error.message
}
