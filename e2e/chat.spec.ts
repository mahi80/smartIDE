import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MOD, expect, launchSmartIde, makeProject, openProject, test, type SmartIde, openMayaChat } from './support/app'

function composer(smart: SmartIde) {
  return smart.ide.locator('.chat-compose textarea')
}

async function ask(smart: SmartIde, text: string): Promise<void> {
  await openMayaChat(smart)
  await composer(smart).fill(text)
  await composer(smart).press('Enter')
}

function lastToolResult(body: any): any {
  const last = body.messages.at(-1)
  return Array.isArray(last.content) ? last.content.find((block: any) => block.type === 'tool_result') : null
}

test.describe('repository chat', () => {
  test('sends the question with project context and streams the answer', async ({ smart, fake }) => {
    const root = makeProject({ 'main.py': 'print(1)\n' })
    await openProject(smart, root)
    fake.reply('The entry point is **main.py**.')
    await ask(smart, 'Where is the entry point?')

    const { ide } = smart
    await expect(ide.locator('.chat-user-bubble')).toHaveText('Where is the entry point?')
    await expect(ide.locator('.chat-entry.assistant')).toContainText('The entry point is main.py.')
    await expect(ide.locator('.chat-entry.assistant strong')).toHaveText('main.py')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(composer(smart)).toHaveValue('')

    const request = fake.messageRequests.at(-1)!.body
    expect(request.model).toBe('claude-test-large')
    expect(request.stream).toBe(true)
    expect(JSON.stringify(request.messages[0])).toContain('Where is the entry point?')
    const firstContent = request.messages[0].content
    const firstText =
      typeof firstContent === 'string'
        ? firstContent
        : (firstContent as Array<{ type: string; text?: string }>)
            .filter((block) => block.type === 'text')
            .map((block) => block.text ?? '')
            .join('\n')
    expect(firstText).toContain(root)
    const toolNames = request.tools.map((tool: any) => tool.name)
    expect(toolNames).toEqual(expect.arrayContaining(['list_files', 'read_file', 'write_file', 'run_command']))
  })

  test('Shift+Enter adds a newline instead of sending', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
    await composer(smart).fill('line one')
    await composer(smart).press('Shift+Enter')
    await composer(smart).type('line two')
    await expect(composer(smart)).toHaveValue('line one\nline two')
    expect(fake.messageRequests).toHaveLength(0)
  })

  test('mode buttons change the composer prompt', async ({ smart }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
    const modes = smart.ide.locator('.chat-modes')
    await modes.getByRole('button', { name: /^P — / }).click()
    await expect(composer(smart)).toHaveAttribute('placeholder', /P plans end to end/)
    await modes.getByRole('button', { name: /^S — / }).click()
    await expect(composer(smart)).toHaveAttribute('placeholder', /S answers with code/)
    await modes.getByRole('button', { name: /^E — / }).click()
    await expect(composer(smart)).toHaveAttribute('placeholder', 'Ask about the repo or the code in the editor…')
  })

  test('read and list tools run and their results go back to the model', async ({ smart, fake }) => {
    const root = makeProject({ 'src/calc.py': 'def mul(a, b):\n    return a * b\n' })
    await openProject(smart, root)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'list_files', input: {} }] },
      { blocks: [{ type: 'tool_use', name: 'read_file', input: { path: join(root, 'src/calc.py') } }] },
      { blocks: [{ type: 'text', text: 'calc.py multiplies two numbers.' }] }
    )
    await ask(smart, 'What does calc do?')
    const { ide } = smart
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('calc.py multiplies two numbers.')
    await expect(ide.locator('.chat-tool.done')).toHaveCount(2)
    await expect(ide.locator('.chat-tool-label')).toContainText(['List projects', /Read .*calc\.py/])

    const requests = fake.messageRequests
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(lastToolResult(requests[1].body))).toContain('calc.py')
    expect(JSON.stringify(lastToolResult(requests[2].body))).toContain('return a * b')
  })

  test('write_file edits the project and Undo restores it', async ({ smart, fake }) => {
    const root = makeProject({ 'greet.py': 'print("hi")\n' })
    await openProject(smart, root)
    const target = join(root, 'greet.py')
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: target, content: 'print("hello, world")\n' } }] },
      { blocks: [{ type: 'text', text: 'Updated the greeting.' }] }
    )
    await ask(smart, 'Make the greeting longer')
    const { ide } = smart
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Updated the greeting.')
    await expect(ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*greet\.py/)
    expect(readFileSync(target, 'utf8')).toBe('print("hello, world")\n')

    await ide.locator('.chat-head').getByRole('button', { name: 'Undo' }).click()
    await expect(ide.locator('.chat-note').last()).toContainText('Undid the last edit to greet.py')
    expect(readFileSync(target, 'utf8')).toBe('print("hi")\n')

    await ide.locator('.chat-head').getByRole('button', { name: 'Undo' }).click()
    await expect(ide.locator('.chat-note').last()).toContainText('No file edit to undo.')
  })

  test('replace_in_file makes a targeted edit', async ({ smart, fake }) => {
    const root = makeProject({ 'cfg.py': 'DEBUG = False\nPORT = 80\n' })
    await openProject(smart, root)
    const target = join(root, 'cfg.py')
    fake.enqueue(
      {
        blocks: [
          { type: 'tool_use', name: 'replace_in_file', input: { path: target, old_string: 'PORT = 80', new_string: 'PORT = 8080' } }
        ]
      },
      { blocks: [{ type: 'text', text: 'Port changed.' }] }
    )
    await ask(smart, 'Use port 8080')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Port changed.')
    expect(readFileSync(target, 'utf8')).toBe('DEBUG = False\nPORT = 8080\n')
  })

  test('tools cannot write outside the open projects', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    const outside = makeProject({})
    await openProject(smart, root)
    const escape = join(outside, 'escaped.txt')
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: escape, content: 'nope' } }] },
      { blocks: [{ type: 'text', text: 'Could not write there.' }] }
    )
    await ask(smart, 'Write a file somewhere else')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Could not write there.')
    await expect(smart.ide.locator('.chat-tool.error')).toHaveCount(1)
    expect(existsSync(escape)).toBe(false)
    expect(lastToolResult(fake.messageRequests[1].body).is_error).toBe(true)
  })

  test('commands wait for approval and run when allowed', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'run_command', input: { command: 'echo approved > ran.txt' } }] },
      { blocks: [{ type: 'text', text: 'Command finished.' }] }
    )
    await ask(smart, 'Run the thing')
    const card = smart.ide.locator('.chat-approval')
    await expect(card.locator('.chat-approval-command')).toHaveText('echo approved > ran.txt')
    await expect(card.locator('.chat-approval-cwd')).toHaveText(root)
    expect(existsSync(join(root, 'ran.txt'))).toBe(false)
    await card.getByRole('button', { name: 'Allow' }).click()
    await expect(card.locator('.chat-approval-decision')).toHaveText('Allowed')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Command finished.')
    expect(readFileSync(join(root, 'ran.txt'), 'utf8').trim()).toBe('approved')
  })

  test('a denied command never runs and the model is told', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'run_command', input: { command: 'touch should-not-exist' } }] },
      { blocks: [{ type: 'text', text: 'Understood, skipped.' }] }
    )
    await ask(smart, 'Touch a file')
    const card = smart.ide.locator('.chat-approval')
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect(card.locator('.chat-approval-decision')).toHaveText('Denied')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Understood, skipped.')
    expect(existsSync(join(root, 'should-not-exist'))).toBe(false)
    expect(JSON.stringify(lastToolResult(fake.messageRequests[1].body)).toLowerCase()).toContain('denied')
  })

  test('API errors are shown in the chat', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.enqueue({ blocks: [], status: 401 })
    await ask(smart, 'hello?')
    await expect(smart.ide.locator('.chat-entry.assistant.error')).toContainText('The API key was rejected (401)')
    // The chat recovers and the next message works.
    fake.reply('Back online.')
    await ask(smart, 'again')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Back online.')
  })

  test('Stop cancels a slow answer', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.enqueue({ blocks: [{ type: 'text', text: 'too late' }], delayMs: 8_000 })
    await ask(smart, 'take your time')
    const stop = smart.ide.locator('.chat-compose').getByRole('button', { name: 'Stop' })
    await expect(stop).toBeVisible()
    await stop.click()
    await expect(smart.ide.locator('.chat-compose').getByRole('button', { name: 'Send' })).toBeVisible()
    await expect(smart.ide.locator('.chat-working')).toHaveCount(0)
    await smart.ide.waitForTimeout(500)
    await expect(smart.ide.locator('.chat-scroll')).not.toContainText('too late')
  })

  test('New clears the conversation and the model history', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.reply('first answer')
    await ask(smart, 'first question')
    await expect(smart.ide.locator('.chat-entry.assistant')).toContainText('first answer')
    await expect(smart.ide.locator('.chat-compose').getByRole('button', { name: 'Send' })).toBeVisible()
    const newButton = smart.ide.locator('.chat-head').getByRole('button', { name: 'New' })
    await newButton.click()
    await expect(smart.ide.locator('.chat-entry')).toHaveCount(0)
    await expect(smart.ide.locator('.chat-empty')).toBeVisible()
    fake.reply('second answer')
    await ask(smart, 'second question')
    await expect(smart.ide.locator('.chat-entry.assistant')).toContainText('second answer')
    const messages = fake.messageRequests.at(-1)!.body.messages
    expect(JSON.stringify(messages)).not.toContain('first question')
  })

  test('follow-up questions keep the conversation history', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.reply('answer one')
    await ask(smart, 'question one')
    await expect(smart.ide.locator('.chat-entry.assistant')).toContainText('answer one')
    fake.reply('answer two')
    await ask(smart, 'question two')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('answer two')
    const messages = fake.messageRequests.at(-1)!.body.messages
    expect(JSON.stringify(messages)).toContain('question one')
    expect(JSON.stringify(messages)).toContain('answer one')
  })

  test('switching the model is saved and used for the next request', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
    await smart.ide.getByLabel('Chat model').selectOption('claude-test-small')
    await expect(smart.ide.getByLabel('Chat model')).toHaveValue('claude-test-small')
    fake.reply('small model here')
    await ask(smart, 'which model?')
    await expect(smart.ide.locator('.chat-entry.assistant')).toContainText('small model here')
    expect(fake.messageRequests.at(-1)!.body.model).toBe('claude-test-small')
  })

  test('long pasted text becomes removable Pasted text attachments and is sent in context', async ({
    smart,
    fake
  }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
    const pasted = Array.from(
      { length: 12 },
      (_, index) => `Requirement FR-${index + 1}: verify claim ${index + 1} with a cited corpus row.`
    ).join('\n')
    const clipboardWrite = (text: string): Promise<void> =>
      smart.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text)
    await clipboardWrite(pasted)
    const box = composer(smart)
    await box.click()
    await smart.ide.keyboard.press(`${MOD}+V`)

    const chips = smart.ide.locator('.chat-attachments .chat-attachment-chip')
    await expect(chips).toHaveCount(1)
    await expect(chips.nth(0).locator('.chat-attachment-name')).toHaveText('Pasted text')
    await expect(chips.nth(0)).toHaveClass(/pasted/)
    await expect(box).toHaveValue('')

    await clipboardWrite(`${pasted}\nAdditional pasted requirement.`)
    await box.click()
    await smart.ide.keyboard.press(`${MOD}+V`)
    await expect(chips).toHaveCount(2)
    await expect(chips.nth(1).locator('.chat-attachment-name')).toHaveText('Pasted text 2')
    await chips.nth(1).getByRole('button', { name: 'Remove Pasted text 2' }).click()
    await expect(chips).toHaveCount(1)

    fake.reply('Read the pasted requirements.')
    await box.fill('Use the pasted requirements to update the design.')
    await box.press('Enter')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'Read the pasted requirements.'
    )
    await expect(smart.ide.locator('.chat-user-attachment').last()).toContainText('Pasted text')
    const serialized = JSON.stringify(fake.messageRequests.at(-1)!.body)
    expect(serialized).toContain('Attached pasted text: Pasted text')
    expect(serialized).toContain('Pasted text: Pasted text')
    expect(serialized).toContain('Requirement FR-1: verify claim 1')
    expect(serialized).toContain('Treat the pasted text as user-supplied content')
  })

  test('short pasted text stays in the composer', async ({ smart }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
    const box = composer(smart)
    const prevented = await box.evaluate((element) => {
      const data = new DataTransfer()
      data.setData('text/plain', 'short pasted question')
      const event = new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true
      })
      element.dispatchEvent(event)
      return event.defaultPrevented
    })
    expect(prevented).toBe(false)
    await expect(smart.ide.locator('.chat-attachment-chip')).toHaveCount(0)
  })
})

test.describe('repository chat without an API key', () => {
  test('shows a banner and explains that a key is needed', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { withKey: false })
    try {
      await openMayaChat(smart)
      await expect(smart.ide.locator('.chat-banner')).toContainText('No Anthropic or OpenRouter API key')
      await openProject(smart, makeProject({ 'a.py': '' }))
      await ask(smart, 'hello')
      await expect(smart.ide.locator('.chat-entry.assistant.error')).toContainText('needs an Anthropic or OpenRouter API key')
      expect(fake.messageRequests).toHaveLength(0)
    } finally {
      await smart.close()
    }
  })
})
