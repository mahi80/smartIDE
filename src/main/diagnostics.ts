import { app, dialog } from 'electron'
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { arch, cpus, freemem, platform, release, totalmem, uptime } from 'node:os'
import { basename, join } from 'node:path'
import { createZip, type ZipEntry } from './zip'
import { logsDir } from './log'
import { getSettingsStatus } from './settings'
import { listConversations } from './conversations'

const MAX_LOG_FILE_BYTES = 1_500_000
const MAX_LOG_FILES = 8
const MAX_TOTAL_LOG_BYTES = 6_000_000

async function tailFile(path: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const buffer = await readFile(path)
    return buffer.length > maxBytes ? buffer.subarray(buffer.length - maxBytes) : buffer
  } catch {
    return null
  }
}

async function collectLogEntries(): Promise<ZipEntry[]> {
  const dir = logsDir()
  let names: string[] = []
  try {
    names = (await readdir(dir)).filter((name) => /\.log(\.\d+)?$/i.test(name))
  } catch {
    return []
  }
  names.sort()
  const entries: ZipEntry[] = []
  let total = 0
  for (const name of names.slice(-MAX_LOG_FILES)) {
    const full = join(dir, name)
    try {
      const info = await stat(full)
      if (!info.isFile()) continue
    } catch {
      continue
    }
    const allowed = Math.min(MAX_LOG_FILE_BYTES, MAX_TOTAL_LOG_BYTES - total)
    if (allowed <= 0) break
    const data = await tailFile(full, allowed)
    if (!data || data.length === 0) continue
    total += data.length
    entries.push({ name: `logs/${basename(name)}`, data })
  }
  return entries
}

export async function buildDiagnosticsZip(
  includeLogs: boolean,
  now: Date = new Date()
): Promise<Buffer> {
  const entries: ZipEntry[] = []
  const manifest = {
    generator: 'SmartIDE diagnostics',
    generatedAt: now.toISOString(),
    appVersion: app.getVersion(),
    includeLogs,
    contents: [
      'manifest.json',
      'system.json',
      'settings-status.json',
      'conversations.json',
      ...(includeLogs ? ['logs/*.log'] : [])
    ],
    excluded: ['settings.json (API keys and tokens)', 'conversation message bodies']
  }
  entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) })

  const system = {
    platform: platform(),
    release: release(),
    arch: arch(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    locale: app.getLocale(),
    cpuCount: cpus().length,
    cpuModel: cpus()[0]?.model ?? '',
    totalMemoryMb: Math.round(totalmem() / (1024 * 1024)),
    freeMemoryMb: Math.round(freemem() / (1024 * 1024)),
    uptimeSec: Math.round(uptime()),
    appUptimeSec: Math.round(process.uptime())
  }
  entries.push({ name: 'system.json', data: JSON.stringify(system, null, 2) })

  let settingsStatus: unknown = { error: 'status unavailable' }
  try {
    settingsStatus = getSettingsStatus()
  } catch {
    /* keep placeholder */
  }
  entries.push({ name: 'settings-status.json', data: JSON.stringify(settingsStatus, null, 2) })

  try {
    const conversations = (await listConversations()).map((item) => ({
      id: item.id,
      title: item.title,
      updatedAt: item.updatedAt,
      createdAt: item.createdAt,
      entryCount: item.entryCount ?? null
    }))
    entries.push({ name: 'conversations.json', data: JSON.stringify(conversations, null, 2) })
  } catch {
    entries.push({ name: 'conversations.json', data: '[]' })
  }

  if (includeLogs) {
    entries.push(...(await collectLogEntries()))
  }

  return createZip(entries, now)
}

export async function exportDiagnosticsBundle(
  includeLogs: boolean,
  parent: Electron.BrowserWindow | null
): Promise<{ path: string | null; bytes: number; canceled?: boolean }> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const downloads = app.getPath('downloads')
  const defaultPath = join(downloads, `smartide-diagnostics-${stamp}.zip`)
  const options = {
    title: 'Save SmartIDE diagnostics bundle',
    defaultPath,
    filters: [{ name: 'Zip archive', extensions: ['zip'] }]
  }
  const result = parent
    ? await dialog.showSaveDialog(parent, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return { path: null, bytes: 0, canceled: true }
  const zip = await buildDiagnosticsZip(includeLogs)
  await writeFile(result.filePath, zip)
  return { path: result.filePath, bytes: zip.length }
}
