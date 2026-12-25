import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { delimiter } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, setEditorText, test, userDataDir, type SmartIde, openMayaChat } from './support/app'

function settingsFile(smart: SmartIde): any {
  return JSON.parse(readFileSync(join(userDataDir(smart.home), 'settings.json'), 'utf8'))
}

function storedMemoryFrames(smart: SmartIde): number {
  const file = join(userDataDir(smart.home), 'session-memory', 'index.json')
  if (!existsSync(file)) return 0
  try {
    return JSON.parse(readFileSync(file, 'utf8')).frames.length
  } catch {
    return 0
  }
}

async function overlayVisible(smart: SmartIde): Promise<boolean> {
  return smart.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes('#overlay') && win.isVisible())
  )
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  const panel = smart.overlay.locator('.settings, .sheet').filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) })
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return panel.first()
}

test.describe('assistant overlay', () => {
  test('the IDE Assistant button shows the overlay', async ({ smart }) => {
    await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Hide' }).click()
    await expect.poll(() => overlayVisible(smart)).toBe(false)
    await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Assistant' }).click()
    await expect.poll(() => overlayVisible(smart)).toBe(true)
  })

  test('interview answers carry recent screens from the continuous screen memory', async ({ smart, fake }) => {
    fake.reply('Answered with screen history.')
    // Let the background recorder store the loaded IDE screen, then change the screen.
    await smart.overlay.waitForTimeout(4_000)
    await smart.app.evaluate(({ BrowserWindow }) => {
      const ide = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('#ide'))
      ide?.hide()
    })
    await smart.overlay.waitForTimeout(4_000)
    await smart.overlay.evaluate(() => (window as any).smartide.answerCall('What changed on my screen?', 'explain'))
    await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('Answered with screen history.', {
      timeout: 15_000
    })
    const body = fake.messageRequests.at(-1)!.body as any
    const message = body.messages[body.messages.length - 1]
    const blocks = message.content as Array<any>
    const text = blocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    expect(text).toMatch(/Screen memory: \d+ earlier screen snapshot\(s\)/)
    expect(blocks.filter((block) => block.type === 'image').length).toBeGreaterThanOrEqual(2)
  })

  test('session memory toggles off and on from the Maya overlay', async ({ smart }) => {
    const toggle = smart.overlay.locator('.maya-memory-toggle')
    await expect(toggle).toHaveText('Memory ON')
    await expect.poll(() => storedMemoryFrames(smart), { timeout: 15_000 }).toBeGreaterThan(0)

    await toggle.click()
    await expect(toggle).toHaveText('Memory OFF')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => settingsFile(smart).sessionMemory).toBe(false)
    await expect.poll(() => storedMemoryFrames(smart)).toBe(0)

    await toggle.click()
    await expect(toggle).toHaveText('Memory ON')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => settingsFile(smart).sessionMemory).toBeUndefined()
    await expect.poll(() => storedMemoryFrames(smart), { timeout: 15_000 }).toBeGreaterThan(0)
  })

  test('interview assistant toggles off and on beside Memory in E and gates Maya tabs', async ({
    smart
  }) => {
    const toggle = smart.overlay.locator('.maya-interview-toggle')
    const auto = smart.overlay.locator('.interview-auto input')
    await expect(toggle).toHaveText('Interview ON')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(auto).toBeChecked()

    await smart.ide.getByRole('button', { name: 'Maya assistant' }).click()
    const maya = smart.ide.getByRole('dialog', { name: 'Maya' })
    const mayaTabs = maya.getByRole('tablist', { name: 'Maya assistant view' })
    await expect(mayaTabs.getByRole('tab')).toHaveText(['Agent', 'Chat', 'Eval'])

    await toggle.click()
    await expect(toggle).toHaveText('Interview OFF')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(auto).not.toBeChecked()
    await expect.poll(() => settingsFile(smart).interviewAssistant).toBe(false)
    await expect(mayaTabs).toHaveCount(0)
    await expect(maya.getByRole('button', { name: 'Turn interview assistant on' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )

    await toggle.click()
    await expect(toggle).toHaveText('Interview ON')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(auto).toBeChecked()
    await expect.poll(() => settingsFile(smart).interviewAssistant).toBeUndefined()
    await expect(mayaTabs.getByRole('tab')).toHaveText(['Agent', 'Chat', 'Eval'])
  })

  test('the coding agent receives screenshot memory and interviewer asks', async ({ smart, fake }) => {
    const root = makeProject({ 'README.md': '# Memory demo\n' })
    await smart.overlay.evaluate(async () => {
      await (window as any).smartide.transcript.append({
        text: 'Build a dashboard for the audit log.',
        question: true
      })
    })
    await expect.poll(() => storedMemoryFrames(smart), { timeout: 15_000 }).toBeGreaterThan(0)
    await openProject(smart, root)
    await openMayaChat(smart)
    const composer = smart.ide.locator('.chat-compose textarea')
    await composer.fill('Start from what was shown and asked in the interview.')
    fake.reply('Built from session memory.')
    await composer.press('Enter')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Built from session memory.', {
      timeout: 15_000
    })
    const body = fake.messageRequests
      .map((request) => request.body)
      .find((requestBody) => JSON.stringify(requestBody).includes('Session memory'))
    expect(body).toBeTruthy()
    const messages = body.messages as Array<{ role: string; content: any }>
    const firstUser = messages.find((message) => message.role === 'user')!
    const blocks = Array.isArray(firstUser.content)
      ? firstUser.content
      : [{ type: 'text', text: String(firstUser.content) }]
    const text = blocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    expect(text).toContain('Session memory (continuous screenshots + interviewer asks)')
    expect(text).toContain('Build a dashboard for the audit log.')
    expect(text).toMatch(/Screenshot memory: \d+ screenshot\(s\) captured this session/)
    expect(blocks.filter((block) => block.type === 'image').length).toBeGreaterThanOrEqual(1)
  })

  test('closing the IDE window keeps the avatar overlay and chat running in the tray', async ({ smart, fake }) => {
    fake.reply('Overlay still runs without the IDE.')
    await smart.app.evaluate(({ BrowserWindow }) => {
      const ide = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('#ide'))
      ide?.close()
    })
    await expect
      .poll(() =>
        smart.app.evaluate(({ BrowserWindow }) => {
          const ide = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('#ide'))
          return Boolean(ide && !ide.isDestroyed() && !ide.isVisible())
        })
      )
      .toBe(true)
    await expect.poll(() => overlayVisible(smart)).toBe(true)

    await smart.overlay.locator('.composer textarea').fill('Are you still there?')
    await smart.overlay.getByRole('button', { name: 'Send' }).click()
    await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('Overlay still runs without the IDE.')

    await smart.overlay.evaluate(() => (window as any).smartide.showIde())
    await expect
      .poll(() =>
        smart.app.evaluate(({ BrowserWindow }) => {
          const ide = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('#ide'))
          return Boolean(ide && !ide.isDestroyed() && ide.isVisible())
        })
      )
      .toBe(true)
  })

  test('answers a typed question with a streamed reply', async ({ smart, fake }) => {
    fake.reply('Use a **dict** for O(1) lookups.')
    const input = smart.overlay.locator('.composer textarea')
    await input.fill('Fastest lookup structure in Python?')
    await smart.overlay.getByRole('button', { name: 'Send' }).click()
    await expect(smart.overlay.locator('.msg.user')).toContainText('Fastest lookup structure in Python?')
    await expect(smart.overlay.locator('.msg.user .tag')).toHaveText('YOU')
    await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('Use a dict for O(1) lookups.')
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages)).toContain('Fastest lookup structure')
  })

  test('the Send button is disabled for an empty prompt', async ({ smart }) => {
    await expect(smart.overlay.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  test('mode buttons switch the overlay between plan, solve and explain', async ({ smart }) => {
    const input = smart.overlay.locator('.composer textarea')
    const modes = smart.overlay.locator('.composer .modes')
    await modes.locator('button.mode').nth(0).click()
    await expect(input).toHaveAttribute('placeholder', /P returns an end-to-end plan/)
    await modes.locator('button.mode').nth(1).click()
    await expect(input).toHaveAttribute('placeholder', /S answers with code and tests/)
    await modes.locator('button.mode').nth(2).click()
    await expect(input).toHaveAttribute('placeholder', /E answers the interviewer/)
  })

  test('the editor P/S/E buttons send the buffer to the overlay assistant', async ({ smart, fake }) => {
    const ask = smart.ide.locator('.ide-ask')
    await setEditorText(smart, '   ')
    await ask.getByRole('button', { name: 'E' }).click()
    await expect(smart.ide.locator('.ide-foot')).toContainText('Write a task or code in the editor first.')

    fake.reply('This function adds two numbers.')
    await setEditorText(smart, 'def add(a, b):\n    return a + b')
    await ask.getByRole('button', { name: 'E' }).click()
    await expect(smart.ide.locator('.ide-foot')).toContainText('Sent to the assistant.')
    await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('This function adds two numbers.')
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages)).toContain('def add(a, b)')
  })

  test('the overlay mirrors the active editor file', async ({ smart }) => {
    await setEditorText(smart, 'a = 1\nb = 2\nc = 3')
    await expect(smart.overlay.locator('.mirror-file')).toHaveText('untitled.py')
    await expect(smart.overlay.locator('.mirror-meta')).toContainText('/3', { timeout: 10_000 })
  })

  test('Max toggles the overlay size', async ({ smart }) => {
    test.skip(process.platform === 'linux', 'Maximize needs a window manager, which Xvfb does not provide')
    const titlebar = smart.overlay.locator('.titlebar')
    await titlebar.getByRole('button', { name: 'Max' }).click()
    await expect(titlebar.getByRole('button', { name: 'Restore' })).toBeVisible()
    await titlebar.getByRole('button', { name: 'Restore' }).click()
    await expect(titlebar.getByRole('button', { name: 'Max' })).toBeVisible()
  })

  test('the interviewer transcript pops out into its own synced window', async ({ smart }) => {
    const first = await smart.overlay.evaluate(async () =>
      (window as any).smartide.transcript.append({
        text: 'Explain the CAP theorem.',
        question: true
      })
    )
    await smart.overlay
      .getByRole('button', { name: 'Open interviewer in a popup window' })
      .click()
    await expect
      .poll(() => smart.app.windows().some((page) => page.url().includes('#interviewer')))
      .toBe(true)
    const popup = smart.app.windows().find((page) => page.url().includes('#interviewer'))!
    await popup.waitForLoadState('domcontentloaded')
    await expect(popup.locator('.interview-popout-title')).toHaveText('Interviewer')
    await expect(popup.locator('.interview-line')).toHaveCount(1)
    await expect(popup.locator('.interview-line')).toContainText('Explain the CAP theorem.')

    await smart.overlay.evaluate(async () =>
      (window as any).smartide.transcript.append({
        text: 'What is a load balancer?',
        question: true
      })
    )
    await expect(popup.locator('.interview-line')).toHaveCount(2)
    await expect(popup.locator('.interview-line').last()).toContainText('What is a load balancer?')

    const popupAuto = popup.locator('.interview-auto input')
    await expect(popupAuto).toBeChecked()
    await popupAuto.uncheck()
    await expect(smart.overlay.locator('.interview-auto input')).not.toBeChecked()

    await smart.overlay.evaluate(async (id: number) => {
      await (window as any).smartide.transcript.markAnswered(id)
    }, first.id)
    await expect(popup.locator('.interview-line').first()).toContainText('ANSWERED')
  })

  test('Maya listens to the interviewer conversation and coaches in E', async ({ smart, fake }) => {
    const firstReply =
      'Say: The CAP theorem means a distributed store can only guarantee two of consistency, availability and partition tolerance.\n- Mention CP vs AP trade-offs.\nWatch out: the design document does not state the consistency model.'
    const secondReply =
      'Say: Use tokenization with a vault so card data never touches the underwriting service.\n- Mention PCI scope reduction.\n- Keep the vault keys in the HSM.'
    fake.responder = (body) => {
      const text = JSON.stringify(body)
      if (text.includes('User question:')) {
        return {
          blocks: [{ type: 'text', text: 'Say: Lead with the AP trade-off, then explain the vault.' }]
        }
      }
      if (!text.includes('New lines from the interviewer')) return undefined
      return {
        blocks: [{ type: 'text', text: text.includes('tokenization') ? secondReply : firstReply }]
      }
    }
    const coach = smart.overlay.locator('.maya-coach')
    await expect(coach).toBeVisible()
    await expect(coach).toHaveAttribute('data-mood', 'idle')

    await smart.overlay.evaluate(async () => {
      await (window as any).smartide.transcript.append({
        text: 'Explain the CAP theorem in distributed systems.',
        question: true
      })
    })
    await smart.overlay.getByRole('button', { name: 'Open Maya answers', exact: true }).click()
    await expect
      .poll(() => smart.app.windows().some((page) => page.url().includes('#maya-answers')))
      .toBe(true)
    const answers = smart.app.windows().find((page) => page.url().includes('#maya-answers'))!
    await answers.waitForSelector('.maya-answers-window')
    const answerLog = answers.locator('.maya-answers-log')
    await expect(answerLog).toContainText('Say: The CAP theorem', { timeout: 15_000 })
    await expect(answerLog.locator('.maya-answer-speak').first()).toContainText(
      'Say: The CAP theorem'
    )
    await expect(coach).toHaveAttribute('data-mood', 'happy')
    const firstRequest = fake.messageRequests.find((request) =>
      JSON.stringify(request.body).includes('New lines from the interviewer')
    )
    expect(firstRequest).toBeTruthy()
    expect(JSON.stringify(firstRequest!.body)).toContain('Explain the CAP theorem in distributed systems.')

    const before = fake.messageRequests.length
    await smart.overlay.evaluate(async () => {
      await (window as any).smartide.transcript.append({
        text: 'We also need to cover PCI cardholder data.',
        question: false
      })
      await (window as any).smartide.transcript.append({
        text: 'How would you design tokenization for the underwriter?',
        question: true
      })
    })
    await expect(answerLog).toContainText('Say: Use tokenization', { timeout: 15_000 })
    const coachRequests = fake.messageRequests
      .slice(before)
      .filter((request) => JSON.stringify(request.body).includes('New lines from the interviewer'))
    expect(coachRequests).toHaveLength(1)
    const secondBody = JSON.stringify(coachRequests[0].body)
    expect(secondBody).toContain('We also need to cover PCI cardholder data.')
    expect(secondBody).toContain('How would you design tokenization for the underwriter?')

    await expect(answers.locator('.maya-see')).toHaveCount(0)
    await expect(answers.locator('.maya-coach-trigger')).toHaveCount(0)
    await expect(answerLog.locator('.maya-asked').first()).toContainText(
      'Explain the CAP theorem in distributed systems.'
    )
    await expect(answerLog.locator('.maya-asked').last()).toContainText(
      'How would you design tokenization for the underwriter?'
    )
    await answers.getByLabel('Ask Maya about the interview').fill('What should I lead with?')
    await answers.getByRole('button', { name: 'Send' }).click()
    await expect(answers.locator('.maya-item.maya-say').last()).toContainText(
      'Lead with the AP trade-off',
      { timeout: 15_000 }
    )
    await expect(answers.locator('.maya-item.maya-user').last()).toContainText(
      'What should I lead with?'
    )

    const answersHandle = await smart.app.browserWindow(answers)
    const canProtect = await smart.app.evaluate(() => process.platform !== 'linux')
    if (canProtect) expect(await answersHandle.evaluate((win) => win.isContentProtected())).toBe(true)
    expect(await answersHandle.evaluate((win) => win.isResizable())).toBe(true)
    const compact = await answersHandle.evaluate((win) => win.getBounds())
    await answers.getByRole('button', { name: 'Expand Maya answers window' }).click()
    await expect(answers.getByRole('button', { name: 'Restore Maya answers window' })).toBeVisible()
    await expect
      .poll(async () => (await answersHandle.evaluate((win) => win.getBounds())).width)
      .toBeGreaterThan(compact.width)
    await expect
      .poll(async () => (await answersHandle.evaluate((win) => win.getBounds())).height)
      .toBeGreaterThan(compact.height)
    await answers.getByRole('button', { name: 'Restore Maya answers window' }).click()
    await expect(answers.getByRole('button', { name: 'Expand Maya answers window' })).toBeVisible()
    await expect
      .poll(async () => (await answersHandle.evaluate((win) => win.getBounds())).width)
      .toBe(compact.width)
    await expect
      .poll(async () => (await answersHandle.evaluate((win) => win.getBounds())).height)
      .toBe(compact.height)

    const ideHandle = await smart.app.browserWindow(smart.ide)
    const overlayHandle = await smart.app.browserWindow(smart.overlay)
    await ideHandle.evaluate((win) => win.close())
    await expect.poll(() => ideHandle.evaluate((win) => win.isVisible())).toBe(false)
    expect(await overlayHandle.evaluate((win) => win.isVisible())).toBe(true)
    if (canProtect) expect(await overlayHandle.evaluate((win) => win.isContentProtected())).toBe(true)
    expect(await answersHandle.evaluate((win) => win.isVisible())).toBe(true)
    if (canProtect) expect(await answersHandle.evaluate((win) => win.isContentProtected())).toBe(true)
    const afterIdeClosed = await answersHandle.evaluate((win) => win.getBounds())
    expect(afterIdeClosed.width).toBe(compact.width)
    expect(afterIdeClosed.height).toBe(compact.height)
    await ideHandle.evaluate((win) => win.show())

    await answers.getByRole('button', { name: 'Close Maya answers' }).click()
    await expect
      .poll(() => smart.app.windows().some((page) => page.url().includes('#maya-answers')))
      .toBe(false)

    const modes = smart.overlay.locator('.composer .modes')
    await modes.locator('button.mode').nth(1).click()
    await expect(coach).toHaveCount(0)
    await modes.locator('button.mode').nth(2).click()
    await expect(coach).toBeVisible()
  })
})

