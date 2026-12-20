export const MCP_PROTOCOL_VERSION = '2026-07-28'
export const MCP_APP_PROTOCOL_VERSION = '2026-01-26'
export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui'
export const MCP_APP_MIME = 'text/html;profile=mcp-app'
export const MCP_APP_RESOURCE_SCHEME = 'ui://'

export type McpToolVisibility = 'model' | 'app'

export interface McpUiCsp {
  connectDomains?: string[]
  resourceDomains?: string[]
  frameDomains?: string[]
  baseUriDomains?: string[]
}

export interface McpUiPermissions {
  camera?: boolean
  microphone?: boolean
  geolocation?: boolean
  clipboardWrite?: boolean
}

export interface McpToolUiMeta {
  resourceUri?: string
  visibility: McpToolVisibility[]
  csp: McpUiCsp
  permissions: McpUiPermissions
  domain?: string
  prefersBorder: boolean
}

export interface McpAppToolResult {
  content: unknown[]
  structuredContent?: unknown
  isError: boolean
  _meta?: Record<string, unknown>
}

export interface McpAppPayload {
  appId: string
  server: string
  tool: string
  toolTitle: string
  toolDescription: string
  inputSchema: Record<string, unknown>
  resourceUri: string
  title: string
  html: string
  csp: string
  cspMeta: McpUiCsp
  permissions: McpUiPermissions
  prefersBorder: boolean
  toolInput: Record<string, unknown>
  toolResult: McpAppToolResult
}

export interface McpAppHostContext {
  toolInfo: {
    id: string
    name: string
    tool: {
      name: string
      title?: string
      description: string
      inputSchema: Record<string, unknown>
    }
  }
  theme: 'light' | 'dark'
  displayMode: 'inline' | 'fullscreen' | 'pip'
  availableDisplayModes: Array<'inline' | 'fullscreen' | 'pip'>
  containerDimensions: { maxWidth: number; maxHeight: number }
  locale: string
  timeZone: string
  userAgent: string
  platform: string
  deviceCapabilities: { touch: boolean; hover: boolean }
  safeAreaInsets: { top: number; right: number; bottom: number; left: number }
}

