import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { app, session, shell, WebContentsView, type BrowserWindow, type Session } from 'electron'
import { IPC } from '../shared/ipc'
import {
  checkNavigation,
  normalizeSiteRules,
  type BrowserSiteRules
} from '../shared/urlPolicy'
import type {
  BrowserCookieInfo,
  BrowserDownloadInfo,
  BrowserEvent,
  BrowserFindResult,
  BrowserHistoryItem,
  BrowserRecordingDetail,
  BrowserRecordingEvent,
  BrowserRecordingSummary,
  BrowserSnapshot,
  BrowserTabState
} from '../shared/types'
import { logLine } from './log'
import { resolveUrlAllowlist } from './settings'

const PARTITION = 'persist:smartide-browser'
const MAX_HISTORY = 500
const MAX_RECORDINGS = 50
const MAX_RECORDING_EVENTS = 5000
const DEFAULT_URL = 'https://duckduckgo.com/'
const BROWSER_BACKGROUND = '#0b0f15'
const CHAT_LOAD_TIMEOUT_MS = 15_000
const MAX_PAGE_TEXT_CHARS = 16_000

interface TabEntry {
  state: BrowserTabState
  view: WebContentsView
  historyStack: string[]
  historyIndex: number
}

interface StoredRecording extends BrowserRecordingDetail {}

function browserDir(): string {
  return join(app.getPath('userData'), 'browser')
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  try {
    await mkdir(browserDir(), { recursive: true })
    const temp = `${path}.${randomBytes(2).toString('hex')}.tmp`
    await writeFile(temp, JSON.stringify(value), 'utf8')
    await rename(temp, path)
  } catch {
    /* persistence is best-effort */
  }
}

