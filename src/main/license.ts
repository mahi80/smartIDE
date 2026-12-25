import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { LicenseActivation, LicenseStatus } from '../shared/types'
import {
  TRIAL_USE_MS,
  computeStatus,
  expiredState,
  freshState,
  mergeLicenseData,
  readStoredState,
  sealState,
  verifyLicenseKey,
  type LicenseData
} from './licenseCore'
import { machineHex } from './licenseMachine'

interface Anchor {
  path: string
  encrypt: boolean
}

const WRITE_INTERVAL_MS = 60 * 60 * 1000
const USAGE_STEP_MAX_MS = 3 * 60 * 1000
const USAGE_FLUSH_MS = 15 * 60 * 1000
const HEARTBEAT_MS = 60 * 1000

let cache: LicenseData | null = null
let lastWrite = 0
let lastUsageAt = 0
let lastUsageFlush = 0
let heartbeat: NodeJS.Timeout | null = null

// Checkout page for licence purchases (Gumroad, Razorpay, UPI page, …).
// Leave empty to only show the "send your Machine ID" instructions in the app.
const BUY_URL = ''

function sharedAppDataDir(): string {
  if (process.platform === 'win32') {
    const fromEnv = process.env.APPDATA?.trim()
    if (fromEnv) return fromEnv
  }
  return app.getPath('appData')
}

function anchorPaths(): Anchor[] {
  const anchors: Anchor[] = [{ path: join(app.getPath('userData'), 'license.json'), encrypt: true }]
  try {
    anchors.push({ path: join(homedir(), '.smartide-license.json'), encrypt: false })
  } catch {
    // no home directory: the userData anchor still applies
  }
  try {
    anchors.push({ path: join(sharedAppDataDir(), '.smartide-license.json'), encrypt: false })
  } catch {
    // no appData directory: the other anchors still apply
  }
  return anchors.filter(
    (anchor, index) => anchors.findIndex((other) => other.path === anchor.path) === index
  )
}

function decryptStored(enc: string): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return null
  }
}

function readData(): LicenseData {
  if (cache) return cache
  const found: LicenseData[] = []
  let seen = 0
  for (const anchor of anchorPaths()) {
    let text: string
    try {
      text = readFileSync(anchor.path, 'utf8')
    } catch {
      continue
    }
    seen += 1
    const read = readStoredState(text, decryptStored)
    if (read.ok) found.push(read.data)
  }
  if (found.length) {
    cache = mergeLicenseData(found)
    return cache
  }
  cache = seen > 0 ? expiredState() : freshState(Date.now())
  writeData(cache, true)
  return cache
}

function writeData(data: LicenseData, force = false): void {
  const now = Date.now()
  if (!force && now - lastWrite < WRITE_INTERVAL_MS) return
  let sealed: string
  try {
    sealed = sealState(data)
  } catch {
    return
  }
  const canEncrypt = safeStorage.isEncryptionAvailable()
  let wrote = 0
  for (const anchor of anchorPaths()) {
    try {
      mkdirSync(dirname(anchor.path), { recursive: true })
      const text =
        anchor.encrypt && canEncrypt
          ? JSON.stringify({ v: 2, enc: safeStorage.encryptString(sealed).toString('base64') })
          : sealed
      writeFileSync(anchor.path, text)
      wrote += 1
    } catch {
      // a read-only profile should not crash the app over licence bookkeeping
    }
  }
  if (wrote) lastWrite = now
}

export function licenseStatus(): LicenseStatus {
  const data = readData()
  const now = Date.now()
  const hex = machineHex()
  let status = computeStatus(data, hex, now)
  let changed = false
  if (status.state !== 'licensed') {
    if (lastUsageAt === 0) lastUsageAt = now
    const delta = now - lastUsageAt
    lastUsageAt = now
    if (delta > 0) {
      data.usedMs = Math.min(
        TRIAL_USE_MS,
        (data.usedMs ?? 0) + Math.min(delta, USAGE_STEP_MAX_MS)
      )
      changed = true
      if (data.usedMs >= TRIAL_USE_MS) status = computeStatus(data, hex, now)
    }
  } else {
    lastUsageAt = now
  }
  if (now > data.lastSeenAt) {
    data.lastSeenAt = now
    changed = true
  }
  if (now > (data.highWaterAt ?? 0)) {
    data.highWaterAt = now
    changed = true
  }
  if (changed) {
    const flush = now - lastUsageFlush >= USAGE_FLUSH_MS
    if (flush) lastUsageFlush = now
    writeData(data, flush)
  }
  const buyUrl = BUY_URL || process.env.SMARTIDE_BUY_URL?.trim()
  return buyUrl ? { ...status, buyUrl } : status
}

export function isLicenseBlocked(): boolean {
  return licenseStatus().state === 'expired'
}

export function activateLicense(keyText: string): LicenseActivation {
  const data = readData()
  const hex = machineHex()
  const result = verifyLicenseKey(keyText, hex)
  if (!result.ok) {
    return { ok: false, status: computeStatus(data, hex), error: result.error }
  }
  data.key = keyText.trim()
  writeData(data, true)
  return { ok: true, status: computeStatus(data, hex) }
}

export function startLicenseWatch(): void {
  if (heartbeat) return
  try {
    licenseStatus()
  } catch {
    // licence bookkeeping must never block startup
  }
  heartbeat = setInterval(() => {
    try {
      licenseStatus()
    } catch {
      // keep the heartbeat alive; the next tick retries
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()
}

export function stopLicenseWatch(): void {
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
  if (!cache) return
  try {
    const now = Date.now()
    if (now > cache.lastSeenAt) cache.lastSeenAt = now
    if (now > (cache.highWaterAt ?? 0)) cache.highWaterAt = now
    writeData(cache, true)
  } catch {
    // best effort on shutdown
  }
}
