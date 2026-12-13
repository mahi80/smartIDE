import { createHash, createPublicKey, verify } from 'node:crypto'
import type { LicenseStatus } from '../shared/types'

export const TRIAL_DAYS = 90
export const TRIAL_MS = TRIAL_DAYS * 24 * 60 * 60 * 1000
export const CLOCK_ROLLBACK_MS = 48 * 60 * 60 * 1000
export const PUBLIC_KEY_B64 = 'MCowBQYDK2VwAyEAOVGgZyoyNt6bH7c4TfL6/w2hbr84Dw6GzUtI5vJJgY0='

export interface LicenseData {
  firstRunAt: number
  lastSeenAt: number
  key?: string
}

export interface LicensePayload {
  v: number
  sub: string
  mid: string
  iat: number
  exp?: number
}

export type VerifyResult =
  | { ok: true; payload: LicensePayload }
  | { ok: false; error: string }

export function machineHash(raw: string): string {
  return createHash('sha256').update(`smartide:${raw}`).digest('hex').slice(0, 32)
}

export function formatMachineId(hex: string): string {
  return hex.toUpperCase().replace(/(.{4})(?=.)/g, '$1-')
}

export function normalizeMachineKey(input: string): string {
  return input.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
}

function fromBase64Url(text: string): Buffer {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

export function verifyLicenseKey(
  keyText: string,
  machineHex: string,
  publicKeyB64 = PUBLIC_KEY_B64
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
  if (payload?.v !== 1 || payload?.sub !== 'smartide' || typeof payload?.iat !== 'number') {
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
  if (payload.mid !== machineHex) {
    return { ok: false, error: 'This licence was issued for a different machine.' }
  }
  if (typeof payload.exp === 'number' && Date.now() > payload.exp * 1000) {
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
    const result = verifyLicenseKey(data.key, machineHex, publicKeyB64)
    if (result.ok) {
      const expires = typeof result.payload.exp === 'number' ? result.payload.exp * 1000 : 0
      if (!expires || expires > now) {
        return { ...base, state: 'licensed', licensedAt: result.payload.iat * 1000 }
      }
    }
  }
  const clockRolledBack = now < data.lastSeenAt - CLOCK_ROLLBACK_MS
  if (clockRolledBack || now >= expiresAt) return { ...base, state: 'expired' }
  return {
    ...base,
    state: 'trial',
    daysLeft: Math.max(1, Math.ceil((expiresAt - now) / (24 * 60 * 60 * 1000)))
  }
}
