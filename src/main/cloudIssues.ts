import { cloudFamily, cloudLabel, isCloudProvider } from '../shared/cloudHostCore.ts'
import { checkExternalUrl } from '../shared/urlPolicy.ts'
import type { RemoteRef } from './cloud.ts'
import type { TokenLookup } from './gitRemote.ts'

interface IssueClient {
  apiBase: (provider: RemoteRef['host']) => string
  tokenFor: TokenLookup
  send: typeof fetch
}

const MAX_ISSUE_NUMBER = 2_147_483_647

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_ISSUE_NUMBER
}

function validSegment(value: string): boolean {
  return /^[\w.-]{1,255}$/.test(value) && !/^\.+$/.test(value) && value !== '-'
}

export async function requestRepositoryIssue(
  remote: RemoteRef,
  input: number | { title: string; details: string },
  allowlist: string[],
  { apiBase, tokenFor, send }: IssueClient
) {
  const { host, owner, repo } = remote
  if (!isCloudProvider(host)) throw new Error('Choose a GitHub or GitLab repository.')
  const github = cloudFamily(host) === 'github'
  const label = cloudLabel(host)
  if (typeof owner !== 'string' || typeof repo !== 'string' || !validSegment(repo) ||
      !(github ? [owner] : owner.split('/')).every(validSegment)) {
    throw new Error(`Invalid ${label} repository path.`)
  }

  const creating = typeof input !== 'number'
  if (creating) {
    if (typeof input?.title !== 'string' || !input.title.trim() || typeof input.details !== 'string') {
      throw new Error('Provide a nonempty issue title and text details.')
    }
  } else if (!validNumber(input)) {
    throw new Error(`Enter an issue number between 1 and ${MAX_ISSUE_NUMBER}.`)
  }

  const base = apiBase(host)
  const path = `${owner}/${repo}`
  const project = github ? `repos/${path}` : `projects/${encodeURIComponent(path)}`
  const endpoint = `${base}/${project}/issues${creating ? '' : `/${input}`}`
  const policy = checkExternalUrl(endpoint, allowlist)
  if (!policy.allowed) throw new Error(policy.reason)
  const token = tokenFor(host)
  if (!token || /\s/.test(token)) throw new Error(`Add a valid ${label} token in Settings to access issues.`)

  const headers: Record<string, string> = { 'User-Agent': 'SmartIDE' }
  if (github) {
    headers.Accept = 'application/vnd.github+json'
    headers.Authorization = `Bearer ${token}`
  } else {
    headers['PRIVATE-TOKEN'] = token
  }
  if (creating) headers['Content-Type'] = 'application/json'

  // A lost POST response does not mean the issue wasn't created. Never replay it.
  const caution = creating ? ' Check the repository before retrying.' : ''
  let response: Response
  try {
    response = await send(endpoint, {
      method: creating ? 'POST' : 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(20_000),
      body: creating ? JSON.stringify({ title: input.title, [github ? 'body' : 'description']: input.details }) : undefined
    })
  } catch {
    throw new Error(creating ? `Could not confirm ${label} issue creation.${caution}` : `Could not reach ${label}.`)
  }
  // Do not propagate server error bodies, status text or transport errors: they can echo credentials.
  if (!response.ok || response.redirected) {
    const status = response.status
    const reason = response.redirected || (status >= 300 && status < 400) ? 'Redirects are not allowed.'
      : status === 401 ? 'Check the token in Settings.'
      : status === 403 ? 'Check issue permissions and API rate limits.'
      : status === 404 ? 'Repository or issue not found, or access denied.'
      : status === 410 ? 'Issues are disabled or this issue was removed.'
      : status === 429 ? 'API rate limit reached.'
      : 'Check the repository and issue fields.'
    throw new Error(`${label} issue request failed (HTTP ${status}). ${reason}${caution}`)
  }

  const data: Record<string, unknown> | null = await response.json().catch(() => null)
  if (data?.pull_request != null) throw new Error('That number refers to a pull request, not an issue.')
  const number = github ? data?.number : data?.iid
  const title = data?.title
  const details = (github ? data?.body : data?.description) ?? ''
  if (!validNumber(number) || (!creating && number !== input) ||
      typeof title !== 'string' || !title.trim() || typeof details !== 'string' ||
      title.includes(token) || details.includes(token)) {
    throw new Error(`Invalid ${label} issue response.${caution}`)
  }

  // Only public GitHub has a separate web origin. Never follow links supplied by an issue.
  const origin = host === 'github' ? 'https://github.com' : new URL(base).origin
  const url = `${origin}/${path}/${github ? 'issues' : '-/issues'}/${number}`
  return { number, title, details, url }
}
