import { randomBytes, timingSafeEqual } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import { IPC } from '../../shared/ipc'
import type {
  ChatApprovalRequest,
  ChatContext,
  ChatToolEvent,
  ChatUndoResult,
  CollabGuest,
  CollabState,
  CollabUpdate,
  EditorSnapshot,
  ProjectTree
} from '../../shared/types'
import { isSecretName, scanProject, SKIP_DIRS } from '../project'
import { hasGitSegment } from '../toolPolicy'
import {
  AUTH_TIMEOUT_MS,
  INVITE_TTL_MS,
  MAX_CHAT_CHARS,
  MAX_CHAT_SNAPSHOT_CHARS,
  MAX_DRAFT_CHARS,
  MAX_FILE_BYTES,
  MAX_GUESTS,
  MAX_WRITE_CHARS,
  type CollabServerMessage
} from './protocol'
import { startQuickTunnel, type QuickTunnel } from './tunnel'
import { buildProjectZip, MAX_ZIP_CHUNK } from './zip'

interface GuestConnection {
  socket: WebSocket
  info: CollabGuest | null
}

export interface GuestChatBridge {
  send(text: string, context: ChatContext, sink: (channel: string, ...args: unknown[]) => void): void
  cancel(): void
  reset(): void
  undo(): Promise<ChatUndoResult>
}

