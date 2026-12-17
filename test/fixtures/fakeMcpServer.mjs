import { createInterface } from 'node:readline'

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

let initialized = false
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
  if (message.method === 'initialize') {
    initialized = true
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1.0.0' }
      }
    })
    return
  }
  if (message.method === 'notifications/initialized') return
  if (!initialized) return
  if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echo text back',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
          },
          { name: 'fail', description: 'Return an error result', inputSchema: { type: 'object', properties: {} } }
        ]
      }
    })
    return
  }
  if (message.method === 'tools/call') {
    const name = message.params?.name
    if (name === 'echo') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: `echo:${message.params?.arguments?.text ?? ''}` }] }
      })
      return
    }
    if (name === 'fail') {
      send({
        jsonrpc: '2.0',
        id: message.id,
        result: { content: [{ type: 'text', text: 'boom' }], isError: true }
      })
      return
    }
    send({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32602, message: `Unknown tool ${name}` }
    })
    return
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
  }
})
