import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * A scripted stand-in for the Anthropic Messages API.
 *
 * Each call to POST /v1/messages consumes the next queued turn. A turn is a list of
 * content blocks; tool_use blocks make the SDK return stop_reason "tool_use" so the
 * app runs the tool and calls back with the result. When the queue is empty the
 * server answers with a short text reply.
 */
export type FakeBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; input: Record<string, unknown>; id?: string }

export interface FakeTurn {
  blocks: FakeBlock[]
  stopReason?: 'max_tokens'
  /** Delay before the response starts, in ms. Lets tests observe the busy state. */
  delayMs?: number
  waitFor?: Promise<void>
  /** Respond with this HTTP status and an API error body instead of a message. */
  status?: number
}

export interface RecordedRequest {
  path: string
  body: any
}

export class FakeAnthropic {
  private server: Server | null = null
  private queue: FakeTurn[] = []
  readonly requests: RecordedRequest[] = []
  private toolCounter = 0
  /**
   * Optional router consulted before the queue: return a turn to answer this
   * request, or undefined to fall back to the queue. Lets concurrent agents
   * (parallel runs) get answers that depend on what they asked.
   */
  responder: ((body: any) => FakeTurn | undefined) | null = null
  models = [
    { id: 'claude-test-large', display_name: 'Claude Test Large' },
    { id: 'claude-test-small', display_name: 'Claude Test Small' }
  ]

  get url(): string {
    const address = this.server?.address() as AddressInfo | null
    if (!address) throw new Error('Fake Anthropic server is not running')
    return `http://127.0.0.1:${address.port}`
  }

  enqueue(...turns: FakeTurn[]): void {
    this.queue.push(...turns)
  }

  reply(text: string): void {
    this.enqueue({ blocks: [{ type: 'text', text }] })
  }

  get messageRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.path.startsWith('/v1/messages'))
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
    this.requests.push({ path, body })

    if (req.method === 'GET' && path === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          data: this.models.map((model) => ({
            type: 'model',
            id: model.id,
            display_name: model.display_name,
            created_at: '2026-01-01T00:00:00Z'
          })),
          has_more: false,
          first_id: this.models[0]?.id ?? null,
          last_id: this.models.at(-1)?.id ?? null
        })
      )
      return
    }

    if (req.method === 'POST' && path === '/v1/messages') {
      const turn = this.responder?.(body) ??
        this.queue.shift() ?? { blocks: [{ type: 'text', text: 'OK from fake Claude.' }] }
      if (turn.waitFor) await turn.waitFor
      if (turn.delayMs) await new Promise((resolve) => setTimeout(resolve, turn.delayMs))
      if (turn.status && turn.status >= 400) {
        res.writeHead(turn.status, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'api_error', message: `Fake failure ${turn.status}` }
          })
        )
        return
      }
      if (body?.stream) this.stream(res, body, turn)
      else this.json(res, body, turn)
      return
    }

    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: path } }))
  }

  private content(turn: FakeTurn): any[] {
    return turn.blocks.map((block) =>
      block.type === 'text'
        ? { type: 'text', text: block.text }
        : {
            type: 'tool_use',
            id: block.id ?? `toolu_fake_${++this.toolCounter}`,
            name: block.name,
            input: block.input
          }
    )
  }

  private stopReason(turn: FakeTurn): string {
    if (turn.stopReason) return turn.stopReason
    return turn.blocks.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn'
  }

  private json(res: ServerResponse, body: any, turn: FakeTurn): void {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id: `msg_fake_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: body?.model ?? 'claude-test-large',
        content: this.content(turn),
        stop_reason: this.stopReason(turn),
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 }
      })
    )
  }

  private stream(res: ServerResponse, body: any, turn: FakeTurn): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    })
    const send = (event: string, data: unknown): void => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    send('message_start', {
      type: 'message_start',
      message: {
        id: `msg_fake_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: body?.model ?? 'claude-test-large',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 }
      }
    })
    this.content(turn).forEach((block, index) => {
      if (block.type === 'text') {
        send('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { type: 'text', text: '' }
        })
        // Stream in a few pieces so the UI goes through real deltas.
        const pieces = block.text.match(/[\s\S]{1,12}/g) ?? ['']
        for (const piece of pieces) {
          send('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: { type: 'text_delta', text: piece }
          })
        }
      } else {
        send('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} }
        })
        send('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        })
      }
      send('content_block_stop', { type: 'content_block_stop', index })
    })
    send('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: this.stopReason(turn), stop_sequence: null },
      usage: { output_tokens: 10 }
    })
    send('message_stop', { type: 'message_stop' })
    res.end()
  }
}
