import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CLOUD_PROVIDERS,
  cloudClonePlaceholder,
  cloudLabel,
  cloudProviderReady,
  cloudRequestLabel,
  cloudTokenSource,
  enterpriseHost,
  isCloudProvider,
  normalizeEnterpriseUrl
} from '../src/shared/cloudHostCore.ts'
import type { SettingsStatus } from '../src/shared/types.ts'

function status(overrides: Partial<SettingsStatus> = {}): SettingsStatus {
  return {
    keySource: 'none',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    localBaseUrl: '',
    openRouterKeySource: 'none',
    openRouterModel: 'openrouter/auto',
    githubTokenSource: 'none',
    gitlabTokenSource: 'none',
    githubEnterpriseUrl: '',
    githubEnterpriseTokenSource: 'none',
    gitlabEnterpriseUrl: '',
    gitlabEnterpriseTokenSource: 'none',
    pgUrlSource: 'none',
    runtime: 'windows',
    wslDistro: '',
    ...overrides
  } as SettingsStatus
}

test('four repository hosts are recognized and labeled', () => {
  assert.deepEqual(CLOUD_PROVIDERS, [
    'github',
    'github-enterprise',
    'gitlab',
    'gitlab-enterprise'
  ])
  assert.equal(isCloudProvider('github'), true)
  assert.equal(isCloudProvider('github-enterprise'), true)
  assert.equal(isCloudProvider('bitbucket'), false)
  assert.equal(cloudLabel('github'), 'GitHub')
  assert.equal(cloudLabel('github-enterprise'), 'GitHub Enterprise')
  assert.equal(cloudLabel('gitlab'), 'GitLab')
  assert.equal(cloudLabel('gitlab-enterprise'), 'GitLab Enterprise')
  assert.equal(cloudRequestLabel('github-enterprise'), 'pull request')
  assert.equal(cloudRequestLabel('gitlab-enterprise'), 'merge request')
})

test('enterprise server URLs normalize to an https origin', () => {
  assert.equal(normalizeEnterpriseUrl('https://GHE.Example.com/'), 'https://ghe.example.com')
  assert.equal(normalizeEnterpriseUrl(' https://gitlab.example.com:8443 '), 'https://gitlab.example.com:8443')
  assert.equal(enterpriseHost('https://ghe.example.com/'), 'ghe.example.com')
  assert.throws(() => normalizeEnterpriseUrl(''), /Enter the enterprise server URL/)
  assert.throws(() => normalizeEnterpriseUrl('http://ghe.example.com'), /https/)
  assert.throws(() => normalizeEnterpriseUrl('https://user:pass@ghe.example.com'), /credentials/)
  assert.throws(() => normalizeEnterpriseUrl('https://ghe.example.com/subpath'), /only the enterprise server URL/)
  assert.throws(() => normalizeEnterpriseUrl('https://ghe.example.com?x=1'), /query or fragment/)
  assert.throws(() => normalizeEnterpriseUrl('https://github.com'), /regular GitHub or GitLab option/)
  assert.throws(() => normalizeEnterpriseUrl('https://gitlab.com'), /regular GitHub or GitLab option/)
})

test('enterprise providers need both a server URL and a token', () => {
  assert.equal(cloudProviderReady(status({ githubTokenSource: 'stored' }), 'github'), true)
  const missingUrl = status({ githubEnterpriseTokenSource: 'stored' })
  assert.equal(cloudProviderReady(missingUrl, 'github-enterprise'), false)
  const ready = status({
    githubEnterpriseUrl: 'https://ghe.example.com',
    githubEnterpriseTokenSource: 'env',
    gitlabEnterpriseUrl: 'https://gitlab.example.com',
    gitlabEnterpriseTokenSource: 'stored'
  })
  assert.equal(cloudProviderReady(ready, 'github-enterprise'), true)
  assert.equal(cloudProviderReady(ready, 'gitlab-enterprise'), true)
  assert.equal(cloudTokenSource(ready, 'github-enterprise'), 'env')
  assert.equal(cloudTokenSource(ready, 'gitlab-enterprise'), 'stored')
  assert.equal(cloudProviderReady(status({ githubEnterpriseUrl: 'https://ghe.example.com' }), 'github-enterprise'), false)
})

test('clone placeholders match the selected host', () => {
  assert.match(cloudClonePlaceholder('github'), /https:\/\/github\.com\//)
  assert.match(cloudClonePlaceholder('github-enterprise'), /github\.your-company\.com/)
  assert.match(cloudClonePlaceholder('gitlab'), /https:\/\/gitlab\.com\//)
  assert.match(cloudClonePlaceholder('gitlab-enterprise'), /gitlab\.your-company\.com/)
})
