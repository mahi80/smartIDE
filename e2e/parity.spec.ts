import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ensureSafeStorage,
  expect,
  launchSmartIde,
  makeProject,
  openProject,
  test,
  userDataDir,
  type SmartIde
} from './support/app'
import { FakeBedrock, type FakeBedrockTurn } from './support/fakeBedrock'
import { FakeGateway } from './support/fakeGateway'
import { FakeOpenAi, type FakeOpenAiTurn } from './support/fakeOpenAi'
import { stubNetFetch } from './support/netStub'

const PLAN = {
  title: 'Add one and two modules',
  steps: [
    { id: 'first', title: 'First module', task: 'Create one.py with value one', requirements: [], dependsOn: [] },
    { id: 'second', title: 'Second module', task: 'Create two.py with value two', requirements: [], dependsOn: ['first'] }
  ]
}
const PLAN_TEXT = '```json\n' + JSON.stringify(PLAN) + '\n```'
const DESIGN_PROMPT = 'A small task tracker used by one team.'
const DESIGN_DOC =
  '# Task Tracker\n\n## 1. Requirements\n- FR-1 Users can create tasks.\n- FR-2 Users can complete tasks.\n'

const HARNESS_FILES: Array<{ match: string; rel: string; content: string }> = [
  {
    match: 'src/greet.js has a typo',
    rel: 'src/greet.js',
    content: "export function greet(name) {\n  return 'hello ' + name\n}\n"
  },
  { match: 'Create NOTES.md', rel: 'NOTES.md', content: '# Harness\nstatus: ok\n' },
  {
    match: 'In config/app.json',
    rel: 'config/app.json',
    content: '{\n  "name": "demo",\n  "port": 3000,\n  "retries": 3\n}\n'
  },
  {
    match: 'Create test/sum.test.js',
    rel: 'test/sum.test.js',
    content:
      "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { sum } from '../src/sum.js'\n\ntest('sum adds', () => {\n  assert.equal(sum(2, 3), 5)\n})\n"
  }
]

function composer(smart: SmartIde) {
  return smart.ide.locator('.chat-compose textarea')
}

function openAiUserText(message: any): string {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part: any) => (typeof part === 'string' ? part : (part?.text ?? '')))
    .filter(Boolean)
    .join('\n')
}

async function ask(smart: SmartIde, text: string): Promise<void> {
  await composer(smart).fill(text)
  await composer(smart).press('Enter')
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return smart.overlay
    .locator('.sheet')
    .filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) })
    .first()
}

async function openRuns(smart: SmartIde) {
  await smart.ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
  const panel = smart.ide.locator('.ide-runs')
  await expect(panel).not.toHaveClass(/closed/)
  return panel
}

async function makePlan(smart: SmartIde, goal: string) {
  const panel = await openRuns(smart)
  await panel.getByRole('group', { name: 'Composer mode' }).getByRole('button', { name: 'Plan' }).click()
  await panel.locator('.runs-compose textarea').fill(goal)
  await panel.getByRole('button', { name: 'Make plan' }).click()
  await expect(panel.locator('.runs-plan-name')).toHaveText('Add one and two modules', { timeout: 30_000 })
  await expect(panel.locator('.plan-card-title')).toHaveText(['First module', 'Second module'])
  return panel
}

async function generateDesign(smart: SmartIde) {
  const dock = smart.ide.locator('.ide-chat')
  const viewTabs = dock.getByRole('tablist', { name: 'Assistant view' })
  await viewTabs.getByRole('tab', { name: 'Design' }).click()
  await dock.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
  await dock.getByLabel('Plan prompt').fill(DESIGN_PROMPT)
  await dock.getByRole('button', { name: 'Generate design' }).click()
  await expect(dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 30_000 }
  )
  await expect(dock.getByLabel('Design document')).toHaveValue(/# Task Tracker/)
}

async function runHarnessFromSettings(smart: SmartIde, providerLabel: string) {
  const panel = await openSettings(smart)
  await panel.getByRole('button', { name: `Run harness eval (${providerLabel})` }).click()
  const summary = panel.getByLabel('Harness summary')
  await expect(summary).toBeVisible({ timeout: 90_000 })
  return summary
}

function parseProjectRoot(text: string): string | null {
  const match = /Open project folders:\n- ([^\n]+)/.exec(text)
  return match ? match[1].trim() : null
}

function harnessFileFor(text: string): { rel: string; content: string } | null {
  const found = HARNESS_FILES.find((file) => text.includes(file.match))
  return found ? { rel: found.rel, content: found.content } : null
}

