import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import type { McpServerConfig } from '../shared/types'

export interface McpToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface McpCallResult {
  text: string
  isError: boolean
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

function isBatchCommand(command: string): boolean {
  if (process.platform !== 'win32') return false
  if (/\.(cmd|bat)$/i.test(command)) return true
  const bare = command.replace(/^.*[\\/]/, '').toLowerCase()
  return ['npx', 'npm', 'pnpm', 'yarn', 'bun', 'bunx', 'uvx', 'uv', 'deno'].includes(bare)
}

function quoteWinArg(arg: string): string {
  if (!/[\s"&|<>^()%!]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '\\"')}"`
}

function spawnServer(
  server: McpServerConfig,
  cwd: string
): ChildProcessWithoutNullStreams {
  const env = { ...process.env, ...(server.env ?? {}) }
  if (isBatchCommand(server.command)) {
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

function parseTools(raw: unknown): McpToolInfo[] {
  const list = (raw as { tools?: unknown })?.tools
  if (!Array.isArray(list)) return []
  const tools: McpToolInfo[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as { name?: unknown; description?: unknown; inputSchema?: unknown }
    if (typeof record.name !== 'string' || !record.name.trim()) continue
    const schema =
      record.inputSchema && typeof record.inputSchema === 'object' && !Array.isArray(record.inputSchema)
        ? (record.inputSchema as Record<string, unknown>)
        : { type: 'object', properties: {} }
    tools.push({
      name: record.name.trim(),
      description: typeof record.description === 'string' ? record.description : '',
      inputSchema: schema
    })
  }
  return tools
}

export function mcpResultText(result: unknown): McpCallResult {
  const record = (result ?? {}) as { content?: unknown; isError?: unknown; toolResult?: unknown }
  const parts: string[] = []
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== 'object') continue
      const entry = block as { type?: unknown; text?: unknown; resource?: unknown }
      if (entry.type === 'text' && typeof entry.text === 'string') parts.push(entry.text)
      else if (entry.type === 'image') parts.push('[image omitted]')
      else if (entry.type === 'resource' || entry.type === 'resource_link') {
        parts.push(`[${entry.type}: ${JSON.stringify(entry.resource ?? block).slice(0, 400)}]`)
      }
    }
  }
  const text = parts.join('\n').trim() || (record.toolResult != null ? JSON.stringify(record.toolResult) : '')
  return { text: text || '(no content)', isError: record.isError === true }
}

export class McpStdioClient {
  readonly name: string
  tools: McpToolInfo[] = []
  private child: ChildProcessWithoutNullStreams | null = null
  private lines: Interface | null = null
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private stderr = ''
  private closedError: Error | null = null

  private readonly server: McpServerConfig
  private readonly cwd: string

  constructor(server: McpServerConfig, cwd: string) {
    this.server = server
    this.cwd = cwd
    this.name = server.name
  }

  async connect(timeoutMs = 20_000): Promise<void> {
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

    await this.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'smartide', version: '1.0.0' }
      },
      timeoutMs
    )
    this.notify('notifications/initialized', {})
    const listed = await this.request('tools/list', {}, timeoutMs)
    this.tools = parseTools(listed)
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 120_000): Promise<McpCallResult> {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs)
    return mcpResultText(result)
  }

  close(): void {
    this.closedError = this.closedError ?? new Error(`MCP server "${this.name}" closed.`)
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(this.closedError)
    }
    this.pending.clear()
    this.lines?.close()
    this.lines = null
    const child = this.child
    this.child = null
    if (!child) return
    try {
      child.stdin.end()
      child.kill()
    } catch {
      // ignore
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let message: {
      id?: number | string | null
      method?: string
      params?: unknown
      result?: unknown
      error?: { message?: string; code?: number }
    }
    try {
      message = JSON.parse(trimmed) as typeof message
    } catch {
      return
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      // Server-initiated request (roots, sampling, ...): decline so it does not hang.
      this.write({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: 'Method not supported by SmartIDE.' }
      })
      return
    }
    if (typeof message.id !== 'number') return
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) {
      pending.reject(new Error(message.error.message || `MCP request failed (${message.error.code}).`))
    } else {
      pending.resolve(message.result)
    }
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closedError) return Promise.reject(this.closedError)
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP server "${this.name}" did not answer ${method} in time.`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  private write(message: unknown): void {
    const child = this.child
    if (!child) return
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    } catch {
      // exit handler reports the failure
    }
  }

  private failAll(error: Error): void {
    this.closedError = this.closedError ?? error
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
