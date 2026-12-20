import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import {
  app,
  session,
  shell,
  WebContentsView,
  type BrowserWindow,
  type NativeImage,
  type Session
} from 'electron'
import { IPC } from '../shared/ipc'
import {
  checkNavigation,
  normalizeSiteRules,
  type BrowserSiteRules
} from '../shared/urlPolicy'
import type {
  AcceptanceWalkthrough,
  BrowserCookieInfo,
  BrowserDiagnostics,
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
import {
  MAX_WALKTHROUGH_FRAMES,
  WALKTHROUGH_MARKDOWN_NAME,
  buildAcceptanceWalkthrough,
  buildWalkthroughMarkdown,
  frameFileName,
  isSafeRecordingId,
  normalizeWalkthroughRequirements,
  walkthroughFrames
} from '../shared/walkthroughCore.ts'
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
  console: ConsoleEntry[]
  network: NetworkEntry[]
}

interface ConsoleEntry {
  at: number
  level: string
  message: string
  source?: string
  line?: number
}

interface NetworkEntry {
  id: number
  method: string
  url: string
  resourceType: string
  status?: number
  error?: string
  startedAt: number
  durationMs?: number
}

const MAX_CONSOLE_ENTRIES = 300
const MAX_NETWORK_ENTRIES = 300

function normalizeConsoleLevel(level: unknown): string {
  if (typeof level === 'number') {
    return ['debug', 'info', 'warning', 'error'][level] ?? 'log'
  }
  const text = String(level ?? '').toLowerCase()
  if (text === 'warn') return 'warning'
  if (text === 'verbose' || text === 'log') return 'debug'
  if (text === 'info' || text === 'warning' || text === 'error') return text
  return text || 'log'
}

const PAGE_HELPERS = `
  const norm = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
  const lower = (value) => norm(value).toLowerCase();
  const visible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const labelOf = (el) => norm([
    el.getAttribute ? el.getAttribute('aria-label') : '',
    el.getAttribute ? el.getAttribute('title') : '',
    el.getAttribute ? el.getAttribute('placeholder') : '',
    el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? el.value : '',
    el.innerText,
    el.textContent
  ].filter(Boolean).join(' ')).slice(0, 160);
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const label = labelOf(el);
    return tag + id + (label ? ' "' + label.slice(0, 80) + '"' : '');
  };
  const find = (selector, text) => {
    if (selector) {
      let el = null;
      try { el = document.querySelector(selector); } catch (err) { throw new Error('Invalid CSS selector: ' + selector); }
      if (!el) throw new Error('No element matches selector ' + selector + '.');
      return el;
    }
    const needle = lower(text);
    if (!needle) throw new Error('Provide a selector or visible text for the element.');
    const interactiveSelector = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="menuitem"],[onclick],[contenteditable="true"],label';
    let matches = Array.from(document.querySelectorAll(interactiveSelector)).filter((el) => visible(el) && lower(labelOf(el)).includes(needle));
    if (!matches.length) {
      matches = Array.from(document.querySelectorAll('body *')).filter((el) => visible(el) && lower(labelOf(el)).includes(needle));
    }
    if (!matches.length) throw new Error('No visible element matches text "' + text + '".');
    matches.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return ar.width * ar.height - br.width * br.height;
    });
    const target = matches[0];
    const clickable = target.closest('a,button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="menuitem"],[onclick],label');
    return clickable && visible(clickable) ? clickable : target;
  };
  const setValue = (el, value) => {
    el.focus();
    if (el.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (setter && setter.set) setter.set.call(el, value); else el.value = value;
    } else if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      if (setter && setter.set) setter.set.call(el, value); else el.value = value;
    } else if (el.isContentEditable) {
      el.textContent = value;
    } else {
      throw new Error('Element ' + describe(el) + ' is not an editable input, textarea or contenteditable.');
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
`

interface StoredRecording extends BrowserRecordingDetail {}

interface ActiveRecording {
  id: string
  startedAt: number
  root: string | null
  requirements: string[]
  events: BrowserRecordingEvent[]
  frameIndex: number
  frameQueue: Promise<void>
}

