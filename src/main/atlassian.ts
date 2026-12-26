import type { AtlassianStatus, JiraTask, TrackerCreate, TrackerCreated, TrackerPost } from '../shared/types.ts'
import { checkExternalUrl } from '../shared/urlPolicy.ts'

export type TrackerAccount = Omit<AtlassianStatus, 'requestUrl'> & { token: string }

export function trackerSite(value: string): string {
  const host = value.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/.test(host)) {
    throw new Error('Use your Atlassian Cloud site, without a project or page path.')
  }
  return `https://${host}`
}

export function issueKey(value: string): string {
  const key = value.trim().toUpperCase()
  if (!/^[A-Z][A-Z0-9_]{0,99}-[1-9]\d{0,17}$/.test(key)) throw new Error('Enter a Jira issue key.')
  return key
}

export function confluencePageId(value: string): string {
  if (!/^[1-9]\d{0,19}$/.test(value)) throw new Error('Enter a numeric Confluence page ID.')
  return value
}

function description(node: unknown, depth = 0): string {
  if (!node || typeof node !== 'object' || depth > 25) return ''
  const part = node as { type?: string; text?: string; content?: unknown[] }
  if (part.type === 'text' && typeof part.text === 'string') return part.text
  if (part.type === 'hardBreak') return '\n'
  if (!Array.isArray(part.content)) return ''
  const content = part.content.map((n) => description(n, depth + 1)).join('')
  return ['paragraph', 'heading', 'codeBlock'].includes(part.type ?? '') ? `${content}\n` : content
}

export function trackerMessage(update: TrackerPost): string {
  const lines = update.issue ? [issueKey(update.issue)] : []
  if (update.requestUrl) {
    const link = new URL(update.requestUrl)
    const match = link.pathname.match(/^\/[\w.-]+(?:\/[\w.-]+)+\/(pull|-\/merge_requests)\/([1-9]\d*)\/?$/)
    if (link.protocol !== 'https:' || link.username || link.password || link.search || link.hash || !match || link.href.length > 600) {
      throw new Error('Use a clean HTTPS GitHub PR or GitLab MR link without credentials or query parameters.')
    }
    lines.push(`${match[1] === 'pull' ? 'PR #' : 'MR !'}${match[2]} · ${link.href}`)
  }
  const details = update.details.trim()
  if (!details || details.length > 4000) throw new Error('Enter 1 to 4,000 characters of work details.')
  lines.push(details)
  return lines.join('\n')
}

function draftField(value: string, label: string, max: number, multiline = false): string {
  const invalid = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f\u2028\u2029]/
  if (typeof value !== 'string' || value.length > max || invalid.test(value)) {
    throw new Error(`Enter a valid ${label} (up to ${max} characters).`)
  }
  return value.trim().replace(/\r\n?/g, '\n')
}

function jiraDocument(message: string) {
  const content = message.split(/\r?\n/).map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }))
  return { type: 'doc', version: 1, content }
}

function storageBody(message: string) {
  const value = message.split(/\r?\n/).map((line) => `<p>${line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</p>`).join('')
  return { representation: 'storage', value }
}

type Issue = { key: string; fields: { summary: string; description?: unknown; status: { name: string } } }
type Space = { key: string; id: string; homepageId?: string }
type Confirm = (target: string, message: string) => Promise<boolean>

