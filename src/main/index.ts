import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  screen,
  session,
  shell
} from 'electron'
import Anthropic from '@anthropic-ai/sdk'
import { execFile, execFileSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { unwatchFile, watchFile } from 'node:fs'
import { basename, join } from 'node:path'
import { IPC } from '../shared/ipc'
import type {
  ChatContext,
  CloudCloneResult,
  CloudProvider,
  CollabActionResult,
  CollabState,
  CollabUpdate,
  DockerStatus,
  EditorSnapshot,
  GitStatusInfo,
  Mode,
  ModelListResult,
  OpenedFile,
  ProjectTree,
  Provider,
  PullRequestResult,
  PythonResult,
  SaveResult,
  SavedFile
} from '../shared/types'
import { AgentRunner } from './agent'
import { cloneCloudRepo, listCloudRepos } from './cloud'
import { CollabClient } from './collab/client'
import { CollabHost } from './collab/host'
import { IdeChatAgent } from './ideChat'
import { activateLicense, isLicenseBlocked, licenseStatus } from './license'
import { checkForUpdates, getUpdateStatus, initUpdater, installUpdate } from './updater'
import {
  gitCheckout,
  gitCommit,
  gitCreateBranch,
  gitCreatePullRequest,
  gitMerge,
  gitPull,
  gitPush,
  gitRebase,
  gitStatus
} from './git'
import { logError, logLine, logsDir } from './log'
import { listAnthropicModels } from './models'
import { PhoneBridge } from './phone/bridge'
import { ensurePrep } from './prep'
import { scanProject } from './project'
import { PythonKernel } from './python'
import { listQoderModels } from './qoder'
import {
  getSettingsStatus,
  resolveApiKey,
  resolveModel,
  resolveProvider,
  saveApiKey,
  saveGithubToken,
  saveGitlabToken,
  saveGroqKey,
  saveModel,
  saveOpenRouterKey,
  saveProvider
} from './settings'
import { SttService } from './stt'
import {
  disposeTerminals,
  killTerminal,
  resizeTerminal,
  startTerminal,
  writeTerminal
} from './terminal'
import {
  appendTranscript,
  getTranscriptContext,
  loadTranscript,
  markTranscriptAnswered
} from './transcript'

let mainWindow: BrowserWindow | null = null
let overlayWindow: BrowserWindow | null = null
let runner: AgentRunner | null = null
let chat: IdeChatAgent | null = null
let stt: SttService | null = null
let phone: PhoneBridge | null = null
let collabHost: CollabHost | null = null
let collabGuest: CollabClient | null = null
let mode: Mode = 'solve'
let ignoringMouse = false
let injectNonce = 0
let editorSnapshot: EditorSnapshot | null = null
let watchedEditorPath: string | null = null
let lastRun: { ok: boolean; stdout: string; stderr: string } | null = null


const pythonKernel = new PythonKernel()

process.on('uncaughtExceptionMonitor', (error) => logError('uncaught', error))

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showIde())

  app.whenReady().then(async () => {
    logLine(
      'app',
      `starting v${app.getVersion()} (electron ${process.versions.electron}, ${process.platform}/${process.arch})`
    )
    app.setAppUserModelId('com.smartide.app')
    ensureLoginShellPath()
    configureMenu()
    registerDisplayMedia()
    await ensurePrep()
    stt = new SttService(sendOverlay)
    createMainWindow()
    createOverlayWindow()
    phone = new PhoneBridge({
      certDir: join(app.getPath('userData'), 'phone'),
      version: app.getVersion()
    })
    runner = new AgentRunner(
      (channel, ...args) => {
        sendOverlay(channel, ...args)
        phone?.publish(channel, args)
      },
      () => editorSnapshot,
      () => lastRun
    )
    chat = new IdeChatAgent(sendIde)
    registerIpc()
    registerShortcuts()
    initUpdater((next) => {
      sendIde(IPC.updateEvent, next)
      sendOverlay(IPC.updateEvent, next)
    })
    if (phone.enabled) void phone.start()
  })

  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    pythonKernel.dispose()
    disposeTerminals()
    chat?.cancel()
    phone?.stop()
    void collabHost?.stop()
    void collabGuest?.leave()
    if (watchedEditorPath) unwatchFile(watchedEditorPath)
  })
}

function sendOverlay(channel: string, ...args: unknown[]): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send(channel, ...args)
  }
}

function sendIde(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args)
  }
}

function collabState(): CollabState {
  if (collabHost?.active) return collabHost.state
  if (collabGuest?.isActive) return collabGuest.state
  return { role: 'none' }
}

