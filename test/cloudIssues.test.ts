import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RemoteRef } from '../src/main/cloud.ts'
import { requestRepositoryIssue } from '../src/main/cloudIssues.ts'

const token = 'fake-test-credential'
const draft = { title: 'Fix export', details: 'Steps:\n1. Export A & B' }
const github: RemoteRef = { host: 'github', owner: 'team', repo: 'app' }
const gitlab: RemoteRef = { host: 'gitlab', owner: 'team/sub-group', repo: 'app_v2.js' }
const bases = {
  github: 'https://api.github.com',
  gitlab: 'https://gitlab.com/api/v4',
  'github-enterprise': 'https://hub.example.org:8443/api/v3',
  'gitlab-enterprise': 'https://lab.example.org/api/v4'
}

function fixture(reply: () => Response, credential: string | null = token) {
  const calls: { url: string; options: RequestInit }[] = []
  const lookups: RemoteRef['host'][] = []
  const send: typeof fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options })
    return reply()
  }
  const client = {
    apiBase: (host: RemoteRef['host']) => bases[host],
    tokenFor(host: RemoteRef['host']) { lookups.push(host); return credential },
    send
  }
  return { client, calls, lookups }
}

for (const { remote, endpoint, web, isGitHub } of [
  { remote: github, isGitHub: true, endpoint: 'https://api.github.com/repos/team/app/issues',
    web: 'https://github.com/team/app/issues/42' },
  { remote: { ...github, host: 'github-enterprise' }, isGitHub: true,
    endpoint: 'https://hub.example.org:8443/api/v3/repos/team/app/issues',
    web: 'https://hub.example.org:8443/team/app/issues/42' },
  { remote: gitlab, isGitHub: false, endpoint: 'https://gitlab.com/api/v4/projects/team%2Fsub-group%2Fapp_v2.js/issues',
    web: 'https://gitlab.com/team/sub-group/app_v2.js/-/issues/42' },
  { remote: { ...gitlab, host: 'gitlab-enterprise' }, isGitHub: false,
    endpoint: 'https://lab.example.org/api/v4/projects/team%2Fsub-group%2Fapp_v2.js/issues',
    web: 'https://lab.example.org/team/sub-group/app_v2.js/-/issues/42' }
] as const) {
  test(`${remote.host}: read and create use the configured repository, never response links`, async () => {
    const field = isGitHub ? 'body' : 'description'
    const issue = {
      id: 12345, [isGitHub ? 'number' : 'iid']: 42, title: draft.title, [field]: draft.details,
      html_url: `https://attacker.invalid/?key=${token}`, web_url: 'https://gitlab.com/other/repo/-/issues/42'
    }
    const { client, calls, lookups } = fixture(() => Response.json(issue, { status: calls.length === 1 ? 200 : 201 }))
    const allowlist = [new URL(web).hostname]
    const expected = { ...draft, number: 42, url: web }
    assert.deepEqual(await requestRepositoryIssue(remote, 42, allowlist, client), expected)
    assert.deepEqual(await requestRepositoryIssue(remote, draft, allowlist, client), expected)
    assert.deepEqual(lookups, [remote.host, remote.host])
    assert.deepEqual(calls.map(c => c.url), [`${endpoint}/42`, endpoint])
    const [get, post] = calls.map(c => c.options)
    assert.equal(get.method, 'GET')
    assert.equal(get.body, undefined)
    assert.equal(post.method, 'POST')
    assert.equal(new Headers(post.headers).get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(String(post.body)), { title: draft.title, [field]: draft.details })
    for (const options of [get, post]) {
      const headers = new Headers(options.headers)
      assert.equal(options.redirect, 'error')
      assert.equal(headers.get('authorization'), isGitHub ? `Bearer ${token}` : null)
      assert.equal(headers.get('private-token'), isGitHub ? null : token)
    }
  })
}

test('invalid providers, path segments, numbers and drafts fail before token lookup or fetch', async () => {
  const { client, calls, lookups } = fixture(() => Response.json({}))
  const invalidRemote = { ...github, host: 'other' as RemoteRef['host'] }
  await assert.rejects(requestRepositoryIssue(invalidRemote, 1, [], client), /GitHub or GitLab/)
  await assert.rejects(requestRepositoryIssue({ ...github, owner: 'a/b' }, draft, [], client), /path/)
  for (const part of ['', '.', '..', '-', 'foo%2Fbar', 'a?b', 'x#y', 'a\\b', 'x y', 'x@host', 'x\n']) {
    await assert.rejects(requestRepositoryIssue({ ...gitlab, owner: `a/${part}/b` }, 1, [], client), /path/)
    await assert.rejects(requestRepositoryIssue({ ...github, repo: part }, draft, [], client), /path/)
  }
  await assert.rejects(requestRepositoryIssue({ ...gitlab, repo: 'a/b' }, 1, [], client), /path/)
  for (const n of [0, -1, 1.5, NaN, Infinity, 2_147_483_648, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(requestRepositoryIssue(github, n, [], client), /issue number/)
  }
  await assert.rejects(requestRepositoryIssue(gitlab, { ...draft, title: '  ' }, [], client), /title/)
  assert.deepEqual(lookups, [])
  assert.deepEqual(calls, [])
})

test('policy and missing credentials prevent any request', async () => {
  const { client, calls, lookups } = fixture(() => Response.json({}), null)
  await assert.rejects(requestRepositoryIssue(github, 1, ['gitlab.com'], client), /allowlist/)
  await assert.rejects(requestRepositoryIssue({ ...gitlab, host: 'gitlab-enterprise' }, draft, ['gitlab.com'], client), /allowlist/)
  assert.deepEqual(lookups, [])
  await assert.rejects(requestRepositoryIssue(gitlab, draft, [], client), /GitLab token in Settings/)
  assert.deepEqual(calls, [])
})

test('null descriptions are empty; pull requests and mismatched or malformed issues are rejected', async () => {
  const read = (data: unknown) => requestRepositoryIssue(github, 42, [], fixture(() => Response.json(data)).client)
  const issue = { number: 42, title: 'Bug', body: null }
  assert.equal((await read(issue)).details, '')
  await assert.rejects(read({ ...issue, pull_request: {} }), /pull request/)
  for (const data of [null, { ...issue, number: 43 }, { ...issue, number: '42' }, { ...issue, title: '' }, { ...issue, body: {} }]) {
    await assert.rejects(read(data), /Invalid GitHub issue response/)
  }
})

test('failed or uncertain writes are never retried and never surface credentials or raw errors', async () => {
  const cases: [() => Response, RegExp][] = [
    [() => { throw new Error(`network error ${token}`) }, /confirm/],
    [() => Response.redirect('https://other.invalid'), /Redirect/],
    [() => new Response(token, { status: 401, statusText: token }), /401/],
    [() => Response.json({ message: token }, { status: 503 }), /503/],
    [() => new Response(token), /Invalid/],
    [() => Response.json({ iid: 0, title: 'Bug' }), /Invalid/],
    [() => Response.json({ iid: 2_147_483_648, title: 'Bug' }), /Invalid/],
    [() => Response.json({ iid: 4, title: 'Bug', description: token }), /Invalid/]
  ]
  for (const [reply, reason] of cases) {
    const { client, calls } = fixture(reply)
    await assert.rejects(requestRepositoryIssue(gitlab, draft, [], client), (err: Error) => {
      assert.match(err.message, reason)
      assert.match(err.message, /before retrying/)
      assert.ok(!err.message.includes(token))
      return true
    })
    assert.equal(calls.length, 1)
  }
})