export class CollabHost {
  private server: Server | null = null
  private wss: WebSocketServer | null = null
  private tunnel: QuickTunnel | null = null
  private roots: string[] = []
  private sessionId = ''
  private inviteToken = ''
  private expiresAt = 0
  private port = 0
  private guests = new Map<string, GuestConnection>()
  private watchers: FSWatcher[] = []
  private fileTimers = new Map<string, NodeJS.Timeout>()
  private lastSent = new Map<string, string>()
  private treeTimer: NodeJS.Timeout | null = null
  private rootsChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly notify: (update: CollabUpdate) => void,
    private readonly applyDraft: (filePath: string, content: string) => void,
    private readonly chatBridge: GuestChatBridge
  ) {}

  get active(): boolean {
    return this.server !== null && this.tunnel !== null
  }

  get state(): CollabState {
    if (!this.active || !this.tunnel) return { role: 'none' }
    return {
      role: 'host',
      host: {
        url: this.tunnel.url,
        invite: `${this.tunnel.url}/#${this.sessionId}.${this.inviteToken}`,
        expiresAt: this.expiresAt,
        guests: [...this.guests.values()]
          .map((connection) => connection.info)
          .filter((guest): guest is CollabGuest => guest !== null)
      }
    }
  }

  async start(rawRoots: string[]): Promise<CollabState> {
    if (this.active) return this.state
    const roots = await resolveRoots(rawRoots)
    if (!roots.length) throw new Error('Open a project folder before sharing.')

    this.roots = roots
    this.sessionId = randomToken(9)
    this.inviteToken = randomToken(24)
    this.expiresAt = Date.now() + INVITE_TTL_MS

    const server = createServer((_request, response) => {
      response.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store'
      })
      response.end('SmartIDE live session. Join from the SmartIDE app with the invite link.\n')
    })
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_FILE_BYTES * 2 + 64 * 1024
    })
    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/ws') {
        socket.destroy()
        return
      }
      wss.handleUpgrade(request, socket, head, (client) => this.accept(client))
    })

    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(0, '127.0.0.1', () => resolveListen())
    })
    const address = server.address()
    this.port = typeof address === 'object' && address ? address.port : 0
    this.server = server
    this.wss = wss

    try {
      this.tunnel = await startQuickTunnel(this.port)
    } catch (error) {
      await this.stop()
      throw error
    }

    this.watchRoots()
    return this.state
  }

  updateRoots(rawRoots: string[]): Promise<void> {
    if (!this.active) return Promise.resolve()
    this.rootsChain = this.rootsChain
      .catch(() => undefined)
      .then(() => this.applyRoots(rawRoots))
    return this.rootsChain
  }

  private async applyRoots(rawRoots: string[]): Promise<void> {
    const roots = await resolveRoots(rawRoots)
    if (!roots.length) return
    const key = (list: string[]): string =>
      list.map((root) => root.toLowerCase()).sort().join('\n')
    if (key(roots) === key(this.roots)) return
    this.roots = roots
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        /* already closed */
      }
    }
    this.watchers = []
    this.watchRoots()
    this.broadcast({ type: 'tree.changed' })
  }

  async stop(): Promise<CollabState> {
    for (const connection of this.guests.values()) {
      this.send(connection, { type: 'bye', reason: 'The host ended the session.' })
      try {
        connection.socket.close(4002, 'The host ended the session.')
      } catch {
        /* already closed */
      }
    }
    this.guests.clear()
    for (const watcher of this.watchers) {
      try {
        watcher.close()
      } catch {
        /* already closed */
      }
    }
    this.watchers = []
    for (const timer of this.fileTimers.values()) clearTimeout(timer)
    this.fileTimers.clear()
    this.lastSent.clear()
    if (this.treeTimer) clearTimeout(this.treeTimer)
    this.treeTimer = null
    this.wss?.close()
    this.server?.close()
    this.tunnel?.stop()
    const wasActive = this.server !== null
    this.wss = null
    this.server = null
    this.tunnel = null
    this.roots = []
    this.sessionId = ''
    this.inviteToken = ''
    this.expiresAt = 0
    this.port = 0
    if (wasActive) this.notify({ state: { role: 'none' }, notice: 'Sharing stopped.' })
    return { role: 'none' }
  }

  private accept(socket: WebSocket): void {
    const connection: GuestConnection = { socket, info: null }
    const authTimer = setTimeout(() => {
      if (!connection.info) socket.close(4001, 'Timed out waiting for the invite token.')
    }, AUTH_TIMEOUT_MS)
    authTimer.unref()

    socket.on('message', (data) => {
      void this.onMessage(connection, data.toString())
    })
    socket.on('close', () => {
      clearTimeout(authTimer)
      const departed = connection.info
      if (!departed) return
      this.guests.delete(departed.id)
      if (!this.active) return
      this.broadcastGuests()
      this.notify({ state: this.state, notice: `${departed.name} left the live session.` })
    })
    socket.on('error', () => {
      clearTimeout(authTimer)
    })
  }

  private async onMessage(connection: GuestConnection, raw: string): Promise<void> {
    let message: Record<string, unknown>
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object') return
      message = parsed as Record<string, unknown>
    } catch {
      return
    }

    if (!connection.info) {
      if (message.type !== 'hello') {
        this.send(connection, { type: 'error', message: 'Authenticate first.', fatal: true })
        connection.socket.close(4003, 'Authenticate first.')
        return
      }
      await this.admit(connection, message)
      return
    }

    const id = typeof message.id === 'string' ? message.id : ''
    try {
      if (message.type === 'ping') {
        this.send(connection, { type: 'pong' })
        return
      }
      if (message.type === 'file.read') {
        const path = await this.assertShared(String(message.path ?? ''))
        const content = await this.readText(path)
        this.send(connection, { type: 'file', id, path, name: basename(path), content })
        return
      }
      if (message.type === 'file.write') {
        const path = await this.assertShared(String(message.path ?? ''))
        const content = String(message.content ?? '')
        if (content.length > MAX_WRITE_CHARS) throw new Error('That file is too large to save.')
        const existing = await stat(path).catch(() => null)
        if (!existing?.isFile()) throw new Error('Guests can only save files that already exist.')
        await writeFile(path, content, 'utf8')
        this.send(connection, { type: 'ok', id })
        return
      }
      if (message.type === 'file.draft') {
        const path = await this.assertShared(String(message.path ?? ''))
        const content = String(message.content ?? '')
        if (content.length > MAX_DRAFT_CHARS) return
        this.applyDraft(path, content)
        this.broadcast({ type: 'file.draft', path, content })
        return
      }
      if (message.type === 'tree.list') {
        this.send(connection, { type: 'tree', id, projects: await this.scanRoots() })
        return
      }
      if (message.type === 'chat.send') {
        const text = String(message.text ?? '').slice(0, MAX_CHAT_CHARS)
        if (!text.trim()) throw new Error('Write a message first.')
        const context = this.guestChatContext(message.context)
        this.chatBridge.send(text, context, (channel, ...args) => {
          this.forwardChat(connection, channel, args)
        })
        return
      }
      if (message.type === 'chat.cancel') {
        this.chatBridge.cancel()
        return
      }
      if (message.type === 'chat.reset') {
        this.chatBridge.reset()
        return
      }
      if (message.type === 'chat.undo') {
        this.send(connection, {
          type: 'chat.undoResult',
          id,
          result: await this.chatBridge.undo()
        })
        return
      }
      if (message.type === 'chat.approve') {
        // Commands and edits run on the host's machine, so only the host decides them.
        throw new Error('Only the host can approve commands and edits.')
      }
      if (message.type === 'project.zip') {
        const archive = await buildProjectZip(this.roots)
        await this.sendAndWait(connection, {
          type: 'project.zip.begin',
          id,
          name: archive.name,
          total: archive.data.length
        })
        for (let offset = 0; offset < archive.data.length; offset += MAX_ZIP_CHUNK) {
          await this.sendAndWait(connection, {
            type: 'project.zip.chunk',
            id,
            data: archive.data.subarray(offset, offset + MAX_ZIP_CHUNK).toString('base64')
          })
        }
        this.send(connection, { type: 'project.zip.done', id, name: archive.name })
        this.notify({
          state: this.state,
          notice: `${connection.info?.name ?? 'A guest'} downloaded the project archive (${formatBytes(archive.data.length)}).`
        })
        return
      }
      this.send(connection, { type: 'error', id, message: 'Unknown request.' })
    } catch (error) {
      this.send(connection, {
        type: 'error',
        id,
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  private async admit(connection: GuestConnection, message: Record<string, unknown>): Promise<void> {
    const reject = (reason: string): void => {
      this.send(connection, { type: 'error', message: reason, fatal: true })
      connection.socket.close(4004, reason)
    }

    if (this.guests.size >= MAX_GUESTS) {
      reject('This session already has the maximum number of guests.')
      return
    }
    if (!this.active) {
      reject('The host is no longer sharing.')
      return
    }
    if (!safeEqual(String(message.session ?? ''), this.sessionId)) {
      reject('That invite belongs to a different session.')
      return
    }
    if (Date.now() > this.expiresAt) {
      reject('This invite link has expired. Ask the host for a new one.')
      return
    }
    if (!safeEqual(String(message.token ?? ''), this.inviteToken)) {
      reject('The invite token is not valid.')
      return
    }

    const info: CollabGuest = {
      id: randomToken(8),
      name: cleanName(String(message.name ?? '')),
      connectedAt: Date.now()
    }
    connection.info = info
    this.guests.set(info.id, connection)

    this.send(connection, { type: 'welcome', projects: await this.scanRoots() })
    this.broadcastGuests()
    this.notify({ state: this.state, notice: `${info.name} joined the live session.` })
  }

  broadcastDraft(rawPath: string, content: string): void {
    if (!this.active || !rawPath || content.length > MAX_DRAFT_CHARS) return
    const absolute = resolve(rawPath)
    if (isSecretName(basename(absolute))) return
    if (!this.roots.some((root) => isInside(absolute, root))) return
    this.broadcast({ type: 'file.draft', path: absolute, content })
  }

  private forwardChat(connection: GuestConnection, channel: string, args: unknown[]): void {
    if (channel === IPC.chatDelta) {
      this.send(connection, { type: 'chat.delta', text: String(args[0] ?? '') })
    } else if (channel === IPC.chatTool) {
      this.send(connection, { type: 'chat.tool', event: args[0] as ChatToolEvent })
    } else if (channel === IPC.chatApproval) {
      const request = args[0] as ChatApprovalRequest
      this.send(connection, { type: 'chat.approval', request: { ...request, hostDecides: true } })
    } else if (channel === IPC.chatDone) {
      const info = (args[0] ?? {}) as { aborted?: boolean }
      this.send(connection, { type: 'chat.done', aborted: info.aborted === true })
    } else if (channel === IPC.chatError) {
      this.send(connection, {
        type: 'chat.error',
        message: String(args[0] ?? 'The assistant failed.')
      })
    }
  }

  private guestChatContext(raw: unknown): ChatContext {
    const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    const activeRaw = typeof source.activePath === 'string' ? resolve(source.activePath) : null
    const activePath =
      activeRaw && this.roots.some((root) => isInside(activeRaw, root)) ? activeRaw : null

    let snapshot: EditorSnapshot | null = null
    const snap = source.snapshot
    if (snap && typeof snap === 'object') {
      const value = snap as Record<string, unknown>
      const selection =
        value.selection && typeof value.selection === 'object'
          ? (value.selection as Record<string, unknown>)
          : null
      snapshot = {
        name: typeof value.name === 'string' ? value.name.slice(0, 200) : '',
        path: activePath,
        cursorLine: Number(value.cursorLine) || 1,
        totalLines: Number(value.totalLines) || 1,
        windowText:
          typeof value.windowText === 'string'
            ? value.windowText.slice(0, MAX_CHAT_SNAPSHOT_CHARS)
            : '',
        windowStartLine: Number(value.windowStartLine) || 1,
        selection: selection
          ? {
              fromLine: Number(selection.fromLine) || 1,
              toLine: Number(selection.toLine) || 1,
              text:
                typeof selection.text === 'string'
                  ? selection.text.slice(0, MAX_CHAT_SNAPSHOT_CHARS)
                  : ''
            }
          : null,
        outline: Array.isArray(value.outline)
          ? value.outline
              .filter((line): line is string => typeof line === 'string')
              .slice(0, 60)
              .map((line) => line.slice(0, 200))
          : [],
        at: Date.now()
      }
    }

    return {
      roots: [...this.roots],
      activePath,
      activeName: activePath ? basename(activePath) : null,
      dirty: source.dirty === true,
      snapshot
    }
  }

  private send(connection: GuestConnection, message: CollabServerMessage): void {
    if (connection.socket.readyState !== WebSocket.OPEN) return
    connection.socket.send(JSON.stringify(message))
  }

  private sendAndWait(connection: GuestConnection, message: CollabServerMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (connection.socket.readyState !== WebSocket.OPEN) {
        reject(new Error('The guest disconnected.'))
        return
      }
      connection.socket.send(JSON.stringify(message), (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }

  private broadcast(message: CollabServerMessage): void {
    const payload = JSON.stringify(message)
    for (const connection of this.guests.values()) {
      if (connection.socket.readyState === WebSocket.OPEN) connection.socket.send(payload)
    }
  }

  private broadcastGuests(): void {
    this.broadcast({
      type: 'guests',
      guests: [...this.guests.values()]
        .map((connection) => connection.info)
        .filter((guest): guest is CollabGuest => guest !== null)
    })
  }

  private async scanRoots(): Promise<ProjectTree[]> {
    const projects: ProjectTree[] = []
    for (const root of this.roots) {
      projects.push(await scanProject(root, true))
    }
    return projects
  }

  private async readText(path: string): Promise<string> {
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) throw new Error('That file no longer exists.')
    if (info.size > MAX_FILE_BYTES) throw new Error('File is larger than 2 MB.')
    const buffer = await readFile(path)
    if (buffer.includes(0)) throw new Error('Binary files cannot be opened in the editor.')
    return buffer.toString('utf8')
  }

  private async assertShared(rawPath: string): Promise<string> {
    if (!rawPath.trim()) throw new Error('Missing file path.')
    const absolute = resolve(rawPath)
    if (isSecretName(basename(absolute))) {
      throw new Error('Secret-bearing files are not part of the shared workspace.')
    }
    const root = this.roots.find((candidate) => isInside(absolute, candidate))
    if (!root) throw new Error('That file is outside the shared folders.')
    if (hasGitSegment(relative(root, absolute))) {
      throw new Error('Files inside .git are not part of the shared workspace.')
    }

    const realRoot = await realpath(root).catch(() => root)
    const real = await realpath(absolute).catch(async () => {
      const parent = await realpath(dirname(absolute)).catch(() => dirname(absolute))
      return join(parent, basename(absolute))
    })
    if (!isInside(real, realRoot)) {
      throw new Error('That file resolves outside the shared folders.')
    }
    if (hasGitSegment(relative(realRoot, real))) {
      throw new Error('Files inside .git are not part of the shared workspace.')
    }
    return absolute
  }

  private watchRoots(): void {
    for (const root of this.roots) {
      try {
        const watcher = watch(root, { recursive: true }, (_event, filename) => {
          if (!filename) return
          this.onFsEvent(root, filename.toString())
        })
        watcher.on('error', () => undefined)
        this.watchers.push(watcher)
      } catch {
        /* recursive watching can be unavailable on some platforms */
      }
    }
  }

  private onFsEvent(root: string, filename: string): void {
    const relativePath = filename.split(sep).join('/')
    if (SKIP_DIRS.has(relativePath.split('/')[0])) return
    const full = resolve(root, filename)
    if (!isInside(full, root) || isSecretName(basename(full))) return

    const existing = this.fileTimers.get(full)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.fileTimers.delete(full)
      void this.pushFileChange(full)
    }, 220)
    timer.unref()
    this.fileTimers.set(full, timer)

    if (this.treeTimer) clearTimeout(this.treeTimer)
    this.treeTimer = setTimeout(() => {
      this.treeTimer = null
      this.broadcast({ type: 'tree.changed' })
    }, 800)
    this.treeTimer.unref()
  }

  private async pushFileChange(full: string): Promise<void> {
    try {
      const content = await this.readText(full)
      if (this.lastSent.get(full) === content) return
      this.lastSent.set(full, content)
      if (this.lastSent.size > 500) {
        const first = this.lastSent.keys().next().value
        if (first) this.lastSent.delete(first)
      }
      this.broadcast({ type: 'file.changed', path: full, content })
    } catch {
      /* deleted, binary or too large */
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

function cleanName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 48)
  return cleaned || 'Guest'
}

async function resolveRoots(input: string[]): Promise<string[]> {
  const seen = new Set<string>()
  const roots: string[] = []
  for (const raw of input) {
    if (roots.length >= 8) break
    if (typeof raw !== 'string' || !raw.trim()) continue
    const absolute = resolve(raw.trim())
    if (seen.has(absolute.toLowerCase())) continue
    const info = await stat(absolute).catch(() => null)
    if (!info?.isDirectory()) continue
    seen.add(absolute.toLowerCase())
    roots.push(absolute)
  }
  return roots
}

function isInside(child: string, parent: string): boolean {
  const from = process.platform === 'win32' ? parent.toLowerCase() : parent
  const to = process.platform === 'win32' ? child.toLowerCase() : child
  const rel = relative(from, to)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
