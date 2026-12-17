export interface BrowserSiteRules {
  allow: string[]
  deny: string[]
}

export interface NavigationDecision {
  allowed: boolean
  url?: string
  reason?: string
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'])
const RULE_RE = /^(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/

export function normalizeSiteRule(raw: string): string {
  let value = raw.trim().toLowerCase()
  if (!value) return ''
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  value = value.split(/[/?#]/)[0]
  value = value.replace(/:\d+$/, '')
  value = value.replace(/\.+$/, '')
  if (!value || value.length > 253) return ''
  if (value.startsWith('*.')) {
    const base = value.slice(2)
    return RULE_RE.test(`*.${base}`) ? `*.${base}` : ''
  }
  if (LOCAL_HOSTS.has(value)) return value
  return RULE_RE.test(value) ? value : ''
}

export function normalizeSiteRules(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\n,;]+/) : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const rule = normalizeSiteRule(item)
    if (!rule || seen.has(rule)) continue
    seen.add(rule)
    out.push(rule)
    if (out.length >= 200) break
  }
  return out
}

export function isLocalHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '')
  return LOCAL_HOSTS.has(clean)
}

export function hostMatchesPattern(host: string, pattern: string): boolean {
  const cleanHost = host.trim().toLowerCase().replace(/\.+$/, '')
  const rule = normalizeSiteRule(pattern)
  if (!cleanHost || !rule) return false
  if (rule.startsWith('*.')) {
    const base = rule.slice(2)
    return cleanHost.endsWith(`.${base}`)
  }
  return cleanHost === rule || cleanHost.endsWith(`.${rule}`)
}

export function matchesAnyRule(host: string, rules: ReadonlyArray<string>): boolean {
  return rules.some((rule) => hostMatchesPattern(host, rule))
}

export function normalizeAddressInput(raw: string): { url: string } | { search: string } {
  const value = raw.trim()
  if (!value) return { search: `https://duckduckgo.com/?q=` }
  if (/^https?:\/\//i.test(value)) return { url: value }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^:]+:\d+(\/|$)/.test(value)) {
    return { url: value }
  }
  if (/\s/.test(value)) {
    return { search: `https://duckduckgo.com/?q=${encodeURIComponent(value)}` }
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(value)) {
    return { url: `http://${value}` }
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(value)) {
    return { url: `https://${value}` }
  }
  return { search: `https://duckduckgo.com/?q=${encodeURIComponent(value)}` }
}

export function checkNavigation(
  rawUrl: string,
  rules: BrowserSiteRules,
  enterpriseAllowlist: ReadonlyArray<string>
): NavigationDecision {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { allowed: false, reason: 'That is not a valid URL.' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'Only http and https pages can be opened in the browser.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (!host) return { allowed: false, reason: 'The URL has no host name.' }
  if (matchesAnyRule(host, normalizeSiteRules(rules.deny))) {
    return { allowed: false, url: parsed.toString(), reason: `${host} is blocked by your deny list.` }
  }
  if (!isLocalHost(host)) {
    const enterprise = normalizeSiteRules(enterpriseAllowlist)
    if (enterprise.length && !matchesAnyRule(host, enterprise)) {
      return {
        allowed: false,
        url: parsed.toString(),
        reason: `${host} is not on the organization URL allowlist.`
      }
    }
    if (rules.allow.length && !matchesAnyRule(host, normalizeSiteRules(rules.allow))) {
      return {
        allowed: false,
        url: parsed.toString(),
        reason: `${host} is not on your allow list.`
      }
    }
  }
  return { allowed: true, url: parsed.toString() }
}

export function checkExternalUrl(
  rawUrl: string,
  enterpriseAllowlist: ReadonlyArray<string>
): { allowed: boolean; reason?: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { allowed: false, reason: 'That is not a valid URL.' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { allowed: false, reason: 'Only https links can be opened.' }
  }
  const host = parsed.hostname.toLowerCase()
  if (!isLocalHost(host)) {
    const enterprise = normalizeSiteRules(enterpriseAllowlist)
    if (enterprise.length && !matchesAnyRule(host, enterprise)) {
      return { allowed: false, reason: `${host} is not on the organization URL allowlist.` }
    }
  }
  return { allowed: true }
}
