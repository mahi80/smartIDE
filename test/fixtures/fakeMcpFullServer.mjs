import { createInterface } from 'node:readline'

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

let initialized = false
let subscribed = false
let clientCapabilities = {}
const pendingServer = new Map()

const tools = [
  {
    name: 'echo',
    description: 'Echo text back',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
  },
  {
    name: 'model_only',
    description: 'Only for the model',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['model'] } }
  },
  {
    name: 'app_only',
    description: 'Only for the app',
    inputSchema: { type: 'object', properties: {} },
    _meta: { ui: { visibility: ['app'] } }
  },
  {
    name: 'ui_tool',
    description: 'Tool with an MCP App UI',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    _meta: {
      ui: {
        resourceUri: 'ui://widget/panel.html',
        visibility: ['model', 'app'],
        csp: { connectDomains: ['https://api.example.com'] },
        permissions: { clipboardWrite: true }
      }
    }
  },
  {
    name: 'slow',
    description: 'Progress and delay',
    inputSchema: { type: 'object', properties: { delay: { type: 'number' } } }
  },
  {
    name: 'trigger_list_changed',
    description: 'Emit tools/list_changed',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'server_roots',
    description: 'Ask client for roots',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'server_sampling',
    description: 'Ask client to sample',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'server_elicitation',
    description: 'Ask client to elicit',
    inputSchema: { type: 'object', properties: {} }
  }
]

const resources = [
  {
    uri: 'ui://widget/panel.html',
    name: 'panel',
    title: 'Panel',
    mimeType: 'text/html;profile=mcp-app'
  },
  { uri: 'file:///readme', name: 'readme', mimeType: 'text/plain' }
]

function answerToolCall(message, text) {
  send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text }] } })
}

function askClient(message, method, params, mapText) {
  const serverId = `srv-${message.id}`
  pendingServer.set(serverId, (response) => {
    if (response.error) {
      send({ jsonrpc: '2.0', id: message.id, error: response.error })
      return
    }
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: { content: [{ type: 'text', text: mapText(response.result) }] }
    })
  })
  send({ jsonrpc: '2.0', id: serverId, method, params })
}

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message
  try {
    message = JSON.parse(trimmed)
  } catch {
    return
  }
  if (message.id !== undefined && pendingServer.has(message.id)) {
    const resolve = pendingServer.get(message.id)
    pendingServer.delete(message.id)
    resolve(message)
    return
  }
  if (message.method === 'initialize') {
    initialized = true
    clientCapabilities = message.params?.capabilities ?? {}
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2026-07-28',
        capabilities: {
          tools: { listChanged: true },
          resources: { subscribe: true, listChanged: true },
          prompts: { listChanged: true }
        },
        serverInfo: { name: 'fake-full', version: '1.0.0' },
        instructions: 'Full fixture server'
      }
    })
    return
  }
  if (message.method === 'notifications/initialized') {
    send({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'ready' } })
    return
  }
  if (!initialized) return
  if (message.method === 'ping') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools } })
    return
  }
  if (message.method === 'resources/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        resources,
        nextCursor: message.params?.cursor ? undefined : undefined
      }
    })
    return
  }
  if (message.method === 'resources/templates/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        resourceTemplates: [
          { uriTemplate: 'file:///{name}', name: 'file', mimeType: 'text/plain' }
        ]
      }
    })
    return
  }
  if (message.method === 'resources/read') {
    const uri = message.params?.uri
    if (uri === 'ui://widget/panel.html') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'text/html;profile=mcp-app',
              text: '<!doctype html><html><head><title>Panel</title></head><body><div id="app">panel</div><script>window.addEventListener("message", (event) => { const msg = event.data; if (!msg || msg.jsonrpc !== "2.0") return; if (msg.method === "ui/notifications/tool-result") { document.getElementById("app").textContent = "result:" + (msg.params?.content?.[0]?.text ?? ""); } });</script></body></html>',
              _meta: {
                ui: {
                  csp: { resourceDomains: ['https://cdn.example.com'] },
                  prefersBorder: true
                }
              }
            }
          ]
        }
      })
      return
    }
    if (uri === 'file:///readme') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { contents: [{ uri, mimeType: 'text/plain', text: 'readme text' }] }
      })
      return
    }
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown resource ${uri}` } })
    return
  }
  if (message.method === 'resources/subscribe') {
    subscribed = true
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    send({
      jsonrpc: '2.0',
      method: 'notifications/resources/updated',
      params: { uri: message.params?.uri }
    })
    return
  }
  if (message.method === 'resources/unsubscribe') {
    subscribed = false
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  if (message.method === 'prompts/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        prompts: [
          {
            name: 'greet',
            description: 'Greet someone',
            arguments: [{ name: 'name', required: true }]
          }
        ]
      }
    })
    return
  }
  if (message.method === 'prompts/get') {
    if (message.params?.name !== 'greet') {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Unknown prompt' } })
      return
    }
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        description: 'Greeting',
        messages: [
          {
            role: 'user',
            content: { type: 'text', text: `Hello ${message.params?.arguments?.name ?? 'world'}` }
          }
        ]
      }
    })
    return
  }
  if (message.method === 'tools/call') {
    const name = message.params?.name
    const args = message.params?.arguments ?? {}
    if (name === 'echo') {
      const text = String(args.text ?? '')
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: `echo:${text}` }],
          structuredContent: { echo: text },
          _meta: { source: 'fake' }
        }
      })
      return
    }
    if (name === 'model_only') {
      answerToolCall(message, 'model only')
      return
    }
    if (name === 'app_only') {
      answerToolCall(message, 'app only')
      return
    }
    if (name === 'ui_tool') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: `ui:${args.text ?? ''}` }],
          structuredContent: { value: args.text ?? '' }
        }
      })
      return
    }
    if (name === 'slow') {
      const token = message.params?._meta?.progressToken
      if (token !== undefined) {
        send({
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken: token, progress: 1, total: 2, message: 'half' }
        })
        send({
          jsonrpc: '2.0',
          method: 'notifications/progress',
          params: { progressToken: token, progress: 2, total: 2, message: 'done' }
        })
      }
      const delay = Math.max(0, Math.min(2000, Number(args.delay ?? 10)))
      setTimeout(() => answerToolCall(message, 'slow done'), delay)
      return
    }
    if (name === 'trigger_list_changed') {
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
      answerToolCall(message, 'notified')
      return
    }
    if (name === 'server_roots') {
      askClient(message, 'roots/list', {}, (result) => `roots:${(result?.roots ?? []).length}`)
      return
    }
    if (name === 'server_sampling') {
      askClient(
        message,
        'sampling/createMessage',
        {
          messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
          maxTokens: 32,
          systemPrompt: 'sys'
        },
        (result) => `sampled:${result?.content?.text ?? ''}`
      )
      return
    }
    if (name === 'server_elicitation') {
      askClient(
        message,
        'elicitation/create',
        { message: 'confirm?', requestedSchema: { type: 'object', properties: {} } },
        (result) => `elicitation:${result?.action ?? ''}`
      )
      return
    }
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown tool ${name}` } })
    return
  }
  if (message.method === 'notifications/cancelled') return
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
  }
})
