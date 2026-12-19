import { randomBytes } from 'node:crypto'
import type { McpProtocolClient, McpToolInfo } from './mcpClient.ts'
import {
  buildMcpAppCsp,
  parseMcpToolUi,
  toolVisibleToApp,
  toolVisibleToModel,
  type McpAppPayload,
  type McpAppToolResult,
  type McpUiCsp,
  type McpUiPermissions
} from '../shared/mcpAppCore.ts'

interface RegisteredApp {
  appId: string
  server: string
  client: McpProtocolClient
  tool: McpToolInfo
  resourceUri: string
  createdAt: number
}

const MAX_APPS = 40
const MAX_APP_HTML = 2_000_000
const apps = new Map<string, RegisteredApp>()

function mergePermissions(primary: McpUiPermissions, secondary: McpUiPermissions): McpUiPermissions {
  return {
    ...(secondary.camera || primary.camera ? { camera: true } : {}),
    ...(secondary.microphone || primary.microphone ? { microphone: true } : {}),
    ...(secondary.geolocation || primary.geolocation ? { geolocation: true } : {}),
    ...(secondary.clipboardWrite || primary.clipboardWrite ? { clipboardWrite: true } : {})
  }
}

function mergeCsp(resourceCsp: McpUiCsp, toolCsp: McpUiCsp): McpUiCsp {
  const merge = (a?: string[], b?: string[]): string[] | undefined => {
    const list = [...new Set([...(a ?? []), ...(b ?? [])])]
    return list.length ? list : undefined
  }
  const connectDomains = merge(resourceCsp.connectDomains, toolCsp.connectDomains)
  const resourceDomains = merge(resourceCsp.resourceDomains, toolCsp.resourceDomains)
  const frameDomains = merge(resourceCsp.frameDomains, toolCsp.frameDomains)
  const baseUriDomains = merge(resourceCsp.baseUriDomains, toolCsp.baseUriDomains)
  return {
    ...(connectDomains ? { connectDomains } : {}),
    ...(resourceDomains ? { resourceDomains } : {}),
    ...(frameDomains ? { frameDomains } : {}),
    ...(baseUriDomains ? { baseUriDomains } : {})
  }
}

export function clearMcpAppsFor(client?: McpProtocolClient): void {
  if (!client) {
    apps.clear()
    return
  }
  for (const [id, app] of apps) {
    if (app.client === client) apps.delete(id)
  }
}

export interface CreateMcpAppInput {
  client: McpProtocolClient
  server: string
  tool: McpToolInfo
  resourceUri: string
  input: Record<string, unknown>
  result: McpAppToolResult
  theme?: 'light' | 'dark'
}

export async function createMcpAppPayload(
  request: CreateMcpAppInput
): Promise<{ appId: string; payload: McpAppPayload; audit: string }> {
  const { client, server, tool, resourceUri, input, result } = request
  if (!toolVisibleToModel(tool.ui) || !tool.ui.resourceUri) {
    throw new Error('This tool does not expose an MCP app to the model.')
  }
  const resource = await client.readResource(resourceUri)
  const content = resource.contents.find((item) => {
    const mime = (item.mimeType ?? '').toLowerCase()
    return typeof item.text === 'string' && (mime.includes('text/html') || mime === '')
  })
  if (!content || typeof content.text !== 'string') {
    throw new Error('The MCP app resource did not return HTML content.')
  }
  if (content.text.length > MAX_APP_HTML) {
    throw new Error('The MCP app HTML exceeds the 2 MB limit.')
  }
  const resourceUi = parseMcpToolUi(content._meta)
  const cspMeta = mergeCsp(resourceUi.csp, tool.ui.csp)
  const permissions = mergePermissions(resourceUi.permissions, tool.ui.permissions)
  const csp = buildMcpAppCsp(cspMeta)
  const appId = `mcpapp-${randomBytes(8).toString('hex')}`
  const title = content._meta && typeof content._meta.title === 'string' ? content._meta.title : ''
  const payload: McpAppPayload = {
    appId,
    server,
    tool: tool.name,
    toolTitle: tool.title ?? tool.name,
    toolDescription: tool.description,
    inputSchema: tool.inputSchema,
    resourceUri,
    title: title || tool.title || tool.name,
    html: content.text,
    csp,
    cspMeta,
    permissions,
    prefersBorder: resourceUi.prefersBorder || tool.ui.prefersBorder,
    toolInput: input,
    toolResult: result
  }
  apps.set(appId, { appId, server, client, tool, resourceUri, createdAt: Date.now() })
  while (apps.size > MAX_APPS) {
    const oldest = [...apps.values()].sort((a, b) => a.createdAt - b.createdAt)[0]
    if (!oldest) break
    apps.delete(oldest.appId)
  }
  const audit = `app=${appId} server=${server} tool=${tool.name} resource=${resourceUri} csp="${csp}"`
  return { appId, payload, audit }
}

export async function handleMcpAppRequest(
  appId: unknown,
  method: unknown,
  params: unknown
): Promise<unknown> {
  const id = typeof appId === 'string' ? appId : ''
  const app = apps.get(id)
  if (!app) {
    throw new Error('This MCP app is no longer connected. Send another message to reconnect it.')
  }
  if (method === 'tools/call') {
    const record = params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (!name) throw new Error('MCP app tool calls need a tool name.')
    const tool = app.client.tools.find((item) => item.name === name)
    if (!tool) {
      throw new Error(
        `Tool "${name}" is not available from server "${app.server}" for this app.`
      )
    }
    if (!toolVisibleToApp(tool.ui)) {
      throw new Error(`Tool "${name}" is not visible to MCP apps.`)
    }
    const args =
      record.arguments && typeof record.arguments === 'object' && !Array.isArray(record.arguments)
        ? (record.arguments as Record<string, unknown>)
        : {}
    const result = await app.client.callTool(name, args)
    const output: McpAppToolResult = {
      content: result.content ?? [{ type: 'text', text: result.text }],
      isError: result.isError
    }
    if (result.structuredContent !== undefined) output.structuredContent = result.structuredContent
    if (result._meta) output._meta = result._meta
    return output
  }
  if (method === 'resources/read') {
    const record = params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
    const uri = typeof record.uri === 'string' ? record.uri.trim() : ''
    if (!uri) throw new Error('MCP app resource reads need a URI.')
    const resource = await app.client.readResource(uri)
    return { contents: resource.contents }
  }
  throw new Error(`Unsupported MCP app request "${String(method)}".`)
}