function uniqueDownloadPath(filename: string): string {
  const dir = app.getPath('downloads')
  const safe = basename(filename || 'download').replace(/[<>:"|?*]/g, '_') || 'download'
  const ext = extname(safe)
  const stem = ext ? safe.slice(0, -ext.length) : safe
  return join(dir, `${stem}${ext || ''}`)
}

export class BrowserController {
  private readonly getWindow: () => BrowserWindow | null
  private browserSession: Session | null = null
  private tabs = new Map<string, TabEntry>()
  private tabOrder: string[] = []
  private activeTabId: string | null = null
  private attachedView: WebContentsView | null = null
  private bounds = { x: 0, y: 0, width: 0, height: 0 }
  private visible = false
  private nextTabId = 1
  private nextDownloadId = 1

  private downloads: BrowserDownloadInfo[] = []
  private history: BrowserHistoryItem[] = []
  private rules: BrowserSiteRules = { allow: [], deny: [] }
  private recordings: StoredRecording[] = []
  private activeRecording: { startedAt: number; events: BrowserRecordingEvent[] } | null = null
  private blocked: BrowserSnapshot['blocked'] = null
  private findListenerAttached = new WeakSet<WebContentsView['webContents']>()
  private loaded = false

  constructor(getWindow: () => BrowserWindow | null) {
    this.getWindow = getWindow
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    const dir = browserDir()
    const [history, rules, recordings] = await Promise.all([
      readJson<BrowserHistoryItem[]>(join(dir, 'history.json'), []),
      readJson<BrowserSiteRules>(join(dir, 'rules.json'), { allow: [], deny: [] }),
      readJson<StoredRecording[]>(join(dir, 'recordings.json'), [])
    ])
    this.history = Array.isArray(history) ? history.slice(0, MAX_HISTORY) : []
    this.rules = {
      allow: normalizeSiteRules(rules?.allow),
      deny: normalizeSiteRules(rules?.deny)
    }
    this.recordings = Array.isArray(recordings) ? recordings.slice(0, MAX_RECORDINGS) : []
  }

  private ensureSession(): Session {
    if (this.browserSession) return this.browserSession
    const browserSession = session.fromPartition(PARTITION)
    browserSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.on('will-download', (_event, item) => {
      const id = `dl-${Date.now().toString(36)}-${this.nextDownloadId++}`
      const filename = item.getFilename() || 'download'
      const savePath = uniqueDownloadPath(filename)
      item.setSavePath(savePath)
      const info: BrowserDownloadInfo = {
        id,
        filename: basename(savePath),
        url: item.getURL(),
        state: 'progressing',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        savePath,
        startedAt: Date.now()
      }
      this.downloads = [info, ...this.downloads].slice(0, 100)
      this.record({ kind: 'download', url: info.url, detail: info.filename })
      this.emitState()
      item.on('updated', (_e, state) => {
        info.receivedBytes = item.getReceivedBytes()
        info.totalBytes = item.getTotalBytes()
        info.state = state === 'interrupted' ? 'interrupted' : 'progressing'
        this.emitState()
      })
      item.once('done', (_e, state) => {
        info.receivedBytes = item.getReceivedBytes()
        info.totalBytes = item.getTotalBytes()
        info.state =
          state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
        this.emitState()
      })
    })
    this.browserSession = browserSession
    return browserSession
  }

  subscribe(): void {
    void this.ensureLoaded()
  }

  private window(): BrowserWindow | null {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) return null
    return win
  }

  private send(event: BrowserEvent): void {
    const win = this.window()
    if (!win) return
    try {
      win.webContents.send(IPC.browserEvent, event)
    } catch {
      /* window is closing */
    }
  }

  private emitState(): void {
    this.send({ type: 'state', snapshot: this.snapshot() })
  }

  private tabState(tab: TabEntry): BrowserTabState {
    const wc = tab.view.webContents
    return {
      ...tab.state,
      url: wc.getURL() || tab.state.url,
      title: tab.state.title || wc.getTitle() || 'New tab',
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward()
    }
  }

  snapshot(): BrowserSnapshot {
    const tabs = this.tabOrder
      .map((id) => this.tabs.get(id))
      .filter((tab): tab is TabEntry => Boolean(tab))
      .map((tab) => this.tabState(tab))
    return {
      tabs,
      activeTabId: this.activeTabId,
      downloads: this.downloads,
      recording: {
        active: Boolean(this.activeRecording),
        startedAt: this.activeRecording?.startedAt ?? null,
        eventCount: this.activeRecording?.events.length ?? 0
      },
      rules: this.rules,
      blocked: this.blocked,
      enterpriseAllowlist: resolveUrlAllowlist()
    }
  }

  private record(event: Omit<BrowserRecordingEvent, 'at'>): void {
    if (!this.activeRecording) return
    if (this.activeRecording.events.length >= MAX_RECORDING_EVENTS) return
    this.activeRecording.events.push({ at: Date.now(), ...event })
  }

  private decide(url: string): { allowed: boolean; url?: string; reason?: string } {
    if (url === 'about:blank') return { allowed: true, url }
    const decision = checkNavigation(url, this.rules, resolveUrlAllowlist())
    if (!decision.allowed) {
      this.blocked = {
        url: decision.url ?? url,
        reason: decision.reason ?? 'Blocked by navigation rules.',
        at: Date.now()
      }
      this.record({ kind: 'blocked', url: this.blocked.url, detail: this.blocked.reason })
      this.send({ type: 'notice', message: this.blocked.reason })
      this.emitState()
    }
    return decision
  }

  private addHistory(url: string, title: string, tabId: string): void {
    if (!/^https?:\/\//i.test(url)) return
    const existing = this.history[0]
    if (existing && existing.url === url && Date.now() - existing.visitedAt < 2000) return
    const item: BrowserHistoryItem = {
      id: `h-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`,
      url,
      title: title || url,
      visitedAt: Date.now()
    }
    this.history = [item, ...this.history.filter((entry) => entry.url !== url)].slice(0, MAX_HISTORY)
    void writeJson(join(browserDir(), 'history.json'), this.history)
    void tabId
  }

  private wireTab(tab: TabEntry): void {
    const wc = tab.view.webContents
    const tabId = tab.state.id

    const isAllowed = (url: string): boolean => {
      const decision = this.decide(url)
      return decision.allowed
    }

    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowed(url)) {
        void this.newTab(url)
      }
      return { action: 'deny' }
    })

    wc.on('will-navigate', (event, url) => {
      if (!isAllowed(url)) event.preventDefault()
    })
    wc.on('will-redirect', (event, url) => {
      if (!isAllowed(url)) event.preventDefault()
    })

    wc.on('did-start-loading', () => {
      tab.state.loading = true
      tab.state.error = undefined
      this.emitState()
    })
    wc.on('did-stop-loading', () => {
      tab.state.loading = false
      this.emitState()
    })
    wc.on('did-navigate', (_event, url) => {
      tab.state.url = url
      tab.state.error = undefined
      this.blocked = null
      const title = wc.getTitle()
      tab.state.title = title || url
      this.addHistory(url, tab.state.title, tabId)
      this.record({ kind: 'navigate', url, title: tab.state.title })
      this.emitState()
    })
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      tab.state.url = url
      this.emitState()
    })
    wc.on('page-title-updated', (_event, title) => {
      tab.state.title = title || tab.state.url
      this.record({ kind: 'title', url: tab.state.url, title: tab.state.title })
      this.emitState()
    })
    wc.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      tab.state.error = `${description || 'Load failed'} (${code})`
      tab.state.url = validatedUrl || tab.state.url
      this.emitState()
    })
    wc.on('found-in-page', (_event, result) => {
      const payload: BrowserFindResult = {
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate
      }
      this.send({ type: 'find', result: payload })
    })
    wc.on('render-process-gone', (_event, details) => {
      tab.state.error = `Page renderer stopped (${details.reason}). Reload to try again.`
      this.emitState()
    })
    wc.on('context-menu', (_event, params) => {
      if (!params.isEditable && !params.selectionText) return
      logLine('browser', `context menu requested on ${params.pageURL}`)
    })
  }

  private attachActive(): void {
    const win = this.window()
    const tab = this.activeTabId ? this.tabs.get(this.activeTabId) : null
    const wantView =
      this.visible && tab && this.bounds.width > 0 && this.bounds.height > 0 ? tab.view : null
    if (this.attachedView === wantView) {
      if (wantView) {
        try {
          wantView.setBounds(this.bounds)
        } catch {
          /* view not ready */
        }
      }
      return
    }
    if (this.attachedView && win) {
      try {
        win.contentView.removeChildView(this.attachedView)
      } catch {
        /* already detached */
      }
      this.attachedView = null
    }
    if (wantView && win) {
      try {
        win.contentView.addChildView(wantView)
        wantView.setBounds(this.bounds)
        this.attachedView = wantView
      } catch {
        this.attachedView = null
      }
    }
  }

  setBounds(input: unknown): void {
    const record = (input ?? {}) as Record<string, unknown>
    const toInt = (value: unknown): number => {
      const number = Number(value)
      return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0
    }
    const win = this.window()
    const maxWidth = win ? win.getContentBounds().width : 4000
    const maxHeight = win ? win.getContentBounds().height : 4000
    const x = Math.min(toInt(record.x), maxWidth)
    const y = Math.min(toInt(record.y), maxHeight)
    const width = Math.min(toInt(record.width), Math.max(0, maxWidth - x))
    const height = Math.min(toInt(record.height), Math.max(0, maxHeight - y))
    this.bounds = { x, y, width, height }
    this.visible = record.visible === true
    this.attachActive()
  }

  private blankTabState(id: string): BrowserTabState {
    return {
      id,
      url: 'about:blank',
      title: 'New tab',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      muted: false,
      zoom: 1
    }
  }

  private activate(id: string | null): void {
    if (id && !this.tabs.has(id)) return
    this.activeTabId = id
    this.attachActive()
    this.emitState()
  }

  async newTab(url?: unknown): Promise<BrowserSnapshot> {
    await this.ensureLoaded()
    if (!this.window()) return this.snapshot()
    const browserSession = this.ensureSession()
    const id = `tab-${Date.now().toString(36)}-${this.nextTabId++}`
    const view = new WebContentsView({
      webPreferences: {
        session: browserSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false
      }
    })
    view.setBackgroundColor(BROWSER_BACKGROUND)
    const tab: TabEntry = {
      state: this.blankTabState(id),
      view,
      historyStack: [],
      historyIndex: -1
    }
    this.wireTab(tab)
    this.tabs.set(id, tab)
    this.tabOrder.push(id)
    this.activeTabId = id
    this.record({ kind: 'tab', detail: 'open' })
    this.attachActive()
    this.emitState()
    const raw = typeof url === 'string' && url.trim() ? url.trim() : null
    if (raw) {
      if (raw === 'about:blank') {
        await view.webContents.loadURL(raw).catch(() => undefined)
      } else {
        this.navigate(raw, id)
      }
    } else {
      await view.webContents.loadURL(DEFAULT_URL).catch(() => undefined)
    }
    return this.snapshot()
  }

  closeTab(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.attachedView === tab.view) {
      const win = this.window()
      if (win) {
        try {
          win.contentView.removeChildView(tab.view)
        } catch {
          /* ignore */
        }
      }
      this.attachedView = null
    }
    this.tabs.delete(id)
    this.tabOrder = this.tabOrder.filter((item) => item !== id)
    this.record({ kind: 'tab', detail: 'close' })
    try {
      tab.view.webContents.close()
    } catch {
      /* ignore */
    }
    if (this.activeTabId === id) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] ?? null
    }
    this.attachActive()
    this.emitState()
  }

  activateTab(id: string): void {
    this.activate(id)
  }

  navigate(rawUrl: unknown, tabId?: unknown): boolean {
    const targetId =
      typeof tabId === 'string' && this.tabs.has(tabId) ? tabId : this.activeTabId
    if (!targetId) return false
    const tab = this.tabs.get(targetId)
    if (!tab) return false
    const url = String(rawUrl ?? '').trim()
    if (!url) return false
    if (url === 'about:blank') {
      void tab.view.webContents.loadURL(url).catch(() => undefined)
      return true
    }
    const decision = this.decide(url)
    if (!decision.allowed || !decision.url) {
      this.emitState()
      return false
    }
    this.blocked = null
    tab.state.url = decision.url
    tab.state.loading = true
    this.emitState()
    void tab.view.webContents.loadURL(decision.url).catch((error) => {
      tab.state.loading = false
      tab.state.error = error instanceof Error ? error.message : String(error)
      this.emitState()
    })
    return true
  }

  private activeTab(): TabEntry | null {
    return this.activeTabId ? this.tabs.get(this.activeTabId) ?? null : null
  }

  async chatOpen(url: string): Promise<string> {
    await this.ensureLoaded()
    const decision = this.decide(url)
    if (!decision.allowed || !decision.url) {
      this.emitState()
      throw new Error(decision.reason || `Blocked by browser navigation rules: ${url}`)
    }
    let tab = this.activeTab()
    if (!tab) {
      await this.newTab(decision.url)
      tab = this.activeTab()
    } else {
      this.blocked = null
      tab.state.url = decision.url
      tab.state.loading = true
      this.emitState()
      await Promise.race([
        tab.view.webContents.loadURL(decision.url).catch(() => undefined),
        new Promise((resolveDelay) => setTimeout(resolveDelay, CHAT_LOAD_TIMEOUT_MS))
      ])
    }
    if (!tab) throw new Error('The browser panel has no active tab.')
    await this.waitForChatLoad(tab)
    const wc = tab.view.webContents
    const page = await this.readPageForChat(wc)
    return `Opened ${wc.getURL() || decision.url} (${page.title || 'untitled'})\n\n${page.text}`
  }

  async chatRead(): Promise<string> {
    const tab = this.activeTab()
    if (!tab) throw new Error('No page is open in the browser panel. Use browser_open first.')
    const wc = tab.view.webContents
    const page = await this.readPageForChat(wc)
    return `Page ${wc.getURL() || tab.state.url} (${page.title || 'untitled'})\n\n${page.text}`
  }

  private async waitForChatLoad(tab: TabEntry): Promise<void> {
    const wc = tab.view.webContents
    const deadline = Date.now() + CHAT_LOAD_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (!wc.isLoading()) break
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 150))
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
  }

  private async readPageForChat(
    wc: Electron.WebContents
  ): Promise<{ title: string; text: string }> {
    try {
      const result = (await wc.executeJavaScript(
        `(() => {
          const title = document.title || '';
          const body = document.body ? document.body.innerText : '';
          return { title, text: String(body || '').replace(/\\s+\\n/g, '\\n').trim().slice(0, ${MAX_PAGE_TEXT_CHARS}) };
        })()`,
        true
      )) as { title?: unknown; text?: unknown } | null
      const title = typeof result?.title === 'string' ? result.title : wc.getTitle() || ''
      const text = typeof result?.text === 'string' ? result.text : ''
      return { title, text: text || '(the page has no visible text)' }
    } catch (error) {
      throw new Error(
        `Could not read the browser page: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  back(): void {
    const tab = this.activeTab()
    if (tab && tab.view.webContents.navigationHistory.canGoBack()) {
      tab.view.webContents.navigationHistory.goBack()
    }
  }

  forward(): void {
    const tab = this.activeTab()
    if (tab && tab.view.webContents.navigationHistory.canGoForward()) {
      tab.view.webContents.navigationHistory.goForward()
    }
  }

  reload(hard: unknown): void {
    const tab = this.activeTab()
    if (!tab) return
    if (hard === true) tab.view.webContents.reloadIgnoringCache()
    else tab.view.webContents.reload()
  }

  stop(): void {
    this.activeTab()?.view.webContents.stop()
  }

  find(text: unknown, options?: unknown): void {
    const tab = this.activeTab()
    const query = String(text ?? '')
    if (!tab) return
    if (!query) {
      tab.view.webContents.stopFindInPage('clearSelection')
      return
    }
    const opts = (options ?? {}) as { forward?: unknown; findNext?: unknown }
    try {
      tab.view.webContents.findInPage(query, {
        forward: opts.forward !== false,
        findNext: opts.findNext === true
      })
    } catch {
      /* page is navigating */
    }
  }

  stopFind(): void {
    this.activeTab()?.view.webContents.stopFindInPage('clearSelection')
  }

  setMuted(muted: unknown): void {
    const tab = this.activeTab()
    if (!tab) return
    tab.state.muted = muted === true
    tab.view.webContents.setAudioMuted(tab.state.muted)
    this.emitState()
  }

  setZoom(factor: unknown): void {
    const tab = this.activeTab()
    if (!tab) return
    const numeric = Number(factor)
    const clamped = Number.isFinite(numeric) ? Math.min(3, Math.max(0.4, Math.round(numeric * 100) / 100)) : 1
    tab.state.zoom = clamped
    tab.view.webContents.setZoomFactor(clamped)
    this.emitState()
  }

  getHistory(): BrowserHistoryItem[] {
    return this.history
  }

  clearHistory(): void {
    this.history = []
    void writeJson(join(browserDir(), 'history.json'), this.history)
    this.emitState()
  }

  getDownloads(): BrowserDownloadInfo[] {
    return this.downloads
  }

  clearDownloads(): void {
    this.downloads = this.downloads.filter((item) => item.state === 'progressing')
    this.emitState()
  }

  revealDownload(id: unknown): boolean {
    const item = this.downloads.find((entry) => entry.id === id)
    if (!item) return false
    shell.showItemInFolder(item.savePath)
    return true
  }

  async cookies(url: unknown): Promise<BrowserCookieInfo> {
    const target = String(url ?? '')
    let host = ''
    try {
      host = new URL(target).hostname
    } catch {
      host = ''
    }
    const browserSession = this.ensureSession()
    let names: string[] = []
    try {
      const list = host
        ? await browserSession.cookies.get({ url: target })
        : await browserSession.cookies.get({})
      names = [...new Set(list.map((cookie) => cookie.name))].slice(0, 40)
    } catch {
      names = []
    }
    return { url: target, host, count: names.length, names }
  }

  async clearCookies(url: unknown): Promise<void> {
    const browserSession = this.ensureSession()
    const target = typeof url === 'string' && url ? url : undefined
    try {
      if (target) {
        const origin = new URL(target).origin
        await browserSession.clearStorageData({
          origin,
          storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'filesystem']
        })
      } else {
        await browserSession.clearStorageData({
          storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers', 'filesystem']
        })
      }
    } catch {
      /* ignore */
    }
    if (this.activeTabId) {
      try {
        this.activeTab()?.view.webContents.reload()
      } catch {
        /* ignore */
      }
    }
    this.emitState()
  }

  async clearCache(): Promise<void> {
    try {
      await this.ensureSession().clearCache()
    } catch {
      /* ignore */
    }
    this.emitState()
  }

  async saveRules(input: unknown): Promise<BrowserSiteRules> {
    await this.ensureLoaded()
    const record = (input ?? {}) as { allow?: unknown; deny?: unknown }
    this.rules = {
      allow: normalizeSiteRules(record.allow),
      deny: normalizeSiteRules(record.deny)
    }
    await writeJson(join(browserDir(), 'rules.json'), this.rules)
    this.emitState()
    return this.rules
  }

  startRecording(): void {
    if (this.activeRecording) return
    this.activeRecording = { startedAt: Date.now(), events: [] }
    this.record({ kind: 'tab', detail: `recording started (${this.activeTabId ?? 'no tab'})` })
    this.emitState()
  }

  async stopRecording(): Promise<BrowserRecordingDetail | null> {
    const active = this.activeRecording
    if (!active) return null
    this.activeRecording = null
    const id = `rec-${active.startedAt.toString(36)}-${randomBytes(2).toString('hex')}`
    const events = active.events
    const detail: StoredRecording = {
      id,
      startedAt: active.startedAt,
      endedAt: Date.now(),
      eventCount: events.length,
      urlCount: new Set(events.map((event) => event.url).filter(Boolean)).size,
      events
    }
    this.recordings = [detail, ...this.recordings].slice(0, MAX_RECORDINGS)
    await writeJson(join(browserDir(), 'recordings.json'), this.recordings)
    this.emitState()
    return detail
  }

  private recordingSummaries(): BrowserRecordingSummary[] {
    const summaries: BrowserRecordingSummary[] = this.recordings.map((item) => ({
      id: item.id,
      startedAt: item.startedAt,
      endedAt: item.endedAt,
      eventCount: item.eventCount,
      urlCount: item.urlCount
    }))
    if (this.activeRecording) {
      summaries.unshift({
        id: 'active',
        startedAt: this.activeRecording.startedAt,
        endedAt: null,
        eventCount: this.activeRecording.events.length,
        urlCount: new Set(this.activeRecording.events.map((event) => event.url).filter(Boolean)).size
      })
    }
    return summaries
  }

  listRecordings(): BrowserRecordingSummary[] {
    return this.recordingSummaries()
  }

  getRecording(id: unknown): BrowserRecordingDetail | null {
    if (id === 'active' && this.activeRecording) {
      const events = this.activeRecording.events
      return {
        id: 'active',
        startedAt: this.activeRecording.startedAt,
        endedAt: null,
        eventCount: events.length,
        urlCount: new Set(events.map((event) => event.url).filter(Boolean)).size,
        events
      }
    }
    return this.recordings.find((item) => item.id === id) ?? null
  }

  async deleteRecording(id: unknown): Promise<void> {
    this.recordings = this.recordings.filter((item) => item.id !== id)
    await writeJson(join(browserDir(), 'recordings.json'), this.recordings)
    this.emitState()
  }

  dispose(): void {
    for (const tab of this.tabs.values()) {
      try {
        tab.view.webContents.close()
      } catch {
        /* ignore */
      }
    }
    this.tabs.clear()
    this.tabOrder = []
    this.activeTabId = null
    this.attachedView = null
  }
}
