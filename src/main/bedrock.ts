import { net } from 'electron'
import type { ModelOption } from '../shared/types'
import { parseBedrockModels } from './openRouterCore'
import { compatHttpError } from './openRouterCore'
import {
  resolveBedrockCredentials,
  resolveBedrockModel,
  resolveBedrockRegion
} from './settings'
import { signAwsRequest, type AwsCredentials } from './sigv4'

export interface BedrockConfig {
  region: string
  credentials: AwsCredentials
}

export function resolveBedrockConfig(): BedrockConfig | null {
  const credentials = resolveBedrockCredentials()
  if (!credentials) return null
  return { region: resolveBedrockRegion(), credentials }
}

function runtimeBaseUrl(region: string): string {
  const override = process.env.AWS_ENDPOINT_URL_BEDROCK_RUNTIME?.trim()
  if (override) return override.replace(/\/+$/, '')
  return `https://bedrock-runtime.${region}.amazonaws.com`
}

function controlBaseUrl(region: string): string {
  const override = process.env.AWS_ENDPOINT_URL_BEDROCK?.trim()
  if (override) return override.replace(/\/+$/, '')
  return `https://bedrock.${region}.amazonaws.com`
}

function sendableHeaders(signed: Record<string, string>): Record<string, string> {
  const headers = { ...signed }
  // Chromium's net stack sets Host itself and rejects an explicit host header.
  delete headers.host
  return headers
}

interface HistoryMessage {
  role: string
  content: unknown
}

interface ToolDef {
  name: string
  description?: string
  input_schema?: unknown
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function toBedrockContent(content: unknown, role: 'user' | 'assistant'): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content ? [{ text: content }] : []
  if (!Array.isArray(content)) return []
  const blocks: Array<Record<string, unknown>> = []
  for (const item of content) {
    const block = asRecord(item)
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      blocks.push({ text: block.text })
    } else if (block.type === 'tool_use' && role === 'assistant') {
      blocks.push({
        toolUse: {
          toolUseId: typeof block.id === 'string' && block.id ? block.id : `tool-${blocks.length + 1}`,
          name: typeof block.name === 'string' ? block.name : '',
          input: asRecord(block.input)
        }
      })
    } else if (block.type === 'tool_result' && role === 'user') {
      const resultContent: Array<Record<string, unknown>> = []
      if (typeof block.content === 'string') {
        if (block.content) resultContent.push({ text: block.content })
      } else if (Array.isArray(block.content)) {
        for (const part of block.content) {
          const entry = asRecord(part)
          if (entry.type === 'text' && typeof entry.text === 'string' && entry.text) {
            resultContent.push({ text: entry.text })
          }
        }
      }
      if (!resultContent.length) resultContent.push({ text: '(empty result)' })
      blocks.push({
        toolResult: {
          toolUseId: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
          content: resultContent,
          ...(block.is_error === true ? { status: 'error' } : {})
        }
      })
    } else if (block.type === 'image' && role === 'user') {
      const source = asRecord(block.source)
      if (source.type === 'base64' && typeof source.data === 'string' && typeof source.media_type === 'string') {
        const format = source.media_type.split('/')[1]?.replace('jpg', 'jpeg') ?? 'png'
        blocks.push({ image: { format, source: { bytes: source.data } } })
      }
    }
  }
  return blocks
}

function toBedrockMessages(history: ReadonlyArray<HistoryMessage>): Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> {
  const messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = []
  for (const message of history) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const content = toBedrockContent(message.content, message.role)
    if (!content.length) continue
    if (message.role === 'user' && content.some((block) => 'toolResult' in block)) {
      const results = content.filter((block) => 'toolResult' in block)
      const rest = content.filter((block) => !('toolResult' in block))
      messages.push({ role: 'user', content: results })
      if (rest.length) messages.push({ role: 'user', content: rest })
      continue
    }
    messages.push({ role: message.role, content })
  }
  return messages
}

function buildConversePayload(options: {
  system?: string
  messages: ReadonlyArray<HistoryMessage>
  tools?: ReadonlyArray<ToolDef>
  maxTokens?: number
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    messages: toBedrockMessages(options.messages),
    inferenceConfig: { maxTokens: options.maxTokens ?? 4096 }
  }
  if (options.system) payload.system = [{ text: options.system }]
  if (options.tools?.length) {
    payload.toolConfig = {
      tools: options.tools.map((tool) => ({
        toolSpec: {
          name: tool.name,
          description: tool.description ?? '',
          inputSchema: { json: asRecord(tool.input_schema) }
        }
      }))
    }
  }
  return payload
}

