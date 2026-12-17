import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSshArgs,
  describeRemoteHost,
  parseLsOutput,
  shellQuotePosix,
  validateRemoteHostInput
} from '../src/shared/remoteCore.ts'

test('validateRemoteHostInput normalizes and rejects unsafe values', () => {
  const host = validateRemoteHostInput({ name: 'GPU box', host: 'gpu.example.com', user: 'dev' })
  assert.equal(host.port, 22)
  assert.equal(host.remoteRoot, '~')
  assert.equal(host.identityPath, '')
  assert.throws(() => validateRemoteHostInput({ host: '-oProxyCommand=x', user: 'dev' }), /Host/)
  assert.throws(() => validateRemoteHostInput({ host: 'box', user: 'bad user' }), /SSH user/)
  assert.throws(() => validateRemoteHostInput({ host: 'box', user: 'dev', port: 70000 }), /Port/)
  const named = validateRemoteHostInput({ host: '10.0.0.4', user: 'me', port: 2222, identityPath: 'C:/keys/id_ed25519', remoteRoot: '/srv/app' })
  assert.equal(named.name, 'me@10.0.0.4')
  assert.equal(named.port, 2222)
})

test('buildSshArgs builds non-interactive ssh invocation', () => {
  const args = buildSshArgs(
    { host: 'box', port: 2222, user: 'dev', identityPath: '/home/dev/.ssh/id_ed25519' },
    'echo ok',
    { connectTimeout: 15 }
  )
  assert.deepEqual(args, [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-p', '2222',
    '-i', '/home/dev/.ssh/id_ed25519',
    'dev@box',
    'echo ok'
  ])
  const minimal = buildSshArgs({ host: 'box', port: 22, user: 'dev', identityPath: '' }, 'ls')
  assert.deepEqual(minimal.slice(-2), ['dev@box', 'ls'])
})

test('shellQuotePosix escapes single quotes', () => {
  assert.equal(shellQuotePosix("it's"), `'it'\\''s'`)
  assert.equal(shellQuotePosix('/srv/app'), `'/srv/app'`)
})

test('parseLsOutput lists directories first and skips dot entries', () => {
  const entries = parseLsOutput('./\n../\nREADME.md\nsrc/\nmy dir/\nnotes.txt\n\n')
  assert.deepEqual(entries, [
    { name: 'my dir', dir: true },
    { name: 'src', dir: true },
    { name: 'notes.txt', dir: false },
    { name: 'README.md', dir: false }
  ])
  assert.equal(parseLsOutput('').length, 0)
})

test('describeRemoteHost includes endpoint', () => {
  assert.equal(describeRemoteHost({ name: 'GPU', host: 'gpu.local', user: 'dev', port: 22 }), 'GPU (dev@gpu.local:22)')
})
