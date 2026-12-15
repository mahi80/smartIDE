import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, test, type SmartIde } from './support/app'

function composer(smart: SmartIde) {
  return smart.ide.locator('.chat-compose textarea')
}

async function ask(smart: SmartIde, text: string): Promise<void> {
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
    expect(JSON.stringify(request.messages[0])).toContain(root)
    const toolNames = request.tools.map((tool: any) => tool.name)
    expect(toolNames).toEqual(expect.arrayContaining(['list_files', 'read_file', 'write_file', 'run_command']))
  })

  test('Shift+Enter adds a newline instead of sending', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await composer(smart).fill('line one')
    await composer(smart).press('Shift+Enter')
    await composer(smart).type('line two')
    await expect(composer(smart)).toHaveValue('line one\nline two')
    expect(fake.messageRequests).toHaveLength(0)
  })

  test('mode buttons change the composer prompt', async ({ smart }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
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
    const card = ide.locator('.chat-approval')
    await expect(card.locator('.chat-approval-title')).toHaveText('Apply this edit?')
    await expect(card.locator('.chat-approval-command')).toHaveText('Edit greet.py')
    await expect(card.locator('.chat-approval-diff')).toHaveText('- print("hi")\n+ print("hello, world")')
    expect(readFileSync(target, 'utf8')).toBe('print("hi")\n')
    await card.getByRole('button', { name: 'Allow' }).click()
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
    await smart.ide.locator('.chat-approval').getByRole('button', { name: 'Allow' }).click()
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Port changed.')
    expect(readFileSync(target, 'utf8')).toBe('DEBUG = False\nPORT = 8080\n')
  })

  test('a denied edit leaves the file untouched and the model is told', async ({ smart, fake }) => {
    const root = makeProject({ 'cfg.py': 'PORT = 80\n' })
    await openProject(smart, root)
    const target = join(root, 'cfg.py')
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: target, content: 'PORT = 1\n' } }] },
      { blocks: [{ type: 'text', text: 'Left it alone.' }] }
    )
    await ask(smart, 'Change the port')
    const card = smart.ide.locator('.chat-approval')
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect(card.locator('.chat-approval-decision')).toHaveText('Denied')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Left it alone.')
    expect(readFileSync(target, 'utf8')).toBe('PORT = 80\n')
    expect(lastToolResult(fake.messageRequests[1].body).is_error).toBe(true)
  })

  test('tools cannot read or write inside .git', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' }, { git: true })
    await openProject(smart, root)
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    // A cloned repo can carry a symlink into its own .git folder.
    symlinkSync(join(root, '.git', 'hooks'), join(root, 'hooks'))
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: '.git/hooks/pre-commit', content: 'echo pwned' } }] },
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'hooks/pre-commit', content: 'echo pwned' } }] },
      { blocks: [{ type: 'text', text: 'That is off limits.' }] }
    )
    await ask(smart, 'Add a commit hook')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('That is off limits.')
    await expect(smart.ide.locator('.chat-approval')).toHaveCount(0)
    expect(existsSync(hook)).toBe(false)
    expect(JSON.stringify(lastToolResult(fake.messageRequests[1].body))).toContain('.git')
    expect(JSON.stringify(lastToolResult(fake.messageRequests[2].body))).toContain('.git')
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
    const newButton = smart.ide.locator('.chat-head').getByRole('button', { name: 'New' })
    // Declining the confirmation keeps the conversation.
    smart.ide.once('dialog', (dialog) => void dialog.dismiss())
    await newButton.click()
    await expect(smart.ide.locator('.chat-entry')).toHaveCount(2)
    smart.ide.once('dialog', (dialog) => void dialog.accept())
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
    await smart.ide.getByLabel('Chat model').selectOption('claude-test-small')
    await expect(smart.ide.getByLabel('Chat model')).toHaveValue('claude-test-small')
    fake.reply('small model here')
    await ask(smart, 'which model?')
    await expect(smart.ide.locator('.chat-entry.assistant')).toContainText('small model here')
    expect(fake.messageRequests.at(-1)!.body.model).toBe('claude-test-small')
  })
})

test.describe('repository chat without an API key', () => {
  test('shows a banner and explains that a key is needed', async ({ fake }) => {
    const smart = await launchSmartIde(fake, { withKey: false })
    try {
      await expect(smart.ide.locator('.chat-banner')).toContainText('No Anthropic API key')
      await openProject(smart, makeProject({ 'a.py': '' }))
      await ask(smart, 'hello')
      await expect(smart.ide.locator('.chat-entry.assistant.error')).toContainText('needs an Anthropic API key')
      expect(fake.messageRequests).toHaveLength(0)
    } finally {
      await smart.close()
    }
  })
})
