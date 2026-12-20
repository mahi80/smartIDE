import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import type { McpServerConfig } from '../shared/types'
import { cleanChildEnv } from './childEnv.ts'
import { killProcessTree } from './processTree.ts'
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME,
  MCP_PROTOCOL_VERSION,
  parseMcpToolUi,
  type McpToolUiMeta
} from '../shared/mcpAppCore.ts'

export interface McpToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  title?: string
  outputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
  ui: McpToolUiMeta
}

export interface McpResourceInfo {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  size?: number
  annotations?: Record<string, unknown>
  _meta?: Record<string, unknown>
}

export interface McpResourceTemplateInfo {
  uriTemplate: string
  name: string
  title?: string
  description?: string
  mimeType?: string
  annotations?: Record<string, unknown>
}

export interface McpPromptArgument {
  name: string
  description?: string
  required?: boolean
}

export interface McpPromptInfo {
  name: string
  title?: string
  description?: string
  arguments: McpPromptArgument[]
}

export interface McpPromptMessage {
  role: string
  content: unknown
}

export interface McpPromptResult {
  description?: string
  messages: McpPromptMessage[]
}

export interface McpResourceContent {
  uri: string
  mimeType?: string
  text?: string
  blob?: string
  _meta?: Record<string, unknown>
}

export interface McpResourceResult {
  uri: string
  contents: McpResourceContent[]
}

export interface McpCallResult {
  text: string
  isError: boolean
  structuredContent?: unknown
  content?: unknown[]
  _meta?: Record<string, unknown>
}

export interface McpCallOptions {
  onProgress?: (progress: { progress: number; total?: number; message?: string }) => void
  signal?: AbortSignal
}

export interface McpRoot {
  uri: string
  name: string
}

export interface McpClientHandlers {
  roots?: () => Promise<McpRoot[]> | McpRoot[]
  sampling?: (params: unknown) => Promise<unknown>
  elicitation?: (params: unknown) => Promise<unknown>
  onLog?: (params: unknown) => void
  onProgress?: (params: { progressToken?: unknown; progress?: number; total?: number; message?: string }) => void
  onToolsChanged?: () => void | Promise<void>
  onResourcesChanged?: () => void | Promise<void>
  onPromptsChanged?: () => void | Promise<void>
  onResourceUpdated?: (uri: string) => void
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
  cleanup?: () => void
}

interface JsonRpcMessage {
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { message?: string; code?: number }
}

const CLIENT_VERSION = '1.0.0'
const MAX_PAGES = 50

export function mcpResultText(result: unknown): McpCallResult {
  const record = (result ?? {}) as {
    content?: unknown
    isError?: unknown
    toolResult?: unknown
    structuredContent?: unknown
    _meta?: unknown
  }
  const parts: string[] = []
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== 'object') continue
      const entry = block as {
        type?: unknown
        text?: unknown
        data?: unknown
        mimeType?: unknown
        uri?: unknown
        resource?: unknown
      }
      if (entry.type === 'text' && typeof entry.text === 'string') parts.push(entry.text)
      else if (entry.type === 'image') parts.push('[image omitted]')
      else if (entry.type === 'audio') parts.push('[audio omitted]')
      else if (entry.type === 'resource' || entry.type === 'resource_link') {
        parts.push(`[${entry.type}: ${JSON.stringify(entry.resource ?? block).slice(0, 400)}]`)
      }
    }
  }
  let text =
    parts.join('\n').trim() ||
    (record.toolResult != null ? JSON.stringify(record.toolResult) : '')
  if (!text && record.structuredContent !== undefined) {
    try {
      text = JSON.stringify(record.structuredContent)
    } catch {
      text = ''
    }
  }
  return { text: text || '(no content)', isError: record.isError === true }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseTools(raw: unknown): McpToolInfo[] {
  const list = (raw as { tools?: unknown })?.tools
  if (!Array.isArray(list)) return []
  const tools: McpToolInfo[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as {
      name?: unknown
      description?: unknown
      inputSchema?: unknown
      title?: unknown
      outputSchema?: unknown
      annotations?: unknown
      _meta?: unknown
    }
    if (typeof record.name !== 'string' || !record.name.trim()) continue
    const schema = isRecord(record.inputSchema)
      ? (record.inputSchema as Record<string, unknown>)
      : { type: 'object', properties: {} }
    tools.push({
      name: record.name.trim(),
      description: typeof record.description === 'string' ? record.description : '',
      inputSchema: schema,
      ...(typeof record.title === 'string' && record.title.trim() ? { title: record.title.trim() } : {}),
      ...(isRecord(record.outputSchema) ? { outputSchema: record.outputSchema } : {}),
      ...(isRecord(record.annotations) ? { annotations: record.annotations } : {}),
      ui: parseMcpToolUi(record._meta)
    })
  }
  return tools
}

