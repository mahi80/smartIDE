import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeOpenAiToolCall {
  name: string
  arguments: Record<string, unknown>
  id?: string
}

export interface FakeOpenAiTurn {
  content?: string
  toolCalls?: FakeOpenAiToolCall[]
  delayMs?: number
  status?: number
  /** Override the HTTP response body for non-streaming requests (planner/design). */
  nonStreamContent?: string
  omitUsage?: boolean
}

export interface RecordedOpenAiRequest {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: any
}

/**
 * A scripted OpenAI-compatible Chat Completions server for E2E tests. It speaks
 * both streaming SSE (chat, design) and plain JSON (planner, design fallbacks).
 */
export class FakeOpenAi {
  private server: Server | null = null
  private queue: FakeOpenAiTurn[] = []
  readonly requests: RecordedOpenAiRequest[] = []
  private callCounter = 0
  responder: ((body: any, request: RecordedOpenAiRequest) => FakeOpenAiTurn | undefined) | null = null
  models = [
    { id: 'gpt-4.1-mini', object: 'model' },
    { id: 'gpt-4.1', object: 'model' },
    { id: 'text-embedding-3-large', object: 'model' }
  ]
  /** Optional handler for an extra path (for example a local web page to browse). */
  extraHandler: ((req: IncomingMessage, res: ServerResponse, path: string) => boolean) | null = null

  get baseUrl(): string {
    const address = this.server?.address() as AddressInfo | null
    if (!address) throw new Error('Fake OpenAI server is not running')
    return `http://127.0.0.1:${address.port}/v1`
  }

  get origin(): string {
    const address = this.server?.address() as AddressInfo | null
    if (!address) throw new Error('Fake OpenAI server is not running')
    return `http://127.0.0.1:${address.port}`
  }

  enqueue(...turns: FakeOpenAiTurn[]): void {
    this.queue.push(...turns)
  }

  reply(content: string): void {
    this.enqueue({ content })
  }

  get chatRequests(): RecordedOpenAiRequest[] {
    return this.requests.filter((request) => request.path === '/v1/chat/completions')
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
    if (path !== '/v1/chat/completions' && path !== '/v1/models' && this.extraHandler?.(req, res, path)) {
      return
    }
    const record: RecordedOpenAiRequest = { method: req.method ?? 'GET', path, headers: req.headers, body }
    this.requests.push(record)

    if (req.method === 'GET' && path === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: this.models }))
      return
    }
    if (req.method !== 'POST' || path !== '/v1/chat/completions') {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `not found: ${path}` } }))
      return
    }
    const turn = this.responder?.(body, record) ?? this.queue.shift() ?? { content: 'OK from fake OpenAI.' }
    if (turn.delayMs) await new Promise((resolve) => setTimeout(resolve, turn.delayMs))
    if (turn.status && turn.status >= 400) {
      res.writeHead(turn.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `Fake failure ${turn.status}` } }))
      return
    }
    if (body?.stream) this.stream(res, body, turn)
    else this.json(res, body, turn)
  }

  private calls(turn: FakeOpenAiTurn): Array<{ id: string; name: string; arguments: string }> {
    return (turn.toolCalls ?? []).map((call) => ({
      id: call.id ?? `call_fake_${++this.callCounter}`,
      name: call.name,
      arguments: JSON.stringify(call.arguments)
    }))
  }

  private json(res: ServerResponse, body: any, turn: FakeOpenAiTurn): void {
    const calls = this.calls(turn)
    const message: Record<string, unknown> = {
      role: 'assistant',
      content: turn.nonStreamContent ?? turn.content ?? (calls.length ? null : '')
    }
    if (calls.length) {
      message.tool_calls = calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments }
      }))
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: `chatcmpl_fake_${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body?.model ?? 'gpt-4.1-mini',
        choices: [
          {
            index: 0,
            message,
            finish_reason: calls.length ? 'tool_calls' : 'stop'
          }
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
      })
    )
  }

  private stream(res: ServerResponse, body: any, turn: FakeOpenAiTurn): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    })
    const send = (data: unknown): void => {
      res.write(`data: ${JSON.stringify(data)}\n\n`)
    }
    const model = body?.model ?? 'gpt-4.1-mini'
    const base = { id: `chatcmpl_fake_${Date.now()}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model }
    const content = turn.content ?? (turn.toolCalls?.length ? '' : 'OK from fake OpenAI.')
    send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })
    for (const piece of content.match(/[\s\S]{1,14}/g) ?? []) {
      send({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })
    }
    this.calls(turn).forEach((call, index) => {
      send({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: call.arguments }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })
    })
    send({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: turn.toolCalls?.length ? 'tool_calls' : 'stop' }]
    })
    if (!turn.omitUsage) {
      send({ ...base, choices: [], usage: { prompt_tokens: 21, completion_tokens: 13, total_tokens: 34 } })
    }
    res.write('data: [DONE]\n\n')
    res.end()
  }
}
