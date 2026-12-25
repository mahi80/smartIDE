import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import {
  CLOCK_SKEW_MS,
  TRIAL_MS,
  TRIAL_USE_MS,
  computeStatus,
  expiredState,
  formatMachineId,
  freshState,
  machineHash,
  mergeLicenseData,
  normalizeMachineKey,
  openState,
  readStoredState,
  sanitizeLicenseData,
  sealState,
  stateTag,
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

test('v2 keys carry jti, plan and exp and surface the plan', () => {
  const now = 1_800_000_000_000
  const key = makeKey({
    v: 2,
    sub: 'smartide',
    mid: MACHINE,
    iat: 1_799_000_000,
    exp: 1_900_000_000,
    jti: 'lic-0001',
    plan: 'personal'
  })
  const result = verifyLicenseKey(key, MACHINE, PUBLIC, now)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.payload.plan, 'personal')
    assert.equal(result.payload.jti, 'lic-0001')
  }
  const status = computeStatus({ firstRunAt: now, lastSeenAt: now, key }, MACHINE, now, PUBLIC)
  assert.equal(status.state, 'licensed')
  assert.equal(status.plan, 'personal')
})

test('v2 keys require jti, plan and exp', () => {
  const now = 1_800_000_000_000
  for (const missing of ['jti', 'plan', 'exp']) {
    const payload: Record<string, unknown> = {
      v: 2,
      sub: 'smartide',
      mid: MACHINE,
      iat: 1_799_000_000,
      exp: 1_900_000_000,
      jti: 'lic-0001',
      plan: 'personal'
    }
    delete payload[missing]
    const result = verifyLicenseKey(makeKey(payload), MACHINE, PUBLIC, now)
    assert.equal(result.ok, false, `missing ${missing} should fail`)
  }
})

test('v2 keys can bind several machines with mids', () => {
  const now = 1_800_000_000_000
  const other = machineHash('other-machine')
  const key = makeKey({
    v: 2,
    sub: 'smartide',
    mids: [other, MACHINE],
    iat: 1_799_000_000,
    exp: 1_900_000_000,
    jti: 'lic-0002',
    plan: 'team'
  })
  assert.equal(verifyLicenseKey(key, MACHINE, PUBLIC, now).ok, true)
  assert.equal(verifyLicenseKey(key, other, PUBLIC, now).ok, true)
  const stranger = verifyLicenseKey(key, machineHash('third-machine'), PUBLIC, now)
  assert.equal(stranger.ok, false)
  if (!stranger.ok) assert.match(stranger.error, /different machine/)
})

test('v2 keys reject expiry and future issue times', () => {
  const now = 1_800_000_000_000
  const expired = makeKey({
    v: 2,
    sub: 'smartide',
    mid: MACHINE,
    iat: 1_700_000_000,
    exp: 1_799_999_999,
    jti: 'lic-0003',
    plan: 'personal'
  })
  const expiredResult = verifyLicenseKey(expired, MACHINE, PUBLIC, now)
  assert.equal(expiredResult.ok, false)
  if (!expiredResult.ok) assert.match(expiredResult.error, /expired/)

  const future = makeKey({
    v: 2,
    sub: 'smartide',
    mid: MACHINE,
    iat: 1_800_003_600,
    exp: 1_900_000_000,
    jti: 'lic-0004',
    plan: 'personal'
  })
  const futureResult = verifyLicenseKey(future, MACHINE, PUBLIC, now)
  assert.equal(futureResult.ok, false)
  if (!futureResult.ok) assert.match(futureResult.error, /not valid yet/)
})

test('sealed state round-trips and rejects edits', () => {
  const data = {
    firstRunAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_100_000,
    highWaterAt: 1_700_000_100_000,
    usedMs: 5_000
  }
  const text = sealState(data)
  const opened = openState(JSON.parse(text))
  assert.equal(opened.ok, true)
  if (opened.ok) {
    assert.equal(opened.sealed, true)
    assert.deepEqual(opened.data, data)
  }
  const edited = JSON.parse(text)
  edited.data.firstRunAt = 1_750_000_000_000
  assert.equal(openState(edited).ok, false)
  const wrongSig = JSON.parse(text)
  wrongSig.sig = 'x' + wrongSig.sig.slice(1)
  assert.equal(openState(wrongSig).ok, false)
  assert.notEqual(stateTag(data), stateTag({ ...data, usedMs: 4_999 }))
})