function parseResources(raw: unknown): McpResourceInfo[] {
  const list = (raw as { resources?: unknown })?.resources
  if (!Array.isArray(list)) return []
  const resources: McpResourceInfo[] = []
  for (const item of list) {
    if (!isRecord(item) || typeof item.uri !== 'string' || !item.uri.trim()) continue
    resources.push({
      uri: item.uri.trim(),
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.uri.trim(),
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(typeof item.size === 'number' && Number.isFinite(item.size) ? { size: item.size } : {}),
      ...(isRecord(item.annotations) ? { annotations: item.annotations } : {}),
      ...(isRecord(item._meta) ? { _meta: item._meta } : {})
    })
  }
  return resources
}

function parseResourceTemplates(raw: unknown): McpResourceTemplateInfo[] {
  const list = (raw as { resourceTemplates?: unknown })?.resourceTemplates
  if (!Array.isArray(list)) return []
  const templates: McpResourceTemplateInfo[] = []
  for (const item of list) {
    if (!isRecord(item) || typeof item.uriTemplate !== 'string' || !item.uriTemplate.trim()) continue
    templates.push({
      uriTemplate: item.uriTemplate.trim(),
      name:
        typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.uriTemplate.trim(),
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(isRecord(item.annotations) ? { annotations: item.annotations } : {})
    })
  }
  return templates
}

function parsePrompts(raw: unknown): McpPromptInfo[] {
  const list = (raw as { prompts?: unknown })?.prompts
  if (!Array.isArray(list)) return []
  const prompts: McpPromptInfo[] = []
  for (const item of list) {
    if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim()) continue
    const args: McpPromptArgument[] = []
    if (Array.isArray(item.arguments)) {
      for (const arg of item.arguments) {
        if (!isRecord(arg) || typeof arg.name !== 'string' || !arg.name.trim()) continue
        args.push({
          name: arg.name.trim(),
          ...(typeof arg.description === 'string' ? { description: arg.description } : {}),
          ...(typeof arg.required === 'boolean' ? { required: arg.required } : {})
        })
      }
    }
    prompts.push({
      name: item.name.trim(),
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
      arguments: args
    })
  }
  return prompts
}

function parseResourceResult(raw: unknown): McpResourceResult {
  const record = isRecord(raw) ? raw : {}
  const contents: McpResourceContent[] = []
  if (Array.isArray(record.contents)) {
    for (const item of record.contents) {
      if (!isRecord(item)) continue
      contents.push({
        uri: typeof item.uri === 'string' ? item.uri : '',
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
        ...(typeof item.text === 'string' ? { text: item.text } : {}),
        ...(typeof item.blob === 'string' ? { blob: item.blob } : {}),
        ...(isRecord(item._meta) ? { _meta: item._meta } : {})
      })
    }
  }
  return { uri: contents[0]?.uri ?? '', contents }
}

function parsePromptResult(raw: unknown): McpPromptResult {
  const record = isRecord(raw) ? raw : {}
  const messages: McpPromptMessage[] = []
  if (Array.isArray(record.messages)) {
    for (const item of record.messages) {
      if (!isRecord(item)) continue
      messages.push({
        role: typeof item.role === 'string' ? item.role : 'user',
        content: item.content
      })
    }
  }
  return {
    ...(typeof record.description === 'string' ? { description: record.description } : {}),
    messages
  }
}

export abstract class McpProtocolClient {
  readonly name: string
  tools: McpToolInfo[] = []
  resources: McpResourceInfo[] = []
  resourceTemplates: McpResourceTemplateInfo[] = []
  prompts: McpPromptInfo[] = []
  serverCapabilities: Record<string, unknown> = {}
  serverInfo: { name?: string; version?: string; title?: string } = {}
  instructions = ''
  protocolVersion = MCP_PROTOCOL_VERSION
  protected nextId = 1
  protected pending = new Map<number, PendingRequest>()
  protected closedError: Error | null = null
  protected readonly server: McpServerConfig
  protected readonly cwd: string
  protected readonly handlers: McpClientHandlers
  private progressHandlers = new Map<string, (progress: { progress: number; total?: number; message?: string }) => void>()

