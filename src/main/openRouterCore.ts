export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'

export function openRouterHeaders(key: string): Record<string, string> {
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://github.com/mahi80/smartIDE',
    'X-Title': 'SmartIDE'
  }
}

export function openRouterHttpError(status: number, detail: string): Error & { status?: number } {
  const error = new Error(
    `OpenRouter returned ${status}${detail ? `: ${detail.slice(0, 200)}` : ''}`
  ) as Error & { status?: number }
  error.status = status
  return error
}

export class FallbackError extends Error {
  readonly direct: unknown
  readonly fallback: unknown

  constructor(direct: unknown, fallback: unknown) {
    super('Claude and the OpenRouter fallback both failed.')
    this.direct = direct
    this.fallback = fallback
  }
}

export type OpenRouterContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface OpenRouterToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface OpenRouterChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | OpenRouterContentPart[] | null
  tool_calls?: OpenRouterToolCall[]
  tool_call_id?: string
}

export interface ToolDefinitionLike {
  name: string
  description?: string
  input_schema?: unknown
}

export interface OpenRouterToolDefinition {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface HistoryMessageLike {
  role: 'user' | 'assistant' | 'system'
  content: string | ReadonlyArray<unknown>
}

export function toOpenRouterTools(
  tools: ReadonlyArray<ToolDefinitionLike>
): OpenRouterToolDefinition[] {
  return tools.map((tool) => {
    const schema = tool.input_schema
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description ?? '',
        parameters:
          schema && typeof schema === 'object' && !Array.isArray(schema)
            ? (schema as Record<string, unknown>)
            : { type: 'object', properties: {} }
      }
    }
  })
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : String(content)
  const parts: string[] = []
  for (const item of content) {
    const block = asRecord(item)
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') parts.push('[image omitted]')
  }
  return parts.join('\n')
}

function imageUrl(block: Record<string, unknown>): string | null {
  const source = asRecord(block.source)
  if (
    source.type === 'base64' &&
    typeof source.media_type === 'string' &&
    typeof source.data === 'string'
  ) {
    return `data:${source.media_type};base64,${source.data}`
  }
  return null
}

export function toOpenRouterMessages(
  system: string,
  history: ReadonlyArray<HistoryMessageLike>
): OpenRouterChatMessage[] {
  const messages: OpenRouterChatMessage[] = [{ role: 'system', content: system }]
  for (const message of history) {
    const rawContent: unknown = message.content
    if (message.role === 'system') {
      if (typeof rawContent === 'string') messages.push({ role: 'system', content: rawContent })
      continue
    }
    if (message.role === 'assistant') {
      if (typeof rawContent === 'string') {
        messages.push({ role: 'assistant', content: rawContent })
        continue
      }
      const blocks = Array.isArray(rawContent) ? rawContent : []
      const texts: string[] = []
      const parts: OpenRouterContentPart[] = []
      const toolCalls: OpenRouterToolCall[] = []
      for (const item of blocks) {
        const block = asRecord(item)
        if (block.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text)
          parts.push({ type: 'text', text: block.text })
        } else if (block.type === 'tool_use') {
          const id =
            typeof block.id === 'string' && block.id ? block.id : `call_${toolCalls.length + 1}`
          const name = typeof block.name === 'string' ? block.name : ''
          toolCalls.push({
            id,
            type: 'function',
            function: { name, arguments: JSON.stringify(block.input ?? {}) }
          })
        }
      }
      const hasImage = parts.some((part) => part.type === 'image_url')
      const content: OpenRouterChatMessage['content'] = hasImage
        ? parts
        : texts.length
          ? texts.join('\n')
          : null
      if (content === null && !toolCalls.length) continue
      const entry: OpenRouterChatMessage = { role: 'assistant', content }
      if (toolCalls.length) entry.tool_calls = toolCalls
      messages.push(entry)
      continue
    }

    if (typeof rawContent === 'string') {
      messages.push({ role: 'user', content: rawContent })
      continue
    }
    const blocks = Array.isArray(rawContent) ? rawContent : []
    const texts: string[] = []
    const parts: OpenRouterContentPart[] = []
    const toolMessages: OpenRouterChatMessage[] = []
    for (const item of blocks) {
      const block = asRecord(item)
      if (block.type === 'tool_result') {
        toolMessages.push({
          role: 'tool',
          tool_call_id: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
          content: toolResultText(block.content)
        })
      } else if (block.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text)
        parts.push({ type: 'text', text: block.text })
      } else if (block.type === 'image') {
        const url = imageUrl(block)
        if (url) parts.push({ type: 'image_url', image_url: { url } })
      }
    }
    messages.push(...toolMessages)
    if (!parts.length) continue
    const hasImage = parts.some((part) => part.type === 'image_url')
    messages.push({ role: 'user', content: hasImage ? parts : texts.join('\n') })
  }
  return messages
}

