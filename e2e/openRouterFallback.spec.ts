import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  REPO_ROOT,
  openMayaChat,
  userDataDir
} from './support/app'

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

const interviewModel = 'openai/gpt-5.4-mini'

function setInterviewProfile(home: string, secondaryProvider?: string) {
  const path = join(userDataDir(home), 'settings.json')
  const settings = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({
    ...settings, secondaryProvider, sessionMemory: false,
    interviewOpenRouterModel: interviewModel, openRouterModel: 'z-ai/glm-5.4'
  }))
}

test.describe('Live Interview routing', () => {
  test('overlay and Maya prefer mini even with a secondary; development and Interview OFF keep their routes', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { env: { OPENROUTER_API_KEY: 'sk-or-e2e-fake' } })
    try {
      await mockOpenRouter(smart, 'Fast interview answer')
      fake.reply('Primary before opt-in')
      const ask = (interview: boolean) => smart.ide.evaluate((enabled) =>
        window.smartide.maya.ask({ question: 'Explain queues', interview: enabled }), interview)
      expect((await ask(true)).text).toContain('Primary before opt-in')
      setInterviewProfile(smart.home, 'local')
      for (const mode of ['explain', 'solve'] as const) {
        await smart.overlay.evaluate((mode) => window.smartide.answerCall('Explain queues', mode, true), mode)
        await expect(smart.overlay.locator('.msg.assistant').nth(mode === 'explain' ? 0 : 1))
          .toContainText('Fast interview answer', { timeout: 6000 })
      }
      expect((await ask(true)).text).toContain('Fast interview answer')
      const coach = await smart.ide.evaluate(() => window.smartide.maya.guide({
        trigger: 'What is FIFO?', conversation: 'Explain queues', interview: true
      }))
      expect(coach.text).toContain('Fast interview answer')
      expect(fake.messageRequests).toHaveLength(1)
      fake.reply('Regular development')
      expect((await ask(false)).text).toContain('Regular development')
      await smart.ide.evaluate(() => window.smartide.interviewAssistant.set(false))
      fake.reply('Interview disabled')
      expect((await ask(true)).text).toContain('Interview disabled')
      const requests = await smart.app.evaluate(() => (globalThis as any).__openRouterRequests)
      expect(requests).toHaveLength(4)
      for (const { body } of requests) {
        expect(body.model).toBe(interviewModel)
        expect(body.reasoning).toEqual({ effort: 'none' })
        expect(body.stream).toBe(true)
      }
    } finally {
      await smart.close()
    }
  })

  test('reasoning alone times out and falls back once to the primary', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { env: {
      OPENROUTER_API_KEY: 'sk-or-e2e-fake', SMARTIDE_INTERVIEW_FALLBACK_TIMEOUT_MS: '500'
    } })
    try {
      setInterviewProfile(smart.home)
      await smart.app.evaluate(({ net }, endpoint) => {
        const state = globalThis as any
        state.attempts = 0
        net.fetch = (async (url, init) => {
          if (String(url) !== endpoint) return new Response(null, { status: 404 })
          state.attempts++
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning":"thinking"}}]}\n\n'))
              init?.signal?.addEventListener('abort', () => {
                state.aborted = true
                controller.close()
              })
            }
          }))
        }) as typeof net.fetch
      }, OPENROUTER_URL)
      fake.reply('Primary recovery')
      await smart.overlay.evaluate(() => window.smartide.answerCall('Explain queues', 'explain', true))
      await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('Primary recovery', { timeout: 6000 })
      expect(await smart.app.evaluate(() => [(globalThis as any).attempts, (globalThis as any).aborted])).toEqual([1, true])
      expect(fake.messageRequests).toHaveLength(1)
    } finally {
      await smart.close()
    }
  })

  test('a missing OpenRouter key leaves the primary in place', async ({ smart, fake }) => {
    setInterviewProfile(smart.home)
    fake.reply('Primary only')
    const result = await smart.ide.evaluate(() => window.smartide.maya.ask({ question: 'Why queues?', interview: true }))
    expect(result.text).toContain('Primary only')
  })

  test('ordinary fallback keeps the development model', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { withKey: false, env: { OPENROUTER_API_KEY: 'sk-or-e2e-fake' } })
    try {
      setInterviewProfile(smart.home)
      await mockOpenRouter(smart, 'Development completion')
      expect(await smart.ide.evaluate(() => window.smartide.aiComplete('return '))).toBe('Development completion')
      const requests = await smart.app.evaluate(() => (globalThis as any).__openRouterRequests)
      expect(requests[0].body.model).toBe('z-ai/glm-5.4')
      expect(requests[0].body.reasoning).toBeUndefined()
    } finally {
      await smart.close()
    }
  })
})

test.describe('OpenRouter fallback when Claude is unavailable', () => {
  test('planner recovers after Claude HTTP 400 and an empty OpenRouter length response', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { env: { OPENROUTER_API_KEY: 'sk-or-e2e-fake-plan-key' } })
    try {
      const root = makeProject({ 'menu.txt': 'Bakery' }, { git: true })
      await openProject(smart, root)
      fake.responder = (body) => body.stream ? undefined : { blocks: [], status: 400 }
      await smart.app.evaluate(({ net }, endpoint) => {
        const steps = [
          { id: 'menu', title: 'Menu', task: 'Create menu', owns: ['menu.html'], dependsOn: [] },
          { id: 'review', title: 'Check', task: 'Verify menu', owns: [], dependsOn: ['menu'] }
        ]
        net.fetch = (async (url, init) => {
          if (String(url) !== endpoint) return new Response('unexpected request', { status: 500 })
          const system = JSON.parse(String(init?.body)).messages[0].content
          const content = system.includes('Outline stage:') ? JSON.stringify({ title: 'Menu', steps })
            : system.includes('Task detail stage:') ? JSON.stringify({ steps: steps.map(({ id }) => ({ id, task: `Detailed ${id}` })) }) : null
          return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: content ? 'stop' : 'length' }] }), {
            headers: { 'Content-Type': 'application/json' }
          })
        }) as typeof net.fetch
      }, OPENROUTER_URL)
      const version = await smart.ide.evaluate((scope) => window.smartide.plans.prepare(scope, 'Build a bakery menu'), root)
      expect(fake.messageRequests.some((request) => !request.body.stream)).toBe(true)
      expect(version.plan.steps.map((step) => step.task)).toEqual(['Detailed menu', 'Detailed review'])
    } finally {
      await smart.close()
    }
  })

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
