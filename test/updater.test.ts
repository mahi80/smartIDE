import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions } from '../src/main/updaterCore.ts'

test('compares dotted versions numerically', () => {
  assert.equal(compareVersions('0.1.16', '0.1.15'), 1)
  assert.equal(compareVersions('0.1.15', '0.1.16'), -1)
  assert.equal(compareVersions('0.1.16', '0.1.16'), 0)
  assert.equal(compareVersions('0.2.0', '0.10.0'), -1)
  assert.equal(compareVersions('1.0', '1.0.0'), 0)
})

test('accepts a v prefix and ignores prerelease suffixes', () => {
  assert.equal(compareVersions('v0.1.17', '0.1.16'), 1)
  assert.equal(compareVersions('0.1.16-beta.1', '0.1.16'), 0)
})