export function trackerClient(account: TrackerAccount, allowlist: string[], send: typeof fetch = fetch) {
  const site = trackerSite(account.site)
  const policy = checkExternalUrl(site, allowlist)
  if (!policy.allowed) throw new Error(policy.reason)
  if (!/^[^\s:@]+@[^\s:@]+$/.test(account.email) || !account.token || /\s/.test(account.token)) {
    throw new Error('Enter your Atlassian email and API token.')
  }
  async function request<T>(path: string, payload?: unknown): Promise<T> {
    let response: Response
    try {
      response = await send(site + path, {
        redirect: 'error', signal: AbortSignal.timeout(20000), method: payload ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json', 'Content-Type': 'application/json',
          Authorization: `Basic ${Buffer.from(`${account.email}:${account.token}`).toString('base64')}`
        },
        body: payload ? JSON.stringify(payload) : undefined
      })
    } catch {
      throw new Error(payload ? 'Could not confirm delivery. Check the destination before retrying.' : 'Could not reach the Atlassian site.')
    }
    if (!response.ok) {
      const reason = response.status === 401 ? 'Check the site, email and API token.'
        : response.status === 403 ? 'Check access to the project or page.'
        : response.status === 429 ? 'Rate limited. Try later.'
        : 'Check the item, permissions and any required workflow fields.'
      throw new Error(`Atlassian ${response.status}. ${reason}`)
    }
    if (response.status === 204) return undefined as T
    return response.json().catch(() => { throw new Error('Unexpected Atlassian response. Check the site before retrying.') })
  }

  async function tasks(cursor?: string, key?: string): Promise<{ issues: JiraTask[]; cursor?: string }> {
    const params = new URLSearchParams({ jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
      fields: 'summary,description,status', maxResults: '25' })
    if (cursor) params.set('nextPageToken', cursor)
    const data = key ? { issues: [await request<Issue>(`/rest/api/3/issue/${issueKey(key)}?fields=summary,description,status`)] }
      : await request<{ issues: Issue[]; nextPageToken?: string }>(`/rest/api/3/search/jql?${params}`)
    return { issues: data.issues.map(({ key, fields }) => ({ key: issueKey(key), summary: fields.summary,
      description: description(fields.description).trim(), status: fields.status.name })), cursor: data.nextPageToken }
  }

  async function transitions(key: string) {
    const result = await request<{ transitions: { id: string; name: string; to?: { name: string } }[] }>(`/rest/api/3/issue/${issueKey(key)}/transitions`)
    return result.transitions.map(({ id, name, to }) => ({ id, name: to?.name && to.name !== name ? `${name} → ${to.name}` : name }))
  }

  async function post(update: TrackerPost, confirm: Confirm) {
    if (update.site !== site || update.issue !== account.issue || update.pageId !== account.pageId) throw new Error('Workspace links changed. Reopen the tracker.')
    const message = trackerMessage(update)
    if (update.destination === 'Confluence') {
      const pageId = confluencePageId(update.pageId)
      const page = await request<{ title: string }>(`/wiki/api/v2/pages/${pageId}`)
      if (!await confirm(`${site} · Confluence page ${pageId} · ${page.title}`, message)) return false
      await request('/wiki/api/v2/footer-comments', { pageId, body: storageBody(message) })
    } else if (update.destination === 'Jira') {
      const key = issueKey(update.issue)
      const transition = update.transition ? (await transitions(key)).find((t) => t.id === update.transition) : null
      if (update.transition && !transition) throw new Error('Transition unavailable. Reload the workflow.')
      if (!await confirm(`${site} · Jira ${key} · ${transition?.name ?? 'Comment only'}`, message)) return false
      const body = jiraDocument(message)
      if (transition) await request(`/rest/api/3/issue/${key}/transitions`, {
        transition: { id: transition.id }, update: { comment: [{ add: { body } }] }
      })
      else await request(`/rest/api/3/issue/${key}/comment`, { body })
    } else throw new Error('Choose Jira or Confluence.')
    return true
  }

  async function findSpace(key: string) {
    const { results } = await request<{ results: Space[] }>(`/wiki/api/v2/spaces?keys=${encodeURIComponent(key)}`)
    return results.find((entry) => entry.key === key)
  }

  async function resolvePage(value: string): Promise<string> {
    if (!value || /^\d+$/.test(value)) return value ? confluencePageId(value) : ''
    const link = URL.parse(value)
    if (!link || link.origin !== site || link.username || link.password) {
      throw new Error('Enter a numeric page ID or a Confluence URL from the connected site.')
    }
    const page = link.pathname.match(/^\/wiki\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/)
    if (page) return confluencePageId(page[1])
    const space = link.pathname.match(/^\/wiki\/spaces\/([\w~-]+)(?:\/overview)?\/?$/)
    if (!space) throw new Error('Use a Confluence page or space overview URL, not a short link.')
    const id = (await findSpace(space[1]))?.homepageId
    if (!id) throw new Error('No accessible home page found for this space. Enter its page ID instead.')
    return confluencePageId(id)
  }

  function createdId(value: unknown, validate: (id: string) => string) {
    try {
      return validate(typeof value === 'string' ? value : '')
    } catch {
      throw new Error('Atlassian accepted the request but returned an invalid identifier. Check the destination before retrying.')
    }
  }

  async function create(draft: TrackerCreate, confirm: Confirm): Promise<TrackerCreated | null> {
    if (draft.site !== site) throw new Error('Workspace links changed. Reopen the tracker.')
    const title = draftField(draft.title, 'title', 255)
    const details = draftField(draft.details, 'description', 4000, true)
    if (!title || !details) throw new Error('Enter a title and details.')
    const message = `${title}\n\n${details}`

    if (draft.destination === 'Jira') {
      const project = draftField(draft.project, 'project key', 100).toUpperCase()
      if (!/^[A-Z][A-Z0-9_]{0,99}$/.test(project)) throw new Error('Enter a Jira project key.')
      const issueType = draftField(draft.issueType ?? '', 'issue type', 100) || 'Task'
      if (!await confirm(`${site} · Jira project ${project} · ${issueType}`, message)) return null
      const issue = await request<{ key: string }>('/rest/api/3/issue', {
        fields: { project: { key: project }, issuetype: { name: issueType }, summary: title, description: jiraDocument(details) }
      })
      const id = createdId(issue?.key, issueKey)
      return { id, url: `${site}/browse/${id}` }
    }
    if (draft.destination !== 'Confluence') throw new Error('Choose Jira or Confluence.')
    const key = draftField(draft.space, 'space key', 100)
    if (!/^[\w~-]+$/.test(key)) throw new Error('Enter a Confluence space key.')
    const parentId = await resolvePage(draftField(draft.parent ?? '', 'parent ID or URL', 2048)) || undefined
    const spaceId = (await findSpace(key))?.id
    if (typeof spaceId !== 'string' || !/^[1-9]\d{0,19}$/.test(spaceId)) throw new Error('No accessible Confluence space found for this key.')
    if (parentId) {
      const page = await request<{ spaceId: string }>(`/wiki/api/v2/pages/${parentId}`)
      if (page.spaceId !== spaceId) throw new Error('The parent page must belong to the selected Confluence space.')
    }
    const parent = parentId ? `parent page ${parentId}` : 'space homepage'
    if (!await confirm(`${site} · Publish to Confluence space ${key} (${spaceId}) · ${parent}`, message)) return null
    const page = await request<{ id: string }>('/wiki/api/v2/pages', {
      spaceId, status: 'current', title, parentId, body: storageBody(details)
    })
    const id = createdId(page?.id, confluencePageId)
    return { id, url: `${site}/wiki/spaces/${key}/pages/${id}` }
  }

  return { tasks, transitions, resolvePage, post, create, verify: () => request('/rest/api/3/myself') }
}