test('legacy unsigned state is accepted and encrypted state decrypts through the callback', () => {
  const legacy = { v: 1, data: { firstRunAt: 1_700_000_000_000, lastSeenAt: 1_700_000_100_000 } }
  const legacyRead = readStoredState(JSON.stringify(legacy), () => null)
  assert.equal(legacyRead.ok, true)
  if (legacyRead.ok) assert.equal(legacyRead.sealed, false)

  const data = {
    firstRunAt: 1_700_000_000_000,
    lastSeenAt: 1_700_000_100_000,
    highWaterAt: 1_700_000_100_000,
    usedMs: 0
  }
  const decrypt = (enc: string): string => Buffer.from(enc, 'base64').toString('utf8')
  const encrypted = JSON.stringify({
    v: 2,
    enc: Buffer.from(sealState(data)).toString('base64')
  })
  const encryptedRead = readStoredState(encrypted, decrypt)
  assert.equal(encryptedRead.ok, true)
  if (encryptedRead.ok) {
    assert.equal(encryptedRead.sealed, true)
    assert.deepEqual(encryptedRead.data, data)
  }
  assert.equal(readStoredState(encrypted, () => null).ok, false)

  const legacyEnc = JSON.stringify({
    v: 1,
    enc: Buffer.from(JSON.stringify({ firstRunAt: 1, lastSeenAt: 2 })).toString('base64')
  })
  const legacyEncRead = readStoredState(legacyEnc, decrypt)
  assert.equal(legacyEncRead.ok, true)
  if (legacyEncRead.ok) assert.deepEqual(legacyEncRead.data, { firstRunAt: 1, lastSeenAt: 2 })

  assert.equal(readStoredState('not json', () => null).ok, false)
  assert.equal(sanitizeLicenseData({ firstRunAt: 'x', lastSeenAt: 1 }), null)
})

test('merge keeps the earliest start, latest activity and highest usage', () => {
  const merged = mergeLicenseData([
    { firstRunAt: 1_000, lastSeenAt: 2_000, highWaterAt: 2_000, usedMs: 100 },
    { firstRunAt: 600, lastSeenAt: 3_000, highWaterAt: 3_000, usedMs: 50, key: 'SMARTIDE-a.b' },
    { firstRunAt: 900, lastSeenAt: 1_500, usedMs: 400 }
  ])
  assert.deepEqual(merged, {
    firstRunAt: 600,
    lastSeenAt: 3_000,
    highWaterAt: 3_000,
    usedMs: 400,
    key: 'SMARTIDE-a.b'
  })
})

test('small clock skew is tolerated but a larger rollback expires the trial', () => {
  const now = 1_800_000_000_000
  const data = { firstRunAt: now - 10 * 86_400_000, lastSeenAt: now, highWaterAt: now, usedMs: 0 }
  const slight = computeStatus(data, MACHINE, now - CLOCK_SKEW_MS + 60_000, PUBLIC)
  assert.equal(slight.state, 'trial')
  const rolled = computeStatus(data, MACHINE, now - CLOCK_SKEW_MS - 1, PUBLIC)
  assert.equal(rolled.state, 'expired')
})

test('the trial expires after 60 days of active use inside the calendar window', () => {
  const now = 1_800_000_000_000
  const fresh = freshState(now - 10 * 86_400_000)
  assert.equal(computeStatus(fresh, MACHINE, now, PUBLIC).daysLeft, 60)

  const partlyUsed = computeStatus(
    { ...fresh, usedMs: TRIAL_USE_MS - 86_400_000 + 1_000 },
    MACHINE,
    now,
    PUBLIC
  )
  assert.equal(partlyUsed.state, 'trial')
  assert.equal(partlyUsed.daysLeft, 1)

  const exhausted = computeStatus({ ...fresh, usedMs: TRIAL_USE_MS }, MACHINE, now, PUBLIC)
  assert.equal(exhausted.state, 'expired')
  assert.equal(exhausted.daysLeft, 0)
  assert.equal(computeStatus(expiredState(), MACHINE, now, PUBLIC).state, 'expired')
})