export interface OpenRouterStreamChunk {
  error?: { message?: string } | null
  choices?: Array<{
    index?: number
    delta?: {
      content?: string | null
      tool_calls?: Array<{
        index?: number
        id?: string
        type?: string
        function?: { name?: string; arguments?: string }
      }>
    }
    finish_reason?: string | null
    error?: { message?: string } | null
  }> | null
}

interface PendingCall {
  id: string
  name: string
  arguments: string
}

export function parseToolArguments(name: string, raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`OpenRouter returned invalid JSON arguments for ${name}.`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`OpenRouter returned invalid JSON arguments for ${name}.`)
  }
  return parsed as Record<string, unknown>
}

export class OpenRouterStreamAccumulator {
  private text = ''
  private readonly calls = new Map<number, PendingCall>()
  private finish: string | null = null

  get finishReason(): string | null {
    return this.finish
  }

  get textContent(): string {
    return this.text
  }

  push(chunk: OpenRouterStreamChunk): string {
    const chunkError = chunk.error ?? chunk.choices?.find((choice) => choice?.error)?.error
    if (chunkError) throw new Error(chunkError.message || 'OpenRouter returned an error.')
    const choice = chunk.choices?.[0]
    if (!choice) return ''
    if (choice.finish_reason) this.finish = choice.finish_reason
    const delta = choice.delta
    if (!delta) return ''
    const textDelta = typeof delta.content === 'string' ? delta.content : ''
    if (textDelta) this.text += textDelta
    for (const toolCall of delta.tool_calls ?? []) {
      const index = typeof toolCall.index === 'number' ? toolCall.index : 0
      let entry = this.calls.get(index)
      if (!entry) {
        entry = {
          id: typeof toolCall.id === 'string' && toolCall.id ? toolCall.id : `call_${index + 1}`,
          name: '',
          arguments: ''
        }
        this.calls.set(index, entry)
      } else if (typeof toolCall.id === 'string' && toolCall.id) {
        entry.id = toolCall.id
      }
      const name = toolCall.function?.name
      if (typeof name === 'string' && name && !entry.name) entry.name = name
      const args = toolCall.function?.arguments
      if (typeof args === 'string' && args) entry.arguments += args
    }
    return textDelta
  }

  contentBlocks(): Array<Record<string, unknown>> {
    const blocks: Array<Record<string, unknown>> = []
    if (this.text) blocks.push({ type: 'text', text: this.text })
    const ordered = [...this.calls.entries()].sort((a, b) => a[0] - b[0])
    for (const [, call] of ordered) {
      const name = call.name.trim()
      if (!name) throw new Error('OpenRouter returned a tool call without a name.')
      blocks.push({
        type: 'tool_use',
        id: call.id,
        name,
        input: parseToolArguments(name, call.arguments)
      })
    }
    return blocks
  }
}

export function openRouterDataPayload(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (!payload || payload === '[DONE]') return null
  return payload
}

export interface ByteStreamReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>
}

export interface ByteStreamLike {
  getReader(): ByteStreamReader
}

export async function readOpenRouterStream(
  body: ByteStreamLike,
  onText?: (delta: string) => void
): Promise<OpenRouterStreamAccumulator> {
  const accumulator = new OpenRouterStreamAccumulator()
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const handleLine = (line: string): void => {
    const payload = openRouterDataPayload(line)
    if (!payload) return
    let chunk: OpenRouterStreamChunk
    try {
      chunk = JSON.parse(payload) as OpenRouterStreamChunk
    } catch {
      return
    }
    const delta = accumulator.push(chunk)
    if (delta && onText) onText(delta)
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    buffer += decoder.decode(value, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) handleLine(buffer)
  return accumulator
}

export function openRouterCompletionResult(body: unknown): {
  text: string
  truncated: boolean
} {
  const data = asRecord(body)
  const topError =
    data.error && typeof data.error === 'object'
      ? (data.error as { message?: unknown })
      : null
  if (topError) {
    throw new Error(
      typeof topError.message === 'string' && topError.message
        ? topError.message
        : 'OpenRouter returned an error.'
    )
  }
  const choices = Array.isArray(data.choices) ? data.choices : []
  const choice = choices.length ? asRecord(choices[0]) : {}
  const choiceError =
    choice.error && typeof choice.error === 'object'
      ? (choice.error as { message?: unknown })
      : null
  if (choiceError) {
    throw new Error(
      typeof choiceError.message === 'string' && choiceError.message
        ? choiceError.message
        : 'OpenRouter returned an error.'
    )
  }
  const message = asRecord(choice.message)
  let text = ''
  if (typeof message.content === 'string') {
    text = message.content
  } else if (Array.isArray(message.content)) {
    text = message.content
      .map((part) => {
        const block = asRecord(part)
        return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
      })
      .join('')
  }
  if (!text.trim()) {
    if (choice.finish_reason === 'length') {
      throw new Error('The planner response hit the model output limit.')
    }
    throw new Error('OpenRouter returned an empty plan.')
  }
  return { text, truncated: choice.finish_reason === 'length' }
}

export function openRouterCompletionText(body: unknown): string {
  return openRouterCompletionResult(body).text
}
