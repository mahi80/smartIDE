import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  CloudCloneResult,
  CloudProvider,
  CloudRepo,
  PullRequestResult
} from '../shared/types'
import { cloudFamily, cloudLabel } from '../shared/cloudHostCore'
import { gitBinary } from './binaries'
import { githubCreateRepoPayload, gitlabCreateProjectPayload } from './cloudCore'
import { requestRepositoryIssue } from './cloudIssues'
import { logError } from './log'
import { cleanChildEnv } from './childEnv'
import { gitAuthEnvFor, type EnterpriseHosts } from './gitRemote'
import {
  resolveGithubEnterpriseToken,
  resolveGithubEnterpriseUrl,
  resolveGithubToken,
  resolveGitlabEnterpriseToken,
  resolveGitlabEnterpriseUrl,
  resolveGitlabToken
} from './settings'

const execFileAsync = promisify(execFile)
const CLONE_TIMEOUT_MS = 600_000
const API = 'https://api.github.com'
const GITLAB_API = 'https://gitlab.com/api/v4'

export function tokenFor(provider: CloudProvider): string | null {
  if (provider === 'github') return resolveGithubToken()
  if (provider === 'github-enterprise') return resolveGithubEnterpriseToken()
  if (provider === 'gitlab') return resolveGitlabToken()
  return resolveGitlabEnterpriseToken()
}

export function enterpriseHosts(): EnterpriseHosts {
  return {
    githubEnterprise: resolveGithubEnterpriseUrl(),
    gitlabEnterprise: resolveGitlabEnterpriseUrl()
  }
}

function tokenHint(provider: CloudProvider): string {
  return `Add a ${cloudLabel(provider)} token in Settings to create, list, clone and push repositories.`
}

function enterpriseBase(provider: CloudProvider): string {
  const base =
    provider === 'github-enterprise'
      ? resolveGithubEnterpriseUrl()
      : resolveGitlabEnterpriseUrl()
  if (!base) {
    throw new Error(`Set your ${cloudLabel(provider)} server URL in Settings first.`)
  }
  return base
}

function apiBase(provider: CloudProvider): string {
  if (provider === 'github') return API
  if (provider === 'gitlab') return GITLAB_API
  const base = enterpriseBase(provider)
  return cloudFamily(provider) === 'github' ? `${base}/api/v3` : `${base}/api/v4`
}

export function gitAuthEnv(host: string): NodeJS.ProcessEnv {
  return gitAuthEnvFor(host, tokenFor, cleanChildEnv(process.env), enterpriseHosts())
}

async function apiMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as {
      message?: unknown
      error?: unknown
      errors?: Array<{ message?: unknown }>
    }
    const parts: string[] = []
    if (typeof data.message === 'string') parts.push(data.message)
    else if (data.message) parts.push(JSON.stringify(data.message))
    if (typeof data.error === 'string') parts.push(data.error)
    if (Array.isArray(data.errors)) {
      for (const item of data.errors) {
        if (typeof item?.message === 'string') parts.push(item.message)
      }
    }
    return parts.join(' — ').slice(0, 300)
  } catch {
    return ''
  }
}

async function githubFailure(
  response: Response,
  label = 'GitHub'
): Promise<Error> {
  const detail = await apiMessage(response)
  if (response.status === 401) {
    return new Error(`${label} rejected the token. Save a valid token in Settings.`)
  }
  if (response.status === 403 && /rate limit/i.test(detail)) {
    return new Error(`${label} API rate limit reached. Add a token in Settings to raise it.`)
  }
  if (response.status === 404) {
    return new Error(`${label} could not find that repository, or the token cannot access it.`)
  }
  return new Error(`${label} API error ${response.status}${detail ? `: ${detail}` : ''}`)
}

async function gitlabFailure(
  response: Response,
  label = 'GitLab'
): Promise<Error> {
  const detail = await apiMessage(response)
  if (response.status === 401) {
    return new Error(`${label} rejected the token. Save a valid token in Settings.`)
  }
  if (response.status === 404) {
    return new Error(`${label} could not find that project, or the token cannot access it.`)
  }
  return new Error(`${label} API error ${response.status}${detail ? `: ${detail}` : ''}`)
}

interface GithubRepo {
  id: number
  name: string
  full_name: string
  clone_url: string
  private: boolean
  description: string | null
  default_branch: string
}

function mapGithubRepo(repo: GithubRepo): CloudRepo {
  return {
    id: String(repo.id),
    name: repo.name,
    fullName: repo.full_name,
    url: repo.clone_url,
    private: Boolean(repo.private),
    description: repo.description ?? '',
    defaultBranch: repo.default_branch || 'main'
  }
}

interface GitlabProject {
  id: number
  name: string
  path_with_namespace: string
  http_url_to_repo: string
  visibility: string
  description: string | null
  default_branch: string | null
}

function mapGitlabProject(repo: GitlabProject): CloudRepo {
  return {
    id: String(repo.id),
    name: repo.name,
    fullName: repo.path_with_namespace,
    url: repo.http_url_to_repo,
    private: repo.visibility !== 'public',
    description: repo.description ?? '',
    defaultBranch: repo.default_branch || 'main'
  }
}

