// Pure helpers for git remotes and credentials, kept free of Electron imports
// so they can be unit-tested.
import type { CloudProvider } from '../shared/types'
import { cloudFamily, enterpriseHost } from '../shared/cloudHostCore.ts'

export interface EnterpriseHosts {
  githubEnterprise?: string | null
  gitlabEnterprise?: string | null
}

export interface ParsedRemote {
  host: CloudProvider | null
  hostName: string
  owner: string
  repo: string
  url: string
}

export function providerForHost(
  host: string,
  hosts: EnterpriseHosts = {}
): CloudProvider | null {
  const normalized = host.trim().toLowerCase()
  if (!normalized) return null
  if (normalized === 'github.com') return 'github'
  if (normalized === 'gitlab.com') return 'gitlab'
  const githubEnterprise = enterpriseHost(hosts.githubEnterprise)
  if (githubEnterprise && normalized === githubEnterprise) return 'github-enterprise'
  const gitlabEnterprise = enterpriseHost(hosts.gitlabEnterprise)
  if (gitlabEnterprise && normalized === gitlabEnterprise) return 'gitlab-enterprise'
  return null
}

export function parseRemote(
  url: string | null,
  hosts: EnterpriseHosts = {}
): ParsedRemote | null {
  if (!url) return null
  const trimmed = url.trim()
  let host = ''
  let path = ''
  const sshUrl = /^ssh:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/i.exec(trimmed)
  const https = /^https?:\/\/([^/]+)\/(.+)$/i.exec(trimmed)
  if (sshUrl) {
    host = sshUrl[1]
    path = sshUrl[2]
  } else if (https) {
    host = https[1]
    path = https[2]
  } else {
    const scp = /^(?:[^@/]+@)?([^/:]+)[:/](.+)$/i.exec(trimmed)
    if (!scp) return null
    host = scp[1]
    path = scp[2]
  }
  host = host.toLowerCase()
  path = path.replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const hostProvider = providerForHost(host, hosts)
  return {
    host: hostProvider,
    owner: parts.slice(0, -1).join('/'),
    repo: parts[parts.length - 1],
    hostName: host,
    url: trimmed
  }
}

export type TokenLookup = (provider: CloudProvider) => string | null

/**
 * Environment for a git network command. A GitHub or GitLab token is sent as an
 * http.extraheader scoped to that exact host: github.com and gitlab.com, plus
 * explicitly configured enterprise hosts. Every other remote gets no header.
 */
export function gitAuthEnvFor(
  host: string,
  tokenFor: TokenLookup,
  base: NodeJS.ProcessEnv,
  hosts: EnterpriseHosts = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: '0' }
  const normalizedHost = host.trim().toLowerCase()
  const provider = providerForHost(normalizedHost, hosts)
  if (!provider) return env
  const token = tokenFor(provider)
  if (!token) return env
  const user = cloudFamily(provider) === 'github' ? 'x-access-token' : 'oauth2'
  const header = `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`
  env.GIT_CONFIG_COUNT = '1'
  env.GIT_CONFIG_KEY_0 = `http.https://${normalizedHost}/.extraheader`
  env.GIT_CONFIG_VALUE_0 = header
  return env
}
