import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CloudProvider } from '../src/shared/types.ts'
import { gitAuthEnvFor, parseRemote, providerForHost } from '../src/main/gitRemote.ts'

const TOKENS: Record<CloudProvider, string> = {
  github: 'ghp_fake_github_token',
  'github-enterprise': 'ghp_fake_ghe_token',
  gitlab: 'glpat_fake_gitlab_token',
  'gitlab-enterprise': 'glpat_fake_gle_token'
}
const tokenFor = (provider: CloudProvider): string | null => TOKENS[provider]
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

test('configured enterprise hosts parse to their enterprise provider only', () => {
  const hosts = {
    githubEnterprise: 'https://git.corp.example',
    gitlabEnterprise: 'https://gitlab.corp.example:8443'
  }
  assert.equal(providerForHost('git.corp.example', hosts), 'github-enterprise')
  assert.equal(providerForHost('gitlab.corp.example:8443', hosts), 'gitlab-enterprise')
  assert.equal(providerForHost('gitlab.corp.example', hosts), null)
  assert.equal(providerForHost('git.corp.example:8443', hosts), null)
  assert.equal(providerForHost('github.com', hosts), 'github')
  assert.equal(providerForHost('gitlab.com', hosts), 'gitlab')
  assert.equal(parseRemote('https://git.corp.example/team/app.git', hosts)?.host, 'github-enterprise')
  assert.equal(parseRemote('git@gitlab.corp.example:group/app.git', hosts)?.host, null)
  assert.equal(
    parseRemote('https://gitlab.corp.example:8443/group/app.git', hosts)?.host,
    'gitlab-enterprise'
  )
  assert.equal(
    parseRemote('ssh://git@gitlab.corp.example:8443/group/app.git', hosts)?.host,
    'gitlab-enterprise'
  )
  assert.equal(parseRemote('git@git.corp.example:team/app.git', hosts)?.host, 'github-enterprise')
})

test('enterprise hosts get headers scoped to their exact authority', () => {
  const hosts = {
    githubEnterprise: 'https://git.corp.example',
    gitlabEnterprise: 'https://gitlab.corp.example:8443'
  }
  const github = gitAuthEnvFor('git.corp.example', tokenFor, BASE, hosts)
  assert.equal(github.GIT_CONFIG_KEY_0, 'http.https://git.corp.example/.extraheader')
  assert.equal(
    github.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from('x-access-token:ghp_fake_ghe_token').toString('base64')}`
  )
  const gitlab = gitAuthEnvFor('gitlab.corp.example:8443', tokenFor, BASE, hosts)
  assert.equal(gitlab.GIT_CONFIG_KEY_0, 'http.https://gitlab.corp.example:8443/.extraheader')
  assert.equal(
    gitlab.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from('oauth2:glpat_fake_gle_token').toString('base64')}`
  )
})

test('unconfigured lookalike enterprise hosts get no header', () => {
  const hosts = {
    githubEnterprise: 'https://git.corp.example',
    gitlabEnterprise: 'https://gitlab.corp.example:8443'
  }
  for (const host of [
    'git.corp.example.evil.example',
    'evilgit.corp.example',
    'gitlab.corp.example',
    'gitlab.corp.example:443',
    'ghe.example.com'
  ]) {
    const env = gitAuthEnvFor(host, tokenFor, BASE, hosts)
    assert.deepEqual(authHeaders(env), [], `unexpected header for "${host}"`)
    assert.equal(env.GIT_CONFIG_COUNT, undefined, `unexpected git config for "${host}"`)
  }
})