/** FakeOpenAi turn for the built-in harness tasks (chat completions tool-call loop). */
function openAiHarnessTurn(body: any): FakeOpenAiTurn | undefined {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const user = messages.find((message: any) => message.role === 'user')
  const text = openAiUserText(user)
  const root = parseProjectRoot(text)
  if (!root) return undefined
  const last = messages.at(-1)
  if (last?.role === 'tool') return { content: 'Done.' }
  const file = harnessFileFor(text)
  if (!file) return { content: 'No matching task.' }
  return {
    content: '',
    toolCalls: [{ name: 'write_file', arguments: { path: join(root, file.rel), content: file.content } }]
  }
}

/** FakeBedrock turn for the built-in harness tasks (Converse toolUse/toolResult loop). */
function bedrockHarnessTurn(body: any): FakeBedrockTurn | undefined {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const first = messages[0]
  const text = first?.content?.[0]?.text ?? ''
  const root = parseProjectRoot(text)
  if (!root) return undefined
  const last = messages.at(-1)
  const hasToolResult = Array.isArray(last?.content) && last.content.some((block: any) => block && 'toolResult' in block)
  if (hasToolResult) return { text: 'Done.' }
  const file = harnessFileFor(text)
  if (!file) return { text: 'No matching task.' }
  return { toolUse: { name: 'write_file', input: { path: join(root, file.rel), content: file.content } } }
}

function firstBedrockText(body: any): string {
  return body?.messages?.[0]?.content?.[0]?.text ?? ''
}

function bedrockHasToolResult(body: any): boolean {
  const last = body?.messages?.at(-1)
  return Array.isArray(last?.content) && last.content.some((block: any) => block && 'toolResult' in block)
}

