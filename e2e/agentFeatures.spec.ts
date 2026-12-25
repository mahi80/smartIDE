import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, test, userDataDir, type SmartIde, openMayaChat, closeMayaPanel } from './support/app'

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

function toolResultText(result: any): string {
  if (!result) return ''
  if (typeof result.content === 'string') return result.content
  if (Array.isArray(result.content)) {
    return result.content.map((block: any) => (block?.type === 'text' ? block.text : '')).join('\n')
  }
  return ''
}

function userText(body: any): string {
  const messages: any[] = body.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    if (typeof message.content === 'string') return message.content
    if (Array.isArray(message.content)) {
      const text = message.content
        .map((block: any) => (block?.type === 'text' ? block.text : ''))
        .join('\n')
      if (text) return text
    }
  }
  return ''
}

test.describe('slash commands — modes', () => {
  test('/goal, /grill-me and /browser change the system prompt and tool set', async ({ smart, fake }) => {
    const root = makeProject({ 'main.py': 'print("hi")\n' })
    await openProject(smart, root)
    const { ide } = smart

    fake.reply('Goal finished.')
    await ask(smart, '/goal Finish the release checklist')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Goal finished.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    let body = fake.messageRequests.at(-1)!.body
    expect(body.system).toContain('Goal mode (/goal) is active.')
    expect(body.system).toContain('Treat the user message as an objective to finish')
    expect(userText(body)).toContain('Finish the release checklist')
    expect(userText(body)).not.toContain('/goal')
    expect(body.tools.map((tool: any) => tool.name)).toEqual(expect.arrayContaining(['write_file', 'delegate_subagent']))

    fake.reply('What is the deadline?')
    await ask(smart, '/grill-me Interview me before changing the API')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('What is the deadline?')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    body = fake.messageRequests.at(-1)!.body
    expect(body.system).toContain('Interview mode (/grill-me) is active.')
    expect(body.system).toContain('Do not write code, edit files or run tools in this turn.')
    expect(body.tools).toBeUndefined()
    expect(userText(body)).toContain('Interview me before changing the API')

    fake.reply('Browser mode is ready.')
    await ask(smart, '/browser Inspect the local status page')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Browser mode is ready.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    body = fake.messageRequests.at(-1)!.body
    expect(body.system).toContain('Browser mode (/browser) is active.')
    expect(body.tools.map((tool: any) => tool.name)).toEqual(
      expect.arrayContaining(['browser_open', 'browser_read', 'browser_snapshot', 'write_file'])
    )
    expect(userText(body)).toContain('Inspect the local status page')

    // Empty arguments return the usage line without calling the model.
    const before = fake.messageRequests.length
    await ask(smart, '/goal')
    await expect(ide.locator('.chat-entry.assistant.error').last()).toContainText('Usage: /goal <objective>')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    expect(fake.messageRequests).toHaveLength(before)
  })
})