  constructor(server: McpServerConfig, cwd: string, handlers: McpClientHandlers = {}) {
    this.server = server
    this.cwd = cwd
    this.handlers = handlers
    this.name = server.name
  }

  protected abstract start(timeoutMs: number): Promise<void>
  protected abstract stop(): void
  protected abstract send(message: Record<string, unknown>): void | Promise<void>
  protected afterInitialized(): void {}

  async connect(timeoutMs = 20_000): Promise<void> {
    await this.start(timeoutMs)
    const result = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          roots: { listChanged: true },
          sampling: {},
          elicitation: {},
          extensions: {
            [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] }
          }
        },
        clientInfo: { name: 'smartide', version: CLIENT_VERSION }
      },
      timeoutMs
    )
    const record = isRecord(result) ? result : {}
    if (typeof record.protocolVersion === 'string' && record.protocolVersion) {
      this.protocolVersion = record.protocolVersion
    }
    if (isRecord(record.capabilities)) this.serverCapabilities = record.capabilities
    if (isRecord(record.serverInfo)) {
      this.serverInfo = {
        ...(typeof record.serverInfo.name === 'string' ? { name: record.serverInfo.name } : {}),
        ...(typeof record.serverInfo.version === 'string' ? { version: record.serverInfo.version } : {}),
        ...(typeof record.serverInfo.title === 'string' ? { title: record.serverInfo.title } : {})
      }
    }
    if (typeof record.instructions === 'string') this.instructions = record.instructions.slice(0, 20_000)
    await this.notify('notifications/initialized', {})
    this.afterInitialized()
    await this.refreshCapabilities(timeoutMs)
  }

  private async refreshCapabilities(timeoutMs: number): Promise<void> {
    this.tools = parseTools(await this.listAll('tools/list', 'tools', timeoutMs))
    if (this.supportsResources()) {
      await this.refreshResources(timeoutMs).catch(() => undefined)
    }
    if (this.supportsPrompts()) {
      await this.refreshPrompts(timeoutMs).catch(() => undefined)
    }
  }

  supportsResources(): boolean {
    return Boolean(this.serverCapabilities.resources)
  }

  supportsPrompts(): boolean {
    return Boolean(this.serverCapabilities.prompts)
  }

  supportsTools(): boolean {
    return Boolean(this.serverCapabilities.tools) || this.serverCapabilities.tools === undefined
  }

  async refreshTools(timeoutMs = 20_000): Promise<McpToolInfo[]> {
    this.tools = parseTools(await this.listAll('tools/list', 'tools', timeoutMs))
    return this.tools
  }

  async refreshResources(timeoutMs = 20_000): Promise<void> {
    this.resources = parseResources(await this.listAll('resources/list', 'resources', timeoutMs))
    try {
      this.resourceTemplates = parseResourceTemplates(
        await this.listAll('resources/templates/list', 'resourceTemplates', timeoutMs)
      )
    } catch {
      this.resourceTemplates = []
    }
  }

  async refreshPrompts(timeoutMs = 20_000): Promise<McpPromptInfo[]> {
    this.prompts = parsePrompts(await this.listAll('prompts/list', 'prompts', timeoutMs))
    return this.prompts
  }

  async listResources(timeoutMs = 20_000): Promise<McpResourceInfo[]> {
    await this.refreshResources(timeoutMs)
    return this.resources
  }

  async listResourceTemplates(timeoutMs = 20_000): Promise<McpResourceTemplateInfo[]> {
    this.resourceTemplates = parseResourceTemplates(
      await this.listAll('resources/templates/list', 'resourceTemplates', timeoutMs)
    )
    return this.resourceTemplates
  }

  async readResource(uri: string, timeoutMs = 30_000): Promise<McpResourceResult> {
    if (typeof uri !== 'string' || !uri.trim()) throw new Error('MCP resource URI is required.')
    const result = await this.request('resources/read', { uri: uri.trim() }, timeoutMs)
    return parseResourceResult(result)
  }

  async subscribeResource(uri: string, timeoutMs = 20_000): Promise<void> {
    await this.request('resources/subscribe', { uri }, timeoutMs)
  }

  async unsubscribeResource(uri: string, timeoutMs = 20_000): Promise<void> {
    await this.request('resources/unsubscribe', { uri }, timeoutMs)
  }

  async listPrompts(timeoutMs = 20_000): Promise<McpPromptInfo[]> {
    return this.refreshPrompts(timeoutMs)
  }

  async getPrompt(
    name: string,
    args: Record<string, string> = {},
    timeoutMs = 30_000
  ): Promise<McpPromptResult> {
    const result = await this.request('prompts/get', { name, arguments: args }, timeoutMs)
    return parsePromptResult(result)
  }

  async ping(timeoutMs = 10_000): Promise<void> {
    await this.request('ping', {}, timeoutMs)
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    timeoutMs = 120_000,
    options: McpCallOptions = {}
  ): Promise<McpCallResult> {
    const token = `smartide-progress-${this.nextId}-${Date.now().toString(36)}`
    const params: Record<string, unknown> = { name, arguments: args }
    if (options.onProgress) {
      params._meta = { progressToken: token }
      this.progressHandlers.set(token, options.onProgress)
    }
    try {
      const result = await this.request('tools/call', params, timeoutMs, {
        signal: options.signal,
        onProgressToken: token
      })
      return this.describeCallResult(result)
    } finally {
      if (options.onProgress) this.progressHandlers.delete(token)
    }
  }

  protected describeCallResult(result: unknown): McpCallResult {
    const base = mcpResultText(result)
    const record = isRecord(result) ? result : {}
    const output: McpCallResult = { text: base.text, isError: base.isError }
    if (record.structuredContent !== undefined) output.structuredContent = record.structuredContent
    if (Array.isArray(record.content)) {
      const blocks = record.content
      const singleText =
        blocks.length === 1 &&
        isRecord(blocks[0]) &&
        blocks[0].type === 'text' &&
        typeof blocks[0].text === 'string' &&
        blocks[0].text === base.text
      if (!singleText) output.content = blocks
    }
    if (isRecord(record._meta)) output._meta = record._meta
    return output
  }

  close(): void {
    this.closedError = this.closedError ?? new Error(`MCP server "${this.name}" closed.`)
    this.failAll(this.closedError)
    this.stop()
  }

  protected rejectServerRequest(id: number | string, code: number, message: string): void {
    void this.send({ jsonrpc: '2.0', id, error: { code, message } })
  }

  protected handlePayload(payload: unknown): void {
    if (Array.isArray(payload)) {
      for (const item of payload) this.handleMessage(item)
      return
    }
    this.handleMessage(payload)
  }

  protected handleMessage(raw: unknown): void {
    if (!isRecord(raw)) return
    const message = raw as JsonRpcMessage
    if (typeof message.method === 'string' && (message.id !== undefined && message.id !== null)) {
      void this.handleServerRequest(message.id, message.method, message.params)
      return
    }
    if (typeof message.method === 'string') {
      this.handleNotification(message.method, message.params)
      return
    }
    if (typeof message.id !== 'number') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    pending.cleanup?.()
    if (message.error) {
      pending.reject(
        new Error(message.error.message || `MCP request failed (${message.error.code}).`)
      )
    } else {
      pending.resolve(message.result)
    }
  }

  private async handleServerRequest(
    id: number | string,
    method: string,
    params: unknown
  ): Promise<void> {
    try {
      if (method === 'ping') {
        await this.send({ jsonrpc: '2.0', id, result: {} })
        return
      }
      if (method === 'roots/list') {
        const roots = this.handlers.roots ? await this.handlers.roots() : []
        await this.send({
          jsonrpc: '2.0',
          id,
          result: { roots: roots.map((root) => ({ uri: root.uri, name: root.name })) }
        })
        return
      }
      if (method === 'sampling/createMessage') {
        if (!this.handlers.sampling) {
          this.rejectServerRequest(id, -32601, 'Sampling is not enabled in SmartIDE.')
          return
        }
        const result = await this.handlers.sampling(params)
        await this.send({ jsonrpc: '2.0', id, result: result ?? {} })
        return
      }
      if (method === 'elicitation/create') {
        if (!this.handlers.elicitation) {
          this.rejectServerRequest(id, -32601, 'Elicitation is not supported by this client.')
          return
        }
        const result = await this.handlers.elicitation(params)
        await this.send({ jsonrpc: '2.0', id, result: result ?? { action: 'decline' } })
        return
      }
      this.rejectServerRequest(id, -32601, `Method not supported by SmartIDE: ${method}`)
    } catch (error) {
      this.rejectServerRequest(id, -32603, error instanceof Error ? error.message : String(error))
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === 'notifications/progress') {
      const record = isRecord(params) ? params : {}
      const token = record.progressToken
      const progress = typeof record.progress === 'number' ? record.progress : Number(record.progress ?? 0)
      const update = {
        progress: Number.isFinite(progress) ? progress : 0,
        ...(typeof record.total === 'number' ? { total: record.total } : {}),
        ...(typeof record.message === 'string' ? { message: record.message } : {})
      }
      if (typeof token === 'string' || typeof token === 'number') {
        this.progressHandlers.get(String(token))?.(update)
      }
      this.handlers.onProgress?.({
        ...(typeof token === 'string' || typeof token === 'number' ? { progressToken: token } : {}),
        ...update
      })
      return
    }
    if (method === 'notifications/message') {
      this.handlers.onLog?.(params)
      return
    }
    if (method === 'notifications/tools/list_changed') {
      void this.refreshTools()
        .then(() => this.handlers.onToolsChanged?.())
        .catch(() => undefined)
      return
    }
    if (method === 'notifications/resources/list_changed') {
      void this.refreshResources()
        .then(() => this.handlers.onResourcesChanged?.())
        .catch(() => undefined)
      return
    }
    if (method === 'notifications/prompts/list_changed') {
      void this.refreshPrompts()
        .then(() => this.handlers.onPromptsChanged?.())
        .catch(() => undefined)
      return
    }
    if (method === 'notifications/resources/updated') {
      const record = isRecord(params) ? params : {}
      if (typeof record.uri === 'string') this.handlers.onResourceUpdated?.(record.uri)
    }
  }

  private async listAll(
    method: string,
    key: string,
    timeoutMs: number
  ): Promise<{ [key: string]: unknown[] }> {
    const combined: unknown[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await this.request(method, cursor ? { cursor } : {}, timeoutMs)
      const record = isRecord(result) ? result : {}
      const items = record[key]
      if (Array.isArray(items)) combined.push(...items)
      const next = record.nextCursor
      if (typeof next !== 'string' || !next || next === cursor) break
      cursor = next
    }
    return { [key]: combined }
  }

  protected request(
    method: string,
    params: unknown,
    timeoutMs: number,
    options: { signal?: AbortSignal; onProgressToken?: string } = {}
  ): Promise<unknown> {
    if (this.closedError) return Promise.reject(this.closedError)
    if (options.signal?.aborted) {
      return Promise.reject(new Error(`MCP request ${method} was cancelled.`))
    }
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = { resolve, reject, timer: setTimeout(() => {}, 0) }
      const abort = (): void => {
        if (!this.pending.delete(id)) return
        clearTimeout(pending.timer)
        pending.cleanup?.()
        this.cancelRequest(id)
        void this.notify('notifications/cancelled', { requestId: id, reason: 'Client cancelled the request.' })
        reject(new Error(`MCP request ${method} was cancelled.`))
      }
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        pending.cleanup?.()
        this.cancelRequest(id)
        void this.notify('notifications/cancelled', { requestId: id, reason: 'Request timed out.' })
        reject(new Error(`MCP server "${this.name}" did not answer ${method} in time.`))
      }, timeoutMs)
      pending.timer = timer
      if (options.signal) {
        options.signal.addEventListener('abort', abort, { once: true })
        pending.cleanup = () => options.signal?.removeEventListener('abort', abort)
      }
      this.pending.set(id, pending)
      try {
        const outcome = this.send({ jsonrpc: '2.0', id, method, params })
        if (outcome && typeof (outcome as Promise<unknown>).catch === 'function') {
          ;(outcome as Promise<unknown>).catch((error: unknown) => {
            if (!this.pending.delete(id)) return
            clearTimeout(pending.timer)
            pending.cleanup?.()
            this.cancelRequest(id)
            pending.reject(error instanceof Error ? error : new Error(String(error)))
          })
        }
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(pending.timer)
        pending.cleanup?.()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  protected cancelRequest(_id: number): void {}

  protected async notify(method: string, params: unknown): Promise<void> {
    try {
      await this.send({ jsonrpc: '2.0', method, params })
    } catch {
      // notifications are best effort once the transport is gone
    }
  }

  protected failAll(error: Error): void {
    this.closedError = this.closedError ?? error
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.cleanup?.()
      pending.reject(error)
    }
    this.pending.clear()
  }
}