function pushCollab(update: CollabUpdate): void {
  sendIde(IPC.collabUpdate, update)
  sendOverlay(IPC.collabUpdate, update)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Finder-launched apps get a minimal PATH; adopt the login shell's PATH so git,
// node, python and the Qoder CLI resolve the way they do in Terminal.
function ensureLoginShellPath(): void {
  if (process.platform !== 'darwin') return
  const shell = process.env.SHELL || '/bin/zsh'
  let loginPath = ''
  try {
    const output = execFileSync(shell, ['-ilc', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const lastLine = output.split('\n').pop()?.trim() ?? ''
    if (lastLine.includes('/')) loginPath = lastLine
  } catch {
    /* fall back to the usual Homebrew locations */
  }
  const prefix = [loginPath, '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin']
    .filter(Boolean)
    .join(':')
  process.env.PATH = `${prefix}:${process.env.PATH ?? ''}`
}

function configureMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }
  // macOS needs real menu roles for standard shortcuts (Cmd+C/V/Q, window zoom).
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
  )
}

const MAX_WATCH_BYTES = 2_000_000

function watchEditorFile(path: string | null): void {
  if (path === watchedEditorPath) return
  if (watchedEditorPath) unwatchFile(watchedEditorPath)
  watchedEditorPath = path
  if (!path) return
  watchFile(path, { interval: 800, persistent: false }, (current) => {
    if (!current.mtimeMs) return
    readFile(path, 'utf8')
      .then((content) => {
        if (content.length > MAX_WATCH_BYTES) return
        sendIde(IPC.editorFileChanged, { path, content })
      })
      .catch(() => {
        /* file may be mid-rename or gone */
      })
  })
}

function loadRenderer(target: BrowserWindow, page: 'ide' | 'overlay'): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void target.loadURL(`${devUrl}#${page}`)
  } else {
    void target.loadFile(join(__dirname, '../renderer/index.html'), { hash: page })
  }
}

function lockNavigation(target: BrowserWindow, label: string): void {
  target.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  target.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    const allowed = devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
    if (!allowed) event.preventDefault()
  })
  target.webContents.on('did-fail-load', (_event, code, description) => {
    logError(label, new Error(`failed to load (${code}): ${description}`))
  })
  target.webContents.on('render-process-gone', (_event, details) => {
    logError(label, new Error(`renderer gone: ${details.reason} (exit ${details.exitCode})`))
  })
}

function createMainWindow(): void {
  const display = screen.getPrimaryDisplay()
  const { width, height } = display.workArea

  mainWindow = new BrowserWindow({
    width: Math.min(1380, width - 80),
    height: Math.min(880, height - 80),
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'SmartIDE',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
    app.quit()
  })

  lockNavigation(mainWindow, 'IDE')
  loadRenderer(mainWindow, 'ide')
}

function createOverlayWindow(): void {
  const display = screen.getPrimaryDisplay()
  const { x, y, width, height } = display.workArea
  const panelWidth = Math.min(470, width - 48)
  const panelHeight = Math.min(720, height - 96)

  overlayWindow = new BrowserWindow({
    x: x + width - panelWidth - 24,
    y: y + 40,
    width: panelWidth,
    height: panelHeight,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: true,
    minimizable: false,
    maximizable: true,
    fullscreenable: false,
    title: 'SmartIDE Assistant',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  overlayWindow.setContentProtection(true)
  if (process.platform === 'darwin') {
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  overlayWindow.once('ready-to-show', () => overlayWindow?.showInactive())
  overlayWindow.on('maximize', () => sendOverlay(IPC.windowMaximized, true))
  overlayWindow.on('unmaximize', () => sendOverlay(IPC.windowMaximized, false))
  overlayWindow.on('closed', () => {
    overlayWindow = null
  })

  lockNavigation(overlayWindow, 'Overlay')
  loadRenderer(overlayWindow, 'overlay')
}

function showIde(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function showOverlay(): void {
  if (!overlayWindow) createOverlayWindow()
  if (!overlayWindow) return
  overlayWindow.show()
  overlayWindow.focus()
  sendOverlay(IPC.windowShown)
}

function toggleOverlay(): void {
  if (!overlayWindow) {
    showOverlay()
    return
  }
  if (overlayWindow.isVisible()) overlayWindow.hide()
  else showOverlay()
}

function toggleClickThrough(): void {
  if (!overlayWindow) return
  ignoringMouse = !ignoringMouse
  overlayWindow.setIgnoreMouseEvents(ignoringMouse, { forward: true })
  sendOverlay(IPC.windowIgnoreMouseChanged, ignoringMouse)
}

function toggleOverlayMaximize(): boolean {
  if (!overlayWindow || overlayWindow.isDestroyed()) return false
  if (overlayWindow.isMaximized()) overlayWindow.unmaximize()
  else overlayWindow.maximize()
  return overlayWindow.isMaximized()
}

// System-audio loopback is available on Windows and on macOS 14.2+.
function loopbackSupported(): boolean {
  if (process.platform === 'win32') return true
  if (process.platform !== 'darwin') return false
  const [major = 0, minor = 0] = process.getSystemVersion().split('.').map(Number)
  return major > 14 || (major === 14 && minor >= 2)
}

function registerDisplayMedia(): void {
  const ses = session.defaultSession
  ses.setDisplayMediaRequestHandler(async (_request, callback) => {
    const primary = screen.getPrimaryDisplay()
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 }
    })
    const source = sources.find((candidate) => candidate.display_id === String(primary.id))
    if (!source) {
      callback({})
      return
    }
    callback(loopbackSupported() ? { video: source, audio: 'loopback' } : { video: source })
  })
  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media' || permission === 'display-capture')
  })
}

