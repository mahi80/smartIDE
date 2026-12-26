import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackerClient, trackerSite, trackerMessage, issueKey } from '../src/main/atlassian.ts'
import type { TrackerPost } from '../src/shared/types.ts'

const account = { site: 'https://fixture.atlassian.net', email: 'fixture@example.invalid', token: 'fake-for-test', issue: 'KAN-2', pageId: '1234' }
const update: TrackerPost = { site: account.site, issue: account.issue, pageId: account.pageId,
  destination: 'Jira', details: 'Built <reports> & tested', requestUrl: 'https://git.example.org/team/repo/pull/42', transition: '31' }

function fixture() {
  const calls: { url: URL; data: any }[] = []
  const client = trackerClient(account, [], async (input, options) => {
    const url = new URL(String(input))
    assert.equal(url.origin, account.site)
    assert.equal(options?.redirect, 'error')
    const data = options?.body ? JSON.parse(String(options.body)) : null
    assert.equal(options?.method, data ? 'POST' : 'GET')
    calls.push({ url, data })
    if (data && url.pathname === '/rest/api/3/issue') return Response.json({ key: 'KAN-3', self: 'https://other.invalid/' }, { status: 201 })
    if (data && url.pathname === '/wiki/api/v2/pages') return Response.json({ id: '5678', _links: { webui: 'https://other.invalid/' } })
    if (data) return new Response(null, { status: 204 })
    if (url.pathname === '/wiki/api/v2/spaces') return Response.json({ results: [{ key: 'DEV', id: '42' }] })
    if (url.pathname === '/wiki/api/v2/pages/1234') return Response.json({ spaceId: '42', title: 'Release log' })
    if (url.pathname === '/wiki/api/v2/pages/999') return Response.json({ spaceId: '43' })
    if (url.pathname.endsWith('/transitions')) return Response.json({ transitions: [{ id: '31', name: 'Review', to: { name: 'In review' } }] })
    if (url.pathname.startsWith('/wiki/')) return Response.json({ title: 'Release log' })
    const issue = { key: account.issue, fields: { summary: 'Reports', status: { name: 'In progress' },
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Add exports' }] }] } } }
    return Response.json(url.pathname.endsWith('/jql') ? { issues: [issue], nextPageToken: 'next' } : issue)
  })
  return { client, calls }
}

test('assigned search, paging and explicit unassigned issue lookup stay on the selected tenant', async () => {
  const { client, calls } = fixture()
  const page = await client.tasks('page-2')
  assert.equal(page.issues[0].description, 'Add exports')
  assert.equal(page.cursor, 'next')
  assert.match(calls[0].url.searchParams.get('jql')!, /assignee = currentUser\(\)/)
  assert.equal(calls[0].url.searchParams.get('nextPageToken'), 'page-2')
  assert.equal((await client.tasks(undefined, 'kan-2')).issues[0].key, 'KAN-2')
  assert.equal(calls[1].url.pathname, '/rest/api/3/issue/KAN-2')
})

test('Confluence links resolve only pages and space homepages from the connected site', async () => {
  const calls: string[] = []
  const client = trackerClient(account, [], async (input) => {
    calls.push(String(input))
    return Response.json({ results: [{ key: 'DEV', homepageId: '1234' }] })
  })
  assert.equal(await client.resolvePage(''), '')
  assert.equal(await client.resolvePage('4321'), '4321')
  assert.equal(await client.resolvePage(`${account.site}/wiki/spaces/DEV/pages/123/Title`), '123')
  await assert.rejects(client.resolvePage('https://other.atlassian.net/wiki/spaces/DEV/overview'))
  await assert.rejects(client.resolvePage(`${account.site}/wiki/spaces/DEV/settings`))
  assert.equal(await client.resolvePage(`${account.site}/wiki/spaces/DEV/overview`), '1234')
  assert.deepEqual(calls, [`${account.site}/wiki/api/v2/spaces?keys=DEV`])
  await assert.rejects(client.resolvePage(`${account.site}/wiki/spaces/OTHER`), /No accessible/)
})

test('confirmation is required and an unavailable workflow never posts', async () => {
  const { client, calls } = fixture()
  assert.equal(await client.post(update, async () => false), false)
  await assert.rejects(client.post({ ...update, transition: '77' }, async () => true), /unavailable/)
  await assert.rejects(client.post({ ...update, issue: 'KAN-3' }, async () => true), /links changed/)
  assert.equal(calls.filter(c => c.data).length, 0)
})

test('one Jira workflow update includes the reviewed PR number and completion details', async () => {
  const { client, calls } = fixture()
  await client.post(update, async (target, message) => target.includes('In review') && message.includes('PR #42'))
  const post = calls.at(-1)!
  assert.equal(post.url.pathname, '/rest/api/3/issue/KAN-2/transitions')
  assert.equal(post.data.transition.id, '31')
  const doc = post.data.update.comment[0].add.body
  assert.equal(doc.type, 'doc')
  assert.equal(doc.content[2].content[0].text, update.details)
  await client.post({ ...update, transition: '' }, async () => true)
  assert.equal(calls.at(-1)!.url.pathname, '/rest/api/3/issue/KAN-2/comment')
})

test('Confluence comments use escaped storage content and GitLab MR references, without changing the page', async () => {
  const { client, calls } = fixture()
  await client.post({ ...update, destination: 'Confluence', requestUrl: 'https://git.example.org/org/sub/repo/-/merge_requests/27' },
    async (target) => target.includes('Release log'))
  const post = calls.at(-1)!
  assert.equal(post.url.pathname, '/wiki/api/v2/footer-comments')
  assert.equal(post.data.pageId, '1234')
  assert.match(post.data.body.value, /MR !27/)
  assert.match(post.data.body.value, /&lt;reports&gt; &amp; tested/)
})

const task = { site: account.site, destination: 'Jira', project: 'kan', issueType: '', title: 'Add exports', details: 'CSV\nPDF' } as const
const page = { site: account.site, destination: 'Confluence', space: 'DEV', parent: `${account.site}/wiki/spaces/DEV/pages/1234/Log`,
  title: 'Exports', details: 'Formats\n<CSV> & PDF' } as const

test('Jira creation previews the normalized project, default type and full content before one ADF POST', async () => {
  const { client, calls } = fixture()
  const created = await client.create(task, async (target, message) => {
    assert.equal(calls.length, 0)
    assert.equal(target, `${account.site} · Jira project KAN · Task`)
    assert.equal(message, `${task.title}\n\n${task.details}`)
    return true
  })
  assert.deepEqual(created, { id: 'KAN-3', url: `${account.site}/browse/KAN-3` })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url.pathname, '/rest/api/3/issue')
  assert.deepEqual(calls[0].data.fields, {
    project: { key: 'KAN' }, issuetype: { name: 'Task' }, summary: task.title,
    description: { type: 'doc', version: 1, content: ['CSV', 'PDF'].map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })) }
  })
})

