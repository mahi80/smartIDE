import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkExternalUrl,
  checkNavigation,
  hostMatchesPattern,
  normalizeAddressInput,
  normalizeSiteRule,
  normalizeSiteRules
} from '../src/shared/urlPolicy.ts'

test('normalizeSiteRule cleans pasted URLs and rejects junk', () => {
  assert.equal(normalizeSiteRule('  HTTPS://Docs.Example.com:8443/path?q=1 '), 'docs.example.com')
  assert.equal(normalizeSiteRule('*.github.com'), '*.github.com')
  assert.equal(normalizeSiteRule('localhost'), 'localhost')
  assert.equal(normalizeSiteRule('not a host'), '')
  assert.equal(normalizeSiteRule(''), '')
  assert.deepEqual(normalizeSiteRules(['example.com', 'https://example.com/x', 'bad host', '*.ok.dev']), [
    'example.com',
    '*.ok.dev'
  ])
})

test('hostMatchesPattern treats bare rules as domain and subdomains and wildcards as subdomains only', () => {
  assert.equal(hostMatchesPattern('example.com', 'example.com'), true)
  assert.equal(hostMatchesPattern('docs.example.com', 'example.com'), true)
  assert.equal(hostMatchesPattern('badexample.com', 'example.com'), false)
  assert.equal(hostMatchesPattern('a.github.com', '*.github.com'), true)
  assert.equal(hostMatchesPattern('github.com', '*.github.com'), false)
})

test('normalizeAddressInput turns queries into search URLs and hosts into https URLs', () => {
  assert.deepEqual(normalizeAddressInput('example.com/docs'), { url: 'https://example.com/docs' })
  assert.deepEqual(normalizeAddressInput('localhost:5173'), { url: 'http://localhost:5173' })
  assert.deepEqual(normalizeAddressInput('http://127.0.0.1:3000'), { url: 'http://127.0.0.1:3000' })
  assert.deepEqual(normalizeAddressInput('how to center a div'), {
    search: 'https://duckduckgo.com/?q=how%20to%20center%20a%20div'
  })
})

test('checkNavigation enforces deny list, allow list, enterprise allowlist and schemes', () => {
  const open = { allow: [], deny: [] }
  assert.equal(checkNavigation('https://example.com', open, []).allowed, true)
  assert.equal(checkNavigation('file:///C:/secret.txt', open, []).allowed, false)
  assert.equal(checkNavigation('javascript:alert(1)', open, []).allowed, false)

  const deny = checkNavigation('https://ads.example.com', { allow: [], deny: ['ads.example.com'] }, [])
  assert.equal(deny.allowed, false)
  assert.match(deny.reason ?? '', /deny list/)

  const allow = checkNavigation('https://other.dev', { allow: ['docs.example.com'], deny: [] }, [])
  assert.equal(allow.allowed, false)
  assert.match(allow.reason ?? '', /allow list/)
  assert.equal(checkNavigation('https://docs.example.com/x', { allow: ['docs.example.com'], deny: [] }, []).allowed, true)
  assert.equal(checkNavigation('http://localhost:5173', { allow: ['docs.example.com'], deny: [] }, []).allowed, true)

  const enterprise = checkNavigation('https://example.com', open, ['corp.example.com'])
  assert.equal(enterprise.allowed, false)
  assert.match(enterprise.reason ?? '', /organization URL allowlist/)
  assert.equal(checkNavigation('https://wiki.corp.example.com', open, ['corp.example.com']).allowed, true)

  const denyWins = checkNavigation(
    'https://bad.example.com',
    { allow: ['example.com'], deny: ['bad.example.com'] },
    []
  )
  assert.equal(denyWins.allowed, false)
})

test('checkExternalUrl applies scheme and enterprise allowlist rules', () => {
  assert.equal(checkExternalUrl('https://github.com/x', []).allowed, true)
  assert.equal(checkExternalUrl('ftp://example.com', []).allowed, false)
  assert.equal(checkExternalUrl('https://example.com', ['github.com']).allowed, false)
  assert.equal(checkExternalUrl('https://gist.github.com', ['github.com']).allowed, true)
  assert.equal(checkExternalUrl('http://localhost:3000', ['github.com']).allowed, true)
})
