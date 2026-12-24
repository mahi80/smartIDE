import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureSafeStorage, expect, makeProject, openProject, test, userDataDir, type SmartIde } from './support/app'

function userDataFile(smart: SmartIde, name: string): string {
  return join(userDataDir(smart.home), name)
}

function readJsonFile<T = any>(smart: SmartIde, name: string): T {
  return JSON.parse(readFileSync(userDataFile(smart, name), 'utf8')) as T
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return smart.overlay
    .locator('.sheet')
    .filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) })
    .first()
}

test.describe('Settings — new provider credentials', () => {
  test('shows OpenRouter fallback in Settings and saves its key and model', async ({ smart }) => {
    await ensureSafeStorage(smart)
    await smart.app.evaluate(({ net }) => {
      ;(net as any).__realFetch = (net as any).fetch
      ;(net as any).fetch = async (url: any, init: any) => {
        if (String(url).startsWith('https://openrouter.ai/api/v1/models')) {
          ;(globalThis as any).__openRouterModelsRequest = {
            authorization: init?.headers?.Authorization
          }
          return new Response(
            JSON.stringify({
              data: [
                { id: 'openrouter/auto', name: 'Auto Router', architecture: { output_modalities: ['text'] } },
                { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', architecture: { output_modalities: ['text'] } },
                { id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT 6.2 Sol', architecture: { output_modalities: ['text'] } }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        return (net as any).__realFetch(url, init)
      }
    })
    const panel = await openSettings(smart)
    await expect(panel.locator('.field-label', { hasText: 'OpenRouter fallback' })).toBeVisible()
    const select = panel.getByLabel('OpenRouter fallback model')
    await expect(select).toHaveValue('openrouter/auto')
    await panel.getByLabel('OpenRouter API key — automatic answer fallback').fill('sk-or-e2e-fake-key-12345')
    await panel.getByRole('button', { name: 'Save OpenRouter key' }).click()
    await expect(panel.getByText('OpenRouter fallback key encrypted and saved.')).toBeVisible()
    const settingsFile = userDataFile(smart, 'settings.json')
    const saved = readFileSync(settingsFile, 'utf8')
    expect(saved).toContain('openRouterKeyEnc')
    expect(saved).not.toContain('sk-or-e2e-fake-key-12345')
    await expect(select.locator('option')).toHaveCount(3)
    await select.selectOption('anthropic/claude-haiku-5.5')
    await expect(panel.getByText('OpenRouter fallback model saved.')).toBeVisible()
    await expect(select).toHaveValue('anthropic/claude-haiku-5.5')
    expect(readFileSync(settingsFile, 'utf8')).toContain('"openRouterModel": "anthropic/claude-haiku-5.5"')
    const request = await smart.app.evaluate(() => (globalThis as any).__openRouterModelsRequest)
    expect(request.authorization).toBe('Bearer sk-or-e2e-fake-key-12345')
  })

  test('validates, encrypts and saves OpenAI, Vertex and Bedrock credentials', async ({ smart }) => {
    await ensureSafeStorage(smart)
    const panel = await openSettings(smart)
    const settingsFile = userDataFile(smart, 'settings.json')
    const providerSelect = panel.getByLabel('Primary LLM')

    // OpenAI key: empty draft is rejected, then a key is saved encrypted.
    await providerSelect.selectOption('openai')
    await expect(panel.getByText('Using the OpenAI API.')).toBeVisible()
    await panel.getByRole('button', { name: 'Save OpenAI key' }).click()
    await expect(panel.getByText('Paste an OpenAI API key first.')).toBeVisible()
    await panel.getByLabel('OpenAI API key — OpenAI backend').fill('sk-e2e-openai-ui-fake-key')
    await panel.getByRole('button', { name: 'Save OpenAI key' }).click()
    await expect(panel.getByText('OpenAI API key encrypted and saved.')).toBeVisible()
    await expect(panel.getByText('OpenAI API key saved in encrypted settings.')).toBeVisible()
    await expect(panel.getByLabel('OpenAI API key — OpenAI backend')).toHaveValue('')
    const afterOpenAi = readFileSync(settingsFile, 'utf8')
    expect(afterOpenAi).toContain('openAiKeyEnc')
    expect(afterOpenAi).not.toContain('sk-e2e-openai-ui-fake-key')

    // Vertex: empty JSON is rejected, invalid JSON fails IPC validation, valid JSON is saved.
    await providerSelect.selectOption('vertex')
    await expect(panel.getByText('Using Google Vertex AI.')).toBeVisible()
    await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
    await expect(panel.getByText('Paste a service-account JSON key first.')).toBeVisible()
    await panel.getByLabel('Service-account JSON key').fill('{not json')
    await panel.getByLabel('Google Cloud project ID').fill('demo-project')
    await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
    await expect(panel.getByText('Vertex credentials must be the service account JSON key file contents.')).toBeVisible()
    const vertexJson = JSON.stringify({
      type: 'service_account',
      project_id: 'demo-project',
      client_email: 'smartide-e2e@demo-project.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nMIIBVAIBADANBgkqhkiG9w0BAQEFAASCAT4wggE6AgEAAkEA\n-----END PRIVATE KEY-----\n'
    })
    await panel.getByLabel('Service-account JSON key').fill(vertexJson)
    await panel.getByLabel('Google Cloud project ID').fill('demo-project')
    await panel.getByLabel('Location').fill('us-central1')
    await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
    await expect(panel.getByText('Vertex AI service-account key encrypted and saved.')).toBeVisible()
    await expect(panel.getByText('Vertex AI service-account key saved in encrypted settings.')).toBeVisible()
    const afterVertex = readFileSync(settingsFile, 'utf8')
    expect(afterVertex).toContain('vertexCredsEnc')
    expect(afterVertex).toContain('"vertexProject": "demo-project"')
    expect(afterVertex).not.toContain('PRIVATE KEY')
    expect(afterVertex).not.toContain('smartide-e2e@demo-project')

    // Bedrock: empty draft rejected, short keys rejected by IPC, valid pair is saved encrypted.
    await providerSelect.selectOption('bedrock')
    await expect(panel.getByText('Using Amazon Bedrock.')).toBeVisible()
    await panel.getByRole('button', { name: 'Save Bedrock credentials' }).click()
    await expect(panel.getByText('Enter an AWS access key ID and secret access key first.')).toBeVisible()
    await panel.getByLabel('AWS access key ID').fill('short')
    await panel.getByLabel('AWS secret access key').fill('short')
    await panel.getByRole('button', { name: 'Save Bedrock credentials' }).click()
    await expect(panel.getByText('Enter both the AWS access key id and the secret access key.')).toBeVisible()
    await panel.getByLabel('AWS access key ID').fill('AKIAE2ETESTACCESSKEY')
    await panel.getByLabel('AWS secret access key').fill('e2e-secret-key-0123456789')
    await panel.getByLabel('Region').fill('us-east-1')
    await panel.getByRole('button', { name: 'Save Bedrock credentials' }).click()
    await expect(panel.getByText('Bedrock credentials encrypted and saved.')).toBeVisible()
    await expect(panel.getByText('Bedrock credentials saved in encrypted settings (us-east-1).')).toBeVisible()
    const afterBedrock = readFileSync(settingsFile, 'utf8')
    expect(afterBedrock).toContain('bedrockCredsEnc')
    expect(afterBedrock).toContain('"bedrockRegion": "us-east-1"')
    expect(afterBedrock).not.toContain('e2e-secret-key-0123456789')
    expect(afterBedrock).not.toContain('AKIAE2ETESTACCESSKEY')

    // Re-saving Vertex without pasting the JSON again keeps the stored key.
    await providerSelect.selectOption('vertex')
    await expect(panel.getByText('Using Google Vertex AI.')).toBeVisible()
    await panel.getByLabel('Google Cloud project ID').fill('demo-project')
    await panel.getByRole('button', { name: 'Save Vertex AI credentials' }).click()
    await expect(panel.getByText('Vertex AI service-account key encrypted and saved.')).toBeVisible()

    await panel.getByRole('button', { name: 'Close settings' }).click()
    await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toHaveCount(0)
  })
})

test.describe('Settings — hooks JSON', () => {
  test('validates, saves, reloads and clears hooks in hooks.json', async ({ smart }) => {
    const panel = await openSettings(smart)
    const hooksBox = panel.getByLabel('Hooks JSON')
    await expect.poll(async () => (await panel.locator('.model-row', { hasText: 'Save hooks' }).locator('.hint').textContent()) ?? '').toBe('')

    await hooksBox.fill('{bad')
    await panel.getByRole('button', { name: 'Save hooks' }).click()
    await expect(panel.locator('.model-row', { hasText: 'Save hooks' }).locator('.hint')).toContainText('Hooks JSON is invalid:')

    const hooks = [
      { event: 'preToolUse', matcher: 'bash*', command: 'node check.js' },
      { event: 'postToolUse', matcher: 'write_file', command: 'node post.js', timeoutMs: 5000 }
    ]
    await hooksBox.fill(JSON.stringify(hooks))
    await panel.getByRole('button', { name: 'Save hooks' }).click()
    await expect(panel.locator('.model-row', { hasText: 'Save hooks' }).locator('.hint')).toHaveText('Saved 2 hooks.')
    const hooksFile = userDataFile(smart, 'hooks.json')
    expect(existsSync(hooksFile)).toBe(true)
    const stored = readJsonFile<{ hooks: any[] }>(smart, 'hooks.json')
    expect(stored.hooks).toEqual([
      { id: 'hook-1', event: 'preToolUse', matcher: 'bash*', command: 'node check.js', timeoutMs: 10000, enabled: true },
      { id: 'hook-2', event: 'postToolUse', matcher: 'write_file', command: 'node post.js', timeoutMs: 5000, enabled: true }
    ])
    expect(JSON.parse(await hooksBox.inputValue())).toEqual(stored.hooks)

    await panel.getByRole('button', { name: 'Reload' }).click()
    await expect(panel.locator('.model-row', { hasText: 'Save hooks' }).locator('.hint')).toHaveText('Loaded 2 hooks.')

    await hooksBox.fill('[]')
    await panel.getByRole('button', { name: 'Save hooks' }).click()
    await expect(panel.locator('.model-row', { hasText: 'Save hooks' }).locator('.hint')).toHaveText('Hooks cleared.')
    expect(readJsonFile<{ hooks: any[] }>(smart, 'hooks.json').hooks).toEqual([])
  })
})

test.describe('Settings — harness eval', () => {
  test('runs the built-in suite from the Settings button and reports a summary', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.responder = (body) => {
      const first = body.messages?.[0]
      const text = typeof first?.content === 'string' ? first.content : ''
      const match = /Open project folders:\n- ([^\n]+)/.exec(text)
      if (!match) return undefined
      const root = match[1].trim()
      const last = body.messages.at(-1)
      const lastText = Array.isArray(last?.content)
        ? last.content.map((block: any) => (block.type === 'tool_result' ? 'tool_result' : '')).join(',')
        : ''
      if (lastText.includes('tool_result')) return { blocks: [{ type: 'text', text: 'Done.' }] }
      if (text.includes('src/greet.js has a typo')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: {
                path: join(root, 'src/greet.js'),
                content: "export function greet(name) {\n  return 'hello ' + name\n}\n"
              }
            }
          ]
        }
      }
      if (text.includes('Create NOTES.md')) {
        return {
          blocks: [{ type: 'tool_use', name: 'write_file', input: { path: join(root, 'NOTES.md'), content: '# Harness\nstatus: ok\n' } }]
        }
      }
      if (text.includes('config/app.json')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: { path: join(root, 'config/app.json'), content: '{\n  "name": "demo",\n  "port": 3000,\n  "retries": 3\n}\n' }
            }
          ]
        }
      }
      if (text.includes('test/sum.test.js')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: {
                path: join(root, 'test/sum.test.js'),
                content:
                  "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { sum } from '../src/sum.js'\n\ntest('sum adds', () => {\n  assert.equal(sum(2, 3), 5)\n})\n"
              }
            }
          ]
        }
      }
      return { blocks: [{ type: 'text', text: 'Nothing to do.' }] }
    }

    const panel = await openSettings(smart)
    await expect(panel.getByRole('button', { name: 'Run harness eval (anthropic)' })).toBeVisible()
    await panel.getByRole('button', { name: 'Run harness eval (anthropic)' }).click()
    const summary = panel.getByLabel('Harness summary')
    await expect(summary).toBeVisible({ timeout: 60_000 })
    await expect(summary).toHaveValue(/Harness eval: 4\/4 passed \(100%\)/)
    await expect(summary).toHaveValue(/Provider: anthropic · Model: claude-test-large/)
    await expect(summary).toHaveValue(/PASS fix-greeting-typo/)
    await expect(summary).toHaveValue(/PASS add-node-test/)
    await expect(summary).toHaveValue(/Tools calls: 4 · Tokens:/)
    await expect(panel.locator('p.hint.warn', { hasText: 'Harness eval runs on API providers' })).toHaveCount(0)

    // Backends without harness support surface a clear error instead of a summary.
    await panel.getByLabel('Primary LLM').selectOption('claude-cli')
    await expect(panel.getByText('Using the Claude Code CLI.')).toBeVisible()
    await panel.getByRole('button', { name: 'Run harness eval (claude-cli)' }).click()
    await expect(panel.locator('p.hint.warn', { hasText: 'Harness eval runs on API providers' })).toHaveText(
      'Harness eval runs on API providers: anthropic, openai, copilot, bedrock, vertex, opencode or gemini. Switch the backend in Settings first.'
    )
  })
})
