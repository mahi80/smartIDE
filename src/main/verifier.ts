import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { createServer, get as httpGet, type Server } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import type { DemoRecipe, QaUiAuditMetrics, VerifyReport } from '../shared/types'
import { cleanChildEnv } from './childEnv'
import { detectDemoRecipe, extractDemoUrl, normalizeDemoUrl } from './demoCore'
import { readDemoFiles } from './demoRun'
import { logError, logLine } from './log'
import { readDesignDoc } from './prep'
import { killProcessTree } from './processTree'
import {
  buildVerifyReport,
  isRelevantVerifyRequest,
  type VerifyPageResult
} from './verifyCore'

export interface VerifyJob {
  id: string
  root: string
  dir: string
  signal?: AbortSignal
  startTimeoutMs?: number
  audit?: boolean
  port?: number
  /** undefined auto-detects a recipe; null forces the built-in static preview. */
  recipe?: DemoRecipe | null
}

const MAX_ERRORS = 30
const MAX_INTERACTION_SCRIPT = 320
const DEFAULT_START_TIMEOUT = 120_000

function sanitizeId(id: string): string {
  return String(id ?? '').replace(/[^a-z0-9_-]/gi, '').slice(0, 80) || `verify-${Date.now().toString(36)}`
}

function clip(text: string, cap: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= cap) return clean
  return `${clean.slice(0, cap - 1).trimEnd()}…`
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function localPingUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname === 'localhost') parsed.hostname = '127.0.0.1'
    return parsed.toString()
  } catch {
    return url
  }
}

function ping(url: string, timeoutMs = 1_500): Promise<boolean> {
  return new Promise((resolve) => {
    const request = httpGet(localPingUrl(url), { timeout: timeoutMs }, (response) => {
      response.resume()
      resolve(true)
    })
    request.on('timeout', () => {
      request.destroy()
      resolve(false)
    })
    request.on('error', () => resolve(false))
  })
}

function shortUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}`.slice(0, 160)
  } catch {
    return clip(url, 160)
  }
}

function localTargetOf(url: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:') return null
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) return null
    const port = Number(parsed.port || '80')
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return { host: host === '::1' ? '::1' : '127.0.0.1', port }
  } catch {
    return null
  }
}

function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createNetServer()
    probe.once('error', () => resolve(false))
    probe.listen({ host, port, exclusive: true }, () => {
      probe.close(() => resolve(true))
    })
  })
}

function runPageScript<T>(
  page: Electron.WebContents,
  script: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error: Error | null, value?: unknown): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value as T)
    }
    const onAbort = (): void => finish(new Error('Verification was cancelled.'))
    const timer = setTimeout(() => finish(new Error('The page script timed out.')), timeoutMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    page.executeJavaScript(script).then(
      (value) => finish(null, value),
      (error) => finish(error instanceof Error ? error : new Error(String(error)))
    )
  })
}

function loadPage(page: Electron.WebContents, url: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error(`The page did not finish loading in ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs)
    timer.unref?.()
    page.loadURL(url).then(
      () => finish(),
      (error) => finish(error instanceof Error ? error : new Error(String(error)))
    )
  })
}