export async function createCloudRepo(
  provider: CloudProvider,
  rawName: string,
  isPrivate: boolean,
  initializeRemote = true
): Promise<CloudRepo> {
  const token = tokenFor(provider)
  if (!token) throw new Error(tokenHint(provider))
  const label = cloudLabel(provider)

  if (cloudFamily(provider) === 'github') {
    const payload = githubCreateRepoPayload(rawName, isPrivate, initializeRemote)
    const response = await fetch(`${apiBase(provider)}/user/repos`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'SmartIDE'
      },
      body: JSON.stringify(payload)
    })
    if (!response.ok) {
      if (response.status === 422) {
        const detail = await apiMessage(response)
        if (/already exists/i.test(detail)) {
          throw new Error(
            `${payload.name} already exists on ${label}. Pick another name or clone it from the list.`
          )
        }
        throw new Error(
          `${label} could not create the repository${detail ? `: ${detail}` : ''}`
        )
      }
      throw await githubFailure(response, label)
    }
    const repo = (await response.json()) as GithubRepo
    return mapGithubRepo(repo)
  }

  const payload = gitlabCreateProjectPayload(rawName, isPrivate, initializeRemote)
  const response = await fetch(`${apiBase(provider)}/projects`, {
    method: 'POST',
    headers: {
      'PRIVATE-TOKEN': token,
      'Content-Type': 'application/json',
      'User-Agent': 'SmartIDE'
    },
    body: JSON.stringify(payload)
  })
  if (!response.ok) {
    const detail = await apiMessage(response)
    if (response.status === 400 || response.status === 409) {
      if (/already been taken|already exists/i.test(detail)) {
        throw new Error(
          `${payload.path} already exists on ${label}. Pick another name or clone it from the list.`
        )
      }
      throw new Error(`${label} could not create the project${detail ? `: ${detail}` : ''}`)
    }
    throw await gitlabFailure(response, label)
  }
  return mapGitlabProject((await response.json()) as GitlabProject)
}

export async function listCloudRepos(
  provider: CloudProvider,
  search: string
): Promise<CloudRepo[]> {
  const token = tokenFor(provider)
  if (!token) throw new Error(tokenHint(provider))
  const label = cloudLabel(provider)

  let repos: CloudRepo[]
  if (cloudFamily(provider) === 'github') {
    const response = await fetch(
      `${apiBase(provider)}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'SmartIDE'
        }
      }
    )
    if (!response.ok) throw await githubFailure(response, label)
    const data = (await response.json()) as GithubRepo[]
    repos = data.map(mapGithubRepo)
  } else {
    const response = await fetch(
      `${apiBase(provider)}/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at`,
      { headers: { 'PRIVATE-TOKEN': token, 'User-Agent': 'SmartIDE' } }
    )
    if (!response.ok) throw await gitlabFailure(response, label)
    const data = (await response.json()) as GitlabProject[]
    repos = data.map(mapGitlabProject)
  }

  const needle = search.trim().toLowerCase()
  const filtered = needle
    ? repos.filter(
        (repo) =>
          repo.fullName.toLowerCase().includes(needle) ||
          repo.description.toLowerCase().includes(needle)
      )
    : repos
  return filtered.sort((a, b) => a.fullName.localeCompare(b.fullName))
}

export function normalizeRepoUrl(provider: CloudProvider, input: string): string {
  const family = cloudFamily(provider)
  const host = family === 'github' ? 'github.com' : 'gitlab.com'
  const enterprise = provider === 'github-enterprise' || provider === 'gitlab-enterprise'
  const label = cloudLabel(provider)
  let enterpriseBaseUrl = ''
  if (enterprise) {
    try {
      enterpriseBaseUrl = enterpriseBase(provider)
    } catch {
      enterpriseBaseUrl = ''
    }
  }
  const trimmed = input.trim().replace(/\.git\/?$/, '')
  if (!trimmed) throw new Error('Enter a repository URL or path.')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      throw new Error('That repository URL is not valid.')
    }
    if (url.protocol === 'ssh:') {
      if (url.password) throw new Error('Do not put passwords in the repository URL.')
      if (url.search || url.hash) throw new Error('That repository URL is incomplete.')
      if (!url.hostname || !/^\/[\w.-]+(\/[\w.-]+)+$/.test(url.pathname)) {
        throw new Error('That repository URL is incomplete.')
      }
      if (!enterprise && url.hostname.toLowerCase() !== host) {
        throw new Error(`Use an https URL on ${host}.`)
      }
      return `ssh://${url.username ? `${url.username}@` : ''}${url.host}${url.pathname}`
    }
    if (url.protocol !== 'https:') {
      throw new Error(enterprise ? 'Use an https:// repository URL.' : `Use an https URL on ${host}.`)
    }
    if (!enterprise && url.hostname !== host) {
      throw new Error(`Use an https URL on ${host}.`)
    }
    if (!url.hostname || !/^\/[\w.-]+(\/[\w.-]+)+$/.test(url.pathname)) {
      throw new Error('That repository URL is incomplete.')
    }
    const authority = enterprise ? url.host : host
    return `https://${authority}${url.pathname}`
  }
  if (!/^[A-Za-z]:[\\/]/.test(trimmed)) {
    const scp = /^(?:([^@/\s:]+)@)?([A-Za-z0-9.-]+):\/?(.+)$/.exec(trimmed)
    if (scp) {
      const [, user, scpHost, rawPath] = scp
      const path = rawPath.replace(/^\/+/, '').replace(/\/+$/, '')
      if (/^[\w.-]+(\/[\w.-]+)+$/.test(path)) {
        if (!enterprise && scpHost.toLowerCase() !== host) {
          throw new Error(`Use an https URL on ${host}.`)
        }
        return `${user ? `${user}@` : ''}${scpHost}:${path}`
      }
    }
  }
  if (/^[\w.-]+\/[\w./-]+$/.test(trimmed)) {
    if (enterprise) {
      if (!enterpriseBaseUrl) {
        throw new Error(
          `Set your ${label} server URL in Settings, or paste the full https:// or ssh:// URL.`
        )
      }
      return `${enterpriseBaseUrl}/${trimmed}`
    }
    return `https://${host}/${trimmed}`
  }
  throw new Error(
    enterprise
      ? `Enter owner/repo, a full https:// or ssh:// URL, or set the ${label} server URL in Settings.`
      : provider === 'github'
        ? 'Enter owner/repo or an https://github.com/... URL.'
        : 'Enter group/project or an https://gitlab.com/... URL.'
  )
}

function cloneNameFromUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    const path = new URL(url).pathname.replace(/\/+$/, '')
    return path.split('/').filter(Boolean).pop() ?? 'repository'
  }
  const path = url.slice(url.lastIndexOf(':') + 1).replace(/\/+$/, '')
  return path.split('/').filter(Boolean).pop() ?? 'repository'
}

function cloneHostFromUrl(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return new URL(url).host.toLowerCase()
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(url)
  return (scp?.[1] ?? '').toLowerCase()
}

function gitDetail(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr
  const text = typeof stderr === 'string' ? stderr : error instanceof Error ? error.message : ''
  return text.trim().split('\n').slice(-4).join('\n').slice(0, 400)
}

export async function cloneCloudRepo(
  provider: CloudProvider,
  input: string,
  parentDir: string
): Promise<CloudCloneResult> {
  if (!parentDir.trim()) throw new Error('Choose a folder to clone into.')
  const url = normalizeRepoUrl(provider, input)
  const name = cloneNameFromUrl(url)
  const dest = join(parentDir, name)
  if (existsSync(dest)) {
    throw new Error(`${name} already exists in that folder.`)
  }
  await mkdir(parentDir, { recursive: true })
  const cloneHost = cloneHostFromUrl(url)
  try {
    await execFileAsync(gitBinary(), ['clone', '--', url, dest], {
      env: gitAuthEnv(cloneHost),
      windowsHide: true,
      timeout: CLONE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024
    })
  } catch (error) {
    const detail = gitDetail(error)
    logError('cloud', new Error(`clone ${provider} ${url}: ${detail || String(error)}`))
    throw new Error(
      detail
        ? `git clone failed: ${detail}`
        : 'git clone failed. Check that Git is installed and on PATH.'
    )
  }
  return { ok: true, path: dest, name }
}

export interface RemoteRef {
  host: CloudProvider
  owner: string
  repo: string
}

export async function repositoryIssue(
  remote: RemoteRef,
  input: number | { title: string; details: string },
  allowlist: string[],
  send: typeof fetch = fetch
): Promise<{ number: number; title: string; details: string; url: string }> {
  return requestRepositoryIssue(remote, input, allowlist, { apiBase, tokenFor, send })
}

export async function createPullRequest(
  remote: RemoteRef,
  head: string,
  base: string,
  title: string,
  description: string
): Promise<PullRequestResult> {
  const token = tokenFor(remote.host)
  if (!token) return { ok: false, error: tokenHint(remote.host) }
  const label = cloudLabel(remote.host)

  if (cloudFamily(remote.host) === 'github') {
    const response = await fetch(
      `${apiBase(remote.host)}/repos/${remote.owner}/${remote.repo}/pulls`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'SmartIDE'
        },
        body: JSON.stringify({ title, head, base, body: description })
      }
    )
    if (!response.ok) {
      return { ok: false, error: (await githubFailure(response, label)).message }
    }
    const data = (await response.json()) as { html_url?: string }
    return { ok: true, url: data.html_url }
  }

  const projectId = encodeURIComponent(`${remote.owner}/${remote.repo}`)
  const response = await fetch(`${apiBase(remote.host)}/projects/${projectId}/merge_requests`, {
    method: 'POST',
    headers: {
      'PRIVATE-TOKEN': token,
      'Content-Type': 'application/json',
      'User-Agent': 'SmartIDE'
    },
    body: JSON.stringify({
      source_branch: head,
      target_branch: base,
      title,
      description
    })
  })
  if (!response.ok) {
    return { ok: false, error: (await gitlabFailure(response, label)).message }
  }
  const data = (await response.json()) as { web_url?: string }
  return { ok: true, url: data.web_url }
}
