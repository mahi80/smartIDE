// Pure helpers for git remotes and credentials, kept free of Electron imports
// so they can be unit-tested.
import type { CloudProvider } from '../shared/types'

export interface ParsedRemote {
  host: CloudProvider | null
  hostName: string
  owner: string
  repo: string
  url: string
}

export function parseRemote(url: string | null): ParsedRemote | null {
  if (!url) return null
  const trimmed = url.trim()
  let host = ''
  let path = ''
  const https = /^https?:\/\/([^/]+)\/(.+)$/i.exec(trimmed)
  if (https) {
    host = https[1]
    path = https[2]
  } else {
    const scp = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+)$/i.exec(trimmed)
    if (!scp) return null
    host = scp[1]
    path = scp[2]
  }
  host = host.toLowerCase()
  path = path.replace(/^\/+/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  const parts = path.split('/').filter(Boolean)
  if (parts.length < 2) return null
  const hostProvider: CloudProvider | null =
    host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : null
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
 * http.extraheader scoped to that exact host, and only when the host is exactly
 * github.com or gitlab.com: every other remote gets no Authorization header.
 */
export function gitAuthEnvFor(
  host: string,
  tokenFor: TokenLookup,
  base: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, GIT_TERMINAL_PROMPT: '0' }
  const provider: CloudProvider | null =
    host === 'github.com' ? 'github' : host === 'gitlab.com' ? 'gitlab' : null
  if (!provider) return env
  const token = tokenFor(provider)
  if (!token) return env
  const user = provider === 'github' ? 'x-access-token' : 'oauth2'
  const header = `Authorization: Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`
  env.GIT_CONFIG_COUNT = '1'
  env.GIT_CONFIG_KEY_0 = `http.https://${host}/.extraheader`
  env.GIT_CONFIG_VALUE_0 = header
  return env
}
