import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { join } from 'node:path'
import { app, BrowserWindow, session } from 'electron'
import type { VerifyReport } from '../shared/types'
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

function spawnApp(dir: string, command: string): ChildProcess {
  if (process.platform === 'win32') {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd: dir,
      env: cleanChildEnv(process.env, { FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
  }
  return spawn(process.env.SHELL || '/bin/sh', ['-lc', command], {
    cwd: dir,
    env: cleanChildEnv(process.env, { FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none' }),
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

export class AppVerifier {
  private readonly active = new Set<{ child?: ChildProcess; win?: BrowserWindow }>()

  async verify(job: VerifyJob): Promise<VerifyReport | null> {
    const dir = String(job.dir ?? '').trim()
    if (!dir) return null
    const files = await readDemoFiles(dir).catch(() => [])
    const design = await readDesignDoc(job.root).catch(() => ({ path: '', text: '' }))
    const recipe = detectDemoRecipe(files, design.text)
    if (!recipe) return null

    const startedAt = Date.now()
    const id = sanitizeId(job.id)
    const signal = job.signal
    const outDir = artifactsDir(id)
    const screenshots: string[] = []
    const consoleErrors: string[] = []
    const failedRequests: string[] = []
    let activeUrl = recipe.url || (recipe.port ? `http://localhost:${recipe.port}` : null)
    let output = ''
    let child: ChildProcess | null = null
    let win: BrowserWindow | null = null
    let renderGone: string | null = null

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
      if (!activeUrl) {
        return buildVerifyReport({
          id,
          url: null,
          recipe: recipe.command,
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

      logLine('verify', `start id=${id} kind=${recipe.kind} port=${recipe.port ?? '-'}`)
      child = spawnApp(dir, recipe.command)
      slot.child = child
      const appendOutput = (chunk: Buffer): void => {
        output = `${output}${stripAnsi(chunk.toString('utf8'))}`.slice(-12_000)
        for (const line of stripAnsi(chunk.toString('utf8')).split(/\r?\n/)) {
          const found = extractDemoUrl(line, recipe.port)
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
      activeUrl = normalizeDemoUrl(activeUrl) ?? activeUrl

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
        await Promise.race([
          page.loadURL(activeUrl),
          new Promise<void>((_, reject) => {
            const timer = setTimeout(() => reject(new Error('The page did not finish loading in 30s.')), 30_000)
            timer.unref?.()
          })
        ])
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
        initial = await page
          .executeJavaScript(
            `(() => ({ title: document.title || '', textLength: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0), elementCount: document.querySelectorAll('*').length }))()`
          )
          .catch(() => initial)
      }

      let interaction: string | null = null
      let interactionError: string | null = null
      if (!loadError) {
        try {
          const clicked = (await page.executeJavaScript(INTERACTION_SCRIPT)) as {
            clicked?: string | null
            error?: string | null
          }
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
        recipe: recipe.command,
        startedAt,
        page: pageResult,
        consoleErrors,
        failedRequests,
        screenshots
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
        recipe: recipe.command,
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
