import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { McpStdioClient, mcpResultText } from '../src/main/mcpClient.ts'

const fixture = fileURLToPath(new URL('./fixtures/fakeMcpServer.mjs', import.meta.url))

test('mcpResultText joins text blocks and flags errors', () => {
  assert.deepEqual(mcpResultText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), {
    text: 'a\nb',
    isError: false
  })
  assert.equal(mcpResultText({ content: [{ type: 'image' }], isError: true }).text, '[image omitted]')
  assert.equal(mcpResultText({ content: [{ type: 'image' }], isError: true }).isError, true)
  assert.equal(mcpResultText({}).text, '(no content)')
})

test('stdio client connects, lists tools, calls them and surfaces errors', async () => {
  const client = new McpStdioClient(
    { name: 'fake', command: process.execPath, args: [fixture], enabled: true },
    process.cwd()
  )
  try {
    await client.connect(5000)
    assert.deepEqual(client.tools.map((tool) => tool.name), ['echo', 'fail'])
    assert.deepEqual(await client.callTool('echo', { text: 'hi' }, 5000), {
      text: 'echo:hi',
      isError: false
    })
    assert.deepEqual(await client.callTool('fail', {}, 5000), { text: 'boom', isError: true })
    await assert.rejects(() => client.callTool('missing', {}, 5000), /Unknown tool missing/)
  } finally {
    client.close()
  }
})