function isBatchCommand(command: string): boolean {
  if (process.platform !== 'win32') return false
  if (/\.(cmd|bat)$/i.test(command)) return true
  const bare = command.replace(/^.*[\\/]/, '').toLowerCase()
  return ['npx', 'npm', 'pnpm', 'yarn', 'bun', 'bunx', 'uvx', 'uv', 'deno'].includes(bare)
}

// The batch path goes through cmd.exe with verbatim arguments, so any cmd
// metacharacter would be interpreted by the shell rather than passed through.
const WIN_BATCH_UNSAFE = /[\u0000-\u001f\u007f"&|<>^%!()]/

function quoteWinArg(arg: string): string {
  if (WIN_BATCH_UNSAFE.test(arg)) {
    throw new Error('MCP server arguments contain characters that are unsafe for Windows batch commands.')
  }
  if (!/\s/.test(arg)) return arg
  return `"${arg}"`
}

function spawnServer(
  server: McpServerConfig,
  cwd: string
): ChildProcessWithoutNullStreams {
  const env = cleanChildEnv(process.env, server.env ?? {})
  if (isBatchCommand(server.command)) {
    if (WIN_BATCH_UNSAFE.test(server.command)) {
      throw new Error('MCP server command contains characters that are unsafe for Windows batch commands.')
    }
    const line = [server.command, ...server.args].map(quoteWinArg).join(' ')
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsVerbatimArguments: true
    })
  }
  return spawn(server.command, server.args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })
}

