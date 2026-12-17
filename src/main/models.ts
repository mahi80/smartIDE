import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import type { ModelOption } from '../shared/types'
import {
  GEMINI_MODELS_URL,
  OPENCODE_MODELS_URL,
  geminiHeaders,
  parseGeminiModels,
  parseOpenCodeModels
} from './openRouterCore'
import { resolveApiKey, resolveGeminiKey, resolveOpenCodeKey } from './settings'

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
