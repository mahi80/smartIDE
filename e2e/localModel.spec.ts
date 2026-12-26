import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, test, openMayaChat } from './support/app'
import { FakeOpenAi } from './support/fakeOpenAi'

test.describe('local qwen model over OpenAI-compatible endpoint', () => {
  test('chat lists the local model, reads a file via tool and answers', async () => {
    test.setTimeout(1_500_000)
    const home = mkdtempSync(join(tmpdir(), 'smartide-local-home-'))
    for (const dir of ['.config', 'AppData/Roaming', 'AppData/Local', 'userData']) {
      mkdirSync(join(home, dir), { recursive: true })
    }
    writeFileSync(
      join(home, 'userData', 'settings.json'),
      JSON.stringify({ model: 'qwen38-turbo' })
    )
    const root = makeProject({ 'calc.py': 'def mul(a, b):\n    return a * b\n' })
    const server = process.env.SMARTIDE_E2E_LIVE_QWEN === '1' ? null : new FakeOpenAi()
    if (server) {
      server.models = [{ id: 'qwen38-turbo', object: 'model' }]
      server.enqueue({ toolCalls: [{ name: 'read_file', arguments: { path: join(root, 'calc.py') } }] })
      server.reply('The function multiplies its arguments.')
      await server.start()
    }
    const smart = await launchSmartIde(null, {
      withKey: false,
      home,
      env: {
        SMARTIDE_LOCAL_BASE_URL: server?.baseUrl ?? 'http://127.0.0.1:18080/v1',
        SMARTIDE_LOCAL_MODEL: 'local-model'
      }
    })
    try {
      await openProject(smart, root)
      await openMayaChat(smart)
      const composer = smart.ide.locator('.chat-compose textarea')
      await composer.fill('Read calc.py with the read_file tool and reply in one short sentence: what does mul do?')
      await composer.press('Enter')
      const assistant = smart.ide.locator('.chat-entry.assistant').last()
      await expect
        .poll(async () => assistant.innerText().catch(() => ''), { timeout: 1_400_000, intervals: [5000] })
        .toMatch(/multipl|Local Qwen|Could not reach/i)
      const text = await assistant.innerText()
      console.log('ASSISTANT_TEXT>>>', text.slice(0, 1500))
      console.log('TOOLS>>>', await smart.ide.locator('.chat-tool-label').allInnerTexts())
      console.log('USAGE>>>', await smart.ide.locator('.chat-usage-text').allInnerTexts())
      await expect(assistant).toContainText(/multipl/i, { timeout: 5_000 })
      await expect(smart.ide.locator('.chat-working')).toHaveCount(0, { timeout: 60_000 })
      if (server) {
        const result = server.chatRequests.at(-1)?.body.messages.at(-1)
        expect(result.role).toBe('tool')
        expect(result.content).toContain('return a * b')
      }
    } catch (error) {
      console.log('ASSISTANT_TEXT_ON_FAIL>>>', await smart.ide.locator('.chat-entry.assistant').last().innerText().catch(() => ''))
      console.log('MAINLOG_ON_FAIL>>>', smart.mainLog.join('').slice(-3000))
      throw error
    } finally {
      await server?.stop()
      await smart.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
