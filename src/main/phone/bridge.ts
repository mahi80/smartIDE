import QRCode from 'qrcode'
import { IPC } from '../../shared/ipc'
import type { PhonePairing, PhoneStatus, StartedInfo } from '../../shared/types'
import { logError, logLine } from '../log'
import { PhoneHub, PHONE_PROTOCOL_VERSION, type HelloPayload, type PhonePeer } from './hub'
import { lanAddresses, primaryAddress } from './interfaces'
import { PAIR_TOKEN_TTL_MS, PairingStore } from './pairing'
import { startServer, type ServerHandle } from './server'

/**
 * Answer mirror over the LAN. Wired into AgentRunner's existing event stream:
 * agentStarted/agentDelta/agentFinal/agentError become answer.start/delta/end
 * and answer.error. No screen, audio, or question input in this prototype.
 */
interface LiveAnswer {
  id: string
  mode?: string
  question?: string
  text: string
  streaming: boolean
  aborted: boolean
}

type BridgeState = 'idle' | 'thinking' | 'streaming' | 'error'

export interface PhoneBridgeOptions {
  certDir: string
  version: string
}

export class PhoneBridge {
  readonly enabled: boolean

  private readonly store = new PairingStore()
  private readonly hub: PhoneHub
  private server: ServerHandle | null = null
  private starting: Promise<void> | null = null
  private error: string | null = null
  private sweepTimer: NodeJS.Timeout | null = null
  private answer: LiveAnswer | null = null
  private sequence = 0
  private state: BridgeState = 'idle'
  private stateDetail: string | null = null

  constructor(private readonly options: PhoneBridgeOptions) {
    const flag = process.env.SMARTIDE_PHONE?.toLowerCase()
    this.enabled = flag === '1' || flag === 'true'
    this.hub = new PhoneHub({
      pairing: this.store,
      onSession: (peer, hello) => this.greet(peer, hello),
      onLog: (line) => logLine('phone', line)
    })
  }

  async start(): Promise<void> {
    if (!this.enabled) return
    if (!this.starting) this.starting = this.launch()
    await this.starting
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    this.hub.close()
    const server = this.server
    this.server = null
    if (server) void server.close().catch((error) => logError('phone', error))
  }

  status(): PhoneStatus {
    return {
      enabled: this.enabled,
      running: this.server !== null,
      port: this.server?.port ?? null,
      addresses: this.server?.addresses ?? [],
      paired: this.store.sessionCount,
      clients: this.hub.count,
      qrActive: this.store.currentToken !== null,
      error: this.error ?? undefined
    }
  }

  async pairing(): Promise<PhonePairing> {
    if (!this.enabled) {
      return { ok: false, error: 'Phone bridge is off. Start SmartIDE with SMARTIDE_PHONE=1.' }
    }
    const server = this.server
    if (!server) {
      return { ok: false, error: this.error ?? 'LAN bridge is still starting.' }
    }
    const address = primaryAddress()
    if (!address) {
      return { ok: false, error: 'No LAN IPv4 address. Join Wi-Fi or Ethernet first.' }
    }

    const token = this.store.issue()
    const url = `https://${address}:${server.port}/#t=${token}`
    const caUrl = server.caPort
      ? `http://${address}:${server.caPort}/ca.crt`
      : `https://${address}:${server.port}/ca.crt`
    try {
      const qrOptions = {
        errorCorrectionLevel: 'M' as const,
        margin: 1,
        width: 360,
        color: { dark: '#0b1220', light: '#ffffff' }
      }
      const [qrDataUrl, caQrDataUrl] = await Promise.all([
        QRCode.toDataURL(url, qrOptions),
        QRCode.toDataURL(caUrl, qrOptions)
      ])
      logLine('phone', 'issued a pairing code')
      return {
        ok: true,
        url,
        caUrl,
        qrDataUrl,
        caQrDataUrl,
        expiresAt: Date.now() + PAIR_TOKEN_TTL_MS
      }
    } catch (error) {
      logError('phone', error)
      return { ok: false, error: 'Could not render the pairing QR code.' }
    }
  }