interface BedrockConverseResponse {
  output?: { message?: { role?: string; content?: unknown } }
  stopReason?: string
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }
}

async function converseRaw(
  config: BedrockConfig,
  model: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<BedrockConverseResponse> {
  const url = `${runtimeBaseUrl(config.region)}/model/${encodeURIComponent(model)}/converse`
  const body = JSON.stringify(payload)
  const headers = sendableHeaders(
    signAwsRequest({
      method: 'POST',
      url,
      region: config.region,
      service: 'bedrock',
      credentials: config.credentials,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body
    })
  )
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(url, { method: 'POST', headers, body, signal })
  } catch (error) {
    throw new Error(
      `Could not reach Bedrock in ${config.region}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Bedrock rejected the AWS credentials or model access (${response.status}). Check the keys, region and model access in the AWS console.`
      )
    }
    throw compatHttpError('Bedrock', response.status, detail)
  }
  const parsed = (await response.json().catch(() => null)) as BedrockConverseResponse | null
  if (!parsed) throw new Error('Bedrock returned a response that was not valid JSON.')
  return parsed
}

export interface BedrockContentBlock {
  type: 'text' | 'tool_use'
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
}

export async function converseBedrock(options: {
  config: BedrockConfig
  model: string
  system?: string
  history: ReadonlyArray<HistoryMessage>
  tools?: ReadonlyArray<ToolDef>
  maxTokens?: number
  signal?: AbortSignal
}): Promise<{
  content: BedrockContentBlock[]
  inputTokens: number
  outputTokens: number
  stopReason: string
}> {
  const payload = buildConversePayload({
    system: options.system,
    messages: options.history,
    tools: options.tools,
    maxTokens: options.maxTokens
  })
  const response = await converseRaw(options.config, options.model, payload, options.signal)
  const content: BedrockContentBlock[] = []
  const blocks = Array.isArray(response.output?.message?.content) ? response.output?.message?.content ?? [] : []
  for (const item of blocks) {
    const block = asRecord(item)
    if (typeof block.text === 'string') {
      content.push({ type: 'text', text: block.text })
    } else if (block.toolUse && typeof block.toolUse === 'object') {
      const toolUse = asRecord(block.toolUse)
      content.push({
        type: 'tool_use',
        id: typeof toolUse.toolUseId === 'string' ? toolUse.toolUseId : `tool-${content.length + 1}`,
        name: typeof toolUse.name === 'string' ? toolUse.name : '',
        input: asRecord(toolUse.input)
      })
    }
  }
  return {
    content,
    inputTokens: Number(response.usage?.inputTokens) || 0,
    outputTokens: Number(response.usage?.outputTokens) || 0,
    stopReason: typeof response.stopReason === 'string' ? response.stopReason : 'end_turn'
  }
}

export async function bedrockText(options: {
  config: BedrockConfig
  model?: string
  system?: string
  prompt: string
  maxTokens?: number
  signal?: AbortSignal
}): Promise<{ text: string; truncated: boolean }> {
  const payload = buildConversePayload({
    system: options.system,
    messages: [{ role: 'user', content: options.prompt }],
    maxTokens: options.maxTokens
  })
  const response = await converseRaw(
    options.config,
    options.model ?? resolveBedrockModel(),
    payload,
    options.signal
  )
  const blocks = Array.isArray(response.output?.message?.content) ? response.output?.message?.content ?? [] : []
  const text = blocks
    .map((item) => {
      const block = asRecord(item)
      return typeof block.text === 'string' ? block.text : ''
    })
    .join('')
  return { text, truncated: response.stopReason === 'max_tokens' || response.stopReason === 'length' }
}

export async function listBedrockModels(config: BedrockConfig): Promise<ModelOption[]> {
  const url = `${controlBaseUrl(config.region)}/foundation-models?byOutputModality=TEXT`
  const headers = sendableHeaders(
    signAwsRequest({
      method: 'GET',
      url,
      region: config.region,
      service: 'bedrock',
      credentials: config.credentials,
      headers: { accept: 'application/json' }
    })
  )
  let response: Awaited<ReturnType<typeof net.fetch>>
  try {
    response = await net.fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  } catch (error) {
    throw new Error(
      `Could not reach Bedrock in ${config.region} to list models: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('Bedrock rejected the AWS credentials while listing models (401/403).')
    }
    throw new Error(`Bedrock returned ${response.status} for its model list.`)
  }
  const body = await response.json().catch(() => null)
  return parseBedrockModels(body).slice(0, 200)
}
