import { randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * Pair-token and session-credential store.
 *
 * Anyone on the same Wi-Fi can port-scan this machine, so the LAN is not a
 * trust boundary. What protects the session is a short-lived one-time token
 * that only exists on screen as a QR code, exchanged immediately for an
 * opaque session id.
 *
 * The token travels in the URL FRAGMENT: fragments are not sent to the server,
 * do not appear in access logs, and are not passed on in a Referer header.
 *
 * Sessions live in memory for this prototype, so restarting SmartIDE requires
 * a fresh scan. The cookie lives 12 hours; the server session is dropped when
 * the app quits.
 */

export const SESSION_COOKIE = '__Host-smartide_phone'
export const PAIR_TOKEN_TTL_MS = 120_000
/** Kept after expiry so a late scan gets "expired" instead of "unknown". */
export const PAIR_TOKEN_GRACE_MS = 10 * 60_000

const PAIR_ATTEMPT_LIMIT = 8
const PAIR_ATTEMPT_WINDOW_MS = 60_000
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

export interface DeviceSession {
  sid: string
  createdAt: number
  lastSeen: number
  address: string
}

export type RedeemResult =
  | { ok: true; sid: string }
  | { ok: false; reason: 'unknown' | 'expired' | 'used' | 'rate_limited' }

interface PairToken {
  token: string
  expiresAt: number
  used: boolean
}

function constantTimeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  // timingSafeEqual throws on length mismatch, which itself leaks length, but
  // token length is fixed and public, so this is not a real signal.
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

export class PairingStore {
  private tokens = new Map<string, PairToken>()
  private sessions = new Map<string, DeviceSession>()
  private attempts: number[] = []

  /** Mint a token for the QR code. Any previous token is invalidated. */
  issue(now = Date.now()): string {
    this.tokens.clear()
    const token = randomBytes(24).toString('base64url')
    this.tokens.set(token, { token, expiresAt: now + PAIR_TOKEN_TTL_MS, used: false })
    return token
  }

  get currentToken(): string | null {
    for (const token of this.tokens.values()) {
      if (!token.used && token.expiresAt > Date.now()) return token.token
    }
    return null
  }

  redeem(token: string, address: string, now = Date.now()): RedeemResult {
    // Check the budget before any lookup, so a guess costs an attempt rather
    // than leaking whether the token existed.
    this.attempts = this.attempts.filter((t) => now - t < PAIR_ATTEMPT_WINDOW_MS)
    if (this.attempts.length >= PAIR_ATTEMPT_LIMIT) return { ok: false, reason: 'rate_limited' }

    // Only failures count. A successful redemption is not a guess, and counting
    // it would lock out pairing a phone and a second device in one minute.
    const fail = (reason: 'unknown' | 'expired' | 'used'): RedeemResult => {
      this.attempts.push(now)
      return { ok: false, reason }
    }

    let found: PairToken | undefined
    for (const candidate of this.tokens.values()) {
      if (constantTimeEquals(candidate.token, token)) {
        found = candidate
        break
      }
    }
    if (!found) return fail('unknown')
    if (found.used) return fail('used')
    if (found.expiresAt <= now) return fail('expired')

    found.used = true
    const sid = randomBytes(32).toString('base64url')
    this.sessions.set(sid, { sid, createdAt: now, lastSeen: now, address })
    return { ok: true, sid }
  }

  validate(sid: string | undefined, now = Date.now()): DeviceSession | null {
    if (!sid) return null
    const session = this.sessions.get(sid)
    if (!session) return null
    if (now - session.createdAt > SESSION_TTL_MS) {
      this.sessions.delete(sid)
      return null
    }
    session.lastSeen = now
    return session
  }

  revokeAll(): void {
    this.sessions.clear()
    this.tokens.clear()
  }

  get sessionCount(): number {
    return this.sessions.size
  }

  sweep(now = Date.now()): void {
    for (const [key, token] of this.tokens) {
      if (token.used || now - token.expiresAt > PAIR_TOKEN_GRACE_MS) this.tokens.delete(key)
    }
    for (const [sid, session] of this.sessions) {
      if (now - session.createdAt > SESSION_TTL_MS) this.sessions.delete(sid)
    }
    this.attempts = this.attempts.filter((t) => now - t < PAIR_ATTEMPT_WINDOW_MS)
  }
}
