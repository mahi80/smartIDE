import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WebSocketServer, type WebSocket } from 'ws'
import { IPC } from '../src/shared/ipc.ts'
import { CollabClient } from '../src/main/collab/client.ts'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition.')
    await delay(25)
  }
}

test('guest sends remote-control requests and sanitized input events', { timeout: 10_000 }, async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port

  const messages: Array<Record<string, unknown>> = []
  let socket: WebSocket | null = null
  server.on('connection', (connection) => {
    socket = connection
    connection.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>
      messages.push(message)
      if (message.type === 'hello') connection.send(JSON.stringify({ type: 'welcome', projects: [] }))
      if (message.type === 'ping') connection.send(JSON.stringify({ type: 'pong' }))
    })
  })

  const ideEvents: Array<{ channel: string; payload: unknown }> = []
  const client = new CollabClient(
    (channel, ...args) => ideEvents.push({ channel, payload: args[0] }),
    () => undefined
  )

  try {
    await client.join(`http://127.0.0.1:${port}/#session-2.token-2`, 'Ada')
    await waitFor(() => socket !== null)
    client.sendMeetControl('request')
    client.sendMeetControl('bogus' as 'request')
    client.sendMeetInput({ type: 'mouseMove', x: 2, y: -1 })
    client.sendMeetInput({ type: 'paste', text: 'const x = 1\n' })
    client.sendMeetInput({ type: 'mouseMove', x: 'bad', y: 0 } as never)
    await waitFor(
      () =>
        messages.some((m) => m.type === 'meet.control' && m.action === 'request') &&
        messages.some((m) => m.type === 'meet.input')
    )
    const controls = messages.filter((m) => m.type === 'meet.control')
    assert.equal(controls.length, 1)
    const inputs = messages.filter((m) => m.type === 'meet.input')
    assert.equal(inputs.length, 2)
    assert.deepEqual(inputs[0].event, { type: 'mouseMove', x: 1, y: 0 })
    assert.deepEqual(inputs[1].event, { type: 'paste', text: 'const x = 1\n' })

    socket!.send(
      JSON.stringify({
        type: 'meet.control',
        state: { controllerId: 'host', controllerName: 'Host' }
      })
    )
    await waitFor(() => ideEvents.some((e) => e.channel === IPC.meetEvent))
    const forwarded = ideEvents.find(
      (e) =>
        e.channel === IPC.meetEvent &&
        (e.payload as { type?: string } | undefined)?.type === 'meet.control'
    )
    assert.ok(forwarded)
  } finally {
    await client.leave().catch(() => undefined)
    ;(socket as WebSocket | null)?.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('guest rejoins the meeting on the same session after a connection drop', { timeout: 20_000 }, async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port

  const connections: Array<{ socket: WebSocket; messages: Array<Record<string, unknown>> }> = []
  server.on('connection', (socket) => {
    const entry = { socket, messages: [] as Array<Record<string, unknown>> }
    connections.push(entry)
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>
      entry.messages.push(message)
      if (message.type === 'hello') socket.send(JSON.stringify({ type: 'welcome', projects: [] }))
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong' }))
    })
  })

  const ideEvents: Array<{ channel: string; payload: unknown }> = []
  const client = new CollabClient(
    (channel, ...args) => ideEvents.push({ channel, payload: args[0] }),
    () => undefined
  )

  try {
    const invite = `http://127.0.0.1:${port}/#session-1.token-1`
    const state = await client.join(invite, 'Ada')
    assert.equal(state.role, 'guest')
    await waitFor(() => connections.length === 1 && connections[0].messages.length >= 1)

    client.sendMeetJoin(true, false, true)
    client.sendMeetState({ audio: true, muted: false, sharing: true, speaker: true })
    await waitFor(
      () =>
        connections[0].messages.some((m) => m.type === 'meet.join') &&
        connections[0].messages.some((m) => m.type === 'meet.state')
    )

    // The server forwards meeting traffic to the renderer.
    connections[0].socket.send(
      JSON.stringify({
        type: 'meet.chat',
        message: { id: 'm1', from: 'host', name: 'Host', text: 'hi', at: 1 }
      })
    )
    await waitFor(() => ideEvents.some((e) => e.channel === IPC.meetEvent))

    // Drop the socket: the call must not reset, and the client must rejoin the same room.
    connections[0].socket.close(1011, 'network drop')
    await waitFor(() => connections.length === 2, 10_000)
    await waitFor(
      () =>
        connections[1].messages.some((m) => m.type === 'meet.join' && m.audio === true) &&
        connections[1].messages.some(
          (m) =>
            m.type === 'meet.state' &&
            m.sharing === true &&
            m.audio === true &&
            m.speaker === true
        )
    )
    const resets = ideEvents.filter(
      (e) =>
        e.channel === IPC.meetEvent &&
        (e.payload as { type?: string } | undefined)?.type === 'meet.reset'
    )
    assert.equal(resets.length, 0)

    await client.leave()
    const afterLeave = ideEvents.filter(
      (e) =>
        e.channel === IPC.meetEvent &&
        (e.payload as { type?: string } | undefined)?.type === 'meet.reset'
    )
    assert.equal(afterLeave.length, 1)
  } finally {
    await client.leave().catch(() => undefined)
    for (const connection of connections) connection.socket.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