export class McpStdioClient extends McpProtocolClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private lines: Interface | null = null
  private stderr = ''

  protected async start(timeoutMs: number): Promise<void> {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnServer(this.server, this.cwd)
    } catch (error) {
      throw new Error(
        `Could not start MCP server "${this.name}": ${error instanceof Error ? error.message : String(error)}`
      )
    }
    this.child = child
    child.stdin.on('error', () => undefined)
    child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-2000)
    })
    child.on('error', (error) => {
      this.failAll(new Error(`Could not start MCP server "${this.name}": ${error.message}`))
    })
    child.on('exit', (code) => {
      const detail = this.stderr.trim().slice(-300)
      this.failAll(
        new Error(
          `MCP server "${this.name}" exited (${code ?? 'signal'})${detail ? `: ${detail}` : ''}`
        )
      )
    })
    const lines = createInterface({ input: child.stdout })
    this.lines = lines
    lines.on('line', (line) => this.handleLine(line))
    void timeoutMs
  }

  protected stop(): void {
    this.lines?.close()
    this.lines = null
    const child = this.child
    this.child = null
    if (!child) return
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    killProcessTree(child)
  }

  protected send(message: Record<string, unknown>): void {
    const child = this.child
    if (!child) return
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (error) this.failAll(new Error(`MCP server "${this.name}" input failed: ${error.message}`))
      })
    } catch (error) {
      this.failAll(
        new Error(
          `MCP server "${this.name}" input failed: ${error instanceof Error ? error.message : String(error)}`
        )
      )
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let payload: unknown
    try {
      payload = JSON.parse(trimmed)
    } catch {
      return
    }
    this.handlePayload(payload)
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
}

