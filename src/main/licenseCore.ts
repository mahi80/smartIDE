import { createHash, createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto'
import type { LicenseStatus } from '../shared/types'

export const TRIAL_DAYS = 90
export const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000
export const TRIAL_USE_DAYS = 60
export const TRIAL_USE_MS = TRIAL_USE_DAYS * 24 * 60 * 60 * 1000
export const CLOCK_SKEW_MS = 10 * 60 * 1000
export const PUBLIC_KEY_B64 = 'MCowBQYDK2VwAyEAOVGgZyoyNt6bH7c4TfL6/w2hbr84Dw6GzUtI5vJJgY0='

export interface LicenseData {
  firstRunAt: number
  lastSeenAt: number
  highWaterAt?: number
  usedMs?: number
  key?: string
}

export interface LicensePayload {
  v: number
  sub: string
  mid?: string
  mids?: string[]
  iat: number
  nbf?: number
  exp?: number
  jti?: string
  plan?: string
}

export type VerifyResult =
  | { ok: true; payload: LicensePayload }
  | { ok: false; error: string }

export type StateRead = { ok: true; data: LicenseData; sealed: boolean } | { ok: false }

function fromBase64Url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function machineHash(raw: string): string {
  return createHash('sha256').update(`smartide:${raw}`).digest('hex').slice(0, 32)
}

export function formatMachineId(hex: string): string {
  return hex.toUpperCase().replace(/(.{4})(?=.)/g, '$1-')
}

export function normalizeMachineKey(input: string): string {
  return input.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
}

export function verifyLicenseKey(
  keyText: string,
  machineHex: string,
  publicKeyB64 = PUBLIC_KEY_B64,
  now = Date.now()
): VerifyResult {
  const raw = keyText.trim()
  if (!raw) return { ok: false, error: 'Paste the licence key first.' }
  if (!/^SMARTIDE-[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw)) {
    return { ok: false, error: 'That does not look like a SmartIDE licence key.' }
  }
  const body = raw.slice('SMARTIDE-'.length)
  const dot = body.indexOf('.')
  const payloadPart = body.slice(0, dot)
  const signaturePart = body.slice(dot + 1)

  let payload: LicensePayload
  try {
    payload = JSON.parse(fromBase64Url(payloadPart).toString('utf8')) as LicensePayload
  } catch {
    return { ok: false, error: 'The licence key is damaged.' }
  }
  if (
    (payload?.v !== 1 && payload?.v !== 2) ||
    payload?.sub !== 'smartide' ||
    typeof payload?.iat !== 'number'
  ) {
    return { ok: false, error: 'The licence key is not for SmartIDE.' }
  }

  let valid = false
  try {
    const publicKey = createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64'),
      format: 'der',
      type: 'spki'
    })
    valid = verify(
      null,
      Buffer.from(payloadPart, 'utf8'),
      publicKey,
      fromBase64Url(signaturePart)
    )
  } catch {
    valid = false
  }
  if (!valid) return { ok: false, error: 'The licence signature is not valid.' }

  if (payload.v === 2) {
    const complete =
      typeof payload.jti === 'string' &&
      payload.jti.trim().length > 0 &&
      typeof payload.plan === 'string' &&
      payload.plan.trim().length > 0 &&
      isFiniteNumber(payload.exp)
    if (!complete) return { ok: false, error: 'The licence key is not for SmartIDE.' }
  }

  if (payload.v === 1) {
    if (payload.mid !== machineHex) {
      return { ok: false, error: 'This licence was issued for a different machine.' }
    }
    if (typeof payload.exp === 'number' && now > payload.exp * 1000) {
      return { ok: false, error: 'This licence has expired.' }
    }
    return { ok: true, payload }
  }

  const boundMachines = [payload.mid, ...(Array.isArray(payload.mids) ? payload.mids : [])].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  if (!boundMachines.includes(machineHex)) {
    return { ok: false, error: 'This licence was issued for a different machine.' }
  }
  if (payload.iat * 1000 > now + CLOCK_SKEW_MS) {
    return { ok: false, error: 'This licence key is not valid yet.' }
  }
  if (isFiniteNumber(payload.nbf) && payload.nbf * 1000 > now + CLOCK_SKEW_MS) {
    return { ok: false, error: 'This licence key is not valid yet.' }
  }
  if (typeof payload.exp !== 'number' || now > payload.exp * 1000) {
    return { ok: false, error: 'This licence has expired.' }
  }
  return { ok: true, payload }
}