function spawnApp(dir: string, command: string, extraEnv: Record<string, string> = {}): ChildProcess {
  const env = cleanChildEnv(process.env, { FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none', ...extraEnv })
  if (process.platform === 'win32') {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
  }
  return spawn(process.env.SHELL || '/bin/sh', ['-lc', command], {
    cwd: dir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: true
  })
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Verification was cancelled.'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Verification was cancelled.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function artifactsDir(id: string): string {
  return join(app.getPath('userData'), 'verify', sanitizeId(id))
}

export function verifyArtifactsDir(id: string): string {
  return artifactsDir(id)
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf'
}

interface StaticPreview {
  url: string
  close: () => Promise<void>
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

async function startStaticPreview(dir: string, requestedPort: number): Promise<StaticPreview> {
  const root = await realpath(resolve(dir))
  const indexFile = join(root, 'index.html')
  const server: Server = createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' })
        res.end()
        return
      }
      let pathname = '/'
      try {
        pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname)
      } catch {
        res.writeHead(400)
        res.end('Bad request')
        return
      }
      if (pathname.includes('\0')) {
        res.writeHead(400)
        res.end('Bad request')
        return
      }
      const segments = pathname.split('/').filter(Boolean)
      if (segments.some((segment) => segment === '..' || segment.startsWith('.'))) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      let target = resolve(root, `.${pathname}`)
      if (target !== root && !isInside(root, target)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      let info = await stat(target).catch(() => null)
      if (info?.isDirectory()) {
        target = join(target, 'index.html')
        info = await stat(target).catch(() => null)
      }
      if (!info || !info.isFile()) {
        target = indexFile
        info = await stat(target).catch(() => null)
      }
      if (!info || !info.isFile()) {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      const realTarget = await realpath(target)
      if (!isInside(root, realTarget)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      const data = await readFile(realTarget)
      const type = STATIC_MIME[extname(realTarget).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(data.length), 'Cache-Control': 'no-store' })
      if (method === 'HEAD') res.end()
      else res.end(data)
    } catch {
      try {
        res.writeHead(500)
        res.end('Static preview failed')
      } catch {
        /* response already closed */
      }
    }
  })
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(requestedPort, '127.0.0.1', () => resolveListen())
  })
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : requestedPort
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((done) => {
        try {
          server.close(() => done())
          server.closeAllConnections?.()
        } catch {
          done()
        }
      })
  }
}

interface RawUiAudit {
  error?: string
  lang?: unknown
  images?: unknown
  imagesMissingAlt?: unknown
  unlabeledInputs?: unknown
  unnamedButtons?: unknown
  unnamedLinks?: unknown
  h1Count?: unknown
  headingJumps?: unknown
  landmarks?: unknown
  focusable?: unknown
  overflow?: unknown
  smallTapTargets?: unknown
  tinyTextCount?: unknown
}