test.describe('slash commands — /btw side questions', () => {
  test('keeps side questions in their own tab and out of the main history', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': 'x = 1\n' }))
    const { ide } = smart

    fake.reply('Main answer one.')
    await ask(smart, 'Explain a.py')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Main answer one.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)

    fake.reply('Side answer one.')
    await ask(smart, '/btw What does the variable x hold?')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Side answer one.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)

    const tabs = ide.getByRole('tablist', { name: 'Side questions' })
    await expect(tabs).toBeVisible()
    await expect(tabs.getByRole('tab', { name: 'Main chat' })).toHaveAttribute('aria-selected', 'false')
    const sideTab = tabs.getByRole('tab', { name: /What does the variable x hold\?/ })
    await expect(sideTab).toHaveAttribute('aria-selected', 'true')
    await expect(ide.locator('.chat-user-bubble')).toHaveText('What does the variable x hold?')
    await expect(ide.locator('.chat-entry.assistant')).toHaveText(['Side answer one.'])
    const btwBody = fake.messageRequests.at(-1)!.body
    expect(btwBody.system).toContain('This is a quick side question (/btw).')
    expect(btwBody.system).toContain('Do not edit files, run commands, start plans or orchestrate agents.')
    expect(btwBody.tools).toBeUndefined()
    expect(userText(btwBody)).toContain('What does the variable x hold?')

    // A follow-up while the side tab is active stays in that tab.
    fake.reply('Side answer two.')
    await ask(smart, 'And where is it used?')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Side answer two.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    const followBody = fake.messageRequests.at(-1)!.body
    expect(followBody.system).toContain('This is a quick side question (/btw).')
    expect(userText(followBody)).toContain('And where is it used?')
    expect(await ide.locator('.chat-user-bubble').allTextContents()).toEqual([
      'What does the variable x hold?',
      'And where is it used?'
    ])

    // Back to the main chat: the transcript is unchanged and the side question never entered its history.
    await tabs.getByRole('tab', { name: 'Main chat' }).click()
    await expect(ide.locator('.chat-user-bubble')).toHaveText('Explain a.py')
    await expect(ide.locator('.chat-entry.assistant')).toHaveText(['Main answer one.'])
    await expect(ide.locator('.chat-scroll')).not.toContainText('Side answer')

    fake.reply('Main answer two.')
    await ask(smart, 'Follow-up about a.py')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Main answer two.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    const mainBody = fake.messageRequests.at(-1)!.body
    expect(mainBody.system).not.toContain('quick side question')
    const serialized = JSON.stringify(mainBody.messages)
    expect(serialized).toContain('Explain a.py')
    expect(serialized).toContain('Main answer one.')
    expect(serialized).not.toContain('What does the variable x hold?')
    expect(serialized).not.toContain('Side answer')

    // Closing the side tab removes the tab strip and returns to the main chat.
    await tabs.getByRole('tab', { name: /What does the variable x hold\?/ }).click()
    await ide.getByRole('button', { name: 'Close side question' }).click()
    await expect(ide.getByRole('tablist', { name: 'Side questions' })).toHaveCount(0)
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Main answer two.')
  })
})

