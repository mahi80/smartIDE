import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, test, openMayaChat } from './support/app'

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
    const smart = await launchSmartIde(null, {
      withKey: false,
      home,
      env: {
        SMARTIDE_LOCAL_BASE_URL: 'http://127.0.0.1:18080/v1',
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
    } catch (error) {
      console.log('ASSISTANT_TEXT_ON_FAIL>>>', await smart.ide.locator('.chat-entry.assistant').last().innerText().catch(() => ''))
      console.log('MAINLOG_ON_FAIL>>>', smart.mainLog.join('').slice(-3000))
      throw error
    } finally {
      await smart.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
