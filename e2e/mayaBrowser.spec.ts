import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { expect, makeProject, openProject, test, openMayaChat } from './support/app'

function tool(name: string, input: Record<string, unknown> = {}) {
  return { blocks: [{ type: 'tool_use' as const, name, input }] }
}

function reply(text: string) {
  return { blocks: [{ type: 'text' as const, text }] }
}

function promptText(body: any): string {
  return (body.messages ?? [])
    .map((message: any) => {
      if (typeof message.content === 'string') return message.content
      if (Array.isArray(message.content)) {
        return message.content
          .map((block: any) =>
            block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
          )
          .filter(Boolean)
          .join('\n')
      }
      return JSON.stringify(message.content)
    })
    .join('\n')
}

test.describe('maya browser observation', () => {
  test('maya panel reports browser tab and console diagnostics', async ({ smart, fake }) => {
    const html = [
      '<!doctype html><html><head><title>Diagnostics Demo</title></head><body>',
      '<h1>Diagnostics Demo</h1>',
      '<script>console.error("boom from page")</script>',
      '</body></html>'
    ].join('\n')
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/demo`
    const root = makeProject({ 'main.py': 'print("hi")\n' })
    try {
      await openProject(smart, root)
      const { ide } = smart

      await ide.locator('.maya-avatar-button').click()
      const panel = ide.locator('.maya-panel')
      await expect(panel.locator('.maya-see')).toContainText('Browser: no tabs open.')

      fake.enqueue(tool('browser_open', { url: pageUrl }), reply('Opened the page.'))
      await openMayaChat(smart)
      const compose = ide.locator('.chat-compose textarea')
      await compose.fill('/browser Open the diagnostics page')
      await compose.press('Enter')
      await expect(ide.locator('.chat-entry.assistant').last()).toContainText(
        'Opened the page.',
        { timeout: 30_000 }
      )
      await expect(ide.locator('.chat-working')).toHaveCount(0)
      await panel.getByRole('tab', { name: 'Agent', exact: true }).click()

      await expect(panel.locator('.maya-see')).toContainText(
        `Browser: 1 tab open — active "Diagnostics Demo" — ${pageUrl}.`
      )
      await expect(panel.locator('.maya-see')).toContainText(
        'Browser console: 1 error(s), 0 warning(s) on the active tab.'
      )
    } finally {
      server.close()
    }
  })

  test('Maya avatar goes invisible with I and comes back from the tray event', async ({ smart }) => {
    await openProject(smart, makeProject({ 'main.py': 'print("hi")\n' }))
    const { ide } = smart
    const avatar = ide.locator('.maya-avatar-button')
    await expect(avatar).toBeVisible()
    await avatar.click()
    const panel = ide.locator('.maya-panel')
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'Hide Maya avatar' }).click()
    await expect(panel).toHaveCount(0)
    await expect(avatar).toHaveCount(0)
    await smart.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(
        (item) => item.webContents.getURL() && !item.webContents.getURL().includes('#overlay')
      )
      win?.webContents.send('maya:show')
    })
    await expect(avatar).toBeVisible()
  })

  test('Maya avatar drags and the panel resizes in width and height', async ({ smart }) => {
    await openProject(smart, makeProject({ 'main.py': 'print("hi")\n' }))
    const { ide } = smart
    const avatar = ide.locator('.maya-avatar-button')
    await expect(avatar).toBeVisible()

    const before = (await avatar.boundingBox())!
    await ide.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
    await ide.mouse.down()
    await ide.mouse.move(before.x - 180, before.y - 100, { steps: 8 })
    await ide.mouse.up()
    const moved = (await avatar.boundingBox())!
    expect(moved.x).toBeLessThan(before.x - 120)
    expect(moved.y).toBeLessThan(before.y - 60)

    await avatar.click()
    const panel = ide.locator('.maya-panel')
    await expect(panel).toBeVisible()
    const panelBefore = (await panel.boundingBox())!
    const grip = (await ide.locator('.maya-resize-se').boundingBox())!
    await ide.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await ide.mouse.down()
    await ide.mouse.move(grip.x + grip.width / 2 + 80, grip.y + grip.height / 2 + 50, { steps: 6 })
    await ide.mouse.up()
    const panelAfter = (await panel.boundingBox())!
    expect(panelAfter.width).toBeGreaterThan(panelBefore.width + 50)
    expect(panelAfter.height).toBeGreaterThan(panelBefore.height + 25)

    await panel.getByRole('button', { name: 'Close Maya' }).click()
    await expect(panel).toHaveCount(0)
    await avatar.click()
    await expect(panel).toBeVisible()
    const reopened = (await panel.boundingBox())!
    expect(Math.abs(reopened.width - panelAfter.width)).toBeLessThan(3)
    expect(Math.abs(reopened.height - panelAfter.height)).toBeLessThan(3)

    const panelBeforeMove = (await panel.boundingBox())!
    const avatarBox = (await avatar.boundingBox())!
    await ide.mouse.move(avatarBox.x + avatarBox.width / 2, avatarBox.y + avatarBox.height / 2)
    await ide.mouse.down()
    await ide.mouse.move(avatarBox.x - 100, avatarBox.y + 30, { steps: 6 })
    await ide.mouse.up()
    const panelAfterMove = (await panel.boundingBox())!
    expect(panelAfterMove.x).toBeLessThan(panelBeforeMove.x - 50)
  })

  test('mock interview session: Maya coach sees the browser page, records transcript and walkthrough', async ({
    smart,
    fake
  }) => {
    const html = [
      '<!doctype html><html><head><title>Interview Demo</title></head><body>',
      '<h1>Interview Demo</h1>',
      '<p>Deployment note: the payments service runs in eu-central-1 with a 99.95% SLO.</p>',
      '<button id="probe">Probe</button>',
      '<script>console.error("mock interview console failure")</script>',
      '</body></html>'
    ].join('\n')
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/interview`
    const root = makeProject({ 'main.py': 'print("hi")\n' })
    try {
      await openProject(smart, root)
      const { ide, overlay } = smart

      // Start a browser walkthrough recording before the mock session starts.
      await ide.getByRole('button', { name: 'Browser', exact: true }).click()
      const browserPanel = ide.locator('.ide-browser')
      await browserPanel.getByRole('button', { name: 'Recordings', exact: true }).click()
      await browserPanel.getByRole('button', { name: '● Record', exact: true }).click()
      await expect(browserPanel.getByRole('button', { name: /Stop/ })).toBeVisible()

      // Mock interview: open the candidate's browser page, then feed a mock interviewer question.
      fake.enqueue(tool('browser_open', { url: pageUrl }), reply('Opened the page.'))
      await openMayaChat(smart)
      const compose = ide.locator('.chat-compose textarea')
      await compose.fill('/browser Open the interview page')
      await compose.press('Enter')
      await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Opened the page.', {
        timeout: 30_000
      })
      await expect(ide.locator('.chat-working')).toHaveCount(0)

      const queued = fake.messageRequests.length
      fake.reply('Say: It runs in eu-central-1 with a 99.95% SLO, and the console shows one mock failure.')
      const question = 'What region does the payments service run in, and what is broken in the console?'
      await overlay.evaluate(
        (text) => (window as any).smartide.transcript.append({ text, question: true }),
        question
      )
      await expect(overlay.locator('.maya-coach')).toBeVisible()
      await overlay.getByRole('button', { name: 'Open Maya answers', exact: true }).click()
      await expect
        .poll(() => smart.app.windows().some((page) => page.url().includes('#maya-answers')))
        .toBe(true)
      const answers = smart.app.windows().find((page) => page.url().includes('#maya-answers'))!
      await expect(answers.locator('.maya-answers-log')).toContainText('eu-central-1', {
        timeout: 20_000
      })
      await answers.getByRole('button', { name: 'Close Maya answers' }).click()

      // Maya's live coach request carried the real browser page and console content.
      await expect.poll(() => fake.messageRequests.length).toBeGreaterThan(queued)
      const guideRequest = fake.messageRequests.at(-1)!.body
      expect(guideRequest.system).toContain('live coach')
      const guidePrompt = promptText(guideRequest)
      expect(guidePrompt).toContain('What region does the payments service run in')
      expect(guidePrompt).toContain('Browser panel: 1 tab open. Active tab: "Interview Demo"')
      expect(guidePrompt).toContain(pageUrl)
      expect(guidePrompt).toContain('Active page text excerpt:')
      expect(guidePrompt).toContain('eu-central-1')
      expect(guidePrompt).toContain('Console on active tab: 1 error(s)')
      expect(guidePrompt).toContain('Network on active tab:')

      // The mock interview is recorded in the transcript file.
      const transcript = await ide.evaluate(() => (window as any).smartide.transcript.load())
      expect(transcript.entries.some((entry: any) => entry.text === question && entry.question)).toBe(true)
      expect(existsSync(transcript.path)).toBe(true)
      const transcriptFile = readFileSync(transcript.path, 'utf8')
      expect(transcriptFile).toContain('| Q | What region does the payments service run in')

      // Invisible mode: Maya avatar overlay hides with I while listening/recording continues.
      await overlay.getByRole('button', { name: 'Go invisible' }).click()
      await expect
        .poll(() =>
          smart.app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows().find((item) =>
              item.webContents.getURL().includes('#overlay')
            )
            return win?.isVisible() ?? false
          })
        )
        .toBe(false)
      const hiddenLine = 'Background listening still records this line.'
      await overlay.evaluate(
        (text) => (window as any).smartide.transcript.append({ text, question: false }),
        hiddenLine
      )
      const afterHidden = await ide.evaluate(() => (window as any).smartide.transcript.load())
      expect(afterHidden.entries.some((entry: any) => entry.text === hiddenLine)).toBe(true)
      expect(readFileSync(afterHidden.path, 'utf8')).toContain(hiddenLine)
      await overlay.evaluate(() => (window as any).smartide.showOverlay())
      await expect
        .poll(() =>
          smart.app.evaluate(({ BrowserWindow }) => {
            const win = BrowserWindow.getAllWindows().find((item) =>
              item.webContents.getURL().includes('#overlay')
            )
            return win?.isVisible() ?? false
          })
        )
        .toBe(true)

      // Stop the walkthrough recording and check the browser page was captured.
      const stopped = await ide.evaluate(() => (window as any).smartide.browser.recordingStop())
      expect(stopped).toBeTruthy()
      const recordings = await ide.evaluate(() => (window as any).smartide.browser.recordings())
      expect(recordings.length).toBeGreaterThan(0)
      const latest = recordings[0]
      expect(latest.frameCount).toBeGreaterThanOrEqual(1)
      const detail = await ide.evaluate(
        (id) => (window as any).smartide.browser.recordingGet(id),
        latest.id
      )
      expect(detail.events.some((event: any) => String(event.url ?? '').includes(pageUrl))).toBe(true)
      expect(latest.walkthrough).toBeTruthy()
      const markdown = readFileSync(latest.walkthrough, 'utf8')
      expect(markdown).toContain('Interview Demo')
      expect(markdown).toContain(pageUrl)
    } finally {
      server.close()
    }
  })
})