test.describe('slash commands — /schedule', () => {
  test('validates arguments and creates automations that show up in Hub', async ({ smart, fake }) => {
    const { ide } = smart

    // Without a project the composer refuses before anything reaches main.
    await ask(smart, '/schedule every 2h Review the docs')
    await expect(ide.locator('.chat-note').last()).toContainText('Open a project folder first.')
    expect(fake.messageRequests).toHaveLength(0)

    const root = makeProject({ 'README.md': '# Demo\n' })
    await openProject(smart, root)

    await ask(smart, '/schedule')
    await expect(ide.locator('.chat-entry.assistant.error').last()).toContainText('Use /schedule every <30m|2h|1d> <task>')
    await ask(smart, '/schedule every 0m Rebuild the docs site')
    await expect(ide.locator('.chat-entry.assistant.error').last()).toContainText('"0m" is not a duration between 1 minute and 7 days.')
    await ask(smart, '/schedule daily 25:00 Run the nightly report')
    await expect(ide.locator('.chat-entry.assistant.error').last()).toContainText('Daily time must be HH:MM in 24-hour time.')
    await ask(smart, '/schedule every 2h hi')
    await expect(ide.locator('.chat-entry.assistant.error').last()).toContainText('Describe the scheduled task in at least 8 characters.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    expect(fake.messageRequests).toHaveLength(0)

    const automationFile = join(userDataDir(smart.home), 'automations.json')
    const files = (): any[] => {
      if (!existsSync(automationFile)) return []
      try {
        return JSON.parse(readFileSync(automationFile, 'utf8')) as any[]
      } catch {
        return []
      }
    }
    expect(files()).toHaveLength(0)

    await ask(smart, '/schedule every 2h Review the docs')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText(
      'Scheduled "Review the docs" Every 2 hours. Manage it in Hub > Automations.'
    )
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect.poll(() => files().length).toBe(1)

    await ask(smart, '/schedule daily 09:00 Run the nightly report')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText(
      'Scheduled "Run the nightly report" Daily at 09:00. Manage it in Hub > Automations.'
    )
    await expect.poll(() => files().length).toBe(2)

    const startedAt = Date.now()
    await ask(smart, '/schedule in 30m Check the deployment status')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText(
      'Scheduled "Check the deployment status" Once at '
    )
    await expect.poll(() => files().length).toBe(3)
    expect(fake.messageRequests).toHaveLength(0)

    const records = files()
    const byName = (name: string) => records.find((record) => record.name === name)
    expect(byName('Review the docs')).toMatchObject({
      prompt: 'Review the docs',
      root,
      enabled: true,
      schedule: { kind: 'interval', everyMinutes: 120 }
    })
    expect(byName('Run the nightly report')).toMatchObject({
      prompt: 'Run the nightly report',
      root,
      enabled: true,
      schedule: { kind: 'daily', time: '09:00' }
    })
    const once = byName('Check the deployment status')
    expect(once).toMatchObject({
      prompt: 'Check the deployment status',
      root,
      enabled: true,
      schedule: { kind: 'once' }
    })
    expect(once.schedule.at).toBeGreaterThanOrEqual(startedAt + 30 * 60_000 - 1000)
    expect(once.schedule.at).toBeLessThanOrEqual(Date.now() + 30 * 60_000 + 1000)

    // Hub > Automations lists the scheduled tasks.
    await closeMayaPanel(smart)
    await ide.locator('.ide-actions').getByRole('button', { name: 'Hub', exact: true }).click()
    const hub = ide.locator('.hub-sheet')
    await expect(hub).toBeVisible()
    await hub.locator('.hub-tabs').getByRole('button', { name: 'Automations', exact: true }).click()
    const section = hub.locator('.hub-section').filter({ hasText: /^Automations/ })
    await expect(section.locator('.hub-card').filter({ hasText: 'Review the docs' })).toContainText('Every 2 hours')
    await expect(section.locator('.hub-card').filter({ hasText: 'Run the nightly report' })).toContainText('Daily at 09:00')
    await expect(section.locator('.hub-card').filter({ hasText: 'Check the deployment status' })).toContainText('Once at')
  })
})

const HOOK_SCRIPT = [
  "const fs = require('node:fs')",
  'const [logFile, mode] = process.argv.slice(2)',
  "let raw = ''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data', (chunk) => { raw += chunk })",
  "process.stdin.on('end', () => {",
  '  let payload = {}',
  "  try { payload = JSON.parse(raw || '{}') } catch (error) { payload = { parseError: String(error) } }",
  '  fs.appendFileSync(',
  '    logFile,',
  '    JSON.stringify({',
  '      mode,',
  '      payload,',
  '      env: {',
  "        event: process.env.SMARTIDE_HOOK_EVENT || '',",
  "        id: process.env.SMARTIDE_HOOK_ID || '',",
  "        tool: process.env.SMARTIDE_HOOK_TOOL || '',",
  '        cwd: process.cwd()',
  '      }',
  "    }) + '\\n'",
  '  )',
  '  const reply = (text, code) => {',
  '    if (text) process.stdout.write(text, () => process.exit(code))',
  '    else process.exit(code)',
  '  }',
  "  if (mode === 'note-pre') reply(JSON.stringify({ hookSpecificOutput: { additionalContext: 'Pre hook note: keep edits small.' } }), 0)",
  "  else if (mode === 'block-read') process.stderr.write('No reading files via hooks.', () => process.exit(2))",
  "  else if (mode === 'json-block') reply(JSON.stringify({ decision: 'block', reason: 'Searching is disabled by policy.' }), 0)",
  "  else if (mode === 'feedback-post') reply('Run the formatter after edits.', 2)",
  "  else if (mode === 'note-post') reply(JSON.stringify({ systemMessage: 'Post note: workspace clean.' }), 0)",
  "  else if (mode === 'block-all') reply('', 2)",
  "  else reply('', 0)",
  '})',
  ''
].join('\n')

test.describe('hooks', () => {
  test('pre hooks can annotate or block tools and post hooks can add notes or feedback', async ({ smart, fake }) => {
    const root = makeProject({
      'hook.js': HOOK_SCRIPT,
      'src/app.txt': 'hello from app\n'
    })
    await openProject(smart, root)
    const { ide } = smart
    const hookScript = join(root, 'hook.js')
    const hookLog = join(smart.home, 'hook-log.jsonl')
    const hookCommand = (mode: string): string => `node ${JSON.stringify(hookScript)} ${JSON.stringify(hookLog)} ${mode}`
    const hooksFile = join(userDataDir(smart.home), 'hooks.json')
    writeFileSync(
      hooksFile,
      JSON.stringify(
        {
          hooks: [
            { id: 'pre-write', event: 'preToolUse', matcher: 'write_file', command: hookCommand('note-pre') },
            { id: 'pre-read', event: 'preToolUse', matcher: 'read_*', command: hookCommand('block-read') },
            { id: 'pre-search', event: 'preToolUse', matcher: 'search_*', command: hookCommand('json-block') },
            { id: 'post-write', event: 'postToolUse', matcher: 'write_file', command: hookCommand('feedback-post') },
            { id: 'post-list', event: 'postToolUse', matcher: 'list_files', command: hookCommand('note-post') },
            { id: 'pre-disabled', event: 'preToolUse', matcher: '*', command: hookCommand('block-all'), enabled: false }
          ]
        },
        null,
        2
      )
    )

    const notePath = join(root, 'note.txt')
    const appPath = join(root, 'src', 'app.txt')
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: notePath, content: 'hello hooks\n' } }] },
      { blocks: [{ type: 'text', text: 'Note created.' }] },
      { blocks: [{ type: 'tool_use', name: 'read_file', input: { path: appPath } }] },
      { blocks: [{ type: 'text', text: 'I could not read the file.' }] },
      { blocks: [{ type: 'tool_use', name: 'search_files', input: { query: 'hello' } }] },
      { blocks: [{ type: 'text', text: 'Search was blocked.' }] },
      { blocks: [{ type: 'tool_use', name: 'list_files', input: {} }] },
      { blocks: [{ type: 'text', text: 'Listed the project.' }] }
    )

    // 1. write_file: pre note and post feedback are appended to the tool result; the write still happens.
    await ask(smart, 'Create note.txt')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Note created.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    expect(readFileSync(notePath, 'utf8')).toBe('hello hooks\n')
    await expect(ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Write .*note\.txt/)
    await expect(ide.locator('.chat-tool.done .chat-tool-detail')).toHaveText('created')
    const writeResult = lastToolResult(fake.messageRequests[1].body)
    expect(writeResult.is_error).toBeFalsy()
    expect(toolResultText(writeResult)).toContain('Created note.txt (12 bytes).')
    expect(toolResultText(writeResult)).toContain('Pre hook note: keep edits small.')
    expect(toolResultText(writeResult)).toContain('Hook feedback: Run the formatter after edits.')

    // 2. read_file: an exit-2 pre hook blocks the tool before it runs.
    await ask(smart, 'Read app.txt')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('I could not read the file.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(ide.locator('.chat-tool.error')).toHaveCount(1)
    await expect(ide.locator('.chat-tool.error .chat-tool-detail')).toHaveText('blocked by hook')
    const readResult = lastToolResult(fake.messageRequests[3].body)
    expect(readResult.is_error).toBe(true)
    expect(toolResultText(readResult)).toContain('Blocked by pre-tool hook: No reading files via hooks.')
    expect(toolResultText(readResult)).not.toContain('hello from app')

    // 3. search_files: a JSON decision block also stops the tool.
    await ask(smart, 'Search for hello')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Search was blocked.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(ide.locator('.chat-tool.error')).toHaveCount(2)
    const searchResult = lastToolResult(fake.messageRequests[5].body)
    expect(searchResult.is_error).toBe(true)
    expect(toolResultText(searchResult)).toContain('Blocked by pre-tool hook: Searching is disabled by policy.')

    // 4. list_files: a post hook systemMessage is appended to the tool result.
    await ask(smart, 'List files')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Listed the project.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(ide.locator('.chat-tool.done')).toHaveCount(2)
    const listResult = lastToolResult(fake.messageRequests[7].body)
    expect(listResult.is_error).toBeFalsy()
    expect(toolResultText(listResult)).toContain('Post note: workspace clean.')

    // The hooks received the documented payloads, environment and working directory.
    const entries: any[] = readFileSync(hookLog, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(entries.map((entry) => entry.mode)).toEqual(['note-pre', 'feedback-post', 'block-read', 'json-block', 'note-post'])
    expect(entries.some((entry) => entry.mode === 'block-all' || entry.env.id === 'pre-disabled')).toBe(false)
    const samePath = (actual: string, expected: string): boolean =>
      actual.toLowerCase().replace(/\\/g, '/') === expected.toLowerCase().replace(/\\/g, '/')

    expect(entries[0].payload).toMatchObject({
      hook_event_name: 'preToolUse',
      tool_name: 'write_file',
      tool_input: { path: notePath, content: 'hello hooks\n' },
      cwd: root
    })
    expect(entries[0].env).toMatchObject({ event: 'preToolUse', id: 'pre-write', tool: 'write_file' })
    expect(samePath(entries[0].env.cwd, root)).toBe(true)

    expect(entries[1].payload).toMatchObject({
      hook_event_name: 'postToolUse',
      tool_name: 'write_file',
      tool_input: { path: notePath, content: 'hello hooks\n' },
      tool_response: { summary: 'created', is_error: false },
      cwd: root
    })
    expect(entries[1].payload.tool_response.text).toContain('Created note.txt')
    expect(entries[1].env).toMatchObject({ event: 'postToolUse', id: 'post-write', tool: 'write_file' })

    expect(entries[2].payload).toMatchObject({
      hook_event_name: 'preToolUse',
      tool_name: 'read_file',
      tool_input: { path: appPath },
      cwd: root
    })
    expect(entries[2].env).toMatchObject({ event: 'preToolUse', id: 'pre-read', tool: 'read_file' })

    expect(entries[3].payload).toMatchObject({
      hook_event_name: 'preToolUse',
      tool_name: 'search_files',
      tool_input: { query: 'hello' }
    })
    expect(entries[3].env).toMatchObject({ event: 'preToolUse', id: 'pre-search', tool: 'search_files' })

    expect(entries[4].payload).toMatchObject({
      hook_event_name: 'postToolUse',
      tool_name: 'list_files',
      tool_response: { is_error: false }
    })
    expect(entries[4].env).toMatchObject({ event: 'postToolUse', id: 'post-list', tool: 'list_files' })
  })
})

