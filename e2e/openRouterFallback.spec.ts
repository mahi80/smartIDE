import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  editor,
  ensureSafeStorage,
  expect,
  launchSmartIde,
  makeProject,
  openProject,
  setEditorText,
  test,
  REPO_ROOT, openMayaChat } from './support/app'

const SHOTS = process.env.SMARTIDE_SHOT_DIR ?? join(REPO_ROOT, 'qa-shots')
mkdirSync(SHOTS, { recursive: true })

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'

async function mockOpenRouter(smart: Awaited<ReturnType<typeof launchSmartIde>>, reply: string) {
  await smart.app.evaluate(
    ({ net }, { endpoint, text }) => {
      const globals = globalThis as any
      globals.__openRouterRequests = []
      globals.__openRouterText = text
      net.fetch = (async (url: any, init: any) => {
        const target = String(url)
        if (target === endpoint) {
          const body = JSON.parse(String(init?.body ?? '{}'))
          globals.__openRouterRequests.push({
            url: target,
            method: init?.method ?? 'GET',
            headers: init?.headers ?? {},
            body
          })
          const current = String(globals.__openRouterText)
          const sse =
            `data: ${JSON.stringify({
              choices: [{ delta: { content: current } }],
              usage: { prompt_tokens: 10, completion_tokens: 3 }
            })}\n\n` + 'data: [DONE]\n\n'
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(sse))
              controller.close()
            }
          })
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' }
          })
        }
        if (target.endsWith('/models')) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          })
        }
        return new Response('unexpected request', { status: 500 })
      }) as typeof net.fetch
    },
    { endpoint: OPENROUTER_URL, text: reply }
  )
}

test.describe('OpenRouter fallback when Claude is unavailable', () => {
  test('inline completion falls back to OpenRouter and shows a ghost suggestion', async ({ fake }) => {
    const smart = await launchSmartIde(fake, {
      withKey: false,
      env: {
        OPENROUTER_API_KEY: 'sk-or-e2e-fake-inline-key',
        SMARTIDE_OPENROUTER_MODEL: 'openai/gpt-inline-test'
      }
    })
    try {
      await mockOpenRouter(smart, 'OR_DONE')

      const direct = await smart.ide.evaluate(() => window.smartide.aiComplete('    return a + '))
      expect(direct).toBe('OR_DONE')

      const root = makeProject({ 'app.py': 'value = \n' })
      await openProject(smart, root)
      await smart.ide.locator('.ide-row').filter({ hasText: 'app.py' }).click()
      await expect(smart.ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('app.py')

      await setEditorText(smart, 'value = ')
      await expect(smart.ide.locator('.cm-ai-ghost')).toHaveText('OR_DONE', { timeout: 15_000 })
      await smart.ide.locator('.editor-pane').screenshot({ path: join(SHOTS, 'openrouter-inline-completion.png') })

      await smart.ide.keyboard.press('Tab')
      await expect.poll(async () => editor(smart).textContent()).toContain('value = OR_DONE')
      await expect(smart.ide.locator('.cm-ai-ghost')).toHaveCount(0)

      const requests = await smart.app.evaluate(() => (globalThis as any).__openRouterRequests)
      expect(requests.length).toBeGreaterThanOrEqual(2)
      for (const request of requests) {
        expect(request.url).toBe(OPENROUTER_URL)
        expect(request.method).toBe('POST')
        expect(request.headers.Authorization).toBe('Bearer sk-or-e2e-fake-inline-key')
        expect(request.body.model).toBe('openai/gpt-inline-test')
        expect(request.body.stream).toBe(true)
        expect(request.body.max_tokens).toBe(90)
        expect(request.body.messages[0].role).toBe('system')
        expect(request.body.messages[0].content).toMatch(/inline autocomplete engine/)
        expect(request.body.messages.at(-1).content).toContain('Code before the cursor:')
      }
      expect(JSON.stringify(requests.at(-1).body)).toContain('value = ')
      expect(fake.messageRequests).toHaveLength(0)
    } finally {
      await smart.close()
    }
  })

  test('MCP sampling falls back to OpenRouter when Claude fails', async ({ fake }) => {
    const smart = await launchSmartIde(fake, {
      env: {
        OPENROUTER_API_KEY: 'sk-or-e2e-fake-sampling-key',
        SMARTIDE_OPENROUTER_MODEL: 'openai/gpt-sampling-test'
      }
    })
    try {
      await ensureSafeStorage(smart)
      await mockOpenRouter(smart, 'OR_SAMPLED_OK')
      const serverPath = join(REPO_ROOT, 'test', 'fixtures', 'fakeMcpFullServer.mjs')
      const saved = await smart.ide.evaluate(
        ({ command, args }) =>
          window.smartide.settings.saveMcpServers([
            { name: 'sampling', command, args, enabled: true }
          ]),
        { command: process.execPath, args: [serverPath] }
      )
      expect(saved.ok).toBe(true)

      fake.responder = (body) =>
        body?.system === 'sys' && body?.max_tokens === 32
          ? { blocks: [], status: 500 }
          : undefined
      fake.enqueue(
        { blocks: [{ type: 'tool_use', name: 'mcp__sampling__server_sampling', input: {} }] },
        { blocks: [{ type: 'text', text: 'Sampling finished.' }] }
      )

      const root = makeProject({ 'app.py': 'print(1)\n' })
      await openProject(smart, root)
      await openMayaChat(smart)
      const composer = smart.ide.locator('.chat-compose textarea')
      await composer.fill('Use the sampling MCP tool')
      await composer.press('Enter')

      const approval = smart.ide.locator('.chat-approval').filter({ hasText: 'server_sampling' })
      await expect(approval).toBeVisible({ timeout: 30_000 })
      await expect(approval.locator('.chat-approval-command')).toContainText('MCP sampling/server_sampling')
      await approval.getByRole('button', { name: 'Allow' }).click()

      await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Sampling finished.', {
        timeout: 30_000
      })
      const requests = fake.messageRequests
      const toolResult = requests
        .map((request) => JSON.stringify(request.body))
        .find((body) => body.includes('sampled:OR_SAMPLED_OK'))
      expect(toolResult).toBeTruthy()

      const openRouter = await smart.app.evaluate(() => (globalThis as any).__openRouterRequests)
      expect(openRouter).toHaveLength(1)
      const request = openRouter[0]
      expect(request.url).toBe(OPENROUTER_URL)
      expect(request.headers.Authorization).toBe('Bearer sk-or-e2e-fake-sampling-key')
      expect(request.body.model).toBe('openai/gpt-sampling-test')
      expect(request.body.max_tokens).toBe(32)
      expect(request.body.messages[0]).toEqual({ role: 'system', content: 'sys' })
      expect(request.body.messages.at(-1)).toEqual({ role: 'user', content: 'hello' })

      await smart.ide.locator('.maya-panel').screenshot({ path: join(SHOTS, 'openrouter-mcp-sampling.png') })
    } finally {
      await smart.close()
    }
  })
})
