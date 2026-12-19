import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { McpHttpClient, McpProtocolClient, createMcpClient } from '../src/main/mcpClient.ts'
import { clearMcpAppsFor, createMcpAppPayload, handleMcpAppRequest } from '../src/main/mcpApps.ts'

const fullFixture = fileURLToPath(new URL('./fixtures/fakeMcpFullServer.mjs', import.meta.url))

test('full stdio MCP client supports resources, prompts, progress, cancellation, notifications and server requests', async () => {
  const logs: unknown[] = []
  const progressUpdates: Array<{ progress: number; message?: string }> = []
  const updated: string[] = []
  let toolChangeResolve: (() => void) | null = null
  const toolsChanged = new Promise<void>((resolve) => {
    toolChangeResolve = resolve
  })
  let samplingRequest: unknown = null
  let elicitRequest: unknown = null
  const client = createMcpClient(
    { name: 'full', command: process.execPath, args: [fullFixture], enabled: true },
    process.cwd(),
    {
      roots: () => [{ uri: 'file:///project', name: 'project' }],
      sampling: async (params) => {
        samplingRequest = params
        return {
          role: 'assistant',
          content: { type: 'text', text: 'sampled' },
          model: 'fake-model',
          stopReason: 'endTurn'
        }
      },
      elicitation: async (params) => {
        elicitRequest = params
        return { action: 'decline' }
      },
      onLog: (params) => logs.push(params),
      onProgress: (params) => progressUpdates.push({ progress: params.progress ?? 0, message: params.message }),
      onToolsChanged: () => toolChangeResolve?.(),
      onResourceUpdated: (uri) => updated.push(uri)
    }
  )
  assert.ok(client instanceof McpProtocolClient)
  try {
    await client.connect(5000)
    assert.equal(client.protocolVersion, '2026-07-28')
    assert.equal(client.serverInfo.name, 'fake-full')
    assert.equal(client.instructions, 'Full fixture server')
    assert.equal(client.supportsResources(), true)
    assert.equal(client.supportsPrompts(), true)
    assert.deepEqual(
      client.tools.map((tool) => tool.name),
      [
        'echo',
        'model_only',
        'app_only',
        'ui_tool',
        'slow',
        'trigger_list_changed',
        'server_roots',
        'server_sampling',
        'server_elicitation'
      ]
    )
    const uiTool = client.tools.find((tool) => tool.name === 'ui_tool')
    assert.equal(uiTool?.ui.resourceUri, 'ui://widget/panel.html')
    assert.deepEqual(uiTool?.ui.csp.connectDomains, ['https://api.example.com'])
    assert.equal(uiTool?.ui.permissions.clipboardWrite, true)
    const modelOnly = client.tools.find((tool) => tool.name === 'model_only')
    assert.deepEqual(modelOnly?.ui.visibility, ['model'])
    const appOnly = client.tools.find((tool) => tool.name === 'app_only')
    assert.deepEqual(appOnly?.ui.visibility, ['app'])

    assert.deepEqual(
      client.resources.map((resource) => resource.uri),
      ['ui://widget/panel.html', 'file:///readme']
    )
    assert.deepEqual(
      client.resourceTemplates.map((template) => template.uriTemplate),
      ['file:///{name}']
    )
    assert.deepEqual(
      client.prompts.map((prompt) => prompt.name),
      ['greet']
    )

    const echo = await client.callTool('echo', { text: 'hi' }, 5000)
    assert.equal(echo.text, 'echo:hi')
    assert.deepEqual(echo.structuredContent, { echo: 'hi' })
    assert.deepEqual(echo._meta, { source: 'fake' })

    const prompt = await client.getPrompt('greet', { name: 'Ada' }, 5000)
    assert.equal(prompt.description, 'Greeting')
    assert.deepEqual(prompt.messages, [
      { role: 'user', content: { type: 'text', text: 'Hello Ada' } }
    ])

    const resource = await client.readResource('file:///readme', 5000)
    assert.equal(resource.contents[0].text, 'readme text')

    const slowProgress: Array<{ progress: number; total?: number; message?: string }> = []
    const slow = await client.callTool(
      'slow',
      { delay: 20 },
      5000,
      { onProgress: (update) => slowProgress.push(update) }
    )
    assert.equal(slow.text, 'slow done')
    assert.deepEqual(slowProgress, [
      { progress: 1, total: 2, message: 'half' },
      { progress: 2, total: 2, message: 'done' }
    ])
    assert.ok(progressUpdates.length >= 2)

    const controller = new AbortController()
    const cancelled = client.callTool('slow', { delay: 500 }, 5000, { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    await assert.rejects(cancelled, /cancelled/)

    await client.subscribeResource('file:///readme', 5000)
    const updateDeadline = Date.now() + 2000
    while (!updated.includes('file:///readme') && Date.now() < updateDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(updated.includes('file:///readme'))

    assert.equal((await client.callTool('server_roots', {}, 5000)).text, 'roots:1')
    assert.equal((await client.callTool('server_sampling', {}, 5000)).text, 'sampled:sampled')
    assert.equal((await client.callTool('server_elicitation', {}, 5000)).text, 'elicitation:decline')
    assert.ok(samplingRequest && typeof samplingRequest === 'object')
    assert.ok(elicitRequest && typeof elicitRequest === 'object')

    await client.callTool('trigger_list_changed', {}, 5000)
    await Promise.race([
      toolsChanged,
      new Promise((_, reject) => setTimeout(() => reject(new Error('list_changed not handled')), 1000))
    ])
    assert.ok(logs.length >= 1)
  } finally {
    client.close()
  }
})

test('mcp app registry exposes UI payloads and restricts app requests to app-visible same-server tools', async () => {
  const client = createMcpClient(
    { name: 'full', command: process.execPath, args: [fullFixture], enabled: true },
    process.cwd()
  )
  try {
    await client.connect(5000)
    const tool = client.tools.find((item) => item.name === 'ui_tool')
    assert.ok(tool)
    const created = await createMcpAppPayload({
      client,
      server: 'full',
      tool,
      resourceUri: 'ui://widget/panel.html',
      input: { text: 'hello' },
      result: {
        content: [{ type: 'text', text: 'ui:hello' }],
        structuredContent: { value: 'hello' },
        isError: false
      }
    })
    assert.match(created.appId, /^mcpapp-[0-9a-f]{16}$/)
    assert.equal(created.payload.title, 'ui_tool')
    assert.equal(created.payload.server, 'full')
    assert.equal(created.payload.prefersBorder, true)
    assert.deepEqual(created.payload.permissions, { clipboardWrite: true })
    assert.match(created.payload.csp, /connect-src https:\/\/api\.example\.com/)
    assert.match(created.payload.csp, /script-src 'self' 'unsafe-inline' https:\/\/cdn\.example\.com/)
    assert.match(created.payload.html, /<div id="app">panel<\/div>/)
    assert.match(created.audit, /server=full tool=ui_tool/)

    const appOnly = await handleMcpAppRequest(created.appId, 'tools/call', {
      name: 'app_only',
      arguments: {}
    })
    assert.deepEqual(appOnly, {
      content: [{ type: 'text', text: 'app only' }],
      isError: false
    })

    const echo = await handleMcpAppRequest(created.appId, 'tools/call', {
      name: 'echo',
      arguments: { text: 'from-app' }
    })
    assert.deepEqual(echo, {
      content: [{ type: 'text', text: 'echo:from-app' }],
      structuredContent: { echo: 'from-app' },
      isError: false,
      _meta: { source: 'fake' }
    })

    await assert.rejects(
      () => handleMcpAppRequest(created.appId, 'tools/call', { name: 'model_only' }),
      /not visible to MCP apps/
    )
    await assert.rejects(
      () => handleMcpAppRequest(created.appId, 'tools/call', { name: 'nope' }),
      /not available from server "full"/
    )
    await assert.rejects(
      () => handleMcpAppRequest(created.appId, 'resources/read', { uri: 'file:///readme' })
        .then((result) => {
          const contents = (result as { contents: Array<{ text?: string }> }).contents
          assert.equal(contents[0].text, 'readme text')
          return handleMcpAppRequest(created.appId, 'nope/method', {})
        }),
      /Unsupported MCP app request/
    )
    await assert.rejects(
      () => handleMcpAppRequest('mcpapp-missing', 'tools/call', { name: 'echo' }),
      /no longer connected/
    )
    clearMcpAppsFor(client)
    await assert.rejects(
      () => handleMcpAppRequest(created.appId, 'tools/call', { name: 'echo' }),
      /no longer connected/
    )
  } finally {
    clearMcpAppsFor(client)
    client.close()
  }
})

test('streamable HTTP MCP client handles JSON, SSE responses, session headers and protocol headers', async () => {
  const seenHeaders: Array<Record<string, string | string[] | undefined>> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      seenHeaders.push(req.headers)
      if (req.method === 'GET') {
        res.writeHead(405)
        res.end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405)
        res.end()
        return
      }
      let message: Record<string, unknown> = {}
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      } catch {
        res.writeHead(400)
        res.end()
        return
      }
      const method = message.method
      const id = message.id
      if (method === 'initialize') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 'sess-1'
        })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2026-07-28',
              capabilities: { tools: {} },
              serverInfo: { name: 'http-fake', version: '1.0.0' }
            }
          })
        )
        return
      }
      if (id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      if (method === 'tools/list') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'HTTP echo',
                  inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
                }
              ]
            }
          })}\n\n`
        )
        return
      }
      if (method === 'tools/call') {
        const params = (message.params ?? {}) as { arguments?: { text?: string } }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: `http:${params.arguments?.text ?? ''}` }],
              structuredContent: { ok: true }
            }
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}/mcp`
  const client = createMcpClient(
    {
      name: 'http',
      command: '',
      args: [],
      transport: 'http',
      url,
      headers: { Authorization: 'Bearer synthetic-test-token' },
      enabled: true
    },
    process.cwd()
  )
  assert.ok(client instanceof McpHttpClient)
  try {
    await client.connect(5000)
    assert.deepEqual(client.tools.map((tool) => tool.name), ['echo'])
    const result = await client.callTool('echo', { text: 'hi' }, 5000)
    assert.equal(result.text, 'http:hi')
    assert.deepEqual(result.structuredContent, { ok: true })
    const callHeaders = seenHeaders.filter((headers) =>
      String(headers['content-type'] ?? '').includes('application/json')
    )
    assert.ok(callHeaders.length >= 2)
    assert.ok(seenHeaders.some((headers) => headers.authorization === 'Bearer synthetic-test-token'))
    assert.equal(seenHeaders[0]['mcp-session-id'], undefined)
    assert.ok(seenHeaders.some((headers) => headers['mcp-session-id'] === 'sess-1'))
    assert.ok(
      seenHeaders.some((headers) => headers['mcp-protocol-version'] === '2026-07-28')
    )
    assert.ok(
      seenHeaders.some((headers) =>
        String(headers.accept ?? '').includes('text/event-stream')
      )
    )
  } finally {
    client.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
