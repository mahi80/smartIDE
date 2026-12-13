import { app, safeStorage } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import type { LicenseActivation, LicenseStatus } from '../shared/types'
import {
  computeStatus,
  machineHash,
  verifyLicenseKey,
  type LicenseData
} from './licenseCore'

interface StoredFile {
  v: 1
  enc?: string
  data?: LicenseData
}

let cache: LicenseData | null = null
let lastWrite = 0
let machineHexCache: string | null = null

// Checkout page for licence purchases (Gumroad, Razorpay, UPI page, …).
// Leave empty to only show the "send your Machine ID" instructions in the app.
const BUY_URL = ''

function licensePath(): string {
  return join(app.getPath('userData'), 'license.json')
}

function readRawMachineId(): string {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'reg',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 }
      )
      const match = out.match(/MachineGuid\s+REG_SZ\s+([\w-]+)/i)
      if (match) return match[1]
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 4000
      })
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
      if (match) return match[1]
    } else if (existsSync('/etc/machine-id')) {
      const value = readFileSync('/etc/machine-id', 'utf8').trim()
      if (value) return value
    }
  } catch {
    // fall through to the hostname fingerprint
  }
  return `${hostname()}:${process.platform}:${process.arch}`
}

export function machineHex(): string {
  if (!machineHexCache) machineHexCache = machineHash(readRawMachineId())
  return machineHexCache
}

function readData(): LicenseData {
  if (cache) return cache
  const now = Date.now()
  try {
    const stored = JSON.parse(readFileSync(licensePath(), 'utf8')) as StoredFile
    let data = stored.data
    if (stored.enc && safeStorage.isEncryptionAvailable()) {
      data = JSON.parse(
        safeStorage.decryptString(Buffer.from(stored.enc, 'base64'))
      ) as LicenseData
    }
    if (data && typeof data.firstRunAt === 'number' && typeof data.lastSeenAt === 'number') {
      cache = { firstRunAt: data.firstRunAt, lastSeenAt: data.lastSeenAt, key: data.key }
      return cache
    }
  } catch {
    // missing or unreadable state starts a fresh trial below
  }
  cache = { firstRunAt: now, lastSeenAt: now }
  writeData(cache, true)
  return cache
}

function writeData(data: LicenseData, force = false): void {
  const now = Date.now()
  if (!force && now - lastWrite < 60 * 60 * 1000) return
  try {
    mkdirSync(dirname(licensePath()), { recursive: true })
    const stored: StoredFile = safeStorage.isEncryptionAvailable()
      ? { v: 1, enc: safeStorage.encryptString(JSON.stringify(data)).toString('base64') }
      : { v: 1, data }
    writeFileSync(licensePath(), JSON.stringify(stored))
    lastWrite = now
  } catch {
    // a read-only profile should not crash the app over licence bookkeeping
  }
}

export function licenseStatus(): LicenseStatus {
  const data = readData()
  const now = Date.now()
  const status = computeStatus(data, machineHex(), now)
  if (now > data.lastSeenAt) {
    data.lastSeenAt = now
    writeData(data)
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
