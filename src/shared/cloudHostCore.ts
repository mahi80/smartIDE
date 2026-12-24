import type { CloudProvider, SettingsStatus } from './types'

export type CloudFamily = 'github' | 'gitlab'

export const CLOUD_PROVIDERS: CloudProvider[] = [
  'github',
  'github-enterprise',
  'gitlab',
  'gitlab-enterprise'
]

export function isCloudProvider(value: unknown): value is CloudProvider {
  return value === 'github' || value === 'github-enterprise' || value === 'gitlab' || value === 'gitlab-enterprise'
}

export function cloudFamily(provider: CloudProvider): CloudFamily {
  return provider === 'github' || provider === 'github-enterprise' ? 'github' : 'gitlab'
}

export function isEnterpriseProvider(provider: CloudProvider): boolean {
  return provider === 'github-enterprise' || provider === 'gitlab-enterprise'
}

export function cloudLabel(provider: CloudProvider): string {
  if (provider === 'github') return 'GitHub'
  if (provider === 'github-enterprise') return 'GitHub Enterprise'
  if (provider === 'gitlab') return 'GitLab'
  return 'GitLab Enterprise'
}

export function cloudRequestLabel(provider: CloudProvider | null): string {
  return provider && cloudFamily(provider) === 'gitlab' ? 'merge request' : 'pull request'
}

export function normalizeEnterpriseUrl(raw: string): string {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) throw new Error('Enter the enterprise server URL.')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('That enterprise server URL is not valid.')
  }
  if (url.protocol !== 'https:') {
    throw new Error('Use an https:// URL for the enterprise server.')
  }
  if (url.username || url.password) {
    throw new Error('Do not put credentials in the enterprise server URL.')
  }
  if (url.search || url.hash) {
    throw new Error('Enter only the enterprise server URL, without a query or fragment.')
  }
  if (url.pathname && url.pathname !== '/') {
    throw new Error('Enter only the enterprise server URL, for example https://git.example.com.')
  }
  const host = url.hostname.toLowerCase()
  if (!host) throw new Error('That enterprise server URL is not valid.')
  if (host === 'github.com' || host === 'gitlab.com') {
    throw new Error('Use the regular GitHub or GitLab option for github.com and gitlab.com.')
  }
  return url.origin
}

export function enterpriseHost(value: string | null | undefined): string {
  const raw = String(value ?? '').trim().toLowerCase()
  if (!raw) return ''
  try {
    return new URL(raw).host.toLowerCase()
  } catch {
    return raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  }
}

export function cloudEnterpriseUrl(status: SettingsStatus | null, provider: CloudProvider): string {
  if (!status) return ''
  if (provider === 'github-enterprise') return status.githubEnterpriseUrl
  if (provider === 'gitlab-enterprise') return status.gitlabEnterpriseUrl
  return ''
}

export function cloudTokenSource(status: SettingsStatus | null, provider: CloudProvider): 'env' | 'stored' | 'none' {
  if (!status) return 'none'
  if (provider === 'github') return status.githubTokenSource
  if (provider === 'github-enterprise') return status.githubEnterpriseTokenSource
  if (provider === 'gitlab') return status.gitlabTokenSource
  return status.gitlabEnterpriseTokenSource
}

export function cloudProviderReady(status: SettingsStatus | null, provider: CloudProvider): boolean {
  if (cloudTokenSource(status, provider) === 'none') return false
  return !isEnterpriseProvider(provider) || Boolean(cloudEnterpriseUrl(status, provider))
}

export function cloudClonePlaceholder(provider: CloudProvider): string {
  if (provider === 'github') return 'owner/repo or https://github.com/owner/repo'
  if (provider === 'gitlab') return 'group/project or https://gitlab.com/group/project'
  if (provider === 'github-enterprise') {
    return 'owner/repo or https://github.your-company.com/owner/repo'
  }
  return 'group/project or https://gitlab.your-company.com/group/project'
}