function decodeJwtPart(part: string): any {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

test.describe('provider parity — OpenAI', () => {
  test('switches provider in Settings, runs a tool call, plans, generates design and runs harness', async () => {
    const fakeOpenAi = new FakeOpenAi()
    await fakeOpenAi.start()
    const root = makeProject({ 'README.md': '# Demo\n' })
    const smart = await launchSmartIde(null, {
      withKey: false,
      env: { OPENAI_API_KEY: 'sk-e2e-openai-fake-key', OPENAI_BASE_URL: fakeOpenAi.baseUrl }
    })
    try {
      // 1. Settings: switch backend to OpenAI and choose a model from the fetched list.
      const panel = await openSettings(smart)
      await panel.getByRole('group', { name: 'Backend' }).getByRole('button', { name: 'OpenAI', exact: true }).click()
      await expect(panel.getByText('Using the OpenAI API.')).toBeVisible()
      await expect(panel.getByText('2 available')).toBeVisible({ timeout: 20_000 })
      const modelSelect = panel.getByRole('combobox', { name: 'Model' })
      await expect(modelSelect.locator('option')).toHaveText(['gpt-4.1', 'gpt-4.1-mini'])
      await modelSelect.selectOption('gpt-4.1-mini')
      await expect(panel.getByText('Model saved.')).toBeVisible()
      const stored = JSON.parse(readFileSync(join(userDataDir(smart.home), 'settings.json'), 'utf8'))
      expect(stored.provider).toBe('openai')
      expect(stored.openAiModel).toBe('gpt-4.1-mini')
      const modelsRequest = fakeOpenAi.requests.find((request) => request.path === '/v1/models')
      expect(modelsRequest).toBeTruthy()
      expect(modelsRequest!.headers.authorization).toBe('Bearer sk-e2e-openai-fake-key')
      await panel.getByRole('button', { name: 'Close settings' }).click()
      await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toHaveCount(0)

      // 2. Chat: streaming tool call writes a file, usage is reported from stream_options.
      await openProject(smart, root)
      let phase: 'chat' | 'harness' = 'chat'
      fakeOpenAi.responder = (body) => {
        if (!body?.stream) return { nonStreamContent: PLAN_TEXT }
        if (body.max_completion_tokens === 24000) return { content: DESIGN_DOC }
        if (phase === 'harness') return openAiHarnessTurn(body)
        const messages = body.messages ?? []
        const user = messages.find((message: any) => message.role === 'user')
        const text = openAiUserText(user)
        if (!text.includes('Create hello.txt')) return undefined
        if (messages.at(-1)?.role === 'tool') return { content: 'OpenAI chat done.' }
        return {
          content: '',
          toolCalls: [
            { name: 'write_file', arguments: { path: join(root, 'hello.txt'), content: 'hello from openai\n' } }
          ]
        }
      }
      await ask(smart, 'Create hello.txt')
      await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('OpenAI chat done.')
      await expect(smart.ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*hello\.txt/)
      expect(readFileSync(join(root, 'hello.txt'), 'utf8')).toBe('hello from openai\n')
      await expect(smart.ide.locator('.chat-usage-text')).toContainText('34 / 128k')
      await expect(smart.ide.locator('.chat-working')).toHaveCount(0)

      const chatRequests = fakeOpenAi.chatRequests
      expect(chatRequests).toHaveLength(2)
      const chatBody = chatRequests[0].body
      expect(chatRequests[0].headers.authorization).toBe('Bearer sk-e2e-openai-fake-key')
      expect(chatRequests[0].headers['x-title']).toBe('SmartIDE')
      expect(chatBody.model).toBe('gpt-4.1-mini')
      expect(chatBody.stream).toBe(true)
      expect(chatBody.stream_options).toEqual({ include_usage: true })
      expect(chatBody.max_completion_tokens).toBe(4096)
      expect(chatBody.max_tokens).toBeUndefined()
      expect(chatBody.messages[0]).toMatchObject({ role: 'system' })
      expect(JSON.stringify(chatBody.messages[1])).toContain('Create hello.txt')
      const toolNames = chatBody.tools.map((tool: any) => tool.function.name)
      expect(toolNames).toEqual(expect.arrayContaining(['write_file', 'read_file', 'delegate_subagent']))
      const toolMessage = chatRequests[1].body.messages.at(-1)
      expect(toolMessage).toMatchObject({ role: 'tool', tool_call_id: expect.any(String) })
      expect(toolMessage.content).toContain('Created hello.txt')

      // 3. Planner: non-stream request builds a draft plan in the Runs panel.
      await makePlan(smart, 'Add one and two helper modules')
      const planRequest = fakeOpenAi.requests.find((request) => request.body?.stream === false)
      expect(planRequest).toBeTruthy()
      expect(planRequest!.body.model).toBe('gpt-4.1-mini')
      expect(planRequest!.body.max_completion_tokens).toBe(16000)
      expect(planRequest!.body.messages[0].role).toBe('system')
      expect(planRequest!.body.messages[0].content).toContain('Return ONLY a JSON object')
      expect(planRequest!.body.messages[1].content).toContain('Goal:\nAdd one and two helper modules')

      // 4. Design: streaming compat generation fills the Design tab and saves it.
      await generateDesign(smart)
      const designRequest = fakeOpenAi.requests.find((request) => request.body?.max_completion_tokens === 24000)
      expect(designRequest).toBeTruthy()
      expect(designRequest!.body.stream).toBe(true)
      expect(designRequest!.body.messages[0].role).toBe('system')
      expect(designRequest!.body.messages[1].content).toContain(DESIGN_PROMPT)

      // 5. Harness eval against the same OpenAI-compatible endpoint.
      phase = 'harness'
      const summary = await runHarnessFromSettings(smart, 'openai')
      await expect(summary).toHaveValue(/Harness eval: 4\/4 passed \(100%\)/)
      await expect(summary).toHaveValue(/Provider: openai · Model: gpt-4\.1-mini/)
      await expect(summary).toHaveValue(/Tools calls: 4 · Tokens: 168 in \/ 104 out/)
      await expect(summary).toHaveValue(/Est\. \$0\.0002/)
      await expect(summary).toHaveValue(/PASS fix-greeting-typo — 2 turns, 1 tools/)
      await expect(summary).toHaveValue(/PASS add-node-test/)
    } finally {
      await smart.close()
      await fakeOpenAi.stop()
    }
  })
})

test.describe('provider parity — Amazon Bedrock', () => {
  test('signs requests, lists models, chats, plans, designs and runs the harness', async () => {
    const fakeBedrock = new FakeBedrock()
    await fakeBedrock.start()
    const root = makeProject({ 'README.md': '# Demo\n' })
    const smart = await launchSmartIde(null, {
      withKey: false,
      env: {
        AWS_ACCESS_KEY_ID: 'AKIAE2ETESTACCESSKEY',
        AWS_SECRET_ACCESS_KEY: 'e2e-secret-key-0123456789',
        AWS_REGION: 'us-west-2',
        AWS_ENDPOINT_URL_BEDROCK_RUNTIME: fakeBedrock.origin,
        AWS_ENDPOINT_URL_BEDROCK: fakeBedrock.origin,
        SMARTIDE_PROVIDER: 'bedrock',
        SMARTIDE_BEDROCK_MODEL: 'amazon.nova-lite-v1:0'
      }
    })
    try {
      await openProject(smart, root)
      let phase: 'chat' | 'harness' = 'chat'
      fakeBedrock.responder = (body) => {
        const allText = JSON.stringify(body?.messages ?? [])
        if (!body?.toolConfig) {
          if (allText.includes(DESIGN_PROMPT)) return { text: DESIGN_DOC }
          if (allText.includes('Goal:')) return { text: PLAN_TEXT }
          return undefined
        }
        if (phase === 'harness') return bedrockHarnessTurn(body)
        const first = firstBedrockText(body)
        if (!first.includes('Create hello.txt')) return undefined
        if (bedrockHasToolResult(body)) return { text: 'Bedrock chat done.' }
        const projectRoot = parseProjectRoot(first)
        return {
          toolUse: {
            name: 'write_file',
            input: { path: join(projectRoot ?? root, 'hello.txt'), content: 'hello from bedrock\n' }
          }
        }
      }

      // 1. Chat: Converse request with SigV4, toolUse write_file, toolResult loop and usage.
      await ask(smart, 'Create hello.txt')
      await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Bedrock chat done.')
      await expect(smart.ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*hello\.txt/)
      expect(readFileSync(join(root, 'hello.txt'), 'utf8')).toBe('hello from bedrock\n')
      await expect(smart.ide.locator('.chat-usage-text')).toContainText('28 / 128k')

      const converse = fakeBedrock.converseRequests
      expect(converse).toHaveLength(2)
      const chatRequest = converse[0]
      expect(chatRequest.path).toContain('amazon.nova-lite-v1')
      expect(chatRequest.path).toMatch(/\/converse$/)
      const auth = String(chatRequest.headers.authorization ?? '')
      expect(auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAE2ETESTACCESSKEY\/\d{8}\/us-west-2\/bedrock\/aws4_request, SignedHeaders=/)
      expect(auth).toContain('x-amz-date')
      expect(String(chatRequest.headers['x-amz-date'])).toMatch(/^\d{8}T\d{6}Z$/)
      expect(chatRequest.body.inferenceConfig.maxTokens).toBe(4096)
      expect(chatRequest.body.system[0].text).toContain('repository agent inside SmartIDE')
      expect(chatRequest.body.messages[0].content[0].text).toContain('Open project folders')
      expect(chatRequest.body.messages[0].content[0].text).toContain(root)
      expect(chatRequest.body.messages[0].content[0].text).toContain('Create hello.txt')
      const toolNames = chatRequest.body.toolConfig.tools.map((tool: any) => tool.toolSpec.name)
      expect(toolNames).toEqual(expect.arrayContaining(['write_file', 'read_file', 'delegate_subagent']))
      expect(fakeBedrock.requests.some((request) => request.path === '/foundation-models')).toBe(false)
      const second = converse[1]
      const toolResult = second.body.messages.at(-1).content[0].toolResult
      expect(toolResult.content[0].text).toContain('Created hello.txt')
      expect(second.body.messages.at(-1).role).toBe('user')

      // 2. Settings: Bedrock model list comes from foundation-models with SigV4.
      const panel = await openSettings(smart)
      await expect(panel.getByRole('group', { name: 'Backend' }).getByRole('button', { name: 'Bedrock', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      await expect(panel.getByText('Using AWS credentials from the environment (us-west-2).')).toBeVisible()
      await expect(panel.getByText('2 available')).toBeVisible({ timeout: 20_000 })
      const modelSelect = panel.getByRole('combobox', { name: 'Model' })
      await expect(modelSelect.locator('option')).toHaveText([
        'Claude Sonnet 4.5 · anthropic.claude-sonnet-4-5',
        'Nova Lite · amazon.nova-lite-v1:0'
      ])
      await expect(modelSelect).toHaveValue('amazon.nova-lite-v1:0')
      const listsBefore = fakeBedrock.requests.filter((request) => request.path === '/foundation-models').length
      expect(listsBefore).toBeGreaterThanOrEqual(1)
      await panel.getByRole('button', { name: 'Refresh models' }).click()
      await expect
        .poll(() => fakeBedrock.requests.filter((request) => request.path === '/foundation-models').length)
        .toBeGreaterThan(listsBefore)
      const listRequest = fakeBedrock.requests.find((request) => request.path === '/foundation-models')!
      expect(String(listRequest.headers.authorization)).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAE2ETESTACCESSKEY\//)
      expect(listRequest.headers['x-amz-date']).toBeTruthy()
      await panel.getByRole('button', { name: 'Close settings' }).click()
      await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toHaveCount(0)

      // 3. Planner: Converse call without tools or a toolConfig.
      await makePlan(smart, 'Add one and two helper modules')
      const plannerRequest = fakeBedrock.requests.find(
        (request) => request.path.endsWith('/converse') && !request.body?.toolConfig && JSON.stringify(request.body).includes('Goal:')
      )
      expect(plannerRequest).toBeTruthy()
      expect(plannerRequest!.body.inferenceConfig.maxTokens).toBe(8192)
      expect(plannerRequest!.body.toolConfig).toBeUndefined()
      expect(plannerRequest!.body.messages[0].content[0].text).toContain('Goal:\nAdd one and two helper modules')
      expect(plannerRequest!.body.system[0].text).toContain('Return ONLY a JSON object')

      // 4. Design: generation via Bedrock without tools.
      await generateDesign(smart)
      const designRequest = fakeBedrock.requests.find(
        (request) =>
          request.path.endsWith('/converse') && !request.body?.toolConfig && JSON.stringify(request.body).includes(DESIGN_PROMPT)
      )
      expect(designRequest).toBeTruthy()
      expect(designRequest!.body.inferenceConfig.maxTokens).toBe(8192)
      expect(designRequest!.body.system[0].text).toContain('design document')

      // 5. Harness eval runs through Converse and reports tokens without a price estimate.
      phase = 'harness'
      const summary = await runHarnessFromSettings(smart, 'bedrock')
      await expect(summary).toHaveValue(/Harness eval: 4\/4 passed \(100%\)/)
      await expect(summary).toHaveValue(/Provider: bedrock · Model: amazon\.nova-lite-v1:0/)
      await expect(summary).toHaveValue(/Tools calls: 4 · Tokens: 136 in \/ 88 out/)
      await expect(summary).not.toHaveValue(/Est\. \$/)
      await expect(summary).toHaveValue(/PASS fix-greeting-typo — 2 turns, 1 tools/)
      await expect(summary).toHaveValue(/PASS add-node-test/)
    } finally {
      await smart.close()
      await fakeBedrock.stop()
    }
  })
})

test.describe('provider parity — GitHub Copilot', () => {
  test('exchanges the GitHub token once, caches it, lists models and chats through Copilot', async () => {
    const fakeOpenAi = new FakeOpenAi()
    const gateway = new FakeGateway()
    await fakeOpenAi.start()
    await gateway.start()
    gateway.handler = (request, res) => {
      if (request.method === 'GET' && request.path === '/copilot/token') {
        gateway.json(res, 200, {
          token: 'copilot-e2e-token',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          endpoints: { api: fakeOpenAi.baseUrl }
        })
        return
      }
      gateway.json(res, 404, { error: `unexpected ${request.method} ${request.path}` })
    }
    const root = makeProject({ 'README.md': '# Demo\n' })
    const smart = await launchSmartIde(null, {
      withKey: false,
      env: { GITHUB_TOKEN: 'ghp_e2e_copilot_fake_token', SMARTIDE_PROVIDER: 'copilot' }
    })
    try {
      await stubNetFetch(smart, [
        { match: 'https://api.github.com/copilot_internal/v2/token', rewrite: `${gateway.origin}/copilot/token` }
      ])

      // 1. Settings: the Copilot model list is fetched with the exchanged Copilot token.
      const panel = await openSettings(smart)
      await expect(
        panel.getByRole('group', { name: 'Backend' }).getByRole('button', { name: 'Copilot', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
      // The IPC layer prepends the stored default (gpt-4o) as "(current)" when it is not in the fetched list.
      await expect(panel.getByText('3 available')).toBeVisible({ timeout: 20_000 })
      const modelSelect = panel.getByRole('combobox', { name: 'Model' })
      await expect(modelSelect.locator('option')).toHaveText(['gpt-4o (current)', 'gpt-4.1', 'gpt-4.1-mini'])
      await modelSelect.selectOption('gpt-4.1-mini')
      await expect(panel.getByText('Model saved.')).toBeVisible()

      const tokenRequests = gateway.requests.filter((request) => request.path === '/copilot/token')
      expect(tokenRequests).toHaveLength(1)
      expect(tokenRequests[0].headers.authorization).toBe('token ghp_e2e_copilot_fake_token')
      expect(tokenRequests[0].headers['user-agent']).toBe('SmartIDE')
      expect(tokenRequests[0].headers['x-title']).toBe('SmartIDE')

      const modelsRequest = fakeOpenAi.requests.find((request) => request.path === '/v1/models')
      expect(modelsRequest).toBeTruthy()
      expect(modelsRequest!.headers.authorization).toBe('Bearer copilot-e2e-token')
      expect(modelsRequest!.headers['editor-version']).toBe('vscode/1.99.0')
      expect(modelsRequest!.headers['copilot-integration-id']).toBe('vscode-chat')
      expect(modelsRequest!.headers['openai-intent']).toBe('conversation-panel')
      expect(modelsRequest!.headers['x-title']).toBe('SmartIDE')
      await panel.getByRole('button', { name: 'Close settings' }).click()

      // 2. Chat: streamed Copilot chat completions with tool call.
      await openProject(smart, root)
      let phase: 'chat' | 'harness' = 'chat'
      fakeOpenAi.responder = (body) => {
        if (!body?.stream) return { nonStreamContent: PLAN_TEXT }
        if (phase === 'harness') return openAiHarnessTurn(body)
        const messages = body.messages ?? []
        const user = messages.find((message: any) => message.role === 'user')
        const text = openAiUserText(user)
        if (!text.includes('Create hello.txt')) return undefined
        if (messages.at(-1)?.role === 'tool') return { content: 'Copilot chat done.' }
        return {
          content: '',
          toolCalls: [
            { name: 'write_file', arguments: { path: join(root, 'hello.txt'), content: 'hello from copilot\n' } }
          ]
        }
      }
      await ask(smart, 'Create hello.txt')
      await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Copilot chat done.')
      await expect(smart.ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*hello\.txt/)
      expect(readFileSync(join(root, 'hello.txt'), 'utf8')).toBe('hello from copilot\n')
      await expect(smart.ide.locator('.chat-usage-text')).toContainText('34 / 128k')

      const chatRequests = fakeOpenAi.chatRequests
      expect(chatRequests).toHaveLength(2)
      expect(chatRequests[0].headers.authorization).toBe('Bearer copilot-e2e-token')
      expect(chatRequests[0].headers['editor-version']).toBe('vscode/1.99.0')
      expect(chatRequests[0].headers['copilot-integration-id']).toBe('vscode-chat')
      expect(chatRequests[0].headers['openai-intent']).toBe('conversation-panel')
      const chatBody = chatRequests[0].body
      expect(chatBody.model).toBe('gpt-4.1-mini')
      expect(chatBody.stream).toBe(true)
      expect(chatBody.stream_options).toEqual({ include_usage: true })
      expect(chatBody.max_tokens).toBe(4096)
      expect(chatBody.max_completion_tokens).toBeUndefined()

      // 3. Planner: uses the cached Copilot token and non-stream mode.
      await makePlan(smart, 'Add one and two helper modules')
      const planRequest = fakeOpenAi.requests.find((request) => request.body?.stream === false)
      expect(planRequest).toBeTruthy()
      expect(planRequest!.headers.authorization).toBe('Bearer copilot-e2e-token')
      expect(planRequest!.body.model).toBe('gpt-4.1-mini')
      expect(planRequest!.body.max_tokens).toBe(16000)

      // 4. Harness eval: still only one token exchange across every Copilot call.
      phase = 'harness'
      const requestsBeforeHarness = fakeOpenAi.chatRequests.length
      const summary = await runHarnessFromSettings(smart, 'copilot')
      await expect(summary).toHaveValue(/Harness eval: 4\/4 passed \(100%\)/)
      await expect(summary).toHaveValue(/Provider: copilot · Model: gpt-4\.1-mini/)
      await expect(summary).toHaveValue(/Tools calls: 4 · Tokens: 168 in \/ 104 out/)
      expect(gateway.requests.filter((request) => request.path === '/copilot/token')).toHaveLength(1)
      const harnessRequests = fakeOpenAi.chatRequests.slice(requestsBeforeHarness)
      expect(harnessRequests.length).toBe(8)
      for (const request of fakeOpenAi.chatRequests) {
        expect(request.headers.authorization).toBe('Bearer copilot-e2e-token')
      }
    } finally {
      await smart.close()
      await fakeOpenAi.stop()
      await gateway.stop()
    }
  })
})

test.describe('provider parity — Google Vertex AI', () => {
  test('saves a service account key, signs the JWT, chats, plans, designs and runs the harness', async () => {
    const fakeOpenAi = new FakeOpenAi()
    const gateway = new FakeGateway()
    await fakeOpenAi.start()
    await gateway.start()
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    })
    const tokenUri = `${gateway.origin}/vertex/token`
    const clientEmail = 'smartide-e2e@demo-project.iam.gserviceaccount.com'
    const serviceAccount = {
      type: 'service_account',
      project_id: 'demo-project',
      client_email: clientEmail,
      private_key: privateKey,
      token_uri: tokenUri
    }
    gateway.handler = async (request, res) => {
      if (request.method === 'POST' && request.path === '/vertex/token') {
        const params = new URLSearchParams(request.body)
        if (
          params.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer' &&
          params.get('assertion')
        ) {
          gateway.json(res, 200, { access_token: 'vertex-e2e-token', expires_in: 3600, token_type: 'Bearer' })
        } else {
          gateway.json(res, 400, { error: 'invalid_request' })
        }
        return
      }
      if (
        request.method === 'GET' &&
        request.path.startsWith('/v1beta1/projects/demo-project/locations/us-central1/publishers/google/models')
      ) {
        gateway.json(res, 200, {
          models: [
            {
              name: 'publishers/google/models/gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              supportedActions: ['generateContent']
            },
            {
              name: 'publishers/google/models/text-embedding-005',
              displayName: 'Text Embedding 005',
              supportedActions: ['predict']
            }
          ]
        })
        return
      }
      if (
        request.method === 'POST' &&
        request.path === '/v1/projects/demo-project/locations/us-central1/endpoints/openapi/chat/completions'
      ) {
        const upstream = await fetch(`${fakeOpenAi.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: String(request.headers.authorization ?? ''),
            'x-title': String(request.headers['x-title'] ?? '')
          },
          body: request.body
        })
        const text = await upstream.text()
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
        res.end(text)
        return
      }
      gateway.json(res, 404, { error: `unexpected ${request.method} ${request.path}` })
    }

    const root = makeProject({ 'README.md': '# Demo\n' })
    const smart = await launchSmartIde(null, {
      withKey: false,
      env: { SMARTIDE_PROVIDER: 'vertex' }
    })
    try {
      await ensureSafeStorage(smart)
      await stubNetFetch(smart, [
        { match: 'https://us-central1-aiplatform.googleapis.com', rewrite: gateway.origin }
      ])

      // 1. Settings: validation, encrypted save of the service-account key, model list refresh.
      const panel = await openSettings(smart)
      await expect(
        panel.getByRole('group', { name: 'Backend' }).getByRole('button', { name: 'Vertex AI', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
      await expect(panel.getByText('No Vertex AI credentials yet.', { exact: false })).toBeVisible()
      await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
      await expect(panel.getByText('Paste a service-account JSON key first.')).toBeVisible()
      await panel.getByLabel('Service-account JSON key').fill('{not json')
      await panel.getByLabel('Google Cloud project ID').fill('demo-project')
      await panel.getByLabel('Location').fill('us-central1')
      await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
      await expect(
        panel.getByText('Vertex credentials must be the service account JSON key file contents.')
      ).toBeVisible()
      await panel.getByLabel('Service-account JSON key').fill(JSON.stringify(serviceAccount))
      await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
      await expect(panel.getByText('Vertex AI service-account key encrypted and saved.')).toBeVisible()
      await expect(panel.getByText('Vertex AI service-account key saved in encrypted settings.')).toBeVisible()
      const settingsJson = readFileSync(join(userDataDir(smart.home), 'settings.json'), 'utf8')
      expect(settingsJson).toContain('vertexCredsEnc')
      expect(settingsJson).toContain('"vertexProject": "demo-project"')
      expect(settingsJson).toContain('"vertexLocation": "us-central1"')
      expect(settingsJson).not.toContain('PRIVATE KEY')
      expect(settingsJson).not.toContain(clientEmail)

      await panel.getByRole('button', { name: 'Refresh models' }).click()
      await expect(panel.getByText('1 available')).toBeVisible({ timeout: 20_000 })
      const modelSelect = panel.getByRole('combobox', { name: 'Model' })
      await expect(modelSelect.locator('option')).toHaveText(['Gemini 2.5 Flash'])
      await expect(modelSelect).toHaveValue('google/gemini-2.5-flash')

      const tokenRequests = gateway.requests.filter((request) => request.path === '/vertex/token')
      expect(tokenRequests).toHaveLength(1)
      const params = new URLSearchParams(tokenRequests[0].body)
      expect(params.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
      const assertion = params.get('assertion')!
      const [jwtHeader, jwtClaims] = assertion.split('.')
      expect(decodeJwtPart(jwtHeader)).toEqual({ alg: 'RS256', typ: 'JWT' })
      const claims = decodeJwtPart(jwtClaims)
      expect(claims.iss).toBe(clientEmail)
      expect(claims.aud).toBe(tokenUri)
      expect(claims.scope).toBe('https://www.googleapis.com/auth/cloud-platform')
      expect(claims.exp - claims.iat).toBe(3600)
      expect(tokenRequests[0].headers['content-type']).toContain('application/x-www-form-urlencoded')

      const modelsRequest = gateway.requests.find((request) => request.path.startsWith('/v1beta1/'))
      expect(modelsRequest).toBeTruthy()
      expect(modelsRequest!.headers.authorization).toBe('Bearer vertex-e2e-token')
      expect(modelsRequest!.headers['x-title']).toBe('SmartIDE')
      await panel.getByRole('button', { name: 'Close settings' }).click()

      // 2. Chat: Vertex OpenAI-compatible endpoint reached through the regional host.
      await openProject(smart, root)
      let phase: 'chat' | 'harness' = 'chat'
      fakeOpenAi.responder = (body) => {
        if (!body?.stream) return { nonStreamContent: PLAN_TEXT }
        if (body.max_tokens === 24000) return { content: DESIGN_DOC }
        if (phase === 'harness') return openAiHarnessTurn(body)
        const messages = body.messages ?? []
        const user = messages.find((message: any) => message.role === 'user')
        const text = openAiUserText(user)
        if (!text.includes('Create hello.txt')) return undefined
        if (messages.at(-1)?.role === 'tool') return { content: 'Vertex chat done.' }
        return {
          content: '',
          toolCalls: [
            { name: 'write_file', arguments: { path: join(root, 'hello.txt'), content: 'hello from vertex\n' } }
          ]
        }
      }
      await ask(smart, 'Create hello.txt')
      await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Vertex chat done.')
      await expect(smart.ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*hello\.txt/)
      expect(readFileSync(join(root, 'hello.txt'), 'utf8')).toBe('hello from vertex\n')
      await expect(smart.ide.locator('.chat-usage-text')).toContainText('34 / 1.0M')

      const chatGateway = gateway.requests.find(
        (request) =>
          request.method === 'POST' &&
          request.path === '/v1/projects/demo-project/locations/us-central1/endpoints/openapi/chat/completions'
      )
      expect(chatGateway).toBeTruthy()
      expect(chatGateway!.headers.authorization).toBe('Bearer vertex-e2e-token')
      expect(chatGateway!.headers['x-title']).toBe('SmartIDE')
      expect(chatGateway!.json.model).toBe('google/gemini-2.5-flash')
      expect(chatGateway!.json.max_tokens).toBe(4096)
      expect(chatGateway!.json.max_completion_tokens).toBeUndefined()
      expect(chatGateway!.json.stream).toBe(true)
      expect(chatGateway!.json.stream_options).toBeUndefined()
      expect(fakeOpenAi.chatRequests).toHaveLength(2)
      expect(fakeOpenAi.chatRequests[0].headers.authorization).toBe('Bearer vertex-e2e-token')
      expect(fakeOpenAi.chatRequests[0].body.model).toBe('google/gemini-2.5-flash')
      expect(fakeOpenAi.chatRequests[1].body.messages.at(-1)).toMatchObject({ role: 'tool' })
      expect(fakeOpenAi.chatRequests[1].body.messages.at(-1).content).toContain('Created hello.txt')

      // 3. Planner: non-stream request through the Vertex endpoint.
      await makePlan(smart, 'Add one and two helper modules')
      const planRequest = fakeOpenAi.requests.find((request) => request.body?.stream === false)
      expect(planRequest).toBeTruthy()
      expect(planRequest!.body.model).toBe('google/gemini-2.5-flash')
      expect(planRequest!.body.max_tokens).toBe(16000)
      expect(planRequest!.body.messages[0].content).toContain('Return ONLY a JSON object')

      // 4. Design: streamed compat generation through the Vertex endpoint.
      await generateDesign(smart)
      const designRequest = fakeOpenAi.requests.find((request) => request.body?.max_tokens === 24000)
      expect(designRequest).toBeTruthy()
      expect(designRequest!.body.stream).toBe(true)
      expect(designRequest!.body.messages[1].content).toContain(DESIGN_PROMPT)

      // 5. Harness eval: cached token, streamed tool calls, cost estimate for gemini-2.5-flash.
      phase = 'harness'
      const summary = await runHarnessFromSettings(smart, 'vertex')
      await expect(summary).toHaveValue(/Harness eval: 4\/4 passed \(100%\)/)
      await expect(summary).toHaveValue(/Provider: vertex · Model: google\/gemini-2\.5-flash/)
      await expect(summary).toHaveValue(/Tools calls: 4 · Tokens: 168 in \/ 104 out/)
      await expect(summary).toHaveValue(/Est\. \$0\.0003/)
      expect(gateway.requests.filter((request) => request.path === '/vertex/token')).toHaveLength(1)
    } finally {
      await smart.close()
      await fakeOpenAi.stop()
      await gateway.stop()
    }
  })
})
