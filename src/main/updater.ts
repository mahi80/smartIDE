import { app, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/types'
import { logLine } from './log'
import { compareVersions } from './updaterCore'

const FEED = { owner: 'mahi80', repo: 'smartide-downloads' }
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

let status: UpdateStatus = {
  state: 'idle',
  currentVersion: app.getVersion(),
  canAutoInstall: process.platform === 'win32'
}
let broadcast: (next: UpdateStatus) => void = () => undefined
let started = false
let checking = false

function set(next: Partial<UpdateStatus>): void {
  status = { ...status, ...next, currentVersion: app.getVersion() }
  broadcast(status)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function safeReleaseUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    if (url.hostname.toLowerCase() !== 'github.com') return undefined
    if (!url.pathname.startsWith(`/${FEED.owner}/${FEED.repo}/releases/`)) return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

function startWindowsUpdater(): void {
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.setFeedURL({ provider: 'github', owner: FEED.owner, repo: FEED.repo })

  autoUpdater.on('checking-for-update', () => set({ state: 'checking', error: undefined }))
  autoUpdater.on('update-available', (info) =>
    set({ state: 'downloading', latestVersion: info.version, percent: 0, error: undefined })
  )
  autoUpdater.on('update-not-available', () => set({ state: 'current', latestVersion: undefined }))
  autoUpdater.on('download-progress', (progress) =>
    set({ state: 'downloading', percent: Math.round(progress.percent) })
  )
  autoUpdater.on('update-downloaded', (info) =>
    set({ state: 'ready', latestVersion: info.version, percent: 100, error: undefined })
  )
  autoUpdater.on('error', (error) => {
    logLine('updater', message(error))
    set({ state: 'error', error: message(error) })
  })
}

async function checkFallback(): Promise<UpdateStatus> {
  set({ state: 'checking', error: undefined })
  try {
    const response = await fetch(
      `https://api.github.com/repos/${FEED.owner}/${FEED.repo}/releases/latest`,
      { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SmartIDE' } }
    )
    if (!response.ok) throw new Error(`Update feed replied ${response.status}.`)
    const release = (await response.json()) as { tag_name?: string; html_url?: string }
    const latest = String(release.tag_name ?? '').replace(/^v/i, '')
    if (latest && compareVersions(latest, app.getVersion()) > 0) {
      set({
        state: 'available',
        latestVersion: latest,
        releaseUrl: safeReleaseUrl(release.html_url),
        canAutoInstall: false
      })
    } else {
      set({ state: 'current', latestVersion: undefined })
    }
  } catch (error) {
    set({ state: 'error', error: message(error) })
  }
  return status
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!app.isPackaged) {
    set({ state: 'unsupported', error: 'In-app updates run in the installed app.' })
    return status
  }
  if (checking) return status
  // checkForUpdates() resolves once the check finishes, not when the download
  // does; a second call mid-download starts a rival writer in the same pending
  // folder and the finished file fails to rename into place.
  if (status.state === 'downloading' || status.state === 'ready') return status
  checking = true
  try {
    if (process.platform === 'win32') {
      set({ state: 'checking', error: undefined })
      await autoUpdater.checkForUpdates()
      return status
    }
    return await checkFallback()
  } catch (error) {
    logLine('updater', message(error))
    set({ state: 'error', error: message(error) })
    return status
  } finally {
    checking = false
  }
}

export function installUpdate(): UpdateStatus {
  if (status.state === 'ready') {
    autoUpdater.quitAndInstall(false, true)
    return status
  }
  const releaseUrl = safeReleaseUrl(status.releaseUrl)
  if (releaseUrl) void shell.openExternal(releaseUrl)
  return status
}

export function getUpdateStatus(): UpdateStatus {
  return status
}

export function initUpdater(send: (next: UpdateStatus) => void): void {
  broadcast = send
  if (started || !app.isPackaged) return
  started = true
  if (process.platform === 'win32') startWindowsUpdater()
  setTimeout(() => void checkForUpdates(), 15_000)
  setInterval(() => void checkForUpdates(), CHECK_INTERVAL_MS)
}

export function disposeUpdater(): void {
  // timers are process-lifetime; nothing to release explicitly
}
