import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface RecordedGatewayRequest {
  method: string
  url: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: string
  json: any
}

/**
 * A local HTTP stand-in for hardcoded provider endpoints (Copilot token exchange,
 * Vertex OAuth token + regional endpoints). Records every request and lets each
 * test decide how to answer.
 */
export class FakeGateway {
  private server: Server | null = null
  readonly requests: RecordedGatewayRequest[] = []
  handler: ((request: RecordedGatewayRequest, res: ServerResponse) => void | Promise<void>) | null = null

  get origin(): string {
    const address = this.server?.address() as AddressInfo | null
    if (!address) throw new Error('Fake gateway is not running')
    return `http://127.0.0.1:${address.port}`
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

  json(res: ServerResponse, status: number, value: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString('utf8')
    let json: any = null
    try {
      json = body ? JSON.parse(body) : null
    } catch {
      json = null
    }
    const url = req.url ?? '/'
    const record: RecordedGatewayRequest = {
      method: req.method ?? 'GET',
      url,
      path: url.split('?')[0],
      headers: req.headers,
      body,
      json
    }
    this.requests.push(record)
    if (this.handler) {
      await this.handler(record, res)
      return
    }
    this.json(res, 404, { error: `not found: ${record.path}` })
  }
}