export class McpHttpClient extends McpProtocolClient {
  private sessionId: string | null = null
  private getAbort: AbortController | null = null
  private allAbort = new Set<AbortController>()
  private requestAborts = new Map<number, AbortController>()

  private endpoint(): string {
    const url = typeof this.server.url === 'string' ? this.server.url.trim() : ''
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error(`MCP HTTP server "${this.name}" needs a valid https URL.`)
    }
    if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
      throw new Error(
        `MCP HTTP server "${this.name}" must use https:// (plain http:// is only allowed for localhost).`
      )
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`MCP HTTP server "${this.name}" needs an http(s) URL.`)
    }
    if (parsed.username || parsed.password) {
      throw new Error(`MCP HTTP server "${this.name}" must not put credentials in its URL; use headers.`)
    }
    return url
  }

  protected cancelRequest(id: number): void {
    this.requestAborts.get(id)?.abort()
    this.requestAborts.delete(id)
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': this.protocolVersion,
      ...(this.server.headers ?? {}),
      ...extra
    }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId
    return headers
  }

  protected async start(timeoutMs: number): Promise<void> {
    void timeoutMs
    this.endpoint()
  }

  protected stop(): void {
    this.getAbort?.abort()
    this.getAbort = null
    for (const controller of this.allAbort) controller.abort()
    this.allAbort.clear()
    for (const controller of this.requestAborts.values()) controller.abort()
    this.requestAborts.clear()
  }

  protected afterInitialized(): void {
    this.startEventStream()
  }

  private startEventStream(): void {
    if (this.getAbort) return
    let url: string
    try {
      url = this.endpoint()
    } catch {
      return
    }
    const controller = new AbortController()
    this.getAbort = controller
    void (async () => {
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: this.headers(),
          redirect: 'error',
          signal: controller.signal
        })
        if (!response.ok || !response.body) return
        const type = response.headers.get('content-type') ?? ''
        if (!type.includes('text/event-stream')) return
        await this.readSse(response.body, controller.signal)
      } catch {
        // servers may not expose a standalone SSE stream
      } finally {
        if (this.getAbort === controller) this.getAbort = null
      }
    })()
  }

  protected async send(message: Record<string, unknown>): Promise<void> {
    const url = this.endpoint()
    const isRequest = message.id !== undefined && message.id !== null && typeof message.method === 'string'
    const controller = new AbortController()
    this.allAbort.add(controller)
    const requestId = isRequest && typeof message.id === 'number' ? message.id : null
    if (requestId !== null) this.requestAborts.set(requestId, controller)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify(message),
        redirect: 'error',
        signal: controller.signal
      })
      const session = response.headers.get('mcp-session-id')
      if (session) this.sessionId = session
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        const error = new Error(
          `MCP server "${this.name}" returned HTTP ${response.status}${
            response.status === 401 || response.status === 403 ? ' (check auth headers)' : ''
          }${detail ? `: ${detail.slice(0, 200)}` : ''}`
        )
        if (!isRequest) throw error
        throw error
      }
      if (response.status === 202 || response.status === 204) return
      const contentType = response.headers.get('content-type') ?? ''
      if (!isRequest) {
        await response.body?.cancel().catch(() => undefined)
        return
      }
      if (contentType.includes('text/event-stream') && response.body) {
        await this.readSse(response.body, controller.signal, message.id as number)
        return
      }
      if (contentType.includes('application/json')) {
        const payload = (await response.json()) as unknown
        this.handlePayload(payload)
        return
      }
      const text = await response.text()
      if (text.trim()) {
        try {
          this.handlePayload(JSON.parse(text))
        } catch {
          // ignore non-JSON body
        }
      }
    } finally {
      this.allAbort.delete(controller)
      if (requestId !== null && this.requestAborts.get(requestId) === controller) {
        this.requestAborts.delete(requestId)
      }
    }
  }

  private async readSse(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    waitForId?: number
  ): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let settled = false
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.search(/\r?\n\r?\n/)
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + (buffer[boundary] === '\r' ? 4 : 2))
          this.handleSseFrame(frame)
          if (waitForId !== undefined && !this.pending.has(waitForId)) {
            settled = true
            await reader.cancel().catch(() => undefined)
            return
          }
          boundary = buffer.search(/\r?\n\r?\n/)
        }
      }
      if (!settled && buffer.trim()) this.handleSseFrame(buffer.trim())
    } finally {
      if (waitForId !== undefined) {
        await reader.cancel().catch(() => undefined)
      } else {
        reader.releaseLock()
      }
    }
  }

  private handleSseFrame(frame: string): void {
    const data: string[] = []
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (!data.length) return
    const payload = data.join('\n').trim()
    if (!payload) return
    try {
      this.handlePayload(JSON.parse(payload))
    } catch {
      // ignore malformed events
    }
  }
}

export function createMcpClient(
  server: McpServerConfig,
  cwd: string,
  handlers: McpClientHandlers = {}
): McpProtocolClient {
  if (server.transport === 'http') return new McpHttpClient(server, cwd, handlers)
  return new McpStdioClient(server, cwd, handlers)
}