  /** Called for every AgentRunner event, alongside the existing overlay IPC. */
  publish(channel: string, args: unknown[]): void {
    if (!this.server) return
    if (channel === IPC.agentStarted) {
      this.beginAnswer(args[0] as StartedInfo | undefined)
    } else if (channel === IPC.agentDelta) {
      this.appendAnswer(String(args[0] ?? ''))
    } else if (channel === IPC.agentFinal) {
      this.endAnswer(Boolean((args[0] as { aborted?: boolean } | undefined)?.aborted))
    } else if (channel === IPC.agentError) {
      this.failAnswer(String(args[0] ?? 'Unknown error'))
    }
  }

  private async launch(): Promise<void> {
    try {
      this.server = await startServer({
        certDir: this.options.certDir,
        pairing: this.store,
        hub: this.hub,
        onLog: (line) => logLine('phone', line)
      })
      this.error = null
      this.sweepTimer = setInterval(() => this.store.sweep(), 60_000)
      this.sweepTimer.unref()
      const shown = lanAddresses()
      logLine(
        'phone',
        `answer mirror ready on ${shown.length > 0 ? shown.join(', ') : '127.0.0.1'}:${this.server.port}`
      )
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
      logError('phone', error)
    }
  }

  private greet(peer: PhonePeer, hello: HelloPayload): void {
    if (hello.protocol !== PHONE_PROTOCOL_VERSION) {
      peer.send({ type: 'error', message: 'This phone page speaks an older protocol.' })
      peer.close(4002, 'protocol mismatch')
      return
    }
    peer.send({
      type: 'hello.ack',
      protocol: PHONE_PROTOCOL_VERSION,
      app: 'smartide',
      version: this.options.version
    })
    peer.send({ type: 'status', state: this.state, detail: this.stateDetail ?? undefined })
    if (this.answer) {
      peer.send({
        type: 'answer.snapshot',
        id: this.answer.id,
        mode: this.answer.mode,
        question: this.answer.question,
        text: this.answer.text,
        streaming: this.answer.streaming,
        aborted: this.answer.aborted
      })
    }
  }

  private beginAnswer(info: StartedInfo | undefined): void {
    const question =
      (info?.text ?? '').trim() || (info?.kind === 'capture' ? 'Screen capture' : undefined)
    this.answer = {
      id: `${Date.now().toString(36)}-${++this.sequence}`,
      mode: info?.mode,
      question,
      text: '',
      streaming: true,
      aborted: false
    }
    this.state = 'thinking'
    this.stateDetail = null
    this.hub.broadcast({
      type: 'answer.start',
      id: this.answer.id,
      mode: this.answer.mode,
      question: this.answer.question
    })
    this.hub.broadcast({ type: 'status', state: this.state })
  }

  private appendAnswer(text: string): void {
    if (!text || !this.answer) return
    this.answer.text += text
    this.hub.broadcast({ type: 'answer.delta', id: this.answer.id, text })
    if (this.state !== 'streaming') {
      this.state = 'streaming'
      this.hub.broadcast({ type: 'status', state: this.state })
    }
  }

  private endAnswer(aborted: boolean): void {
    if (!this.answer) return
    this.answer.streaming = false
    this.answer.aborted = aborted
    this.state = 'idle'
    this.stateDetail = null
    this.hub.broadcast({ type: 'answer.end', id: this.answer.id, aborted })
    this.hub.broadcast({ type: 'status', state: this.state })
  }

  private failAnswer(message: string): void {
    if (this.answer) this.answer.streaming = false
    this.state = 'error'
    this.stateDetail = message
    this.hub.broadcast({ type: 'answer.error', id: this.answer?.id ?? 'error', message })
    this.hub.broadcast({ type: 'status', state: this.state, detail: message })
  }
}
