import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchSmartIde, test } from './support/app'
import { FakeOpenAi } from './support/fakeOpenAi'

test.describe('local Qwen default provider', () => {
  test('overlay answers from the local model by default with session memory on', async () => {
    test.setTimeout(300_000)
    const home = mkdtempSync(join(tmpdir(), 'smartide-local-overlay-'))
    for (const dir of ['.config', 'AppData/Roaming', 'AppData/Local', 'userData']) {
      mkdirSync(join(home, dir), { recursive: true })
    }
    writeFileSync(join(home, 'userData', 'settings.json'), JSON.stringify({ model: 'claude-test-large' }))
    const server = process.env.SMARTIDE_E2E_LIVE_QWEN === '1' ? null : new FakeOpenAi()
    if (server) {
      server.models = [{ id: 'qwen38-turbo', object: 'model' }]
      server.reply('4')
      await server.start()
    }
    const baseUrl = server?.baseUrl ?? 'http://127.0.0.1:18080/v1'
    const smart = await launchSmartIde(null, {
      withKey: false,
      home,
      env: {
        SMARTIDE_LOCAL_BASE_URL: baseUrl,
        SMARTIDE_LOCAL_MODEL: 'local-model'
      }
    })
    try {
      const status = await smart.overlay.evaluate(() => (window as any).smartide.settings.status())
      expect(status.provider).toBe('local')
      expect(status.localBaseUrl).toBe(baseUrl)
      await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
      await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
      await expect(smart.overlay.getByLabel('Primary LLM')).toHaveValue('local')
      await expect(smart.overlay.locator('input[placeholder="http://127.0.0.1:8080/v1"]')).toHaveValue(baseUrl)
      const modelSelect = smart.overlay.getByRole('combobox', { name: 'Model', exact: true })
      await expect.poll(async () => modelSelect.innerText().catch(() => ''), { timeout: 15_000 }).toContain('qwen38')
      await smart.overlay.getByRole('button', { name: 'Close settings' }).click()
      await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeHidden()
      await smart.overlay.waitForTimeout(4_000)
      await smart.overlay.evaluate(() =>
        (window as any).smartide.answerCall('What is 2 + 2? Reply with just the number.', 'explain')
      )
      const assistant = smart.overlay.locator('.msg.assistant').last()
      await expect
        .poll(async () => assistant.innerText().catch(() => ''), { timeout: 240_000, intervals: [2000] })
        .toMatch(/\b(4|four)\b|Could not reach|Local Qwen/i)
      const text = await assistant.innerText()
      console.log('LOCAL_OVERLAY_ANSWER>>>', text.slice(0, 600))
      expect(text).not.toMatch(/Could not reach|Local Qwen failed|image input is not supported/i)
      await expect(assistant).toContainText(/\b(4|four)\b/i)
      if (server) expect(JSON.stringify(server.chatRequests.at(-1)?.body.messages)).toContain('What is 2 + 2?')
    } finally {
      await server?.stop()
      await smart.close()
      rmSync(home, { recursive: true, force: true })
    }
  })
})
