import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  TRIAL_MS,
  computeStatus,
  formatMachineId,
  machineHash,
  normalizeMachineKey,
  verifyLicenseKey
} from '../src/main/licenseCore.ts'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const MACHINE = machineHash('test-machine-1')

function makeKey(payload: Record<string, unknown>): string {
  const part = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const signature = sign(null, Buffer.from(part, 'utf8'), privateKey).toString('base64url')
  return `SMARTIDE-${part}.${signature}`
}

test('a signed key verifies on the machine it was issued for', () => {
  const key = makeKey({ v: 1, sub: 'smartide', mid: MACHINE, iat: 1_700_000_000 })
  const result = verifyLicenseKey(key, MACHINE, PUBLIC)
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.payload.mid, MACHINE)
})

test('a tampered payload fails the signature check', () => {
  const key = makeKey({ v: 1, sub: 'smartide', mid: MACHINE, iat: 1_700_000_000 })
  const [head, sig] = key.split('.')
  const payload = JSON.parse(Buffer.from(head.slice('SMARTIDE-'.length), 'base64url').toString())
  payload.mid = 'ffffffffffffffffffffffffffffffff'
  const forged = `SMARTIDE-${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`
  const result = verifyLicenseKey(forged, MACHINE, PUBLIC)
  assert.equal(result.ok, false)
})

test('a key issued for another machine is rejected', () => {
  const key = makeKey({ v: 1, sub: 'smartide', mid: MACHINE, iat: 1_700_000_000 })
  const result = verifyLicenseKey(key, machineHash('another-machine'), PUBLIC)
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /different machine/)
})

test('an expired key is rejected', () => {
  const key = makeKey({
    v: 1,
    sub: 'smartide',
    mid: MACHINE,
    iat: 1_600_000_000,
    exp: 1_600_000_001
  })
  const result = verifyLicenseKey(key, MACHINE, PUBLIC)
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.error, /expired/)
})

test('trial counts down and then expires', () => {
  const now = 1_800_000_000_000
  const almost = computeStatus({ firstRunAt: now - TRIAL_MS + 86_400_000 / 2, lastSeenAt: now }, MACHINE, now, PUBLIC)
  assert.equal(almost.state, 'trial')
  assert.equal(almost.daysLeft, 1)

  const over = computeStatus({ firstRunAt: now - TRIAL_MS - 1, lastSeenAt: now }, MACHINE, now, PUBLIC)
  assert.equal(over.state, 'expired')
  assert.equal(over.daysLeft, 0)
})

test('a valid key licenses the machine even after the trial window', () => {
  const now = 1_800_000_000_000
  const key = makeKey({ v: 1, sub: 'smartide', mid: MACHINE, iat: 1_700_000_000 })
  const status = computeStatus(
    { firstRunAt: now - TRIAL_MS - 86_400_000, lastSeenAt: now, key },
    MACHINE,
    now,
    PUBLIC
  )
  assert.equal(status.state, 'licensed')
  assert.equal(status.licensedAt, 1_700_000_000_000)
})

test('moving the clock backwards marks the trial expired', () => {
  const now = 1_800_000_000_000
  const status = computeStatus(
    { firstRunAt: now - 10 * 86_400_000, lastSeenAt: now },
    MACHINE,
    now - 3 * 86_400_000,
    PUBLIC
  )
  assert.equal(status.state, 'expired')
})

test('machine ids format for display and normalize back to hex', () => {
  const display = formatMachineId(MACHINE)
  assert.match(display, /^[0-9A-F]{4}(-[0-9A-F]{4}){7}$/)
  assert.equal(normalizeMachineKey(display), MACHINE)
  assert.equal(normalizeMachineKey('  ' + display.toLowerCase() + ' '), MACHINE)
})
