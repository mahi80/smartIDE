import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gitAuthEnvFor, parseRemote } from '../src/main/gitRemote.ts'

const TOKENS = { github: 'ghp_fake_github_token', gitlab: 'glpat_fake_gitlab_token' }
const tokenFor = (provider: 'github' | 'gitlab'): string | null => TOKENS[provider]
const BASE = { PATH: '/usr/bin' }

function authHeaders(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([key]) => key.startsWith('GIT_CONFIG_VALUE_'))
    .map(([, value]) => String(value))
    .filter((value) => /authorization/i.test(value))
}

test('parseRemote reads https and scp-style GitHub and GitLab remotes', () => {
  assert.deepEqual(parseRemote('https://github.com/acme/app.git'), {
    host: 'github',
    hostName: 'github.com',
    owner: 'acme',
    repo: 'app',
    url: 'https://github.com/acme/app.git'
  })
  assert.equal(parseRemote('git@github.com:acme/app.git')?.host, 'github')
  assert.equal(parseRemote('git@gitlab.com:group/sub/proj.git')?.owner, 'group/sub')
  assert.equal(parseRemote('ssh://git@gitlab.com/group/proj')?.host, 'gitlab')
})

test('parseRemote keeps other hosts but marks them as no provider', () => {
  const scp = parseRemote('git@git.example.com:team/demo.git')
  assert.equal(scp?.host, null)
  assert.equal(scp?.hostName, 'git.example.com')
  assert.equal(parseRemote('https://github.com.evil.example/acme/app')?.host, null)
})

test('parseRemote returns null for remotes it cannot read (push and pull still work)', () => {
  assert.equal(parseRemote('/srv/git/demo.git'), null)
  assert.equal(parseRemote(''), null)
  assert.equal(parseRemote(null), null)
})

test('github.com and gitlab.com get a token header scoped to that host', () => {
  const github = gitAuthEnvFor('github.com', tokenFor, BASE)
  assert.equal(github.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader')
  assert.equal(
    github.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from('x-access-token:ghp_fake_github_token').toString('base64')}`
  )
  const gitlab = gitAuthEnvFor('gitlab.com', tokenFor, BASE)
  assert.equal(gitlab.GIT_CONFIG_KEY_0, 'http.https://gitlab.com/.extraheader')
  assert.match(String(gitlab.GIT_CONFIG_VALUE_0), /^Authorization: Basic /)
  assert.equal(github.GIT_TERMINAL_PROMPT, '0')
})

test('no Authorization header for any host other than github.com or gitlab.com', () => {
  const hosts = [
    'git.example.com',
    'e2e-host',
    'github.com.evil.example',
    'evilgithub.com',
    'gitlab.company.internal',
    'GITHUB.COM.example',
    'github.com:443',
    'user@github.com',
    ''
  ]
  for (const host of hosts) {
    const env = gitAuthEnvFor(host, tokenFor, BASE)
    assert.deepEqual(authHeaders(env), [], `unexpected header for "${host}"`)
    assert.equal(env.GIT_CONFIG_COUNT, undefined, `unexpected git config for "${host}"`)
  }
})

test('every remote shape that is not GitHub or GitLab gets no header end to end', () => {
  const remotes = [
    '/srv/git/demo.git',
    'file:///srv/git/demo.git',
    'e2e-host:team/demo.git',
    'git@git.example.com:team/demo.git',
    'https://git.example.com/team/demo.git',
    'https://github.com.evil.example/acme/app.git'
  ]
  for (const url of remotes) {
    const env = gitAuthEnvFor(parseRemote(url)?.hostName ?? '', tokenFor, BASE)
    assert.deepEqual(authHeaders(env), [], `unexpected header for "${url}"`)
  }
})

test('no token means no header, even for github.com', () => {
  const env = gitAuthEnvFor('github.com', () => null, BASE)
  assert.deepEqual(authHeaders(env), [])
})

test('the base environment is copied, not modified', () => {
  const base = { PATH: '/usr/bin' }
  gitAuthEnvFor('github.com', tokenFor, base)
  assert.deepEqual(base, { PATH: '/usr/bin' })
})
