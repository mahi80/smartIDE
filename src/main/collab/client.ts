import { WebSocket } from 'ws'
import { IPC } from '../../shared/ipc.ts'
import type {
  ChatContext,
  ChatUndoResult,
  CollabGuest,
  CollabState,
  CollabUpdate,
  ProjectTree
} from '../../shared/types'
import type { CollabServerMessage } from './protocol.ts'
import { MAX_DRAFT_CHARS } from './protocol.ts'
import { MAX_ZIP_BYTES } from './zip.ts'
import {
  sanitizeMeetChat,
  sanitizeMeetInput,
  sanitizeMeetSignal,
  sanitizeMeetState
} from '../../shared/meetingCore.ts'
import type { MeetSignalPayload, MeetStateUpdate } from '../../shared/types'

const RECONNECT_BASE_MS = 1_000
const RECONNECT_MAX_MS = 15_000
const RECONNECT_MAX_ATTEMPTS = 8
const HEARTBEAT_MS = 25_000
const HEARTBEAT_TIMEOUT_MS = 10_000
const REQUEST_TIMEOUT_MS = 15_000

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface WelcomeWaiter {
  resolve: (projects: ProjectTree[]) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface ParsedInvite {
  wsUrl: string
  displayUrl: string
  session: string
  token: string
}

export class CollabClient {
  private socket: WebSocket | null = null
  private pending = new Map<string, Pending>()
  private welcome: WelcomeWaiter | null = null
  private projects: ProjectTree[] = []
  private guests: CollabGuest[] = []
  private url = ''
  private name = ''
  private invite: ParsedInvite | null = null
  private requestCounter = 0
  private active = false
  private reconnecting = false
  private intentional = false
  private endNotice: string | null = null
  private reconnectAttempts = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private heartbeat: NodeJS.Timeout | null = null
  private heartbeatTimeout: NodeJS.Timeout | null = null
  private zipTransfers = new Map<string, { chunks: Buffer[]; received: number; total: number }>()
  private zipProgress: ((received: number, total: number) => void) | null = null
  private meetWanted: { audio: boolean; muted: boolean; sharing: boolean; speaker: boolean } | null =
    null
  private readonly sendIde: (channel: string, ...args: unknown[]) => void
  private readonly sendMeet: (channel: string, ...args: unknown[]) => void
  private readonly notify: (update: CollabUpdate) => void

  constructor(
    sendIde: (channel: string, ...args: unknown[]) => void,
    notify: (update: CollabUpdate) => void,
    sendMeet: (channel: string, ...args: unknown[]) => void = sendIde
  ) {
    this.sendIde = sendIde
    this.sendMeet = sendMeet
    this.notify = notify
  }

  get isActive(): boolean {
    return this.active
  }

  get state(): CollabState {
    if (!this.active) return { role: 'none' }
    return {
      role: 'guest',
      guest: {
        url: this.url,
        name: this.name,
        hostGuests: this.guests,
        reconnecting: this.reconnecting || undefined
      }
    }
  }

  get projectTrees(): ProjectTree[] {
    return this.projects
  }

  async join(invite: string, rawName: string): Promise<CollabState> {
    if (this.active) throw new Error('You are already in a shared session.')
    const parsed = parseInvite(invite)
    const name = cleanName(rawName)

    this.intentional = false
    this.endNotice = null
    this.reconnecting = false
    this.reconnectAttempts = 0
    this.cancelReconnect()
    this.meetWanted = null

    const socket = new WebSocket(parsed.wsUrl, {
      handshakeTimeout: 15_000,
      maxPayload: 4_000_000
    })
    socket.on('error', () => undefined)
    socket.on('message', (data) => {
      if (this.socket === socket) this.onMessage(data.toString())
    })
    socket.on('close', (code) => {
      if (this.socket === socket) this.onClose(code)
    })

    const welcome = this.awaitWelcome(REQUEST_TIMEOUT_MS)

    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', reject)
      })
    } catch (error) {
      this.clearWelcome(null, [])
      socket.close()
      throw new Error(normalizeSocketError(error))
    }

    this.socket = socket
    this.url = parsed.displayUrl
    this.name = name
    socket.send(
      JSON.stringify({ type: 'hello', session: parsed.session, token: parsed.token, name })
    )

    let projects: ProjectTree[]
    try {
      projects = await welcome
    } catch (error) {
      this.socket = null
      socket.close()
      throw error
    }

    this.projects = projects
    this.invite = parsed
    this.active = true
    this.reconnecting = false
    this.startHeartbeat(socket)
    this.notify({ state: this.state, projects, notice: 'Joined the shared workspace.' })
    return this.state
  }

  async leave(): Promise<CollabState> {
    const socket = this.socket
    this.intentional = true
    this.active = false
    this.reconnecting = false
    this.socket = null
    this.cancelReconnect()
    this.stopHeartbeat()
    this.failPending(new Error('You left the session.'))
    this.clearWelcome(null, [])
    if (socket && socket.readyState !== WebSocket.CLOSED) {
      try {
        socket.close(1000, 'Leaving')
      } catch {
        /* already closed */
      }
    }
    this.notify({ state: { role: 'none' }, notice: 'Left the shared session.' })
    this.settleChat()
    this.meetWanted = null
    this.sendMeet(IPC.meetEvent, { type: 'meet.reset' })
    return { role: 'none' }
  }

  async readFile(filePath: string): Promise<{ path: string; name: string; content: string }> {
    return this.request<{ path: string; name: string; content: string }>({
      type: 'file.read',
      path: filePath
    })
  }

  async saveFile(filePath: string, content: string): Promise<void> {
    await this.request({ type: 'file.write', path: filePath, content })
  }

  sendDraft(filePath: string, content: string): void {
    const socket = this.socket
    if (!this.active || !socket || socket.readyState !== WebSocket.OPEN) return
    if (!filePath || content.length > MAX_DRAFT_CHARS) return
    if (!this.isSharedPath(filePath)) return
    socket.send(JSON.stringify({ type: 'file.draft', path: filePath, content }))
  }

  sendChat(text: string, context: ChatContext): void {
    const socket = this.socket
    if (!this.active || !socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ type: 'chat.send', text, context }))
  }

  sendChatCancel(): void {
    this.fire({ type: 'chat.cancel' })
  }

  sendChatReset(): void {
    this.fire({ type: 'chat.reset' })
  }

  sendChatApprove(approvalId: string, allow: boolean): void {
    this.fire({ type: 'chat.approve', approvalId, allow })
  }

  sendChatUndo(): Promise<ChatUndoResult> {
    return this.request<ChatUndoResult>({ type: 'chat.undo' })
  }

  sendMeetJoin(audio: boolean, muted: boolean, speaker = false): void {
    const cleanAudio = audio === true
    const cleanMuted = cleanAudio && muted === true
    const cleanSpeaker = speaker === true
    this.meetWanted = {
      audio: cleanAudio,
      muted: cleanMuted,
      sharing: this.meetWanted?.sharing === true,
      speaker: cleanSpeaker
    }
    this.fire({
      type: 'meet.join',
      audio: cleanAudio,
      muted: cleanMuted,
      speaker: cleanSpeaker
    })
  }

  sendMeetLeave(): void {
    this.meetWanted = null
    this.fire({ type: 'meet.leave' })
  }

  sendMeetState(state: MeetStateUpdate): void {
    const clean = sanitizeMeetState(state)
    if (this.meetWanted) {
      this.meetWanted = {
        audio: clean.audio,
        muted: clean.muted,
        sharing: clean.sharing,
        speaker: clean.speaker
      }
    }
    this.fire({ type: 'meet.state', ...clean })
  }

  sendMeetSignal(to: string, data: MeetSignalPayload): void {
    const clean = sanitizeMeetSignal(data)
    if (!clean || !to) return
    this.fire({ type: 'meet.signal', to, data: clean })
  }

  sendMeetChat(text: string): void {
    const clean = sanitizeMeetChat(text)
    if (!clean) return
    this.fire({ type: 'meet.chat', text: clean })
  }

  sendMeetControl(action: 'request' | 'release'): void {
    if (action !== 'request' && action !== 'release') return
    this.fire({ type: 'meet.control', action })
  }

  sendMeetInput(raw: unknown): void {
    const event = sanitizeMeetInput(raw)
    if (!event) return
    this.fire({ type: 'meet.input', event })
  }

  async downloadProject(
    onProgress?: (received: number, total: number) => void
  ): Promise<{ data: Buffer; name: string }> {
    if (!this.active) throw new Error('Join a shared session first.')
    this.zipProgress = onProgress ?? null
    try {
      return await this.request<{ data: Buffer; name: string }>(
        { type: 'project.zip' },
        15 * 60_000
      )
    } finally {
      this.zipProgress = null
    }
  }

  private fire(message: Record<string, unknown>): void {
    const socket = this.socket
    if (!this.active || !socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify(message))
  }

  private isSharedPath(filePath: string): boolean {
    const target = filePath.replace(/\\/g, '/').toLowerCase()
    return this.projects.some((tree) => {
      const root = tree.root.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
      return target === root || target.startsWith(`${root}/`)
    })
  }

  projectTree(root: string): ProjectTree | null {
    return this.projects.find((tree) => tree.root === root) ?? null
  }

  private onMessage(raw: string): void {
    let message: CollabServerMessage
    try {
      message = JSON.parse(raw) as CollabServerMessage
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return

    if (typeof message.type === 'string' && message.type.startsWith('meet.')) {
      this.sendMeet(IPC.meetEvent, message)
      return
    }

    if (message.type === 'pong') {
      this.clearHeartbeatTimeout()
      return
    }
    if (message.type === 'welcome') {
      this.projects = message.projects
      this.clearWelcome(null, message.projects)
      return
    }
    if (message.type === 'guests') {
      this.guests = message.guests
      if (this.active) this.notify({ state: this.state })
      return
    }
    if (message.type === 'bye') {
      this.endSession(message.reason || 'The host ended the session.')
      try {
        this.socket?.close(1000)
      } catch {
        /* already closed */
      }
      return
    }
    if (message.type === 'file.changed') {
      this.sendIde(IPC.editorFileChanged, { path: message.path, content: message.content })
      return
    }
    if (message.type === 'file.draft') {
      this.sendIde(IPC.editorFileChanged, { path: message.path, content: message.content, live: true })
      return
    }
    if (message.type === 'tree.changed') {
      void this.requestTree()
      return
    }
    if (message.type === 'chat.delta') {
      this.sendIde(IPC.chatDelta, message.text)
      return
    }
    if (message.type === 'chat.tool') {
      this.sendIde(IPC.chatTool, message.event)
      return
    }
    if (message.type === 'chat.approval') {
      this.sendIde(IPC.chatApproval, message.request)
      return
    }
    if (message.type === 'chat.done') {
      this.sendIde(IPC.chatDone, { aborted: message.aborted })
      return
    }
    if (message.type === 'chat.error') {
      this.sendIde(IPC.chatError, message.message)
      return
    }
    if (message.type === 'project.zip.begin') {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.zipTransfers.set(message.id, { chunks: [], received: 0, total: message.total })
      this.zipProgress?.(0, message.total)
      return
    }
    if (message.type === 'project.zip.chunk') {
      const transfer = this.zipTransfers.get(message.id)
      if (!transfer) return
      const piece = Buffer.from(message.data, 'base64')
      transfer.received += piece.length
      if (transfer.received > MAX_ZIP_BYTES + 8 * 1024 * 1024) {
        this.zipTransfers.delete(message.id)
        this.failPending(new Error('The project archive is larger than allowed.'), message.id)
        return
      }
      transfer.chunks.push(piece)
      this.zipProgress?.(transfer.received, transfer.total)
      return
    }
    if (message.type === 'project.zip.done') {
      const transfer = this.zipTransfers.get(message.id)
      const pending = this.pending.get(message.id)
      this.zipTransfers.delete(message.id)
      if (!transfer || !pending) return
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      pending.resolve({ data: Buffer.concat(transfer.chunks), name: message.name })
      return
    }
    if (message.type === 'error') {
      const failure = new Error(message.message || 'The host rejected the request.')
      if (message.fatal) {
        this.intentional = true
        this.endNotice = failure.message
        if (this.welcome) {
          this.clearWelcome(failure)
        } else {
          this.endSession(failure.message)
        }
        try {
          this.socket?.close()
        } catch {
          /* already closed */
        }
        return
      }
      if (message.id) this.failPending(failure, message.id)
      return
    }
    if (
      message.type === 'file' ||
      message.type === 'tree' ||
      message.type === 'ok' ||
      message.type === 'chat.undoResult'
    ) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(message.id)
      pending.resolve(
        message.type === 'chat.undoResult'
          ? message.result
          : message.type === 'tree'
            ? message.projects
            : message
      )
    }
  }

  private async requestTree(): Promise<void> {
    try {
      const projects = await this.request<ProjectTree[]>({ type: 'tree.list' }, 20_000)
      this.projects = projects
      if (this.active) this.notify({ state: this.state, projects })
    } catch {
      /* the next change event retries */
    }
  }

  private request<T>(message: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected to the host.'))
    }
    const id = `r${++this.requestCounter}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('The host did not answer in time.'))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer
      })
      socket.send(JSON.stringify({ ...message, id }))
    }).catch((error) => {
      this.zipTransfers.delete(id)
      const pending = this.pending.get(id)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(id)
      }
      throw error
    }) as Promise<T>
  }

  private onClose(code: number): void {
    this.stopHeartbeat()
    this.socket = null
    if (this.welcome) {
      this.clearWelcome(new Error('The host closed the connection.'))
      return
    }
    if (!this.active) return
    this.failPending(new Error('Disconnected from the host.'))
    if (this.intentional || code === 4002 || code === 4004) {
      this.endSession(
        this.endNotice ?? (code === 4002 ? 'The host ended the session.' : 'The shared session ended.')
      )
      return
    }
    this.reconnecting = true
    this.settleChat()
    // The meeting stays up through the retry so the guest rejoins the same room automatically.
    this.notify({ state: this.state, notice: 'Connection lost — reconnecting…' })
    this.scheduleReconnect()
  }

  // A lost socket cannot receive the rest of a running answer, so clear the panel's working state.
  private settleChat(): void {
    this.sendIde(IPC.chatDone, { aborted: true })
  }

  private endSession(notice: string): void {
    const wasActive = this.active
    this.stopHeartbeat()
    this.cancelReconnect()
    this.active = false
    this.reconnecting = false
    this.intentional = true
    this.failPending(new Error(notice))
    this.clearWelcome(new Error(notice))
    this.socket = null
    this.meetWanted = null
    if (wasActive) this.settleChat()
    if (wasActive) this.sendMeet(IPC.meetEvent, { type: 'meet.reset' })
    if (wasActive) this.notify({ state: { role: 'none' }, notice })
  }

  private scheduleReconnect(): void {
    if (this.intentional || !this.active || this.reconnectTimer) return
    if (this.reconnectAttempts >= RECONNECT_MAX_ATTEMPTS) {
      this.endSession('Lost the connection to the host.')
      return
    }
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * 2 ** Math.min(this.reconnectAttempts, 4)
    )
    this.reconnectAttempts += 1
    const timer = setTimeout(() => {
      this.reconnectTimer = null
      void this.tryReconnect()
    }, delay)
    timer.unref()
    this.reconnectTimer = timer
  }

  private async tryReconnect(): Promise<void> {
    const invite = this.invite
    if (!invite || this.intentional || !this.active) return

    const socket = new WebSocket(invite.wsUrl, {
      handshakeTimeout: 15_000,
      maxPayload: 4_000_000
    })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', reject)
      })
    } catch {
      socket.terminate()
      this.handleReconnectFailure()
      return
    }
    if (this.intentional || !this.active) {
      socket.close(1000)
      return
    }

    this.socket = socket
    socket.on('error', () => undefined)
    socket.on('message', (data) => {
      if (this.socket === socket) this.onMessage(data.toString())
    })
    socket.on('close', (code) => {
      if (this.socket === socket) this.onClose(code)
    })

    const welcome = this.awaitWelcome(REQUEST_TIMEOUT_MS)
    socket.send(
      JSON.stringify({ type: 'hello', session: invite.session, token: invite.token, name: this.name })
    )

    try {
      const projects = await welcome
      if (this.socket !== socket) return
      this.projects = projects
      this.reconnecting = false
      this.reconnectAttempts = 0
      this.startHeartbeat(socket)
      this.notify({ state: this.state, projects, notice: 'Reconnected to the shared workspace.' })
      this.rejoinMeet()
    } catch {
      if (this.socket === socket) {
        this.socket = null
        socket.close()
      }
      this.handleReconnectFailure()
    }
  }

  private rejoinMeet(): void {
    const wanted = this.meetWanted
    if (!wanted) return
    this.fire({
      type: 'meet.join',
      audio: wanted.audio,
      muted: wanted.muted,
      speaker: wanted.speaker
    })
    if (wanted.sharing) {
      this.fire({
        type: 'meet.state',
        audio: wanted.audio,
        muted: wanted.muted,
        sharing: true,
        speaker: wanted.speaker
      })
    }
  }

  private handleReconnectFailure(): void {
    if (!this.active) return
    if (this.intentional) {
      this.endSession(this.endNotice ?? 'The shared session ended.')
      return
    }
    this.scheduleReconnect()
  }

  private awaitWelcome(timeoutMs: number): Promise<ProjectTree[]> {
    return new Promise<ProjectTree[]>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('The host did not answer the invite in time.')),
        timeoutMs
      )
      timer.unref()
      this.welcome = { resolve, reject, timer }
    })
  }

  private startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat()
    const timer = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return
      try {
        socket.send(JSON.stringify({ type: 'ping' }))
      } catch {
        return
      }
      this.clearHeartbeatTimeout()
      const timeout = setTimeout(() => {
        if (this.socket === socket) socket.terminate()
      }, HEARTBEAT_TIMEOUT_MS)
      timeout.unref()
      this.heartbeatTimeout = timeout
    }, HEARTBEAT_MS)
    timer.unref()
    this.heartbeat = timer
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    this.clearHeartbeatTimeout()
  }

  private clearHeartbeatTimeout(): void {
    if (this.heartbeatTimeout) clearTimeout(this.heartbeatTimeout)
    this.heartbeatTimeout = null
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private failPending(error: Error, id?: string): void {
    if (!id) this.zipTransfers.clear()
    else this.zipTransfers.delete(id)
    const targets = id ? (this.pending.has(id) ? [id] : []) : [...this.pending.keys()]
    for (const key of targets) {
      const pending = this.pending.get(key)
      if (!pending) continue
      clearTimeout(pending.timer)
      this.pending.delete(key)
      pending.reject(error)
    }
  }

  private clearWelcome(error: Error | null, projects?: ProjectTree[]): void {
    const waiter = this.welcome
    this.welcome = null
    if (!waiter) return
    clearTimeout(waiter.timer)
    if (error) waiter.reject(error)
    else waiter.resolve(projects ?? [])
  }
}

function parseInvite(raw: string): ParsedInvite {
  const text = raw.trim()
  if (!text) throw new Error('Paste the invite link first.')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('That does not look like an invite link.')
  }
  if (!['https:', 'http:', 'wss:', 'ws:'].includes(url.protocol)) {
    throw new Error('Invite links start with https://.')
  }
  const hash = url.hash.replace(/^#/, '')
  const dot = hash.lastIndexOf('.')
  if (dot <= 0 || dot >= hash.length - 1) {
    throw new Error('The invite link is incomplete. Copy the whole link, including the part after #.')
  }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:'
  const displayUrl = `${secure ? 'https:' : 'http:'}//${url.host}`
  return {
    wsUrl: `${secure ? 'wss:' : 'ws:'}//${url.host}/ws`,
    displayUrl,
    session: hash.slice(0, dot),
    token: hash.slice(dot + 1)
  }
}

function cleanName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 48)
  return cleaned || 'Guest'
}

function normalizeSocketError(error: unknown): string {
  const candidate = error as { code?: string; message?: string }
  if (candidate?.code === 'ENOTFOUND') {
    return 'Could not find the host. Check the invite link and that the host is online.'
  }
  if (candidate?.code === 'ECONNREFUSED') {
    return 'The host refused the connection. The sharing session may have ended.'
  }
  if (candidate?.message) return candidate.message
  return String(error)
}