export function computeStatus(
  data: LicenseData,
  machineHex: string,
  now = Date.now(),
  publicKeyB64 = PUBLIC_KEY_B64
): LicenseStatus {
  const expiresAt = data.firstRunAt + TRIAL_MS
  const base = {
    daysLeft: 0,
    trialStartedAt: data.firstRunAt,
    expiresAt,
    machineId: formatMachineId(machineHex)
  }
  if (data.key) {
    const result = verifyLicenseKey(data.key, machineHex, publicKeyB64, now)
    if (result.ok) {
      const expires = typeof result.payload.exp === 'number' ? result.payload.exp * 1000 : 0
      if (!expires || expires > now) {
        return {
          ...base,
          state: 'licensed',
          licensedAt: result.payload.iat * 1000,
          ...(result.payload.plan ? { plan: result.payload.plan } : {})
        }
      }
    }
  }
  const highWater = Math.max(data.highWaterAt ?? 0, data.lastSeenAt, data.firstRunAt)
  const clockRolledBack = now < highWater - CLOCK_SKEW_MS
  const usedMs = data.usedMs ?? 0
  if (clockRolledBack || now >= expiresAt || usedMs >= TRIAL_USE_MS) {
    return { ...base, state: 'expired' }
  }
  const daysByClock = Math.ceil((expiresAt - now) / (24 * 60 * 60 * 1000))
  const daysByUse = Math.ceil((TRIAL_USE_MS - usedMs) / (24 * 60 * 60 * 1000))
  return {
    ...base,
    state: 'trial',
    daysLeft: Math.max(1, Math.min(daysByClock, daysByUse))
  }
}

// The seal below is tamper-evidence, not secrecy: anyone with the binary can
// recompute it. It stops hand-editing the state files on disk.
const STATE_SEAL_KEY = 'smartide-license-state-v2:7b3c1e5a9d4f2068c8a1b7e3f9d25c40'

export function stateTag(data: LicenseData): string {
  const canonical = [
    data.firstRunAt,
    data.lastSeenAt,
    data.highWaterAt ?? 0,
    data.usedMs ?? 0,
    data.key ?? ''
  ]
    .map((value) => String(value))
    .join('|')
  return createHmac('sha256', STATE_SEAL_KEY)
    .update(`smartide-state-v2|${canonical}`)
    .digest('base64url')
}

export function sanitizeLicenseData(raw: unknown): LicenseData | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (
    !isFiniteNumber(value.firstRunAt) ||
    value.firstRunAt < 0 ||
    !isFiniteNumber(value.lastSeenAt) ||
    value.lastSeenAt < 0
  ) {
    return null
  }
  const data: LicenseData = {
    firstRunAt: Math.floor(value.firstRunAt),
    lastSeenAt: Math.floor(value.lastSeenAt)
  }
  if (isFiniteNumber(value.highWaterAt) && value.highWaterAt >= 0) {
    data.highWaterAt = Math.floor(value.highWaterAt)
  }
  if (isFiniteNumber(value.usedMs) && value.usedMs >= 0) {
    data.usedMs = Math.floor(value.usedMs)
  }
  if (typeof value.key === 'string' && value.key.trim()) {
    data.key = value.key.trim()
  }
  return data
}

export function sealState(data: LicenseData): string {
  const clean = sanitizeLicenseData(data)
  if (!clean) throw new Error('Invalid licence state.')
  return JSON.stringify({ v: 2, data: clean, sig: stateTag(clean) })
}

function sameTag(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function openState(raw: unknown): StateRead {
  if (!raw || typeof raw !== 'object') return { ok: false }
  const value = raw as Record<string, unknown>
  if (value.v === 2) {
    if (typeof value.sig !== 'string') return { ok: false }
    const clean = sanitizeLicenseData(value.data)
    if (!clean) return { ok: false }
    if (!sameTag(stateTag(clean), value.sig)) return { ok: false }
    return { ok: true, data: clean, sealed: true }
  }
  if (value.v === 1) {
    const clean = sanitizeLicenseData(value.data)
    if (!clean) return { ok: false }
    return { ok: true, data: clean, sealed: false }
  }
  return { ok: false }
}

export function readStoredState(text: string, decrypt: (enc: string) => string | null): StateRead {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false }
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false }
  const value = parsed as Record<string, unknown>
  if (typeof value.enc === 'string') {
    const plain = decrypt(value.enc)
    if (!plain) return { ok: false }
    let inner: unknown
    try {
      inner = JSON.parse(plain)
    } catch {
      return { ok: false }
    }
    if (inner && typeof inner === 'object' && (inner as Record<string, unknown>).v === 2) {
      return openState(inner)
    }
    const clean = sanitizeLicenseData(inner)
    return clean ? { ok: true, data: clean, sealed: false } : { ok: false }
  }
  return openState(parsed)
}

export function mergeLicenseData(states: LicenseData[]): LicenseData {
  if (!states.length) throw new Error('No licence state to merge.')
  const firstRunAt = Math.min(...states.map((state) => state.firstRunAt))
  const lastSeenAt = Math.max(...states.map((state) => state.lastSeenAt))
  const highWaterAt = Math.max(
    firstRunAt,
    lastSeenAt,
    ...states.map((state) => state.highWaterAt ?? 0)
  )
  const usedMs = Math.max(...states.map((state) => state.usedMs ?? 0))
  const key = states.map((state) => state.key).find((value): value is string => Boolean(value))
  return { firstRunAt, lastSeenAt, highWaterAt, usedMs, ...(key ? { key } : {}) }
}

export function expiredState(): LicenseData {
  return { firstRunAt: 0, lastSeenAt: 0, highWaterAt: 0, usedMs: TRIAL_USE_MS }
}

export function freshState(now: number): LicenseData {
  return { firstRunAt: now, lastSeenAt: now, highWaterAt: now, usedMs: 0 }
}
