import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PAIR_TOKEN_GRACE_MS,
  PAIR_TOKEN_TTL_MS,
  PairingStore
} from '../src/main/phone/pairing.ts'

test('an expired token still reports expired after a sweep', () => {
  const store = new PairingStore()
  const issuedAt = 1_000_000
  const token = store.issue(issuedAt)
  const afterExpiry = issuedAt + PAIR_TOKEN_TTL_MS + 1

  assert.deepEqual(store.redeem(token, '192.168.1.13', afterExpiry), {
    ok: false,
    reason: 'expired'
  })

  store.sweep(afterExpiry + 1)

  assert.deepEqual(store.redeem(token, '192.168.1.13', afterExpiry + 2), {
    ok: false,
    reason: 'expired'
  })
})

test('an expired token is dropped once the grace period ends', () => {
  const store = new PairingStore()
  const issuedAt = 1_000_000
  const token = store.issue(issuedAt)
  const afterGrace = issuedAt + PAIR_TOKEN_TTL_MS + PAIR_TOKEN_GRACE_MS + 1

  store.sweep(afterGrace)

  assert.deepEqual(store.redeem(token, '192.168.1.13', afterGrace + 1), {
    ok: false,
    reason: 'unknown'
  })
})
