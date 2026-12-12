import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { SESSION_COOKIE, type PairingStore } from './pairing'

export const PHONE_PROTOCOL_VERSION = 1

export interface PhonePeer {
  readonly address: string
  send(message: unknown): void
  close(code?: number, reason?: string): void
}

export interface HelloPayload {
  protocol?: number
}

export interface HubOptions {
  pairing: PairingStore
  /** Called once per connection, when the phone sends its hello. */
  onSession(peer: PhonePeer, hello: HelloPayload): void
  onLog?(line: string): void
}

type AliveSocket = WebSocket & { alive?: boolean }

export class PhoneHub {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
  private readonly live = new Set<AliveSocket>()
  private readonly heartbeat: NodeJS.Timeout

  constructor(private readonly options: HubOptions) {
    this.heartbeat = setInterval(() => this.sweep(), 25_000)
    this.heartbeat.unref()
  }

  get count(): number {
    return this.live.size
  }

  /** Authenticate the upgrade, then hand the socket to `ws`. */
  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    allowedOrigins: string[]
  ): void {
    const fail = (status: number): void => {
      const text = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Not Found'
      try {
        socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`)
      } catch {
        // the peer may already be gone
      }
      socket.destroy()
    }

    socket.on('error', () => socket.destroy())

    let path = '/'
    try {
      path = new URL(request.url ?? '/', 'https://phone').pathname
    } catch {
      fail(404)
      return
    }
    if (path !== '/ws') {
      fail(404)
      return
    }

    const origin = request.headers.origin
    if (!origin || !allowedOrigins.includes(origin)) {
      this.options.onLog?.(`rejected websocket origin ${origin ?? '(none)'}`)
      fail(403)
      return
    }

    const session = this.options.pairing.validate(
      cookieValue(request.headers.cookie, SESSION_COOKIE)
    )
    if (!session) {
      fail(401)
      return
    }

    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this.adopt(ws, session.address)
    })
  }

  broadcast(message: unknown): void {
    const data = JSON.stringify(message)
    for (const ws of this.live) {
      if (ws.readyState !== WebSocket.OPEN) continue
      try {
        ws.send(data)
      } catch {
        ws.terminate()
      }
    }
  }

  close(): void {
    clearInterval(this.heartbeat)
    for (const ws of this.live) {
      try {
        ws.close(1001, 'SmartIDE shutting down')
      } catch {
        ws.terminate()
      }
    }
    this.live.clear()
    this.wss.close()
  }

  private adopt(ws: AliveSocket, address: string): void {
    ws.alive = true
    this.live.add(ws)
    ws.on('pong', () => {
      ws.alive = true
    })
    ws.on('error', () => {
      // a phone walking out of Wi-Fi range is normal
    })
    ws.on('close', () => {
      this.live.delete(ws)
    })

    let greeted = false
    const peer: PhonePeer = {
      address,
      send: (message) => {
        if (ws.readyState !== WebSocket.OPEN) return
        try {
          ws.send(JSON.stringify(message))
        } catch {
          ws.terminate()
        }
      },
      close: (code = 1000, reason = '') => {
        try {
          ws.close(code, reason)
        } catch {
          ws.terminate()
        }
      }
    }

    ws.on('message', (raw) => {
      let hello: HelloPayload
      try {
        hello = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw))
      } catch {
        return
      }
      if (!hello || typeof hello !== 'object') return
      if (greeted) return
      if ((hello as { type?: unknown }).type !== 'hello') return
      greeted = true
      this.options.onSession(peer, hello)
    })
  }

  private sweep(): void {
    for (const ws of this.live) {
      if (ws.alive === false) {
        ws.terminate()
        this.live.delete(ws)
        continue
      }
      ws.alive = false
      try {
        ws.ping()
      } catch {
        ws.terminate()
        this.live.delete(ws)
      }
    }
  }
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() !== name) continue
    const value = part.slice(index + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return undefined
}
