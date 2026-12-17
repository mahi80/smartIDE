import type { ChatUsageInfo } from './types'

export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0
  return Math.max(1, Math.ceil(chars / 4))
}

export function contextWindowFor(model: string): number {
  const id = String(model ?? '').toLowerCase()
  if (id.includes('gemini')) return 1_000_000
  if (id.includes('claude')) return 200_000
  if (id.includes('gpt-3.5')) return 16_000
  if (/gpt-4|gpt-5|o1|o3|o4|grok|deepseek|qwen|kimi|glm|minimax|llama|mistral/.test(id)) return 128_000
  return 128_000
}

export function buildChatUsage(input: {
  provider: string
  model: string
  inputTokens: number
  outputTokens: number
  estimated: boolean
  at?: number
}): ChatUsageInfo {
  const inputTokens = Math.max(0, Math.round(Number.isFinite(input.inputTokens) ? input.inputTokens : 0))
  const outputTokens = Math.max(0, Math.round(Number.isFinite(input.outputTokens) ? input.outputTokens : 0))
  const contextTokens = inputTokens + outputTokens
  const contextWindow = contextWindowFor(input.model)
  const percent = Math.min(100, Math.round((contextTokens / contextWindow) * 1000) / 10)
  return {
    provider: input.provider,
    model: input.model,
    inputTokens,
    outputTokens,
    estimated: input.estimated,
    contextTokens,
    contextWindow,
    percent,
    at: input.at ?? Date.now()
  }
}

export function formatTokenCount(tokens: number): string {
  const value = Math.max(0, Math.round(Number.isFinite(tokens) ? tokens : 0))
  if (value < 1000) return String(value)
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}