test('Confluence creation verifies the parent, previews plain text and publishes escaped storage on the connected site', async () => {
  const { client, calls } = fixture()
  const created = await client.create(page, async (target, message) => {
    assert.deepEqual(calls.map(c => c.url.pathname + c.url.search), ['/wiki/api/v2/spaces?keys=DEV', '/wiki/api/v2/pages/1234'])
    assert.equal(target, `${account.site} · Publish to Confluence space DEV (42) · parent page 1234`)
    assert.equal(message, `${page.title}\n\n${page.details}`)
    return true
  })
  assert.deepEqual(created, { id: '5678', url: `${account.site}/wiki/spaces/DEV/pages/5678` })
  assert.equal(calls.length, 3)
  assert.equal(calls[2].url.pathname, '/wiki/api/v2/pages')
  assert.deepEqual(calls[2].data, { spaceId: '42', parentId: '1234', status: 'current', title: page.title,
    body: { representation: 'storage', value: '<p>Formats</p><p>&lt;CSV&gt; &amp; PDF</p>' } })
})

test('cancelled creations and invalid destinations or content never post', async () => {
  const { client, calls } = fixture()
  assert.equal(await client.create({ ...task, issueType: 'Bug' }, async target => {
    assert.match(target, /Bug/)
    return false
  }), null)
  assert.equal(await client.create({ ...page, parent: '' }, async () => false), null)
  const approve = async () => true
  await assert.rejects(client.create({ ...task, site: 'https://other.atlassian.net' }, approve))
  await assert.rejects(client.create({ ...task, project: '../KAN' }, approve))
  await assert.rejects(client.create({ ...task, title: ' ' }, approve))
  await assert.rejects(client.create({ ...task, details: 'x'.repeat(4001) }, approve))
  await assert.rejects(client.create({ ...page, parent: 'https://other.atlassian.net/wiki/spaces/DEV/pages/1234' }, approve))
  await assert.rejects(client.create({ ...page, space: 'OTHER' }, approve), /No accessible/)
  await assert.rejects(client.create({ ...page, parent: '999' }, approve), /parent page/)
  assert.equal(calls.filter(c => c.data).length, 0)
})

test('an uncertain delivery or invalid creation key never triggers a retry', async () => {
  for (const response of [null, { key: '../KAN-3' }]) {
    let attempts = 0
    const client = trackerClient(account, [], async () => {
      attempts++
      if (!response) throw new Error('Connection lost')
      return Response.json(response)
    })
    await assert.rejects(client.create(task, async () => true), /before retrying/)
    assert.equal(attempts, 1)
  }
})

test('invalid sites, disallowed hosts, unsafe links and Jira path fragments are rejected', async () => {
  for (const site of ['http://evil.atlassian.net', 'example.atlassian.net.attacker.invalid', 'a@b.atlassian.net', 'foo.atlassian.net/path']) assert.throws(() => trackerSite(site))
  assert.throws(() => trackerClient(account, ['internal.example.org']))
  assert.throws(() => issueKey('../KAN-2'))
  assert.throws(() => trackerMessage({ ...update, requestUrl: `${update.requestUrl}?secret=omit` }))
  const client = trackerClient(account, [], async () => new Response('sensitive body', { status: 401 }))
  await assert.rejects(client.tasks(), (e: Error) => /401/.test(e.message) && !/sensitive body|fake-for-test/.test(e.message))
})