function sameRootPath(a: string, b: string): boolean {
  const left = resolve(a)
  const right = resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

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

const reservedDownloadPaths = new Set<string>()

function safeDownloadName(filename: string): string {
  let name = basename(String(filename || 'download').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!name || name === '.' || name === '..') name = 'download'
  const rawExt = extname(name)
  const ext = /^\.[A-Za-z0-9]{1,12}$/.test(rawExt) ? rawExt : ''
  let stem = ext ? name.slice(0, -ext.length) : name
  stem = stem.replace(/[. ]+$/g, '') || 'download'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem = `_${stem}`
  return `${stem.slice(0, 120)}${ext}`
}

function uniqueDownloadPath(filename: string): string {
  const dir = app.getPath('downloads')
  const safe = safeDownloadName(filename)
  const ext = extname(safe)
  const stem = ext ? safe.slice(0, -ext.length) : safe
  for (let index = 0; index < 10_000; index += 1) {
    const candidate = join(dir, `${stem}${index ? ` (${index})` : ''}${ext}`)
    if (existsSync(candidate) || reservedDownloadPaths.has(candidate)) continue
    reservedDownloadPaths.add(candidate)
    return candidate
  }
  const fallback = join(dir, `${stem}-${Date.now()}${ext}`)
  reservedDownloadPaths.add(fallback)
  return fallback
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
  private activeRecording: ActiveRecording | null = null
  private blocked: BrowserSnapshot['blocked'] = null
  private findListenerAttached = new WeakSet<WebContentsView['webContents']>()
  private loading: Promise<void> | null = null

  constructor(getWindow: () => BrowserWindow | null) {
    this.getWindow = getWindow
  }

  private ensureLoaded(): Promise<void> {
    if (!this.loading) {
      this.loading = (async () => {
        const dir = browserDir()
        const [history, rules, recordings] = await Promise.all([
          readJson<BrowserHistoryItem[]>(join(dir, 'history.json'), []),
          readJson<BrowserSiteRules>(join(dir, 'rules.json'), { allow: [], deny: [] }),
          readJson<StoredRecording[]>(join(dir, 'recordings.json'), [])
        ])
        // Keep entries recorded or saved while the initial read was in flight.
        const mergeById = <T extends { id: string }>(current: T[], loaded: T[], limit: number): T[] => {
          const seen = new Set(current.map((item) => item.id))
          return [...current, ...loaded.filter((item) => !seen.has(item.id))].slice(0, limit)
        }
        this.history = mergeById(
          this.history,
          Array.isArray(history) ? history.slice(0, MAX_HISTORY) : [],
          MAX_HISTORY
        )
        this.rules = {
          allow: normalizeSiteRules(rules?.allow),
          deny: normalizeSiteRules(rules?.deny)
        }
        this.recordings = mergeById(
          this.recordings,
          Array.isArray(recordings) ? recordings.slice(0, MAX_RECORDINGS) : [],
          MAX_RECORDINGS
        )
      })().catch(() => undefined)
    }
    return this.loading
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
    const tabFor = (webContentsId: number | undefined): TabEntry | null => {
      if (typeof webContentsId !== 'number') return null
      for (const tab of this.tabs.values()) {
        if (tab.view.webContents.id === webContentsId) return tab
      }
      return null
    }
    const requestFilter = { urls: ['http://*/*', 'https://*/*'] }
    browserSession.webRequest.onBeforeRequest(requestFilter, (details, callback) => {
      const tab = tabFor(details.webContentsId)
      if (tab) {
        const entry: NetworkEntry = {
          id: details.id,
          method: details.method || 'GET',
          url: details.url,
          resourceType: details.resourceType || 'other',
          startedAt: Date.now()
        }
        tab.network.push(entry)
        if (tab.network.length > MAX_NETWORK_ENTRIES) tab.network.shift()
      }
      callback({})
    })
    browserSession.webRequest.onCompleted(requestFilter, (details) => {
      const tab = tabFor(details.webContentsId)
      if (!tab) return
      const entry = tab.network.find((item) => item.id === details.id)
      if (entry) {
        entry.status = details.statusCode
        entry.durationMs = Math.max(0, Date.now() - entry.startedAt)
      }
    })
    browserSession.webRequest.onErrorOccurred(requestFilter, (details) => {
      const tab = tabFor(details.webContentsId)
      if (!tab) return
      const entry = tab.network.find((item) => item.id === details.id)
      if (entry) {
        entry.error = details.error || 'request failed'
        entry.durationMs = Math.max(0, Date.now() - entry.startedAt)
      }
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

  private tabDiagnostics(tab: TabEntry): BrowserDiagnostics {
    let consoleErrors = 0
    let consoleWarnings = 0
    for (const entry of tab.console) {
      if (entry.level === 'error') consoleErrors += 1
      else if (entry.level === 'warning') consoleWarnings += 1
    }
    let networkFailures = 0
    for (const entry of tab.network) {
      if (entry.error || (entry.status !== undefined && entry.status >= 400)) networkFailures += 1
    }
    return {
      consoleErrors,
      consoleWarnings,
      networkRequests: tab.network.length,
      networkFailures
    }
  }

  async mayaObservation(): Promise<string> {
    const snap = this.snapshot()
    if (!snap.tabs.length) return 'Browser panel: no tabs are open.'
    const active = snap.tabs.find((tab) => tab.id === snap.activeTabId) ?? snap.tabs[0]
    const lines: string[] = [
      `Browser panel: ${snap.tabs.length} tab${snap.tabs.length === 1 ? '' : 's'} open. Active tab: "${active.title || 'untitled'}" — ${active.url || 'about:blank'}${active.loading ? ' (loading)' : ''}${active.error ? ` (load error: ${active.error})` : ''}.`
    ]
    const entry = this.activeTab()
    if (entry) {
      const errors = entry.console.filter((item) => item.level === 'error')
      const warnings = entry.console.filter((item) => item.level === 'warning')
      lines.push(
        `Console on active tab: ${errors.length} error(s), ${warnings.length} warning(s), ${entry.console.length} total message(s).`
      )
      for (const item of errors.slice(-5)) {
        lines.push(`  console error: ${item.message.replace(/\s+/g, ' ').slice(0, 300)}`)
      }
      for (const item of warnings.slice(-3)) {
        lines.push(`  console warning: ${item.message.replace(/\s+/g, ' ').slice(0, 240)}`)
      }
      const failures = entry.network.filter(
        (item) => item.error || (item.status !== undefined && item.status >= 400)
      )
      lines.push(
        `Network on active tab: ${entry.network.length} request(s), ${failures.length} failed or 4xx/5xx.`
      )
      for (const item of failures.slice(-5)) {
        const status = item.error ? `ERR(${item.error})` : String(item.status)
        lines.push(`  network failure: ${item.method} ${status} ${item.resourceType} ${item.url.slice(0, 240)}`)
      }
      const wc = entry.view.webContents
      if (!wc.isDestroyed()) {
        try {
          const page = await Promise.race([
            this.readPageForChat(wc),
            new Promise<null>((resolveDelay) => setTimeout(() => resolveDelay(null), 1_200))
          ])
          if (page?.text) {
            lines.push(`Active page text excerpt: ${page.text.replace(/\s+/g, ' ').slice(0, 900)}`)
          }
        } catch {
          // page may be navigating or blocked
        }
      }
    }
    if (snap.recording.active) {
      lines.push(`Walkthrough recording: active, ${snap.recording.eventCount} event(s) captured.`)
    }
    if (snap.blocked) {
      lines.push(`Blocked navigation: ${snap.blocked.url} (${snap.blocked.reason})`)
    }
    if (snap.downloads.length) {
      const recent = snap.downloads
        .slice(0, 3)
        .map((item) => `${item.filename} [${item.state}]`)
        .join(', ')
      lines.push(`Downloads: ${snap.downloads.length} recent (${recent}).`)
    }
    return lines.join('\n')
  }

  snapshot(): BrowserSnapshot {
    const tabs = this.tabOrder
      .map((id) => this.tabs.get(id))
      .filter((tab): tab is TabEntry => Boolean(tab))
      .map((tab) => this.tabState(tab))
    const active = this.activeTab()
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
      enterpriseAllowlist: resolveUrlAllowlist(),
      diagnostics: active ? this.tabDiagnostics(active) : undefined
    }
  }

  private record(event: Omit<BrowserRecordingEvent, 'at'>): BrowserRecordingEvent | null {
    if (!this.activeRecording) return null
    if (this.activeRecording.events.length >= MAX_RECORDING_EVENTS) return null
    const entry: BrowserRecordingEvent = { at: Date.now(), ...event }
    this.activeRecording.events.push(entry)
    return entry
  }

  private walkthroughDir(root: string, id: string): string | null {
    if (!isSafeRecordingId(id)) return null
    const base = resolve(root)
    const dir = resolve(base, '.smartide', 'artifacts', 'walkthroughs', id)
    if (!dir.startsWith(base + sep)) return null
    return dir
  }

  private scheduleAutoFrame(event: BrowserRecordingEvent | null, tab: TabEntry): Promise<void> {
    const active = this.activeRecording
    if (!event || !active || !active.root) return Promise.resolve()
    if (event.artifact) return Promise.resolve()
    if (event.kind !== 'action' && event.kind !== 'navigate') return Promise.resolve()
    if (active.frameIndex >= MAX_WALKTHROUGH_FRAMES) return Promise.resolve()
    const slot = active.frameIndex + 1
    active.frameIndex = slot
    const root = active.root
    const id = active.id
    const kind = event.kind
    const task = active.frameQueue.then(async () => {
      try {
        if (kind === 'navigate') {
          const wc = tab.view.webContents
          const deadline = Date.now() + 1500
          while (!wc.isDestroyed() && wc.isLoading() && Date.now() < deadline) {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 120))
          }
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 120))
        }
        const target = this.activeTab() ?? tab
        if (!target || target.view.webContents.isDestroyed()) return
        const image = await this.captureTab(target)
        const png = image.toPNG()
        if (!png.length) return
        const dir = this.walkthroughDir(root, id)
        if (!dir) return
        await mkdir(dir, { recursive: true })
        const name = frameFileName(slot, kind)
        const file = join(dir, name)
        await writeFile(file, png)
        const meta = {
          caption: event.detail || event.title || kind + ' frame',
          title: event.title || '',
          url: event.url || '',
          kind,
          capturedAt: Date.now()
        }
        await writeFile(join(dir, name.replace(/\.png$/i, '.json')), JSON.stringify(meta, null, 2), 'utf8')
        if (!event.artifact) event.artifact = file
      } catch {
        /* walkthrough frames are best effort */
      }
    })
    active.frameQueue = task.catch(() => undefined)
    return task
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

    wc.on('did-start-navigation' as any, ((_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame === true && !isInPlace) {
        tab.network = []
        tab.console = []
      }
    }) as (...args: any[]) => void)
    ;(wc as unknown as { on: (event: string, listener: (...args: any[]) => void) => void }).on(
      'console-message',
      (...args: any[]) => {
        const second = args[1]
        let rawLevel: unknown = second
        let message = ''
        let source = ''
        let line = 0
        if (second && typeof second === 'object') {
          rawLevel = second.level
          message = String(second.message ?? '')
          source = String(second.sourceId ?? second.source ?? '')
          line = Number(second.lineNumber ?? second.line ?? 0)
        } else {
          message = String(args[2] ?? '')
          line = Number(args[3] ?? 0)
          source = String(args[4] ?? '')
        }
        if (!message) return
        tab.console.push({
          at: Date.now(),
          level: normalizeConsoleLevel(rawLevel),
          message: message.slice(0, 2_000),
          source: source || undefined,
          line: Number.isFinite(line) ? line : undefined
        })
        if (tab.console.length > MAX_CONSOLE_ENTRIES) tab.console.shift()
      }
    )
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
      const navigateEvent = this.record({ kind: 'navigate', url, title: tab.state.title })
      void this.scheduleAutoFrame(navigateEvent, tab)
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
      historyIndex: -1,
      console: [],
      network: []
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

  private activeTabOrThrow(): TabEntry {
    const tab = this.activeTab()
    if (!tab) throw new Error('No page is open in the browser panel. Use browser_open first.')
    return tab
  }

  private async runPageScript<T>(
    wc: Electron.WebContents,
    arg: unknown,
    body: string
  ): Promise<T> {
    const script = `(() => {${PAGE_HELPERS}
      const arg = ${JSON.stringify(arg)};
      ${body}
    })()`
    try {
      return (await wc.executeJavaScript(script, true)) as T
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      throw new Error(raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, ''))
    }
  }

  private async settleAfterAction(tab: TabEntry): Promise<void> {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 180))
    await this.waitForChatLoad(tab)
    const current = this.activeTab()
    if (current && current !== tab) await this.waitForChatLoad(current)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  }

  private async actionSummary(tab: TabEntry, prefix: string, limit = 3200): Promise<string> {
    const current = this.activeTab() ?? tab
    const wc = current.view.webContents
    const page = await this.readPageForChat(wc)
    const text =
      page.text.length > limit ? `${page.text.slice(0, limit)}…` : page.text
    return `${prefix}\n\nPage ${wc.getURL() || current.state.url} (${page.title || 'untitled'})\n${text}`
  }

  private normalizeModifiers(raw: unknown): Array<'control' | 'shift' | 'alt' | 'meta'> {
    const allowed = ['control', 'shift', 'alt', 'meta'] as const
    const input = Array.isArray(raw)
      ? raw
      : typeof raw === 'string'
        ? raw.split(/[\s,+]+/)
        : []
    const out: Array<'control' | 'shift' | 'alt' | 'meta'> = []
    for (const item of input) {
      const key = String(item).toLowerCase().trim()
      const mapped =
        key === 'ctrl' || key === 'control'
          ? 'control'
          : key === 'cmd' || key === 'command' || key === 'meta'
            ? 'meta'
            : key === 'alt' || key === 'option'
              ? 'alt'
              : key === 'shift'
                ? 'shift'
                : null
      if (mapped && (allowed as readonly string[]).includes(mapped) && !out.includes(mapped)) {
        out.push(mapped)
      }
    }
    return out
  }

  private sendKey(
    wc: Electron.WebContents,
    rawKey: string,
    modifiers: Array<'control' | 'shift' | 'alt' | 'meta'>
  ): void {
    const keyMap: Record<string, string> = {
      enter: 'Enter',
      return: 'Enter',
      tab: 'Tab',
      esc: 'Escape',
      escape: 'Escape',
      space: 'Space',
      backspace: 'Backspace',
      delete: 'Delete',
      up: 'Up',
      arrowup: 'Up',
      down: 'Down',
      arrowdown: 'Down',
      left: 'Left',
      arrowleft: 'Left',
      right: 'Right',
      arrowright: 'Right',
      home: 'Home',
      end: 'End',
      pageup: 'PageUp',
      pagedown: 'PageDown'
    }
    const lowerKey = rawKey.toLowerCase()
    const keyCode = rawKey.length === 1 ? rawKey : keyMap[lowerKey] ?? rawKey
    wc.focus()
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    if (keyCode.length === 1) {
      wc.sendInputEvent({ type: 'char', keyCode, modifiers })
    }
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }

  async chatClick(input: { selector?: unknown; text?: unknown }): Promise<string> {
    const tab = this.activeTabOrThrow()
    const wc = tab.view.webContents
    const preUrl = wc.getURL() || tab.state.url
    const preTitle = wc.getTitle() || tab.state.title
    const downloadsBefore = this.downloads.length
    const result = await this.runPageScript<{ label: string; href?: string }>(
      wc,
      { selector: typeof input.selector === 'string' ? input.selector.trim() : '', text: typeof input.text === 'string' ? input.text.trim() : '' },
      `const el = find(arg.selector, arg.text);
       el.scrollIntoView({ block: 'center', inline: 'center' });
       const label = describe(el);
       const href = el.href || (el.getAttribute ? el.getAttribute('href') || '' : '');
       if (el.focus) { try { el.focus(); } catch (err) {} }
       el.click();
       return { label, href };`
    )
    const actionEvent = this.record({
      kind: 'action',
      url: preUrl,
      title: preTitle || undefined,
      detail: `click ${result.label}${result.href ? ` -> ${String(result.href).slice(0, 160)}` : ''}`
    })
    await this.settleAfterAction(tab)
    await this.scheduleAutoFrame(actionEvent, tab)
    const newDownloads = this.downloads.slice(0, Math.max(0, this.downloads.length - downloadsBefore))
    const downloadNote = newDownloads.length
      ? `\nDownload${newDownloads.length === 1 ? '' : 's'}: ${newDownloads
          .map((item) => `${item.filename} (${item.state})`)
          .join(', ')}`
      : ''
    return this.actionSummary(
      tab,
      `Clicked ${result.label}${result.href ? ` (${String(result.href).slice(0, 200)})` : ''}${downloadNote}`
    )
  }

  async chatType(input: {
    selector?: unknown
    text?: unknown
    submit?: unknown
  }): Promise<string> {
    const tab = this.activeTabOrThrow()
    const wc = tab.view.webContents
    const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
    if (!selector) throw new Error('browser_type requires a CSS selector for the input element.')
    const text = typeof input.text === 'string' ? input.text : String(input.text ?? '')
    const result = await this.runPageScript<{ label: string }>(
      wc,
      { selector, text },
      `const el = find(arg.selector, '');
       setValue(el, arg.text);
       return { label: describe(el) };`
    )
    const preUrl = wc.getURL() || tab.state.url
    const actionEvent = this.record({
      kind: 'action',
      url: preUrl,
      title: wc.getTitle() || tab.state.title || undefined,
      detail: `type ${text.length} char(s) into ${result.label}`
    })
    if (input.submit === true) this.sendKey(wc, 'Enter', [])
    await this.settleAfterAction(tab)
    await this.scheduleAutoFrame(actionEvent, tab)
    return this.actionSummary(tab, `Typed ${text.length} character(s) into ${result.label}${input.submit === true ? ' and pressed Enter' : ''}`)
  }

  async chatPress(input: { key?: unknown; modifiers?: unknown }): Promise<string> {
    const tab = this.activeTabOrThrow()
    const wc = tab.view.webContents
    const key = typeof input.key === 'string' ? input.key.trim() : ''
    if (!key) throw new Error('A key is required for browser_press.')
    const modifiers = this.normalizeModifiers(input.modifiers)
    this.sendKey(wc, key, modifiers)
    const combo = `${modifiers.join('+')}${modifiers.length ? '+' : ''}${key}`
    const actionEvent = this.record({
      kind: 'action',
      url: wc.getURL() || tab.state.url,
      title: wc.getTitle() || tab.state.title || undefined,
      detail: `press ${combo}`
    })
    await this.settleAfterAction(tab)
    await this.scheduleAutoFrame(actionEvent, tab)
    return this.actionSummary(tab, `Pressed ${combo}`)
  }

  async chatScroll(input: {
    direction?: unknown
    amount?: unknown
    selector?: unknown
  }): Promise<string> {
    const tab = this.activeTabOrThrow()
    const wc = tab.view.webContents
    const direction = typeof input.direction === 'string' ? input.direction.toLowerCase() : ''
    const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
    const amountRaw = Number(input.amount)
    const amount = Number.isFinite(amountRaw) ? Math.max(0, Math.min(5000, Math.round(amountRaw))) : 600
    const result = await this.runPageScript<{
      mode: string
      scrollX: number
      scrollY: number
      scrollHeight: number
      innerHeight: number
      label?: string
    }>(
      wc,
      { direction, amount, selector },
      `if (arg.selector) {
         const el = find(arg.selector, '');
         el.scrollIntoView({ block: 'center', inline: 'nearest' });
         const r = el.getBoundingClientRect();
         return { mode: 'element', label: describe(el), scrollX: window.scrollX, scrollY: window.scrollY, scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight, top: r.top };
       }
       const dir = arg.direction || 'down';
       const amt = arg.amount || 600;
       if (dir === 'top') window.scrollTo(0, 0);
       else if (dir === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
       else if (dir === 'up') window.scrollBy(0, -amt);
       else if (dir === 'left') window.scrollBy(-amt, 0);
       else if (dir === 'right') window.scrollBy(amt, 0);
       else window.scrollBy(0, amt);
       return { mode: dir, scrollX: window.scrollX, scrollY: window.scrollY, scrollHeight: document.documentElement.scrollHeight, innerHeight: window.innerHeight };`
    )
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 180))
    const detail =
      result.mode === 'element'
        ? `scroll into view ${result.label ?? result.mode}`
        : `scroll ${result.mode} ${amount}px`
    const actionEvent = this.record({
      kind: 'action',
      url: wc.getURL() || tab.state.url,
      title: wc.getTitle() || tab.state.title || undefined,
      detail
    })
    await this.scheduleAutoFrame(actionEvent, tab)
    const atBottom = result.scrollY + result.innerHeight >= result.scrollHeight - 4
    return this.actionSummary(
      tab,
      `Scrolled ${result.mode === 'element' ? `${result.label ?? 'element'} into view` : `${result.mode} ${amount}px`} (scrollY=${Math.round(result.scrollY)}, page height=${Math.round(result.scrollHeight)}, ${atBottom ? 'at bottom' : 'not at bottom'})`,
      1600
    )
  }

  async chatSelect(input: {
    selector?: unknown
    text?: unknown
    value?: unknown
  }): Promise<string> {
    const tab = this.activeTabOrThrow()
    const wc = tab.view.webContents
    const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    const hasValue = input.value !== undefined && input.value !== null
    const value = hasValue ? String(input.value) : ''
    const result = await this.runPageScript<{ label: string; value: string; option: string }>(
      wc,
      { selector, text, hasValue, value },
      `const el = find(arg.selector, arg.text);
       if (el.tagName !== 'SELECT') throw new Error('Element ' + describe(el) + ' is not a <select> dropdown.');
       const options = Array.from(el.options);
       const wanted = arg.hasValue ? arg.value : arg.text;
       const needle = lower(wanted);
       const option = options.find((opt) => opt.value === wanted)
         || options.find((opt) => lower(opt.value) === needle)
         || options.find((opt) => lower(opt.textContent || '').includes(needle));
       if (!option) throw new Error('No option matches "' + wanted + '". Available: ' + options.map((opt) => opt.textContent || opt.value).join(', ').slice(0, 300));
       const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
       if (setter && setter.set) setter.set.call(el, option.value); else el.value = option.value;
       el.dispatchEvent(new Event('input', { bubbles: true }));
       el.dispatchEvent(new Event('change', { bubbles: true }));
       return { label: describe(el), value: option.value, option: norm(option.textContent || option.value) };`
    )
    const actionEvent = this.record({
      kind: 'action',
      url: wc.getURL() || tab.state.url,
      title: wc.getTitle() || tab.state.title || undefined,
      detail: `select ${result.option} in ${result.label}`
    })
    await this.settleAfterAction(tab)
    await this.scheduleAutoFrame(actionEvent, tab)
    return this.actionSummary(tab, `Selected "${result.option}" (value=${result.value}) in ${result.label}`)
  }

  chatDownloads(input?: { limit?: unknown }): string {
    const rawLimit = Number(input?.limit)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.round(rawLimit))) : 10
    const items = this.downloads.slice(0, limit)
    if (!items.length) return 'No downloads have been started in the browser panel.'
    const lines = items.map((item) => {
      const size = item.totalBytes > 0 ? `${item.receivedBytes}/${item.totalBytes}` : `${item.receivedBytes}`
      return `- ${item.filename} [${item.state}] ${size} bytes · ${item.url} · saved to ${item.savePath}`
    })
    return `Recent browser downloads (${items.length}):\n${lines.join('\n')}`
  }

  chatConsole(input?: { limit?: unknown; level?: unknown }): string {
    const tab = this.activeTabOrThrow()
    const rawLimit = Number(input?.limit)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.round(rawLimit))) : 50
    const levelFilter = typeof input?.level === 'string' ? input.level.toLowerCase().trim() : ''
    const wanted = levelFilter === 'warn' ? 'warning' : levelFilter
    const filtered = tab.console.filter((entry) => !wanted || wanted === 'all' || entry.level === wanted)
    const items = filtered.slice(-limit)
    if (!items.length) {
      return `No console messages captured for ${tab.view.webContents.getURL() || tab.state.url}${wanted && wanted !== 'all' ? ` at level ${wanted}` : ''}.`
    }
    const lines = items.map((entry) => {
      const where = entry.source ? ` (${entry.source.slice(0, 120)}${entry.line ? `:${entry.line}` : ''})` : ''
      return `[${entry.level}] ${entry.message}${where}`
    })
    return `Console for ${tab.view.webContents.getURL() || tab.state.url} (${items.length} of ${filtered.length}):\n${lines.join('\n')}`
  }

  chatNetwork(input?: { limit?: unknown; filter?: unknown }): string {
    const tab = this.activeTabOrThrow()
    const rawLimit = Number(input?.limit)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.round(rawLimit))) : 50
    const filter = typeof input?.filter === 'string' ? input.filter.trim().toLowerCase() : ''
    const filtered = tab.network.filter((entry) => {
      if (!filter) return true
      return (
        entry.url.toLowerCase().includes(filter) ||
        entry.method.toLowerCase().includes(filter) ||
        entry.resourceType.toLowerCase().includes(filter) ||
        String(entry.status ?? '').includes(filter)
      )
    })
    const items = filtered.slice(-limit)
    if (!items.length) {
      return `No network requests captured for ${tab.view.webContents.getURL() || tab.state.url}${filter ? ` matching "${filter}"` : ''}.`
    }
    const lines = items.map((entry) => {
      const status = entry.error ? `ERR(${entry.error})` : entry.status ?? 'pending'
      const duration = entry.durationMs !== undefined ? ` (${entry.durationMs}ms)` : ''
      return `${entry.method} ${status} ${entry.resourceType} ${entry.url.slice(0, 320)}${duration}`
    })
    return `Network for ${tab.view.webContents.getURL() || tab.state.url} (${items.length} of ${filtered.length}):\n${lines.join('\n')}`
  }

  private async capturePageSafe(
    wc: Electron.WebContents,
    timeoutMs: number
  ): Promise<NativeImage | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        wc.capturePage().catch(() => null),
        new Promise<null>((resolveDelay) => {
          timer = setTimeout(() => resolveDelay(null), timeoutMs)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async captureTab(tab: TabEntry): Promise<NativeImage> {
    const wc = tab.view.webContents
    const win = this.window()
    let temporarilyAttached = false
    try {
      let image = await this.capturePageSafe(wc, 1500)
      if (image && !image.isEmpty() && image.toPNG().length > 0) return image
      if (win && this.attachedView !== tab.view) {
        const content = win.getContentBounds()
        const width = Math.max(320, Math.min(1280, content.width || 1024))
        const height = Math.max(240, Math.min(800, content.height || 720))
        win.contentView.addChildView(tab.view)
        tab.view.setBounds({ x: 0, y: 0, width, height })
        temporarilyAttached = true
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 350))
        image = await this.capturePageSafe(wc, 4000)
        if (image && !image.isEmpty() && image.toPNG().length > 0) return image
      }
      throw new Error('The page produced an empty screenshot.')
    } finally {
      if (temporarilyAttached && win) {
        try {
          win.contentView.removeChildView(tab.view)
        } catch {
          /* already detached */
        }
        if (this.attachedView === tab.view) this.attachedView = null
        this.attachActive()
      }
    }
  }

  async chatScreenshot(
    root: string,
    options?: { name?: unknown; caption?: unknown }
  ): Promise<string> {
    await this.ensureLoaded()
    const tab = this.activeTabOrThrow()
    if (typeof root !== 'string' || !root.trim()) {
      throw new Error('Open a project folder before saving browser screenshots.')
    }
    const base = resolve(root)
    const dir = resolve(base, '.smartide', 'artifacts', 'screenshots')
    if (!dir.startsWith(base + sep)) throw new Error('Screenshot folder is outside the project.')
    const wc = tab.view.webContents
    const image = await this.captureTab(tab)
    const png = image.toPNG()
    if (!png.length) throw new Error('The page screenshot was empty.')
    const rawName = typeof options?.name === 'string' ? options.name.trim() : ''
    const caption = typeof options?.caption === 'string' ? options.caption.trim().slice(0, 200) : ''
    const slug =
      rawName
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'screenshot'
    const stamp = Date.now().toString(36)
    const stem = `${stamp}-${slug}`
    const file = join(dir, `${stem}.png`)
    const size = image.getSize()
    const meta = {
      caption,
      title: wc.getTitle() || tab.state.title,
      url: wc.getURL() || tab.state.url,
      width: size.width,
      height: size.height,
      capturedAt: Date.now()
    }
    await mkdir(dir, { recursive: true })
    await writeFile(file, png)
    await writeFile(join(dir, `${stem}.json`), JSON.stringify(meta, null, 2), 'utf8')
    this.record({
      kind: 'screenshot',
      url: meta.url,
      title: meta.title || undefined,
      detail: caption || `${stem}.png`,
      artifact: file
    })
    this.emitState()
    const rel = relative(base, file).replace(/\\/g, '/')
    return `Saved screenshot ${rel} (${size.width}x${size.height}, ${png.length} bytes) for ${meta.url} (${meta.title || 'untitled'})${caption ? `\nCaption: ${caption}` : ''}`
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

  startRecording(root?: unknown): void {
    if (this.activeRecording) return
    const rootPath = typeof root === 'string' && root.trim() ? resolve(root.trim()) : null
    const startedAt = Date.now()
    const id = `rec-${startedAt.toString(36)}-${randomBytes(2).toString('hex')}`
    this.activeRecording = {
      id,
      startedAt,
      root: rootPath,
      requirements: [],
      events: [],
      frameIndex: 0,
      frameQueue: Promise.resolve()
    }
    this.record({ kind: 'tab', detail: `recording started (${this.activeTabId ?? 'no tab'})` })
    this.emitState()
  }

  private async writeWalkthrough(
    id: string,
    root: string,
    startedAt: number,
    endedAt: number,
    requirements: string[],
    events: BrowserRecordingEvent[]
  ): Promise<string | null> {
    const dir = this.walkthroughDir(root, id)
    if (!dir) return null
    const artifact = join(dir, WALKTHROUGH_MARKDOWN_NAME)
    const normalized = normalizeWalkthroughRequirements(requirements)
    const frames = walkthroughFrames(events)
    const walkthrough = buildAcceptanceWalkthrough({
      id,
      root,
      startedAt,
      endedAt,
      events,
      requirements: normalized,
      artifact
    })
    const markdown = buildWalkthroughMarkdown({
      id,
      title: walkthrough.title,
      root,
      startedAt,
      endedAt,
      requirements: normalized,
      events,
      frames,
      linkFor: (frame) => {
        const rel = relative(dir, resolve(frame.artifact)).replace(/\\/g, '/')
        return rel && !rel.startsWith('..') ? rel : basename(frame.artifact)
      }
    })
    await mkdir(dir, { recursive: true })
    await writeFile(artifact, markdown, 'utf8')
    return artifact
  }

  private summarizeRecording(
    item: StoredRecording | BrowserRecordingDetail
  ): BrowserRecordingSummary {
    const events = 'events' in item ? item.events : []
    return {
      id: item.id,
      startedAt: item.startedAt,
      endedAt: item.endedAt,
      eventCount: item.eventCount,
      urlCount: item.urlCount,
      root: item.root ?? null,
      requirements: normalizeWalkthroughRequirements(item.requirements ?? []),
      frameCount: item.frameCount ?? walkthroughFrames(events).length,
      walkthrough: item.walkthrough ?? null
    }
  }

  private activeRecordingDetail(): BrowserRecordingDetail | null {
    const active = this.activeRecording
    if (!active) return null
    const events = active.events
    return {
      id: active.id,
      startedAt: active.startedAt,
      endedAt: null,
      eventCount: events.length,
      urlCount: new Set(events.map((event) => event.url).filter(Boolean)).size,
      root: active.root,
      requirements: [...active.requirements],
      frameCount: walkthroughFrames(events).length,
      walkthrough: null,
      events
    }
  }

  async stopRecording(): Promise<BrowserRecordingDetail | null> {
    await this.ensureLoaded()
    const active = this.activeRecording
    if (!active) return null
    this.activeRecording = null
    await active.frameQueue
    const events = active.events
    const endedAt = Date.now()
    const requirements = normalizeWalkthroughRequirements(active.requirements)
    let walkthrough: string | null = null
    if (active.root) {
      try {
        walkthrough = await this.writeWalkthrough(
          active.id,
          active.root,
          active.startedAt,
          endedAt,
          requirements,
          events
        )
      } catch {
        /* walkthrough export is best effort */
      }
    }
    const detail: StoredRecording = {
      id: active.id,
      startedAt: active.startedAt,
      endedAt,
      eventCount: events.length,
      urlCount: new Set(events.map((event) => event.url).filter(Boolean)).size,
      root: active.root,
      requirements,
      frameCount: walkthroughFrames(events).length,
      walkthrough,
      events
    }
    this.recordings = [detail, ...this.recordings].slice(0, MAX_RECORDINGS)
    await writeJson(join(browserDir(), 'recordings.json'), this.recordings)
    this.emitState()
    return detail
  }

  private recordingSummaries(): BrowserRecordingSummary[] {
    const summaries: BrowserRecordingSummary[] = this.recordings.map((item) =>
      this.summarizeRecording(item)
    )
    const active = this.activeRecordingDetail()
    if (active) {
      summaries.unshift(this.summarizeRecording(active))
    }
    return summaries
  }

  listRecordings(): BrowserRecordingSummary[] {
    return this.recordingSummaries()
  }

  getRecording(id: unknown): BrowserRecordingDetail | null {
    if (id === 'active' && this.activeRecording) {
      return this.activeRecordingDetail()
    }
    const item = this.recordings.find((entry) => entry.id === id)
    if (!item) return null
    const summary = this.summarizeRecording(item)
    return { ...summary, endedAt: item.endedAt, events: item.events }
  }

  async setRecordingRequirements(id: unknown, requirements: unknown): Promise<BrowserRecordingDetail | null> {
    await this.ensureLoaded()
    const normalized = normalizeWalkthroughRequirements(requirements)
    if (id === 'active' && this.activeRecording) {
      this.activeRecording.requirements = normalized
      this.emitState()
      return this.activeRecordingDetail()
    }
    const item = this.recordings.find((entry) => entry.id === id)
    if (!item) return null
    item.requirements = normalized
    if (item.root && item.walkthrough) {
      try {
        item.walkthrough = await this.writeWalkthrough(
          item.id,
          item.root,
          item.startedAt,
          item.endedAt ?? Date.now(),
          normalized,
          item.events
        )
      } catch {
        /* keep the previous walkthrough when rewrite fails */
      }
    }
    await writeJson(join(browserDir(), 'recordings.json'), this.recordings)
    this.emitState()
    const summary = this.summarizeRecording(item)
    return { ...summary, endedAt: item.endedAt, events: item.events }
  }

  revealRecording(id: unknown): boolean {
    const item = this.recordings.find((entry) => entry.id === id)
    if (!item?.walkthrough) return false
    try {
      shell.showItemInFolder(item.walkthrough)
      return true
    } catch {
      return false
    }
  }

  listWalkthroughs(root?: string | null): AcceptanceWalkthrough[] {
    if (typeof root !== 'string' || !root.trim()) return []
    const wanted = root.trim()
    const out: AcceptanceWalkthrough[] = []
    for (const item of this.recordings) {
      if (!item.root || !item.walkthrough) continue
      if (!sameRootPath(item.root, wanted)) continue
      out.push(
        buildAcceptanceWalkthrough({
          id: item.id,
          root: item.root,
          startedAt: item.startedAt,
          endedAt: item.endedAt ?? item.startedAt,
          events: item.events,
          requirements: item.requirements ?? [],
          artifact: item.walkthrough
        })
      )
    }
    return out
  }

  async deleteRecording(id: unknown): Promise<void> {
    await this.ensureLoaded()
    const item = this.recordings.find((entry) => entry.id === id)
    this.recordings = this.recordings.filter((entry) => entry.id !== id)
    if (item?.root && isSafeRecordingId(item.id)) {
      const dir = this.walkthroughDir(item.root, item.id)
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      }
    }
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