test.describe('dynamic subagents', () => {
  test('delegate_subagent runs an isolated child with its role and returns the answer', async ({ smart, fake }) => {
    const root = makeProject({ 'src/calc.py': 'def mul(a, b):\n    return a * b\n' })
    await openProject(smart, root)
    const { ide } = smart
    const brief = 'Review src/calc.py for correctness bugs and report findings with file paths.'
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'delegate_subagent', input: { subagent: 'code-reviewer', task: brief } }] },
      { blocks: [{ type: 'text', text: 'Review result: mul looks correct.' }] },
      { blocks: [{ type: 'text', text: 'Delegation complete: mul looks correct.' }] }
    )

    await ask(smart, 'Have a reviewer check calc.py')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Delegation complete: mul looks correct.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(ide.locator('.chat-tool.done .chat-tool-label')).toContainText(/Delegate code-reviewer/)
    await expect(ide.locator('.chat-tool.done .chat-tool-detail')).toHaveText('Code Reviewer')

    const requests = fake.messageRequests
    expect(requests).toHaveLength(3)
    const parent = requests[0].body
    expect(parent.system).toContain('Dynamic subagents: you can call delegate_subagent')
    expect(parent.system).toContain('- code-reviewer: Reviews changes for correctness')
    expect(parent.system).toContain('- debugger: Finds root causes')
    expect(parent.tools.map((tool: any) => tool.name)).toContain('delegate_subagent')

    const child = requests[1].body
    expect(child.system).toContain('## Subagent role: Code Reviewer')
    expect(child.system).toContain('Act as a strict code reviewer.')
    expect(child.system).not.toContain('Dynamic subagents: you can call delegate_subagent')
    const childTools = child.tools.map((tool: any) => tool.name)
    expect(childTools).not.toContain('delegate_subagent')
    expect(childTools).not.toContain('create_plan')
    expect(childTools).toContain('read_file')
    expect(userText(child)).toContain(brief)
    expect(userText(child)).toContain(root)
    expect(JSON.stringify(child.messages)).not.toContain('Have a reviewer check calc.py')

    const final = requests[2].body
    const result = lastToolResult(final)
    expect(result.is_error).toBeFalsy()
    expect(toolResultText(result)).toContain('Review result: mul looks correct.')
    expect(final.system).toContain('Dynamic subagents: you can call delegate_subagent')
  })

  test('reports unknown subagents and short task briefs as tool errors', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': 'x = 1\n' }))
    const { ide } = smart
    fake.enqueue(
      {
        blocks: [
          {
            type: 'tool_use',
            name: 'delegate_subagent',
            input: { subagent: 'ghost', task: 'Review the repository for issues.' }
          }
        ]
      },
      { blocks: [{ type: 'tool_use', name: 'delegate_subagent', input: { subagent: 'debugger', task: 'fix' } }] },
      { blocks: [{ type: 'text', text: 'Both delegations failed.' }] }
    )

    await ask(smart, 'Delegate these tasks')
    await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Both delegations failed.')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    await expect(ide.locator('.chat-tool.error')).toHaveCount(2)

    const requests = fake.messageRequests
    expect(requests).toHaveLength(3)
    const unknownResult = lastToolResult(requests[1].body)
    expect(unknownResult.is_error).toBe(true)
    expect(toolResultText(unknownResult)).toContain(
      'Unknown subagent "ghost". Available: code-reviewer, test-engineer, security-auditor, docs-writer, debugger.'
    )
    const shortResult = lastToolResult(requests[2].body)
    expect(shortResult.is_error).toBe(true)
    expect(toolResultText(shortResult)).toContain('Give the subagent a complete task brief (at least 8 characters).')
    // No child agent request was made for either invalid delegation.
    expect(
      requests.every(
        (request) => typeof request.body.system === 'string' && !request.body.system.includes('## Subagent role:')
      )
    ).toBe(true)
  })
})