test.describe('settings', () => {
  test('saving an API key enables the assistant and stores it encrypted', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { withKey: false })
    try {
      const { overlay } = smart
      await expect(overlay.locator('.banner')).toContainText('No API key.')
      await openSettings(smart)
      const keyInput = overlay.getByPlaceholder('sk-ant-...')
      await keyInput.fill('short')
      await overlay.getByRole('button', { name: 'Save key' }).click()
      await expect(overlay.getByText('That key looks too short.')).toBeVisible()

      const secret = 'sk-ant-e2e-saved-through-settings'
      if (!(await smart.app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable()))) {
        // No OS keyring (headless Linux): the key must be refused, never stored in plain text.
        await keyInput.fill(secret)
        await overlay.getByRole('button', { name: 'Save key' }).click()
        await expect(overlay.getByText('Encrypted credential storage is unavailable on this system.')).toBeVisible()
        // Stand in for a keyring so the rest of the flow can be exercised.
        await smart.app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
      }
      await keyInput.fill(secret)
      await overlay.getByRole('button', { name: 'Save key' }).click()
      await expect(overlay.getByText('Key encrypted and saved.')).toBeVisible()
      const stored = settingsFile(smart)
      expect(typeof stored.apiKeyEnc).toBe('string')
      expect(JSON.stringify(stored)).not.toContain(secret)

      await overlay.getByRole('button', { name: 'Close settings' }).click()
      await expect(overlay.locator('.banner', { hasText: 'No API key.' })).toHaveCount(0)

      fake.reply('Key works.')
      await overlay.locator('.composer textarea').fill('ping')
      await overlay.getByRole('button', { name: 'Send' }).click()
      await expect(overlay.locator('.msg.assistant').last()).toContainText('Key works.')
      expect(fake.messageRequests).toHaveLength(1)
    } finally {
      await smart.close()
    }
  })

  test('the model list loads and the chosen model is saved', async ({ smart }) => {
    await openSettings(smart)
    const select = smart.overlay.getByRole('combobox', { name: 'Model', exact: true })
    await expect(select.locator('option')).toContainText(['Claude Test Large', 'Claude Test Small'])
    await select.selectOption('claude-test-small')
    await expect.poll(() => settingsFile(smart).model).toBe('claude-test-small')
  })

  test('click-through mode is saved and restored after a restart', async ({ fake }) => {
    const first = await launchSmartIde(fake)
    const home = first.home
    try {
      await openSettings(first)
      const group = first.overlay.getByRole('group', { name: 'Overlay mouse mode' })
      await group.getByRole('button', { name: 'Click-through' }).click()
      await expect(group.getByRole('button', { name: 'Click-through' })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => settingsFile(first).overlayClickThrough).toBe(true)
    } finally {
      await first.app.close()
    }
    const second = await launchSmartIde(fake, { home })
    try {
      await openSettings(second)
      const group = second.overlay.getByRole('group', { name: 'Overlay mouse mode' })
      await expect(group.getByRole('button', { name: 'Click-through' })).toHaveAttribute('aria-pressed', 'true')
      await group.getByRole('button', { name: 'Interactive' }).click()
      await expect(group.getByRole('button', { name: 'Interactive' })).toHaveAttribute('aria-pressed', 'true')
      // Interactive is the default, so it is stored by removing the flag.
      await expect.poll(() => settingsFile(second).overlayClickThrough).toBeUndefined()
    } finally {
      await second.close()
    }
  })

  test('choosing the Claude CLI backend warns when the CLI is missing', async ({ fake }) => {
    // Drop any directory that has a claude executable from PATH so the CLI is "missing".
    const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude'] : ['claude']
    const path = (process.env.PATH ?? '')
      .split(delimiter)
      .filter((dir) => dir && !names.some((name) => existsSync(join(dir, name))))
      .join(delimiter)
    const smart = await launchSmartIde(fake, { env: { PATH: path } })
    try {
    await openSettings(smart)
    const providerSelect = smart.overlay.getByLabel('Primary LLM')
    await providerSelect.selectOption('claude-cli')
    await expect(providerSelect).toHaveValue('claude-cli')
    await expect(smart.overlay.getByText('Claude Code CLI not found on this machine.')).toBeVisible()
    await expect.poll(() => settingsFile(smart).provider).toBe('claude-cli')
    await providerSelect.selectOption('anthropic')
    await expect.poll(() => settingsFile(smart).provider).toBe('anthropic')
    } finally {
      await smart.close()
    }
  })
})