function registerShortcuts(): void {
  const bindings: Array<[string, () => void]> = [
    ['CommandOrControl+Alt+Shift+Space', toggleOverlay],
    [
      'CommandOrControl+Alt+Enter',
      () => {
        showOverlay()
        void runner?.capture(mode)
      }
    ],
    ['CommandOrControl+Alt+M', toggleClickThrough],
    ['CommandOrControl+Alt+I', showIde],
    ['CommandOrControl+Alt+Shift+Q', () => app.quit()]
  ]

  for (const [accelerator, handler] of bindings) {
    if (!globalShortcut.register(accelerator, handler)) {
      console.warn(`Shortcut unavailable (already in use): ${accelerator}`)
    }
  }
}

function registerIpc(): void {
  const blockedMessage = (): string | null =>
    isLicenseBlocked()
      ? 'Your 3-month SmartIDE trial has ended. Open Settings → Licence, or the activation screen, and enter your licence key to continue.'
      : null

  ipcMain.handle(IPC.agentCapture, (_event, requestedMode: Mode) => {
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.capture(isMode(requestedMode) ? requestedMode : mode)
  })

  ipcMain.handle(IPC.agentPrompt, (_event, text: string, requestedMode: Mode) => {
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.prompt(String(text ?? ''), isMode(requestedMode) ? requestedMode : mode)
  })

  ipcMain.handle(IPC.agentCall, (_event, text: string, requestedMode: Mode) => {
    const blocked = blockedMessage()
    if (blocked) {
      sendOverlay(IPC.agentError, blocked)
      return
    }
    void runner?.answerCall(String(text ?? ''), isMode(requestedMode) ? requestedMode : mode)
  })

  ipcMain.handle(IPC.agentCancel, () => {
    runner?.cancel()
  })

  ipcMain.handle(IPC.chatSend, (_event, text: unknown, context: unknown) => {
    const blocked = blockedMessage()
    if (blocked) {
      sendIde(IPC.chatError, blocked)
      return
    }
    const normalized = normalizeChatContext(context)
    if (!normalized) {
      sendIde(IPC.chatError, 'Could not read the editor context.')
      return
    }
    if (collabGuest?.isActive) {
      collabGuest.sendChat(String(text ?? ''), normalized)
      return
    }
    void chat?.sendMessage(String(text ?? ''), normalized)
  })

  ipcMain.handle(IPC.chatCancel, () => {
    if (collabGuest?.isActive) {
      collabGuest.sendChatCancel()
      return
    }
    chat?.cancel()
  })

  ipcMain.handle(IPC.chatReset, () => {
    if (collabGuest?.isActive) {
      collabGuest.sendChatReset()
      return
    }
    chat?.reset()
  })

  ipcMain.handle(IPC.chatUndo, () => {
    if (collabGuest?.isActive) return collabGuest.sendChatUndo()
    return chat?.undo() ?? { ok: false, error: 'The chat agent is not ready.' }
  })

  ipcMain.handle(IPC.chatApprove, (_event, id: unknown, allow: unknown) => {
    if (collabGuest?.isActive) {
      collabGuest.sendChatApprove(String(id ?? ''), Boolean(allow))
      return
    }
    chat?.approve(String(id ?? ''), Boolean(allow))
  })

  ipcMain.handle(IPC.phoneStatus, () => {
    return (
      phone?.status() ?? {
        enabled: false,
        running: false,
        port: null,
        addresses: [],
        paired: 0,
        clients: 0,
        qrActive: false
      }
    )
  })

  ipcMain.handle(IPC.phonePairing, () => {
    return phone?.pairing() ?? { ok: false, error: 'Phone bridge is off.' }
  })

  ipcMain.handle(IPC.collabStatus, () => collabState())

  ipcMain.handle(IPC.collabProjects, () => (collabGuest?.isActive ? collabGuest.projectTrees : []))

  ipcMain.on(IPC.collabRoots, (_event, roots: unknown) => {
    if (!collabHost?.active) return
    const list = Array.isArray(roots)
      ? roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
      : []
    void collabHost.updateRoots(list)
  })

  ipcMain.handle(
    IPC.collabStart,
    async (_event, roots: unknown): Promise<CollabActionResult> => {
      try {
        if (collabGuest?.isActive) throw new Error('Leave the joined session before hosting.')
        const list = Array.isArray(roots)
          ? roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
          : []
        collabHost ??= new CollabHost(
          (update) => pushCollab(update),
          (filePath, content) => sendIde(IPC.editorFileChanged, { path: filePath, content, live: true }),
          {
            send: (text, context, sink) => {
              void chat?.sendMessage(text, context, (channel, ...args) => {
                sink(channel, ...args)
                sendIde(channel, ...args)
              })
            },
            cancel: () => chat?.cancel(),
            reset: () => chat?.reset(),
            undo: async () => chat?.undo() ?? { ok: false, error: 'The chat agent is not ready.' },
            approve: (id, allow) => chat?.approve(id, allow)
          }
        )
        const state = await collabHost.start(list)
        pushCollab({ state })
        return { ok: true, state }
      } catch (error) {
        if (collabHost) {
          await collabHost.stop().catch(() => undefined)
          collabHost = null
        }
        return { ok: false, state: { role: 'none' }, error: errorText(error) }
      }
    }
  )

  ipcMain.handle(IPC.collabStop, async (): Promise<CollabActionResult> => {
    try {
      if (!collabHost) return { ok: true, state: { role: 'none' } }
      const state = await collabHost.stop()
      collabHost = null
      return { ok: true, state }
    } catch (error) {
      collabHost = null
      return { ok: false, state: { role: 'none' }, error: errorText(error) }
    }
  })

  ipcMain.handle(
    IPC.collabJoin,
    async (_event, invite: unknown, name: unknown): Promise<CollabActionResult> => {
      try {
        if (collabHost?.active) throw new Error('Stop sharing before joining another session.')
        collabGuest ??= new CollabClient(sendIde, (update) => pushCollab(update))
        const state = await collabGuest.join(String(invite ?? ''), String(name ?? ''))
        return { ok: true, state }
      } catch (error) {
        if (collabGuest) {
          await collabGuest.leave().catch(() => undefined)
          collabGuest = null
        }
        return { ok: false, state: { role: 'none' }, error: errorText(error) }
      }
    }
  )

  ipcMain.handle(IPC.collabLeave, async (): Promise<CollabActionResult> => {
    try {
      if (!collabGuest) return { ok: true, state: { role: 'none' } }
      const state = await collabGuest.leave()
      collabGuest = null
      return { ok: true, state }
    } catch (error) {
      collabGuest = null
      return { ok: false, state: { role: 'none' }, error: errorText(error) }
    }
  })

  ipcMain.handle(IPC.collabDownloadZip, async (): Promise<SavedFile | null> => {
    if (!collabGuest?.isActive) throw new Error('Join a shared session first.')
    const zip = await collabGuest.downloadProject((received, total) =>
      sendIde(IPC.collabZipProgress, { received, total })
    )
    const override = process.env.SMARTIDE_ZIP_DIR?.trim()
    let target: string
    if (override) {
      await mkdir(override, { recursive: true })
      target = join(override, zip.name)
    } else {
      const parent = dialogParent()
      if (!parent) return null
      const picked = await dialog.showSaveDialog(parent, {
        title: 'Save project archive',
        defaultPath: join(app.getPath('downloads'), zip.name),
        filters: [{ name: 'Zip archive', extensions: ['zip'] }]
      })
      if (picked.canceled || !picked.filePath) return null
      target = picked.filePath
    }
    await writeFile(target, zip.data)
    return { path: target, name: basename(target) }
  })

  ipcMain.on(IPC.editorLive, (_event, rawPath: unknown, rawContent: unknown) => {
    if (typeof rawPath !== 'string' || !rawPath || typeof rawContent !== 'string') return
    if (collabHost?.active) collabHost.broadcastDraft(rawPath, rawContent)
    else if (collabGuest?.isActive) collabGuest.sendDraft(rawPath, rawContent)
  })

  ipcMain.handle(IPC.windowHide, () => {
    overlayWindow?.hide()
  })

  ipcMain.handle(IPC.windowQuit, () => app.quit())

  ipcMain.handle(IPC.windowShowIde, () => {
    showIde()
  })

  ipcMain.handle(IPC.windowShowOverlay, () => {
    showOverlay()
  })

  ipcMain.handle(IPC.appVersion, () => app.getVersion())

  ipcMain.handle(IPC.licenseStatus, () => licenseStatus())

  ipcMain.handle(IPC.licenseActivate, (_event, key: unknown) => activateLicense(String(key ?? '')))

  ipcMain.handle(IPC.updateStatus, () => getUpdateStatus())
  ipcMain.handle(IPC.updateCheck, () => checkForUpdates())
  ipcMain.handle(IPC.updateInstall, () => installUpdate())

  ipcMain.handle(IPC.ideOpen, (_event, code: unknown) => {
    const text = String(code ?? '')
    if (!text.trim()) return
    injectNonce += 1
    sendIde(IPC.ideInject, { code: text, nonce: injectNonce })
    showIde()
  })

  ipcMain.handle(
    IPC.ideQuery,
    async (_event, code: unknown, requestedMode: Mode, selected: unknown) => {
      const blocked = blockedMessage()
      if (blocked) {
        sendOverlay(IPC.agentError, blocked)
        showOverlay()
        return
      }
      const text = String(code ?? '')
      if (!text.trim()) return
      const chosen = isMode(requestedMode) ? requestedMode : mode
      mode = chosen
      sendOverlay(IPC.uiMode, chosen)
      showOverlay()

      let prompt: string
      if (chosen === 'explain') {
        const transcript = await getTranscriptContext(6000).catch(() => '')
        const spoken = transcript
          ? `What the interviewer has said so far, oldest first:\n${transcript}\n\n`
          : ''
        prompt = selected === true
          ? `[MODE: explain] ${spoken}The user highlighted this portion of the code in their editor. Explain in two or three one-line bullets what this highlighted code does, and any bug or risk in it. Bullets only, not a paragraph. Quote the real identifiers and values; don't restate the whole file.\n\n${text}`
          : `[MODE: explain] ${spoken}Explain this editor content in two or three one-line bullets: what the code does and any bug or risk. Bullets only, not a paragraph. Tie it to the interviewer's points above only when relevant.\n\n${text}`
      } else if (chosen === 'solve') {
        prompt = `[MODE: solve] This is what I have in my editor. If it is a task or request (for example "write a recursive script to count a word"), implement it now: give the complete working code with short # comments on the non-obvious lines (no docstrings). If it is existing code, fix or extend it instead. Don't restate the task, don't give a plan, just the code and at most one short bullet of notes.\n\n${text}`
      } else {
        prompt = `[MODE: plan] This is what I have in my editor. Give at most three one-line bullets. Don't write the full implementation.\n\n${text}`
      }
      void runner?.prompt(prompt, chosen, false)
    }
  )

  ipcMain.handle(IPC.editorSync, (_event, snapshot: EditorSnapshot | null) => {
    if (snapshot && typeof snapshot === 'object') {
      editorSnapshot = snapshot
      sendOverlay(IPC.editorContext, snapshot)
      watchEditorFile(
        collabGuest?.isActive ? null : typeof snapshot.path === 'string' ? snapshot.path : null
      )
    }
  })

  ipcMain.handle(IPC.editorGet, () => editorSnapshot)

  ipcMain.handle(IPC.ideReplace, (_event, code: unknown) => {
    const text = String(code ?? '').trim()
    if (!text) return { ok: false, reason: 'Nothing to replace.' }
    const selection = editorSnapshot?.selection
    if (!selection?.text.trim()) {
      return { ok: false, reason: 'Select the code in the IDE first, then ask again.' }
    }
    sendIde(IPC.ideReplaceRequest, { find: selection.text, replaceWith: text })
    showIde()
    return { ok: true }
  })

  ipcMain.handle(IPC.windowToggleIgnoreMouse, () => {
    toggleClickThrough()
    return ignoringMouse
  })

  ipcMain.handle(IPC.uiMode, (_event, requestedMode: Mode) => {
    if (isMode(requestedMode)) mode = requestedMode
  })

  ipcMain.handle(IPC.windowToggleMaximize, () => toggleOverlayMaximize())

  ipcMain.handle(IPC.clipboardWrite, (_event, text: string) => {
    clipboard.writeText(String(text ?? ''))
  })

  ipcMain.handle(IPC.settingsStatus, () => getSettingsStatus())

  ipcMain.handle(IPC.logsOpen, async () => {
    logLine('app', 'opening logs folder')
    return shell.openPath(logsDir())
  })

  ipcMain.handle(IPC.terminalStart, (_event, cwd: unknown) => {
    if (collabGuest?.isActive) {
      throw new Error('The terminal runs on the host only in a shared session.')
    }
    return startTerminal(
      cwd,
      (id, data) => sendIde(IPC.terminalData, id, data),
      (id, exit) => sendIde(IPC.terminalExit, id, exit)
    )
  })

  ipcMain.on(IPC.terminalWrite, (_event, id: unknown, data: unknown) => {
    if (collabGuest?.isActive) return
    writeTerminal(id, data)
  })

  ipcMain.on(IPC.terminalResize, (_event, id: unknown, cols: unknown, rows: unknown) => {
    if (collabGuest?.isActive) return
    resizeTerminal(id, cols, rows)
  })

  ipcMain.handle(IPC.terminalKill, (_event, id: unknown) => {
    if (collabGuest?.isActive) return
    killTerminal(id)
  })

  ipcMain.handle(IPC.pythonRun, async (_event, code: string): Promise<PythonResult> => {
    try {
      const result = await pythonKernel.execute(String(code ?? ''))
      lastRun = {
        ok: result.ok,
        stdout: result.stdout.slice(0, 3000),
        stderr: result.stderr.slice(0, 3000)
      }
      return result
    } catch (error) {
      logError('python', error)
      const result: PythonResult = {
        ok: false,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        images: []
      }
      lastRun = { ok: false, stdout: '', stderr: result.stderr.slice(0, 3000) }
      return result
    }
  })

  ipcMain.handle(IPC.pythonRestart, () => {
    pythonKernel.restart()
  })

  ipcMain.handle(IPC.pythonComplete, (_event, expr: unknown) =>
    pythonKernel.complete(String(expr ?? ''))
  )

  ipcMain.handle(IPC.aiComplete, async (_event, prefix: unknown): Promise<string> => {
    if (resolveProvider() !== 'anthropic') return ''
    const apiKey = resolveApiKey()
    if (!apiKey) return ''
    const code = String(prefix ?? '').slice(-6000)
    if (!code.trim()) return ''
    try {
      const client = new Anthropic({ apiKey })
      const response = await client.messages.create({
        model: resolveModel(),
        max_tokens: 90,
        system: AI_COMPLETE_PROMPT,
        messages: [{ role: 'user', content: `Code before the cursor:\n\n${code}` }]
      })
      const raw = response.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
      return cleanCompletion(raw)
    } catch {
      return ''
    }
  })

  ipcMain.handle(IPC.transcriptLoad, () => loadTranscript())

  ipcMain.handle(IPC.transcriptAppend, (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid transcript entry.')
    const { text, question } = input as { text?: unknown; question?: unknown }
    return appendTranscript({ text: String(text ?? ''), question: Boolean(question) })
  })

  ipcMain.handle(IPC.transcriptMarkAnswered, (_event, id: unknown) => {
    const numeric = Number(id)
    if (!Number.isFinite(numeric)) return null
    return markTranscriptAnswered(numeric)
  })

  ipcMain.handle(IPC.transcriptOpen, async () => {
    const state = await loadTranscript()
    return shell.openPath(state.path)
  })

  ipcMain.handle(IPC.sttTranscribe, (_event, samples: Float32Array) => {    if (!stt) {
      return { ok: false, text: '', provider: 'none', error: 'Speech engine is not ready.' }
    }
    return stt.transcribe(samples)
  })

  ipcMain.handle(IPC.sttStatus, () => {
    return stt?.status() ?? { localModel: '', localReady: false, groqConfigured: false }
  })

  ipcMain.handle(IPC.fileOpen, async (): Promise<OpenedFile | null> => {
    if (collabGuest?.isActive) {
      throw new Error('Open files from the shared project tree during a session.')
    }
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Open a file',
      properties: ['openFile'],
      filters: [
        {
          name: 'Code',
          extensions: [
            'py', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'json', 'md', 'markdown', 'txt',
            'css', 'scss', 'html', 'htm', 'csv', 'tsv', 'yml', 'yaml', 'sql', 'toml', 'ini',
            'sh', 'ps1', 'bat', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'rb', 'php',
            'xml', 'gradle'
          ]
        },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return null
    return { path, name: basename(path), content: await readFile(path, 'utf8') }
  })

  ipcMain.handle(IPC.fileRead, async (_event, filePath: unknown): Promise<OpenedFile | null> => {
    if (typeof filePath !== 'string' || !filePath) return null
    if (collabGuest?.isActive) return collabGuest.readFile(filePath)
    const buffer = await readFile(filePath)
    if (buffer.length > 2_000_000) throw new Error('File is larger than 2 MB.')
    if (buffer.includes(0)) throw new Error('Binary files cannot be opened in the editor.')
    return { path: filePath, name: basename(filePath), content: buffer.toString('utf8') }
  })

  ipcMain.handle(IPC.projectOpen, async (): Promise<ProjectTree | null> => {
    if (collabGuest?.isActive) {
      throw new Error('Folder pickers are host-only in a shared session.')
    }
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Open a project folder',
      properties: ['openDirectory']
    })
    const root = picked.filePaths[0]
    if (picked.canceled || !root) return null
    return scanProject(root)
  })

  ipcMain.handle(IPC.projectScan, async (_event, root: unknown): Promise<ProjectTree | null> => {
    if (typeof root !== 'string' || !root) return null
    if (collabGuest?.isActive) return collabGuest.projectTree(root)
    try {
      const info = await stat(root)
      if (!info.isDirectory()) return null
    } catch {
      return null
    }
    return scanProject(root)
  })

  ipcMain.handle(
    IPC.fileSave,
    async (_event, currentPath: unknown, content: unknown, suggestedName: unknown): Promise<SavedFile | null> => {
      if (collabGuest?.isActive) {
        if (typeof currentPath !== 'string' || !currentPath) {
          throw new Error('Pick a file in the shared project before saving.')
        }
        await collabGuest.saveFile(currentPath, String(content ?? ''))
        return { path: currentPath, name: basename(currentPath) }
      }
      const parent = dialogParent()
      if (!parent) return null
      let path = typeof currentPath === 'string' && currentPath ? currentPath : null
      if (!path) {
        const name =
          typeof suggestedName === 'string' && suggestedName.trim()
            ? suggestedName.trim()
            : 'untitled.py'
        const picked = await dialog.showSaveDialog(parent, {
          title: 'Save file',
          defaultPath: join(app.getPath('documents'), name),
          filters: [
            { name: 'Python', extensions: ['py'] },
            { name: 'Markdown', extensions: ['md', 'markdown'] },
            { name: 'CSV', extensions: ['csv', 'tsv'] },
            { name: 'JSON', extensions: ['json'] },
            { name: 'Text', extensions: ['txt'] },
            { name: 'All files', extensions: ['*'] }
          ]
        })
        if (picked.canceled || !picked.filePath) return null
        path = picked.filePath
      }
      await writeFile(path, String(content ?? ''), 'utf8')
      return { path, name: basename(path) }
    }
  )

  ipcMain.handle(IPC.dockerStatus, async (): Promise<DockerStatus> => {
    const binaries = ['docker']
    if (process.platform === 'win32') {
      const programFiles = process.env.ProgramFiles
      const programFilesX86 = process.env['ProgramFiles(x86)']
      const localAppData = process.env.LOCALAPPDATA
      if (programFiles) {
        binaries.push(join(programFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'))
      }
      if (programFilesX86) {
        binaries.push(
          join(programFilesX86, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')
        )
      }
      if (localAppData) {
        binaries.push(join(localAppData, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'))
      }
    }
    const probe = (binary: string, args: string[]): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(
          binary,
          args,
          { timeout: 4000, windowsHide: true, maxBuffer: 64 * 1024 },
          (error, stdout) => {
            if (error) reject(error)
            else resolve(stdout.trim())
          }
        )
      })
    const probeAny = async (args: string[]): Promise<string> => {
      let lastError: unknown = null
      for (const binary of binaries) {
        try {
          return await probe(binary, args)
        } catch (error) {
          lastError = error
        }
      }
      throw lastError ?? new Error('docker was not found')
    }
    try {
      const version = await probeAny(['--version'])
      let running = false
      try {
        await probeAny(['info', '--format', '{{.ServerVersion}}'])
        running = true
      } catch {
        running = false
      }
      return { installed: true, running, version }
    } catch {
      return { installed: false, running: false, version: '' }
    }
  })

  ipcMain.handle(
    IPC.settingsSaveKey,
    (_event, key: string): SaveResult => {
      try {
        return { ok: true, status: saveApiKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  const saveCloudToken = (
    key: unknown,
    save: (value: string) => ReturnType<typeof getSettingsStatus>
  ): SaveResult => {
    try {
      return { ok: true, status: save(String(key ?? '')) }
    } catch (error) {
      return {
        ok: false,
        status: getSettingsStatus(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  ipcMain.handle(IPC.settingsSaveGithubToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGithubToken)
  )

  ipcMain.handle(IPC.settingsSaveGitlabToken, (_event, key: unknown) =>
    saveCloudToken(key, saveGitlabToken)
  )

  ipcMain.handle(IPC.cloudRepos, (_event, provider: unknown, search: unknown) => {
    if (provider !== 'github' && provider !== 'gitlab') {
      throw new Error('Unknown repository host.')
    }
    return listCloudRepos(provider as CloudProvider, String(search ?? ''))
  })

  ipcMain.handle(
    IPC.cloudClone,
    (_event, provider: unknown, repoUrl: unknown, parentDir: unknown): Promise<CloudCloneResult> => {
      if (provider !== 'github' && provider !== 'gitlab') {
        throw new Error('Unknown repository host.')
      }
      return cloneCloudRepo(provider as CloudProvider, String(repoUrl ?? ''), String(parentDir ?? ''))
    }
  )

  ipcMain.handle(IPC.cloudPickDir, async (): Promise<string | null> => {
    const parent = dialogParent()
    if (!parent) return null
    const picked = await dialog.showOpenDialog(parent, {
      title: 'Choose where to clone',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled) return null
    return picked.filePaths[0] ?? null
  })

  ipcMain.handle(IPC.cloudDefaultDir, () => app.getPath('documents'))

  ipcMain.handle(IPC.cloudOpenUrl, async (_event, url: unknown) => {
    const value = String(url ?? '')
    if (!/^https:\/\//i.test(value)) throw new Error('Only https links can be opened.')
    await shell.openExternal(value)
  })

  ipcMain.handle(IPC.gitStatus, (_event, root: unknown): Promise<GitStatusInfo> =>
    gitStatus(String(root ?? ''))
  )

  ipcMain.handle(IPC.gitCommit, (_event, root: unknown, message: unknown) =>
    gitCommit(String(root ?? ''), String(message ?? ''))
  )

  ipcMain.handle(IPC.gitPush, (_event, root: unknown) => gitPush(String(root ?? '')))

  ipcMain.handle(IPC.gitPull, (_event, root: unknown) => gitPull(String(root ?? '')))

  ipcMain.handle(IPC.gitCreateBranch, (_event, root: unknown, name: unknown) =>
    gitCreateBranch(String(root ?? ''), String(name ?? ''))
  )

  ipcMain.handle(IPC.gitCheckout, (_event, root: unknown, name: unknown) =>
    gitCheckout(String(root ?? ''), String(name ?? ''))
  )

  ipcMain.handle(IPC.gitMerge, (_event, root: unknown, branch: unknown) =>
    gitMerge(String(root ?? ''), String(branch ?? ''))
  )

  ipcMain.handle(IPC.gitRebase, (_event, root: unknown, branch: unknown) =>
    gitRebase(String(root ?? ''), String(branch ?? ''))
  )

  ipcMain.handle(
    IPC.gitCreatePr,
    (_event, root: unknown, title: unknown, base: unknown): Promise<PullRequestResult> =>
      gitCreatePullRequest(String(root ?? ''), String(title ?? ''), String(base ?? ''))
  )

  ipcMain.handle(
    IPC.settingsSaveProvider,
    (_event, requestedProvider: unknown): SaveResult => {
      if (requestedProvider !== 'anthropic' && requestedProvider !== 'qoder') {
        return { ok: false, status: getSettingsStatus(), error: 'Unknown provider.' }
      }
      try {
        return { ok: true, status: saveProvider(requestedProvider) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveModel,
    (_event, modelName: string, requestedProvider: unknown): SaveResult => {
      const provider: Provider = requestedProvider === 'qoder' ? 'qoder' : 'anthropic'
      try {
        return { ok: true, status: saveModel(String(modelName ?? ''), provider) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsListModels,
    async (_event, requestedProvider: unknown, refresh: unknown): Promise<ModelListResult> => {
      const provider: Provider = requestedProvider === 'qoder' ? 'qoder' : 'anthropic'
      const current =
        provider === 'qoder' ? getSettingsStatus().qoderModel : getSettingsStatus().model
      try {
        const models =
          provider === 'qoder'
            ? await listQoderModels(Boolean(refresh))
            : await listAnthropicModels()
        const options = models.some((model) => model.id === current)
          ? models
          : [{ id: current, displayName: `${current} (current)` }, ...models]
        return { ok: true, provider, models: options }
      } catch (error) {
        return {
          ok: false,
          provider,
          models: [{ id: current, displayName: `${current} (current)` }],
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveOpenRouterKey,
    (_event, key: string): SaveResult => {
      try {
        return { ok: true, status: saveOpenRouterKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC.settingsSaveGroqKey,
    (_event, key: string): SaveResult => {
      try {
        return { ok: true, status: saveGroqKey(String(key ?? '')) }
      } catch (error) {
        return {
          ok: false,
          status: getSettingsStatus(),
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )
}

function dialogParent(): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow
  return null
}

function isMode(value: unknown): value is Mode {
  return value === 'plan' || value === 'solve' || value === 'explain'
}

function normalizeChatContext(value: unknown): ChatContext | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const roots = Array.isArray(raw.roots)
    ? raw.roots.filter((root): root is string => typeof root === 'string' && root.trim().length > 0)
    : []
  const snapshot =
    raw.snapshot && typeof raw.snapshot === 'object'
      ? (raw.snapshot as EditorSnapshot)
      : null
  return {
    roots,
    activePath: typeof raw.activePath === 'string' ? raw.activePath : null,
    activeName: typeof raw.activeName === 'string' ? raw.activeName : null,
    dirty: raw.dirty === true,
    snapshot
  }
}

const AI_COMPLETE_PROMPT = `You are an inline autocomplete engine for Python inside a code editor.
Continue the user's code exactly at the cursor. Return only the raw completion text: no markdown fences, no quotes, no explanation, and never repeat text that is already before the cursor. Keep it short — the rest of the current line, or one short following line when clearly useful. If there is no obviously useful continuation, return an empty string.`

function cleanCompletion(raw: string): string {
  let text = raw.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '')
  text = text.split('\n')[0].trimEnd()
  if (!text || /^\s*$/.test(text)) return ''
  if (text.length > 160) return ''
  return text
}
