import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  MCP_APP_PROTOCOL_VERSION,
  appMessageText,
  buildHostCapabilities,
  buildHostContext,
  iframeAllowForPermissions,
  injectMcpAppCsp,
  sanitizeDisplayMode,
  type McpAppPayload
} from '../../shared/mcpAppCore'

const MAX_APP_MESSAGE_CHARS = 8000
const MAX_MODEL_CONTEXT_CHARS = 16000

interface McpAppFrameProps {
  app: McpAppPayload
  onMessage?: (text: string) => void
  onModelContext?: (appId: string, text: string) => void
  theme?: 'light' | 'dark'
}

function currentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light'
  const root = document.documentElement
  const mode = root.dataset.theme
  if (mode === 'dark' || mode === 'blue' || root.classList.contains('dark')) return 'dark'
  if (mode === 'light') return 'light'
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function McpAppFrame({
  app,
  onMessage,
  onModelContext,
  theme
}: McpAppFrameProps): ReactElement {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const appRef = useRef(app)
  appRef.current = app
  const onMessageRef = useRef(onMessage)
  onMessageRef.current = onMessage
  const onModelContextRef = useRef(onModelContext)
  onModelContextRef.current = onModelContext
  const themeRef = useRef(theme)
  themeRef.current = theme
  const initializedRef = useRef(false)
  const modeRef = useRef<'inline' | 'fullscreen'>('inline')
  const [height, setHeight] = useState(320)
  const [displayMode, setDisplayMode] = useState<'inline' | 'fullscreen'>('inline')

  const post = (message: Record<string, unknown>): void => {
    try {
      iframeRef.current?.contentWindow?.postMessage(message, '*')
    } catch {
      /* iframe may be gone */
    }
  }

  const hostContext = (): Record<string, unknown> => {
    const current = appRef.current
    const context = buildHostContext({
      id: current.appId,
      name: current.tool,
      title: current.toolTitle,
      description: current.toolDescription,
      inputSchema: current.inputSchema,
      theme: themeRef.current ?? currentTheme()
    })
    return { ...context, displayMode: modeRef.current }
  }

  const sendToolData = (): void => {
    if (initializedRef.current) return
    initializedRef.current = true
    const current = appRef.current
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-input',
      params: { arguments: current.toolInput }
    })
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: current.toolResult
    })
  }

  useEffect(() => {
    const handleMessage = (event: MessageEvent): void => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return
      const data = event.data as Record<string, unknown> | null
      if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return
      const method = typeof data.method === 'string' ? data.method : ''
      const hasId = data.id !== undefined && data.id !== null
      const params =
        data.params && typeof data.params === 'object'
          ? (data.params as Record<string, unknown>)
          : {}
      const id = data.id
      const respond = (result: unknown): void => {
        if (hasId) post({ jsonrpc: '2.0', id, result })
      }
      const fail = (code: number, message: string): void => {
        if (hasId) post({ jsonrpc: '2.0', id, error: { code, message } })
      }
      if (method === 'ui/initialize') {
        initializedRef.current = false
        respond({
          protocolVersion: MCP_APP_PROTOCOL_VERSION,
          hostCapabilities: buildHostCapabilities(),
          hostInfo: { name: 'SmartIDE', version: '1.0.0' },
          hostContext: hostContext()
        })
        return
      }
      if (method === 'ui/notifications/initialized') {
        sendToolData()
        return
      }
      if (method === 'ui/notifications/size-changed') {
        const rawHeight = typeof params.height === 'number' ? params.height : height
        setHeight(Math.max(80, Math.min(900, Math.round(rawHeight))))
        return
      }
      if (method === 'ui/request-display-mode') {
        const requested = sanitizeDisplayMode(params.mode)
        const next: 'inline' | 'fullscreen' = requested === 'fullscreen' ? 'fullscreen' : 'inline'
        modeRef.current = next
        setDisplayMode(next)
        respond({ mode: next })
        post({
          jsonrpc: '2.0',
          method: 'ui/notifications/host-context-changed',
          params: { ...hostContext(), displayMode: next }
        })
        return
      }
      if (method === 'ui/open-link') {
        void window.smartide.mcpApp
          .request(appRef.current.appId, 'ui/open-link', { url: params.url })
          .then(() => respond({}))
          .catch((error: unknown) =>
            fail(-32603, error instanceof Error ? error.message : String(error))
          )
        return
      }
      if (method === 'tools/call' || method === 'resources/read') {
        void window.smartide.mcpApp
          .request(appRef.current.appId, method, params)
          .then((result) => respond(result))
          .catch((error: unknown) =>
            fail(-32603, error instanceof Error ? error.message : String(error))
          )
        return
      }
      if (method === 'ui/message') {
        const text = appMessageText(params.content)
        if (!text) {
          fail(-32602, 'The app message was empty.')
          return
        }
        if (text.length > MAX_APP_MESSAGE_CHARS) {
          fail(-32602, 'The app message is too long.')
          return
        }
        try {
          onMessageRef.current?.(text)
          respond({})
        } catch (error) {
          fail(-32603, error instanceof Error ? error.message : String(error))
        }
        return
      }
      if (method === 'ui/update-model-context') {
        const text = appMessageText(params.content)
        let structured = ''
        try {
          structured =
            params.structuredContent === undefined
              ? ''
              : typeof params.structuredContent === 'string'
                ? params.structuredContent
                : JSON.stringify(params.structuredContent)
        } catch {
          fail(-32602, 'The app context could not be serialized.')
          return
        }
        const combined = [text, structured].filter(Boolean).join('\n').trim()
        if (combined.length > MAX_MODEL_CONTEXT_CHARS) {
          fail(-32602, 'The app context is too long.')
          return
        }
        onModelContextRef.current?.(appRef.current.appId, combined)
        respond({})
        return
      }
      if (method === 'ping') {
        respond({})
        return
      }
      if (method.startsWith('ui/notifications/') || method.startsWith('notifications/')) {
        if (method === 'notifications/message' && hasId) respond({})
        return
      }
      fail(-32601, `Unsupported MCP app request "${method}".`)
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [])

  useEffect(() => {
    return () => {
      onModelContextRef.current?.(appRef.current.appId, '')
      post({
        jsonrpc: '2.0',
        method: 'ui/notifications/resource-teardown',
        params: {}
      })
    }
  }, [])

  const toggleFullscreen = (): void => {
    const next: 'inline' | 'fullscreen' = displayMode === 'fullscreen' ? 'inline' : 'fullscreen'
    modeRef.current = next
    setDisplayMode(next)
    post({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { ...hostContext(), displayMode: next }
    })
  }

  const bordered = app.prefersBorder ? ' bordered' : ''
  return (
    <div
      className={`mcp-app-wrap${displayMode === 'fullscreen' ? ' fullscreen' : ''}${bordered}`}
      data-mcp-app={app.appId}
    >
      <div className="mcp-app-bar">
        <span className="mcp-app-title" title={`${app.server}/${app.tool}`}>
          {app.title}
        </span>
        <button
          type="button"
          className="ghost mcp-app-mode"
          onClick={toggleFullscreen}
          title={displayMode === 'fullscreen' ? 'Exit fullscreen' : 'Open fullscreen'}
        >
          {displayMode === 'fullscreen' ? 'Exit fullscreen' : 'Fullscreen'}
        </button>
      </div>
      <iframe
        ref={iframeRef}
        className="mcp-app-frame"
        title={app.title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow={iframeAllowForPermissions(app.permissions)}
        srcDoc={injectMcpAppCsp(app.html, app.csp)}
        style={displayMode === 'fullscreen' ? undefined : { height: `${height}px` }}
      />
    </div>
  )
}
