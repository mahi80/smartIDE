import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import type { DesignReviseResult } from '../shared/types'
import { startClaudeCliRun } from './claudeCli'
import {
  buildDesignRevisePrompt,
  DESIGN_REVISE_SYSTEM,
  parseRevisedDesign
} from './designChatCore'
import { buildDesignPlanPrompt, DESIGN_PLAN_SYSTEM } from './designPlanCore'
import { logError } from './log'
import { readDesignTemplate } from './prep'
import { startQoderRun } from './qoder'
import { OPENROUTER_URL, compatHttpError } from './openRouterCore'
import { bedrockText, resolveBedrockConfig } from './bedrock'
import { isCompatProvider, resolveCompatTarget } from './providerCompat'
import {
  resolveApiKey,
  resolveBedrockModel,
  resolveClaudeCliModel,
  resolveModel,
  resolveOpenRouterKey,
  resolveOpenRouterModel,
  resolveProvider,
  resolveQoderModel
} from './settings'

const MAX_TOKENS = 24000
const CLI_TIMEOUT_MS = 600_000
const NO_KEY =
  'No Anthropic or OpenRouter API key. Add one in Settings, or set ANTHROPIC_API_KEY before launching SmartIDE.'

interface OpenRouterChunk {
  error?: { message?: string }
  choices?: Array<{
    delta?: { content?: string | null }
    finish_reason?: string | null
    error?: { message?: string }
  }>
}

interface ReviseState {
  canceled: boolean
  stop: () => void
}

let active: ReviseState | null = null

export function cancelDesignRevise(): void {
  if (!active) return
  active.canceled = true
  active.stop()
}

export async function reviseDesignDocument(
  request: { instruction: string; doc: string },
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  const instruction = String(request?.instruction ?? '').trim()
  const doc = String(request?.doc ?? '')
  if (!instruction) return { ok: false, error: 'Type the new requirement or change first.' }
  return runDesignGeneration(
    DESIGN_REVISE_SYSTEM,
    buildDesignRevisePrompt(instruction, doc),
    'Updated the design document.',
    'The model did not return a complete updated design document. Nothing was changed.',
    onDelta
  )
}

export async function generateDesignFromPlan(
  rawPrompt: string,
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  const prompt = String(rawPrompt ?? '').replace(/\r\n/g, '\n').trim()
  if (prompt.length < 8) return { ok: false, error: 'Describe your project in 3-4 lines first.' }
  if (prompt.length > 4000) return { ok: false, error: 'Keep the plan prompt under 4,000 characters.' }
  let template: string
  try {
    template = await readDesignTemplate()
  } catch (error) {
    return { ok: false, error: messageOf(error) }
  }
  return runDesignGeneration(
    DESIGN_PLAN_SYSTEM,
    buildDesignPlanPrompt(template, prompt),
    'Generated the design document from the plan.',
    'The model did not return a complete design document. Nothing was changed.',
    onDelta
  )
}

async function runDesignGeneration(
  system: string,
  prompt: string,
  fallbackSummary: string,
  parseError: string,
  onDelta: (delta: string) => void
): Promise<DesignReviseResult> {
  if (active) return { ok: false, error: 'The design document is already being updated.' }

  const state: ReviseState = { canceled: false, stop: () => undefined }
  active = state
  const emit = (delta: string): void => {
    if (!delta) return
    try {
      onDelta(delta)
    } catch {
      // ignore renderer delivery failures
    }
  }

  try {
    const provider = resolveProvider()
    let raw = ''
    if (provider === 'qoder') {
      const run = startQoderRun({
        prompt: `${system}\n\n${prompt}`,
        model: resolveQoderModel(),
        onText: emit,
        timeoutMs: CLI_TIMEOUT_MS
      })
      state.stop = () => run.cancel()
      raw = await run.done
    } else if (provider === 'claude-cli') {
      const run = startClaudeCliRun({
        prompt: `${system}\n\n${prompt}`,
        model: resolveClaudeCliModel(),
        onText: emit,
        timeoutMs: CLI_TIMEOUT_MS
      })
      state.stop = () => run.cancel()
      raw = await run.done
    } else if (isCompatProvider(provider)) {
      const target = await resolveCompatTarget(provider)
      raw = await compatRevise(
        {
          url: target.endpoint,
          headers: target.headers,
          model: target.model,
          label: target.label,
          host: target.host,
          maxTokensField: target.maxTokensField,
          includeUsage: target.includeUsage
        },
        system,
        prompt,
        emit,
        state
      )
    } else if (provider === 'bedrock') {
      const config = resolveBedrockConfig()
      if (!config) {
        throw new Error(
          'SmartIDE is set to Amazon Bedrock, but no AWS credentials are saved. Add access keys in Settings.'
        )
      }
      const controller = new AbortController()
      state.stop = () => controller.abort()
      const result = await bedrockText({
        config,
        model: resolveBedrockModel(),
        system,
        prompt,
        maxTokens: 8192,
        signal: controller.signal
      })
      if (result.text) emit(result.text)
      raw = result.text
    } else {
      raw = await anthropicOrOpenRouter(system, prompt, emit, state)
    }
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    const parsed = parseRevisedDesign(raw, fallbackSummary)
    if (!parsed) return { ok: false, error: parseError }
    return { ok: true, doc: parsed.doc, summary: parsed.summary }
  } catch (error) {
    if (state.canceled) return { ok: false, canceled: true, error: 'Stopped.' }
    logError('design', error)
    return { ok: false, error: friendlyError(error) }
  } finally {
    if (active === state) active = null
  }
}