function auditCount(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

function normalizeAudit(raw: RawUiAudit): QaUiAuditMetrics {
  return {
    lang: String(raw.lang ?? '').trim().slice(0, 24),
    images: auditCount(raw.images),
    imagesMissingAlt: auditCount(raw.imagesMissingAlt),
    unlabeledInputs: auditCount(raw.unlabeledInputs),
    unnamedButtons: auditCount(raw.unnamedButtons),
    unnamedLinks: auditCount(raw.unnamedLinks),
    h1Count: auditCount(raw.h1Count),
    headingJumps: auditCount(raw.headingJumps),
    landmarks: auditCount(raw.landmarks),
    focusable: auditCount(raw.focusable),
    desktopOverflow: Boolean(raw.overflow),
    mobileOverflow: Boolean(raw.overflow),
    smallTapTargets: auditCount(raw.smallTapTargets),
    tinyTextCount: auditCount(raw.tinyTextCount)
  }
}

export class AppVerifier {
  private readonly active = new Set<{ child?: ChildProcess; win?: BrowserWindow }>()

  async verify(job: VerifyJob): Promise<VerifyReport | null> {
    const dir = String(job.dir ?? '').trim()
    if (!dir) return null
    const files = await readDemoFiles(dir).catch(() => [])
    let recipe: DemoRecipe | null
    if (job.recipe === undefined) {
      const design = await readDesignDoc(job.root).catch(() => ({ path: '', text: '' }))
      recipe = detectDemoRecipe(files, design.text)
    } else {
      recipe = job.recipe
    }
    const jobPort =
      typeof job.port === 'number' && Number.isInteger(job.port) && job.port >= 1024 && job.port <= 65535
        ? job.port
        : null
    const hasStaticIndex =
      !recipe && (await stat(join(dir, 'index.html')).then((info) => info.isFile()).catch(() => false))
    if (!recipe && !hasStaticIndex) return null
    const recipeLabel = recipe ? recipe.command : 'static preview (built-in server)'
    const collectAudit = Boolean(job.audit)

    const startedAt = Date.now()
    const id = sanitizeId(job.id)
    const signal = job.signal
    const outDir = artifactsDir(id)
    const screenshots: string[] = []
    const consoleErrors: string[] = []
    const failedRequests: string[] = []
    let staticPreview: StaticPreview | null = null
    let activeUrl = recipe
      ? jobPort
        ? `http://127.0.0.1:${jobPort}`
        : recipe.url || (recipe.port ? `http://localhost:${recipe.port}` : null)
      : null
    let output = ''
    let child: ChildProcess | null = null
    let win: BrowserWindow | null = null
    let renderGone: string | null = null
    let audit: QaUiAuditMetrics | null = null

    const slot: { child?: ChildProcess; win?: BrowserWindow } = {}
    this.active.add(slot)
    const onAbort = (): void => {
      if (child) killProcessTree(child)
      if (win && !win.isDestroyed()) win.destroy()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const capture = async (name: string): Promise<void> => {
      if (!win || win.isDestroyed()) return
      try {
        const image = await win.webContents.capturePage()
        const png = image.toPNG()
        if (!png.length) return
        await mkdir(outDir, { recursive: true })
        await writeFile(join(outDir, name), png)
        screenshots.push(name)
      } catch (error) {
        logError('verify', error)
      }
    }

    try {
      if (!recipe) {
        staticPreview = await startStaticPreview(dir, jobPort ?? 0)
        activeUrl = staticPreview.url
      }
      if (!activeUrl) {
        return buildVerifyReport({
          id,
          url: null,
          recipe: recipeLabel,
          startedAt,
          page: {
            loaded: false,
            title: '',
            textLength: 0,
            elementCount: 0,
            interaction: null,
            loadError: 'The detected recipe has no local URL.'
          },
          consoleErrors: [],
          failedRequests: [],
          screenshots: [],
          error: 'The detected recipe has no local URL.'
        })
      }

      if (recipe) {
        const expectedTarget = localTargetOf(activeUrl)
        if (expectedTarget && !(await isPortFree(expectedTarget.host, expectedTarget.port))) {
          throw new Error(
            `Port ${expectedTarget.port} is already in use. SmartIDE will not attach verification to an unrelated local service.`
          )
        }
        logLine('verify', `start id=${id} kind=${recipe.kind} port=${jobPort ?? recipe.port ?? '-'}`)
        child = spawnApp(dir, recipe.command, jobPort ? { PORT: String(jobPort) } : {})
        slot.child = child
        const appendOutput = (chunk: Buffer): void => {
          output = `${output}${stripAnsi(chunk.toString('utf8'))}`.slice(-12_000)
          for (const line of stripAnsi(chunk.toString('utf8')).split(/\r?\n/)) {
            const found = extractDemoUrl(line, jobPort ?? recipe.port)
            if (found) activeUrl = found
          }
        }
        child.stdout?.on('data', appendOutput)
        child.stderr?.on('data', appendOutput)
        const childState: { exited: { code: number | null; signal: NodeJS.Signals | null } | null } = {
          exited: null
        }
        child.on('exit', (code, exitSignal) => {
          childState.exited = { code, signal: exitSignal }
        })

        const timeoutMs = job.startTimeoutMs ?? DEFAULT_START_TIMEOUT
        const deadline = Date.now() + timeoutMs
        let ready = false
        while (Date.now() < deadline) {
          if (signal?.aborted) throw new Error('Verification was cancelled.')
          if (childState.exited) {
            throw new Error(
              `The app exited before it started listening (code ${childState.exited.code ?? 'null'}). ${clip(output, 400)}`
            )
          }
          if (await ping(activeUrl)) {
            ready = true
            break
          }
          await wait(500, signal)
        }
        if (!ready) {
          throw new Error(
            `The app did not start listening at ${activeUrl} within ${Math.round(timeoutMs / 1000)}s. ${clip(output, 400)}`
          )
        }
      } else {
        const timeoutMs = job.startTimeoutMs ?? 15_000
        const deadline = Date.now() + timeoutMs
        let ready = false
        while (Date.now() < deadline) {
          if (signal?.aborted) throw new Error('Verification was cancelled.')
          if (await ping(activeUrl)) {
            ready = true
            break
          }
          await wait(200, signal)
        }
        if (!ready) {
          throw new Error(`The built-in static preview server did not respond at ${activeUrl}.`)
        }
      }
      const targetUrl = activeUrl
      activeUrl = normalizeDemoUrl(targetUrl) ?? targetUrl

      // Each verification gets its own in-memory session so parallel steps never share
      // request hooks or storage state.
      const ses = session.fromPartition(
        `smartide-verify-${id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      )
      ses.webRequest.onErrorOccurred((details) => {
        if (!isRelevantVerifyRequest(details.url, activeUrl as string)) return
        if (failedRequests.length >= MAX_ERRORS) return
        failedRequests.push(
          `${details.method} ${shortUrl(details.url)} — ${details.error || 'request failed'}`
        )
      })
      ses.webRequest.onCompleted((details) => {
        if (details.statusCode < 400) return
        if (!isRelevantVerifyRequest(details.url, activeUrl as string)) return
        if (failedRequests.length >= MAX_ERRORS) return
        failedRequests.push(
          `${details.method} ${shortUrl(details.url)} — HTTP ${details.statusCode}`
        )
      })
      ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
      ses.setPermissionCheckHandler(() => false)
      ses.setDisplayMediaRequestHandler((_request, callback) => callback({}))

      win = new BrowserWindow({
        show: false,
        width: 1280,
        height: 900,
        webPreferences: {
          session: ses,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false
        }
      })
      slot.win = win
      const page = win.webContents
      const targetOrigin = (() => {
        try {
          return new URL(activeUrl).origin
        } catch {
          return null
        }
      })()
      const guardNavigation = (event: { preventDefault: () => void }, url: string): void => {
        let origin = ''
        try {
          origin = new URL(url).origin
        } catch {
          /* invalid URL */
        }
        if (!targetOrigin || origin !== targetOrigin) event.preventDefault()
      }
      page.setWindowOpenHandler(() => ({ action: 'deny' }))
      page.on('will-navigate', guardNavigation)
      page.on('will-redirect', guardNavigation)
      page.on('will-frame-navigate', (event) => guardNavigation(event, event.url))
      page.on('will-attach-webview', (event) => event.preventDefault())
      page.on('console-message', (details) => {
        const raw = details as unknown as { level?: string | number; message?: string }
        const isError = raw.level === 'error' || raw.level === 3 || String(raw.level) === '3'
        const message = raw.message ?? ''
        if (!isError || !message) return
        if (consoleErrors.length >= MAX_ERRORS) return
        consoleErrors.push(clip(message, 300))
      })
      page.on('render-process-gone', (_event, details) => {
        renderGone = `The page process exited (${details.reason}).`
      })
      let loadError: string | null = null
      let loadFailureUrl = ''
      page.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
        if (!isMainFrame || code === -3) return
        loadFailureUrl = validatedUrl
        loadError = `${description || 'The page failed to load'} (${code})${validatedUrl ? ` at ${validatedUrl}` : ''}`
      })

      try {
        await loadPage(page, activeUrl, 30_000)
      } catch (error) {
        loadError = loadError || (error instanceof Error ? error.message : String(error))
      }
      if (loadFailureUrl && !isRelevantVerifyRequest(loadFailureUrl, activeUrl)) {
        loadError = `Could not load ${loadFailureUrl}.`
      }
      if (!loadError) await wait(900, signal)
      await capture('01-initial.png')

      let initial = { title: '', textLength: 0, elementCount: 0 }
      if (!loadError) {
        initial = await runPageScript<{ title: string; textLength: number; elementCount: number }>(
          page,
          `(() => ({ title: document.title || '', textLength: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0), elementCount: document.querySelectorAll('*').length }))()`,
          8_000,
          signal
        ).catch(() => initial)
      }

      if (collectAudit && !loadError) {
        const initialSize = win.getContentSize()
        try {
          const rawDesktop = await runPageScript<RawUiAudit | null>(page, UI_AUDIT_SCRIPT, 10_000, signal)
          if (signal?.aborted) throw new Error('Verification was cancelled.')
          if (rawDesktop && !rawDesktop.error) {
            const desktop = normalizeAudit(rawDesktop)
            try {
              page.setZoomFactor(1)
            } catch {
              /* zoom stays default */
            }
            win.setContentSize(390, 844)
            await wait(700, signal)
            await capture('03-mobile.png')
            const rawMobile = await runPageScript<RawUiAudit | null>(page, UI_AUDIT_SCRIPT, 10_000, signal)
            audit =
              rawMobile && !rawMobile.error
                ? {
                    ...desktop,
                    mobileOverflow: Boolean(rawMobile.overflow),
                    smallTapTargets: auditCount(rawMobile.smallTapTargets),
                    tinyTextCount: auditCount(rawMobile.tinyTextCount)
                  }
                : desktop
            win.setContentSize(initialSize[0], initialSize[1])
            await wait(350, signal)
          }
        } catch (error) {
          if (signal?.aborted) throw error
          logError('verify audit', error)
          try {
            if (win && !win.isDestroyed()) win.setContentSize(initialSize[0], initialSize[1])
          } catch {
            /* window already gone */
          }
        }
      }

      let interaction: string | null = null
      let interactionError: string | null = null
      if (!loadError) {
        try {
          const clicked = await runPageScript<{
            clicked?: string | null
            error?: string | null
          }>(page, INTERACTION_SCRIPT, 8_000, signal)
          if (clicked?.error) interactionError = clicked.error
          interaction = clicked?.clicked ? clip(clicked.clicked, MAX_INTERACTION_SCRIPT) : null
        } catch (error) {
          interactionError = `The smoke click failed: ${error instanceof Error ? error.message : String(error)}`
        }
        if (interaction) {
          await wait(1_400, signal).catch(() => undefined)
          if (renderGone) interactionError = renderGone
          await capture('02-interaction.png')
        }
      }
      if (renderGone) loadError = loadError || renderGone
      if (signal?.aborted) throw new Error('Verification was cancelled.')

      const pageResult: VerifyPageResult = {
        loaded: !loadError,
        title: clip(initial.title, 120),
        textLength: Number(initial.textLength) || 0,
        elementCount: Number(initial.elementCount) || 0,
        interaction,
        interactionError,
        loadError
      }
      const report = buildVerifyReport({
        id,
        url: activeUrl,
        recipe: recipeLabel,
        startedAt,
        page: pageResult,
        consoleErrors,
        failedRequests,
        screenshots,
        audit
      })
      logLine('verify', `done id=${id} status=${report.status}`)
      return report
    } catch (error) {
      if (signal?.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      logLine('verify', `error id=${id} ${clip(message, 200)}`)
      return buildVerifyReport({
        id,
        url: activeUrl,
        recipe: recipeLabel,
        startedAt,
        page: {
          loaded: false,
          title: '',
          textLength: 0,
          elementCount: 0,
          interaction: null,
          loadError: message
        },
        consoleErrors,
        failedRequests,
        screenshots,
        audit,
        error: message
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
      this.active.delete(slot)
      if (win && !win.isDestroyed()) {
        try {
          win.destroy()
        } catch {
          /* already gone */
        }
      }
      if (child) killProcessTree(child)
      if (staticPreview) {
        const preview = staticPreview
        staticPreview = null
        await preview.close().catch(() => undefined)
      }
    }
  }

  async imageDataUrl(id: string, name: string): Promise<string | null> {
    if (!/^[a-z0-9][a-z0-9._-]*\.png$/i.test(name)) return null
    try {
      const data = await readFile(join(artifactsDir(id), name))
      return `data:image/png;base64,${data.toString('base64')}`
    } catch {
      return null
    }
  }

  dispose(): void {
    for (const slot of this.active) {
      if (slot.child) killProcessTree(slot.child)
      if (slot.win && !slot.win.isDestroyed()) slot.win.destroy()
    }
    this.active.clear()
  }
}

const INTERACTION_SCRIPT = `(() => {
  try {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const unsafe = /^(delete|remove|logout|log out|sign out|pay|buy|purchase|confirm|reset|clear|drop|destroy|uninstall)\\b/i;
    const preferred = /(get started|start|open|continue|new|create|send|run|ask|chat|upload|search|sign in|log in|generate|try)/i;
    const selector = 'button, [role="button"], a[href], input[type="submit"], input[type="button"]';
    const candidates = Array.from(document.querySelectorAll(selector)).filter((el) => {
      if (el.disabled) return false;
      const label = (el.innerText || el.value || el.getAttribute('aria-label') || '').trim();
      return visible(el) && !unsafe.test(label);
    });
    const labelOf = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('href') || el.tagName || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const target = candidates.find((el) => preferred.test(labelOf(el))) || candidates.find((el) => el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') || candidates[0];
    if (!target) return { clicked: null, error: null };
    const label = labelOf(target);
    target.click();
    return { clicked: label, error: null };
  } catch (error) {
    return { clicked: null, error: String(error) };
  }
})()`

const UI_AUDIT_SCRIPT = `(() => {
  try {
    const norm = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el || !(el instanceof Element)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.opacity !== '0';
    };
    const labelById = (ids) => norm(ids).split(/\\s+/).map((id) => {
      if (!id) return '';
      const node = document.getElementById(id);
      return node ? norm(node.innerText || node.textContent || '') : '';
    }).join(' ');
    const accessibleName = (el) => {
      const aria = norm(el.getAttribute('aria-label'));
      if (aria) return aria;
      const labelledBy = labelById(el.getAttribute('aria-labelledby'));
      if (labelledBy) return labelledBy;
      const text = norm(el.innerText || el.textContent || '');
      if (text) return text;
      const value = norm(el.getAttribute('value') || '');
      if (value) return value;
      const title = norm(el.getAttribute('title') || '');
      if (title) return title;
      if (el.id) {
        const escaped = window.CSS && CSS.escape ? CSS.escape(el.id) : el.id.replace(/"/g, '\\\\"');
        const explicit = document.querySelector('label[for="' + escaped + '"]');
        if (explicit) {
          const labelText = norm(explicit.innerText || explicit.textContent || '');
          if (labelText) return labelText;
        }
      }
      const wrapping = el.closest('label');
      if (wrapping) {
        const wrapText = norm(wrapping.innerText || wrapping.textContent || '');
        if (wrapText) return wrapText;
      }
      const img = el.querySelector && el.querySelector('img[alt]');
      if (img) {
        const alt = norm(img.getAttribute('alt'));
        if (alt) return alt;
      }
      return '';
    };
    const images = Array.from(document.querySelectorAll('img'));
    const imagesMissingAlt = images.filter((img) => !img.hasAttribute('alt') && img.getAttribute('aria-hidden') !== 'true').length;
    const controls = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), select, textarea'));
    const unlabeledInputs = controls.filter((el) => {
      if (!isVisible(el)) return false;
      const placeholder = norm(el.getAttribute('placeholder'));
      return !accessibleName(el) && !placeholder;
    }).length;
    const buttonSelector = 'button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]';
    const buttons = Array.from(document.querySelectorAll(buttonSelector)).filter(isVisible);
    const unnamedButtons = buttons.filter((el) => !accessibleName(el)).length;
    const links = Array.from(document.querySelectorAll('a[href]')).filter(isVisible);
    const unnamedLinks = links.filter((el) => !accessibleName(el)).length;
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(isVisible);
    const h1Count = headings.filter((el) => el.tagName === 'H1').length;
    let headingJumps = 0;
    let prev = 0;
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1)) || 0;
      if (prev > 0 && level > prev + 1) headingJumps += 1;
      prev = level;
    }
    const landmarkSelector = 'header, nav, main, footer, aside, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"], [role="region"]';
    const landmarks = Array.from(document.querySelectorAll(landmarkSelector)).filter(isVisible).length;
    const focusSelector = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const focusables = Array.from(document.querySelectorAll(focusSelector)).filter(isVisible);
    const interactive = Array.from(document.querySelectorAll(buttonSelector + ', a[href], input, select, textarea')).filter(isVisible);
    const smallTapTargets = interactive.filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && (rect.width < 24 || rect.height < 24);
    }).length;
    let tinyTextCount = 0;
    const seenTextParents = new Set();
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      let scanned = 0;
      while (node && scanned < 4000) {
        const parent = node.parentElement;
        if (parent && norm(node.nodeValue).length > 0 && !seenTextParents.has(parent)) {
          seenTextParents.add(parent);
          scanned += 1;
          if (isVisible(parent)) {
            const size = parseFloat(window.getComputedStyle(parent).fontSize || '16');
            if (Number.isFinite(size) && size > 0 && size < 12) tinyTextCount += 1;
          }
        }
        node = walker.nextNode();
      }
    }
    const doc = document.documentElement;
    const body = document.body;
    const scrollWidth = Math.max(doc ? doc.scrollWidth : 0, body ? body.scrollWidth : 0);
    const clientWidth = Math.max(doc ? doc.clientWidth : 0, window.innerWidth || 0);
    return {
      lang: norm(doc ? doc.getAttribute('lang') : '').slice(0, 24),
      images: images.length,
      imagesMissingAlt,
      unlabeledInputs,
      unnamedButtons,
      unnamedLinks,
      h1Count,
      headingJumps,
      landmarks,
      focusable: focusables.length,
      overflow: scrollWidth > clientWidth + 2,
      smallTapTargets,
      tinyTextCount
    };
  } catch (error) {
    return { error: String(error) };
  }
})()`