const MAX_DOMAIN_COUNT = 32
const MAX_URI_LENGTH = 2048

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > 300) return null
  if (/[\s;'"<>(),/\\]/.test(raw.replace(/^[a-z]+:\/\//i, ''))) return null
  if (/[?#@]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname && url.pathname !== '/') return null
  const https = url.protocol === 'https:'
  const localHttp = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
  if (!https && !localHttp) return null
  const host = url.hostname
  if (!host || host === '*' || !/^(\*\.)?[a-z0-9.-]+$/i.test(host)) return null
  if (host.includes('..') || host.startsWith('.') || host.endsWith('.')) return null
  const port = url.port ? `:${url.port}` : ''
  return `${url.protocol}//${host}${port}`
}

export function sanitizeMcpDomains(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const entry of value) {
    const domain = cleanDomain(entry)
    if (!domain || result.includes(domain)) continue
    result.push(domain)
    if (result.length >= MAX_DOMAIN_COUNT) break
  }
  return result
}

function sanitizeCsp(value: unknown): McpUiCsp {
  if (!isRecord(value)) return {}
  const csp: McpUiCsp = {}
  const connect = sanitizeMcpDomains(value.connectDomains)
  const resource = sanitizeMcpDomains(value.resourceDomains)
  const frame = sanitizeMcpDomains(value.frameDomains)
  const base = sanitizeMcpDomains(value.baseUriDomains)
  if (connect.length) csp.connectDomains = connect
  if (resource.length) csp.resourceDomains = resource
  if (frame.length) csp.frameDomains = frame
  if (base.length) csp.baseUriDomains = base
  return csp
}

function sanitizePermissions(value: unknown): McpUiPermissions {
  if (!isRecord(value)) return {}
  const permissions: McpUiPermissions = {}
  for (const key of ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const) {
    if (value[key] === true) permissions[key] = true
  }
  return permissions
}

function sanitizeVisibility(value: unknown): McpToolVisibility[] {
  if (value === undefined || value === null) return ['model', 'app']
  if (!Array.isArray(value)) return []
  const list: McpToolVisibility[] = []
  for (const entry of value) {
    if ((entry === 'model' || entry === 'app') && !list.includes(entry)) list.push(entry)
  }
  return list
}

function cleanResourceUri(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const uri = value.trim()
  if (!uri || uri.length > MAX_URI_LENGTH) return undefined
  if (!/^ui:\/\/[^\s]+$/i.test(uri)) return undefined
  return uri
}

export function parseMcpToolUi(meta: unknown): McpToolUiMeta {
  const record = isRecord(meta) ? meta : {}
  const nested = isRecord(record.ui) ? record.ui : null
  const resourceUri =
    cleanResourceUri(nested?.resourceUri) ?? cleanResourceUri(record['ui/resourceUri'])
  const visibility = sanitizeVisibility(nested?.visibility ?? record['ui/visibility'])
  const csp = sanitizeCsp(nested?.csp)
  const permissions = sanitizePermissions(nested?.permissions)
  const domain =
    nested && typeof nested.domain === 'string' && /^[a-z0-9.-]{1,253}$/i.test(nested.domain.trim())
      ? nested.domain.trim()
      : undefined
  const prefersBorder = nested?.prefersBorder === true
  return {
    ...(resourceUri ? { resourceUri } : {}),
    visibility,
    csp,
    permissions,
    ...(domain ? { domain } : {}),
    prefersBorder
  }
}

export function toolVisibleToModel(meta: McpToolUiMeta): boolean {
  return meta.visibility.includes('model')
}

export function toolVisibleToApp(meta: McpToolUiMeta): boolean {
  return meta.visibility.includes('app')
}

function cspList(domains: string[] | undefined): string {
  return domains && domains.length ? domains.join(' ') : ''
}

export function buildMcpAppCsp(csp: McpUiCsp = {}): string {
  const resource = cspList(sanitizeMcpDomains(csp.resourceDomains))
  const connect = cspList(sanitizeMcpDomains(csp.connectDomains))
  const frame = cspList(sanitizeMcpDomains(csp.frameDomains))
  const base = cspList(sanitizeMcpDomains(csp.baseUriDomains))
  const resourceWithSpace = resource ? ` ${resource}` : ''
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline'${resourceWithSpace}`,
    `style-src 'self' 'unsafe-inline'${resourceWithSpace}`,
    `img-src 'self' data:${resourceWithSpace}`,
    `media-src 'self' data:${resourceWithSpace}`,
    `font-src 'self' data:${resourceWithSpace}`,
    `connect-src ${connect || "'none'"}`,
    `frame-src ${frame || "'none'"}`,
    `base-uri ${base || "'none'"}`,
    "object-src 'none'",
    "form-action 'none'"
  ].join('; ')
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function maskMarkupRegions(source: string): string {
  const blank = (match: string, keep = ''): string => keep + ' '.repeat(Math.max(0, match.length - keep.length))
  return source
    .replace(/<!--[\s\S]*?-->/g, (match) => blank(match))
    .replace(
      /(<(script|style|textarea|title)\b[^>]*>)[\s\S]*?<\/\2\s*>/gi,
      (match, open: string) => blank(match, open)
    )
}

export function injectMcpAppCsp(html: string, csp: string): string {
  const source = String(html ?? '')
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">`
  const visible = maskMarkupRegions(source)
  const head = visible.match(/<head\b[^>]*>/i)
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length
    return `${source.slice(0, at)}${meta}${source.slice(at)}`
  }
  const htmlTag = visible.match(/<html\b[^>]*>/i)
  if (htmlTag && htmlTag.index !== undefined) {
    const at = htmlTag.index + htmlTag[0].length
    return `${source.slice(0, at)}<head>${meta}</head>${source.slice(at)}`
  }
  return `${meta}${source}`
}

export function iframeAllowForPermissions(permissions: McpUiPermissions): string {
  const allow: string[] = []
  if (permissions.camera) allow.push('camera')
  if (permissions.microphone) allow.push('microphone')
  if (permissions.geolocation) allow.push('geolocation')
  if (permissions.clipboardWrite) allow.push('clipboard-write')
  return allow.join('; ')
}

export function buildHostCapabilities(): Record<string, unknown> {
  return {
    experimental: {},
    tools: { listChanged: true },
    availableDisplayModes: ['inline', 'fullscreen']
  }
}

export function buildHostContext(input: {
  id: string
  name: string
  title?: string
  description?: string
  inputSchema?: Record<string, unknown>
  theme?: 'light' | 'dark'
}): McpAppHostContext {
  const locale =
    typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'
  let timeZone = 'UTC'
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    /* keep UTC */
  }
  const platform =
    typeof navigator !== 'undefined'
      ? String((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || '')
      : ''
  return {
    toolInfo: {
      id: input.id,
      name: input.name,
      tool: {
        name: input.name,
        ...(input.title ? { title: input.title } : {}),
        description: input.description || '',
        inputSchema: input.inputSchema ?? { type: 'object', properties: {} }
      }
    },
    theme: input.theme === 'dark' ? 'dark' : 'light',
    displayMode: 'inline',
    availableDisplayModes: ['inline', 'fullscreen'],
    containerDimensions: { maxWidth: 1200, maxHeight: 760 },
    locale,
    timeZone,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    platform,
    deviceCapabilities: { touch: false, hover: true },
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }
  }
}

export function normalizeAppOpenLink(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed || trimmed.length > 2048) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function appMessageText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .map((block) =>
        isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : ''
      )
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  if (isRecord(content) && content.type === 'text' && typeof content.text === 'string') {
    return content.text.trim()
  }
  return ''
}

export function sanitizeDisplayMode(value: unknown): 'inline' | 'fullscreen' | 'pip' {
  return value === 'fullscreen' || value === 'pip' ? value : 'inline'
}