async function anthropicOrOpenRouter(
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  state: ReviseState
): Promise<string> {
  const apiKey = resolveApiKey()
  let directError: unknown = null
  if (apiKey) {
    try {
      return await anthropicRevise(apiKey, system, prompt, emit, state)
    } catch (error) {
      if (state.canceled) throw error
      directError = error
    }
  }
  const fallbackKey = resolveOpenRouterKey()
  if (!fallbackKey) throw directError ?? new Error(NO_KEY)
  try {
    return await openRouterRevise(fallbackKey, system, prompt, emit, state)
  } catch (error) {
    if (state.canceled) throw error
    if (directError) {
      throw new Error(
        `Claude failed: ${friendlyError(directError)} OpenRouter fallback also failed: ${friendlyError(error)}`
      )
    }
    throw error
  }
}

async function anthropicRevise(
  apiKey: string,
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  state: ReviseState
): Promise<string> {
  const client = new Anthropic({ apiKey })
  const stream = client.messages.stream({
    model: resolveModel(),
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: 'user', content: prompt }]
  })
  state.stop = () => stream.abort()

  let text = ''
  stream.on('text', (delta) => {
    text += delta
    emit(delta)
  })
  const final = await stream.finalMessage()
  if (!text) {
    text = final.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
    if (text) emit(text)
  }
  if (final.stop_reason === 'max_tokens') {
    throw new Error(
      'The design document hit the model output limit. Ask for a smaller change or shorten the document.'
    )
  }
  return text
}

async function openRouterRevise(
  key: string,
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  state: ReviseState
): Promise<string> {
  return compatRevise(
    {
      url: OPENROUTER_URL,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://github.com/mahi80/smartIDE',
        'X-Title': 'SmartIDE'
      },
      model: resolveOpenRouterModel(),
      label: 'OpenRouter',
      host: 'openrouter.ai'
    },
    system,
    prompt,
    emit,
    state
  )
}

async function compatRevise(
  target: {
    url: string
    headers: Record<string, string>
    model: string
    label: string
    host: string
    maxTokensField?: 'max_tokens' | 'max_completion_tokens'
    includeUsage?: boolean
  },
  system: string,
  prompt: string,
  emit: (delta: string) => void,
  state: ReviseState
): Promise<string> {
  const controller = new AbortController()
  state.stop = () => controller.abort()

  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(target.url, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        [target.maxTokensField ?? 'max_tokens']: MAX_TOKENS,
        stream: true,
        ...(target.includeUsage ? { stream_options: { include_usage: true } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt }
        ]
      }),
      signal: controller.signal
    })
  } catch (error) {
    throw new Error(`Could not reach ${target.host}: ${messageOf(error)}`)
  }

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '')
    throw compatHttpError(target.label, response.status, detail)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      let chunk: OpenRouterChunk
      try {
        chunk = JSON.parse(payload) as OpenRouterChunk
      } catch {
        continue
      }
      const chunkError = chunk.error ?? chunk.choices?.find((choice) => choice.error)?.error
      if (chunkError) throw new Error(chunkError.message ?? `${target.label} returned an error.`)
      const choice = chunk.choices?.[0]
      if (choice?.finish_reason === 'length') truncated = true
      const piece = choice?.delta?.content
      if (piece) {
        text += piece
        emit(piece)
      }
    }
  }
  if (truncated) {
    throw new Error(
      'The design document hit the model output limit. Ask for a smaller change or shorten the document.'
    )
  }
  return text
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function friendlyError(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  if (/Qoder CLI not found|Claude Code CLI not found|not signed in/i.test(error.message)) {
    return error.message
  }
  const status = (error as { status?: number }).status
  if (/API key not valid|API_KEY_INVALID/i.test(error.message)) {
    return 'The Gemini API key was rejected. Update it in Settings.'
  }
  if (/FreeUsageLimit|Free usage limit/i.test(error.message)) {
    return 'OpenCode free models only run inside OpenCode. Save an OpenCode Console key in Settings or pick another model.'
  }
  if (status === 401) return 'The API key was rejected (401). Update it in Settings.'
  if (status === 403) return 'This key is not allowed to use the selected model (403).'
  if (status === 429) return 'Rate limited or out of credit (429). Try again shortly.'
  if (error.name === 'APIConnectionError') {
    return 'Could not reach api.anthropic.com. Check your network or proxy.'
  }
  return error.message
}
