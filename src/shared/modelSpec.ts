import type { Provider } from './types.ts'

export const OVERRIDE_PROVIDERS: Provider[] = [
  'local',
  'anthropic',
  'opencode',
  'gemini',
  'openai',
  'copilot',
  'bedrock',
  'vertex'
]

export function isOverrideProvider(value: unknown): value is Provider {
  return typeof value === 'string' && (OVERRIDE_PROVIDERS as string[]).includes(value)
}

export function parseModelSpec(spec?: string | null): { provider: Provider | null; model: string | null } {
  const text = typeof spec === 'string' ? spec.trim() : ''
  if (!text) return { provider: null, model: null }
  const match = text.match(/^([a-z-]+)\s*[:/]\s*(.+)$/i)
  if (match) {
    const prefix = match[1].toLowerCase()
    const rest = match[2].trim()
    if (isOverrideProvider(prefix) && rest) return { provider: prefix, model: rest.slice(0, 120) }
  }
  return { provider: null, model: text.slice(0, 120) }
}

export function normalizeModelOption(
  provider?: unknown,
  model?: unknown
): { provider: Provider | null; model: string | null } {
  return {
    provider: isOverrideProvider(provider) ? provider : null,
    model: typeof model === 'string' && model.trim() ? model.trim().slice(0, 120) : null
  }
}
