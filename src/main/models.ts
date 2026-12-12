import Anthropic from '@anthropic-ai/sdk'
import type { ModelOption } from '../shared/types'
import { resolveApiKey } from './settings'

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
