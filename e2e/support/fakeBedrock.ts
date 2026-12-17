import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeBedrockToolUse {
  name: string
  input: Record<string, unknown>
  toolUseId?: string
}

export interface FakeBedrockTurn {
  text?: string
  toolUse?: FakeBedrockToolUse
  delayMs?: number
  status?: number
}

export interface RecordedBedrockRequest {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: any
}

/** A scripted Amazon Bedrock Converse + foundation-models server for E2E tests. */
export class FakeBedrock {
  private server: Server | null = null
  private queue: FakeBedrockTurn[] = []
  readonly requests: RecordedBedrockRequest[] = []
  private toolCounter = 0
  responder: ((body: any, request: RecordedBedrockRequest) => FakeBedrockTurn | undefined) | null = null
  models = [
    { modelId: 'amazon.nova-lite-v1:0', modelName: 'Nova Lite', outputModalities: ['TEXT'] },
    { modelId: 'anthropic.claude-sonnet-4-5', modelName: 'Claude Sonnet 4.5', outputModalities: ['TEXT'] }
  ]

  get origin(): string {
    const address = this.server?.address() as AddressInfo | null
    if (!address) throw new Error('Fake Bedrock server is not running')
    return `http://127.0.0.1:${address.port}`
  }

  enqueue(...turns: FakeBedrockTurn[]): void {
    this.queue.push(...turns)
  }

  get converseRequests(): RecordedBedrockRequest[] {
    return this.requests.filter((request) => request.path.endsWith('/converse'))
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    let body: any = null
    try {
      body = raw ? JSON.parse(raw) : null
    } catch {
      body = raw
    }
    const path = (req.url ?? '/').split('?')[0]
    const record: RecordedBedrockRequest = { method: req.method ?? 'GET', path, headers: req.headers, body }
    this.requests.push(record)

    if (req.method === 'GET' && path === '/foundation-models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ modelSummaries: this.models }))
      return
    }
    if (req.method !== 'POST' || !/^\/model\/.+\/converse$/.test(path)) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: `not found: ${path}` }))
      return
    }
    const turn = this.responder?.(body, record) ?? this.queue.shift() ?? { text: 'OK from fake Bedrock.' }
    if (turn.delayMs) await new Promise((resolve) => setTimeout(resolve, turn.delayMs))
    if (turn.status && turn.status >= 400) {
      res.writeHead(turn.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: `Fake Bedrock failure ${turn.status}` }))
      return
    }
    const content: Array<Record<string, unknown>> = []
    if (turn.text) content.push({ text: turn.text })
    if (turn.toolUse) {
      content.push({
        toolUse: {
          toolUseId: turn.toolUse.toolUseId ?? `bedrock_tool_${++this.toolCounter}`,
          name: turn.toolUse.name,
          input: turn.toolUse.input
        }
      })
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        output: { message: { role: 'assistant', content } },
        stopReason: turn.toolUse ? 'tool_use' : 'end_turn',
        usage: { inputTokens: 17, outputTokens: 11, totalTokens: 28 },
        metrics: { latencyMs: 5 }
      })
    )
  }
}