test.describe('browser tools', () => {
  test('opens a local page, reads it, snapshots tabs and rejects bad schemes and denied hosts', async ({ fake }) => {
    const home = mkdtempSync(join(tmpdir(), 'smartide-e2e-agent-'))
    const root = makeProject({ 'index.html': '<h1>local</h1>\n' })
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>SmartIDE Local Page</title></head>' +
          '<body><h1>Hello from the local server</h1><p>Build status: passing</p></body></html>'
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/status`
    let smart: SmartIde | null = null
    try {
      for (const dir of ['.config', 'AppData/Roaming', 'AppData/Local', 'userData/browser']) {
        mkdirSync(join(home, dir), { recursive: true })
      }
      writeFileSync(join(home, 'userData', 'settings.json'), JSON.stringify({ provider: 'anthropic', model: 'claude-test-large' }))
      writeFileSync(
        join(home, 'userData', 'browser', 'rules.json'),
        JSON.stringify({ allow: [], deny: ['blocked.example.com'] })
      )
      smart = await launchSmartIde(fake, { home })
      await openProject(smart, root)
      const { ide } = smart
      fake.enqueue(
        { blocks: [{ type: 'tool_use', name: 'browser_open', input: { url: pageUrl } }] },
        { blocks: [{ type: 'tool_use', name: 'browser_open', input: { url: 'file:///C:/Windows/win.ini' } }] },
        { blocks: [{ type: 'tool_use', name: 'browser_open', input: { url: 'https://blocked.example.com/' } }] },
        { blocks: [{ type: 'tool_use', name: 'browser_read', input: {} }] },
        { blocks: [{ type: 'tool_use', name: 'browser_snapshot', input: {} }] },
        { blocks: [{ type: 'text', text: 'Browser checks finished.' }] }
      )

      await ask(smart, '/browser Verify the local status page')
      await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Browser checks finished.', {
        timeout: 30_000
      })
      await expect(ide.locator('.chat-working')).toHaveCount(0)
      await expect(ide.locator('.chat-tool.done')).toHaveCount(3)
      await expect(ide.locator('.chat-tool.error')).toHaveCount(2)

      const requests = fake.messageRequests
      expect(requests).toHaveLength(6)
      expect(requests[0].body.system).toContain('Browser mode (/browser) is active.')
      expect(requests[0].body.tools.map((tool: any) => tool.name)).toEqual(
        expect.arrayContaining(['browser_open', 'browser_read', 'browser_snapshot'])
      )
      expect(userText(requests[0].body)).toContain('Verify the local status page')

      const opened = lastToolResult(requests[1].body)
      expect(opened.is_error).toBeFalsy()
      expect(toolResultText(opened)).toContain(`Opened ${pageUrl} (SmartIDE Local Page)`)
      expect(toolResultText(opened)).toContain('Hello from the local server')
      expect(toolResultText(opened)).toContain('Build status: passing')

      const badScheme = lastToolResult(requests[2].body)
      expect(badScheme.is_error).toBe(true)
      expect(toolResultText(badScheme)).toContain('Only http and https URLs can be opened in the browser panel.')

      const denied = lastToolResult(requests[3].body)
      expect(denied.is_error).toBe(true)
      expect(toolResultText(denied)).toContain('blocked.example.com is blocked by your deny list.')

      const readBack = lastToolResult(requests[4].body)
      expect(readBack.is_error).toBeFalsy()
      expect(toolResultText(readBack)).toContain(`Page ${pageUrl} (SmartIDE Local Page)`)
      expect(toolResultText(readBack)).toContain('Hello from the local server')

      const snapshot = JSON.parse(toolResultText(lastToolResult(requests[5].body)))
      expect(Array.isArray(snapshot.tabs)).toBe(true)
      expect(snapshot.tabs.length).toBeGreaterThanOrEqual(1)
      expect(snapshot.tabs[0].url).toBe(pageUrl)
      expect(snapshot.activeTabId).toBe(snapshot.tabs[0].id)
      expect(snapshot.rules.deny).toContain('blocked.example.com')
      expect(snapshot.blocked?.url ?? '').toContain('blocked.example.com')
    } finally {
      await smart?.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})

test('pair-programming protocol is part of the normal chat system prompt', async ({ smart, fake }) => {
  await openProject(smart, makeProject({ 'main.py': 'print("hi")\n' }))
  const { ide } = smart

  fake.reply('Ready. Run /baseline first.')
  await ask(smart, '/baseline')
  await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Ready. Run /baseline first.')
  await expect(ide.locator('.chat-working')).toHaveCount(0)
  const body = fake.messageRequests.at(-1)!.body
  expect(body.system).toContain('Standing working agreement: pair-programming protocol')
  expect(body.system).toContain('ROLE: Senior backend pair-programmer in a live coding interview.')
  expect(body.system).toContain('### /baseline')
  expect(body.system).toContain('### /build <step N>')
  expect(body.system).toContain('QUALITY GATE')
  const user = userText(body)
  expect(user).toContain('pair-programming protocol in the system prompt is in force')
  expect(user).not.toContain('Mode for this request: E (explain)')

  // Side questions keep their own short prompt.
  fake.reply('Side answer.')
  await ask(smart, '/btw what does main.py print?')
  await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Side answer.')
  await expect(ide.locator('.chat-working')).toHaveCount(0)
  const btwBody = fake.messageRequests.at(-1)!.body
  expect(btwBody.system).toContain('This is a quick side question (/btw).')
  expect(btwBody.system).not.toContain('Senior backend pair-programmer in a live coding interview.')

  // Autonomous goal mode keeps its own prompt without the protocol.
  await ide.getByRole('tablist', { name: 'Side questions' }).getByRole('tab', { name: 'Main chat' }).click()
  fake.reply('Goal finished.')
  await ask(smart, '/goal Finish the release checklist')
  await expect(ide.locator('.chat-entry.assistant').last()).toContainText('Goal finished.')
  await expect(ide.locator('.chat-working')).toHaveCount(0)
  const goalBody = fake.messageRequests.at(-1)!.body
  expect(goalBody.system).toContain('Goal mode (/goal) is active.')
  expect(goalBody.system).not.toContain('Senior backend pair-programmer in a live coding interview.')
})
