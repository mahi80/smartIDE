import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { editor, expect, makeProject, openProject, test, treeRow, userDataDir, type SmartIde, openMayaChat, closeMayaPanel } from './support/app'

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
  return Array.isArray(last?.content)
    ? last.content.find((block: any) => block.type === 'tool_result')
    : null
}

function toolResultText(result: any): string {
  if (!result) return ''
  if (typeof result.content === 'string') return result.content
  if (Array.isArray(result.content)) {
    return result.content.map((block: any) => (block?.type === 'text' ? block.text : '')).join('\n')
  }
  return ''
}

function tool(name: string, input: Record<string, unknown> = {}) {
  return { blocks: [{ type: 'tool_use' as const, name, input }] }
}

function reply(text: string) {
  return { blocks: [{ type: 'text' as const, text }] }
}

async function waitTurnDone(smart: SmartIde, text: string): Promise<void> {
  await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(text, {
    timeout: 30_000
  })
  await expect(smart.ide.locator('.chat-working')).toHaveCount(0)
}

test.describe('browser agent action loop and screenshot artifacts', () => {
  test('clicks, types, presses, selects, scrolls, downloads, inspects and screenshots a local page', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'index.html': '<h1>placeholder</h1>\n' })
    const pageHtml = [
      '<!doctype html><html><head><title>Actions Demo</title></head><body>',
      '<h1>Browser Actions Demo</h1>',
      '<input id="name" placeholder="Your name" />',
      '<select id="color"><option value="red">Red</option><option value="blue">Blue</option></select>',
      '<button id="greet">Say hello</button>',
      '<a id="dl" href="/download" download>Download report</a>',
      '<div id="result">Waiting</div>',
      '<div style="height:2400px">spacer</div>',
      '<script>',
      "document.getElementById('greet').addEventListener('click', function () {",
      "  var name = document.getElementById('name').value;",
      "  var color = document.getElementById('color').value;",
      "  document.getElementById('result').textContent = 'Hello ' + name + ' in ' + color;",
      "  console.log('greeting ' + name);",
      "  console.error('demo warning ' + color);",
      "  fetch('/api/ping?name=' + encodeURIComponent(name)).then(function (r) { return r.text(); }).catch(function () {});",
      '});',
      "document.getElementById('name').addEventListener('keydown', function (e) {",
      "  if (e.key === 'Enter') { document.getElementById('result').textContent = 'Enter key on ' + e.target.value; }",
      '});',
      '</script></body></html>'
    ].join('\n')
    const server = createServer((req, res) => {
      const url = req.url ?? '/'
      if (url.startsWith('/actions')) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(pageHtml)
      } else if (url.startsWith('/api/ping')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"ok":true}')
      } else if (url.startsWith('/download')) {
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-disposition': 'attachment; filename="report.txt"'
        })
        res.end('report body\n')
      } else {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const pageUrl = `${baseUrl}/actions`
    try {
      await openProject(smart, root)
      const { ide } = smart

      await ide.getByRole('button', { name: 'Browser', exact: true }).click()
      const panel = ide.locator('.ide-browser')
      await expect(panel).not.toHaveClass(/closed/)
      await panel.getByRole('button', { name: 'Recordings', exact: true }).click()
      await panel.getByRole('button', { name: '● Record', exact: true }).click()
      await expect(panel.getByRole('button', { name: /Stop/ })).toBeVisible()
      await panel.getByTitle('Close browser panel').click()
      await expect(panel).toHaveClass(/closed/)

      fake.enqueue(
        tool('browser_open', { url: pageUrl }),
        tool('browser_type', { selector: '#name', text: 'Ad' }),
        tool('browser_press', { key: 'a' }),
        tool('browser_press', { key: 'Enter' }),
        tool('browser_select', { selector: '#color', value: 'blue' }),
        tool('browser_click', { selector: '#greet' }),
        tool('browser_console', { limit: 20 }),
        tool('browser_network', { filter: '/api/ping' }),
        tool('browser_scroll', { direction: 'down', amount: 800 }),
        tool('browser_click', { selector: '#dl' }),
        tool('browser_downloads', { limit: 5 }),
        tool('browser_screenshot', {
          name: 'after-greet',
          caption: 'Actions demo after greeting Ada'
        }),
        reply('Browser action loop finished.')
      )

      await ask(smart, '/browser Exercise the local actions page')
      await waitTurnDone(smart, 'Browser action loop finished.')

      const requests = fake.messageRequests
      expect(requests).toHaveLength(13)
      expect(requests[0].body.tools.map((item: any) => item.name)).toEqual(
        expect.arrayContaining([
          'browser_open',
          'browser_click',
          'browser_type',
          'browser_press',
          'browser_scroll',
          'browser_select',
          'browser_downloads',
          'browser_console',
          'browser_network',
          'browser_screenshot'
        ])
      )
      expect(requests[0].body.system).toContain('browser_click')
      expect(requests[0].body.system).toContain('browser_screenshot')
      expect(toolResultText(lastToolResult(requests[1].body))).toContain(
        `Opened ${pageUrl} (Actions Demo)`
      )

      const typed = lastToolResult(requests[2].body)
      expect(typed.is_error).toBeFalsy()
      expect(toolResultText(typed)).toContain('Typed 2 character(s) into input#name')
      expect(toolResultText(typed)).not.toContain('Ada')

      const pressedKey = lastToolResult(requests[3].body)
      expect(pressedKey.is_error).toBeFalsy()
      expect(toolResultText(pressedKey)).toContain('Pressed a')

      const pressed = lastToolResult(requests[4].body)
      expect(pressed.is_error).toBeFalsy()
      expect(toolResultText(pressed)).toContain('Pressed Enter')
      expect(toolResultText(pressed)).toContain('Enter key on Ada')

      const selected = lastToolResult(requests[5].body)
      expect(selected.is_error).toBeFalsy()
      expect(toolResultText(selected)).toContain('Selected "Blue" (value=blue) in select#color')

      const clicked = lastToolResult(requests[6].body)
      expect(clicked.is_error).toBeFalsy()
      expect(toolResultText(clicked)).toContain('Clicked button#greet')
      expect(toolResultText(clicked)).toContain('Hello Ada in blue')

      const consoleOut = lastToolResult(requests[7].body)
      expect(consoleOut.is_error).toBeFalsy()
      expect(toolResultText(consoleOut)).toContain('greeting Ada')
      expect(toolResultText(consoleOut)).toContain('demo warning blue')

      const networkOut = lastToolResult(requests[8].body)
      expect(networkOut.is_error).toBeFalsy()
      const networkText = toolResultText(networkOut)
      expect(networkText).toContain('GET 200')
      expect(networkText).toContain('/api/ping?name=Ada')

      const scrolled = lastToolResult(requests[9].body)
      expect(scrolled.is_error).toBeFalsy()
      expect(toolResultText(scrolled)).toContain('Scrolled down 800px')
      expect(toolResultText(scrolled)).toContain('scrollY=800')
      expect(toolResultText(scrolled)).toContain('not at bottom')

      const downloadClick = lastToolResult(requests[10].body)
      expect(downloadClick.is_error).toBeFalsy()
      expect(toolResultText(downloadClick)).toContain('Clicked a#dl')
      expect(toolResultText(downloadClick)).toContain('Download: report.txt (completed)')

      const downloadsOut = toolResultText(lastToolResult(requests[11].body))
      expect(downloadsOut).toMatch(/report\.txt \[(completed|progressing)\]/)
      expect(downloadsOut).toContain('/download')

      const shotOut = lastToolResult(requests[12].body)
      expect(shotOut.is_error).toBeFalsy()
      const shotText = toolResultText(shotOut)
      const shotRel = shotText.match(/Saved screenshot (\S+\.png)/)?.[1] ?? ''
      expect(shotRel).toContain('.smartide/artifacts/screenshots/')
      const shotPath = join(root, shotRel)
      expect(existsSync(shotPath)).toBe(true)
      const png = readFileSync(shotPath)
      expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
      expect(shotText).toContain('Caption: Actions demo after greeting Ada')
      const metaPath = shotPath.replace(/\.png$/, '.json')
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      expect(meta.caption).toBe('Actions demo after greeting Ada')
      expect(meta.url).toBe(pageUrl)
      expect(meta.width).toBeGreaterThan(0)
      expect(meta.height).toBeGreaterThan(0)

      // Recording shows agent actions and the screenshot thumbnail.
      await closeMayaPanel(smart)
      await ide.getByRole('button', { name: 'Browser', exact: true }).click()
      await expect(panel).not.toHaveClass(/closed/)
      await panel.getByRole('button', { name: /Stop/ }).click()
      await expect(panel.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
      await panel.getByRole('button', { name: 'Open', exact: true }).first().click()
      await expect(panel.locator('.bw-event-kind.action').first()).toBeVisible()
      await expect(panel.locator('.bw-event-kind.screenshot').first()).toBeVisible()
      await expect(panel.locator('.bw-event-kind.download').first()).toBeVisible()
      await expect(panel.locator('.bw-event-detail').filter({ hasText: 'click' }).first()).toBeVisible()
      const thumb = panel.locator('.bw-event-thumb').first()
      await expect(thumb).toBeVisible()
      await expect
        .poll(() => thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0)
      await panel.getByTitle('Close browser panel').click()

      // Screenshot is a first-class artifact with caption in the Artifacts viewer.
      await ide.getByRole('button', { name: 'Artifacts', exact: true }).click()
      const artifacts = ide.locator('.artifacts-sheet')
      await artifacts
        .locator('.artifacts-filter')
        .filter({ hasText: 'Screenshots' })
        .click()
      const item = artifacts
        .locator('.artifacts-item')
        .filter({ hasText: 'Actions demo after greeting Ada' })
        .first()
      await expect(item).toBeVisible()
      await item.click()
      const image = artifacts.locator('.artifacts-image')
      await expect(image).toBeVisible()
      await expect
        .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0)
      await expect(artifacts.locator('.artifacts-image-caption')).toContainText(
        'Actions demo after greeting Ada'
      )
      await expect(artifacts.getByRole('button', { name: 'Open in editor' })).toHaveCount(0)
      await artifacts.getByRole('button', { name: 'Close', exact: true }).click()
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

test.describe('workspace checkpoints', () => {
  test('shows changed files per agent turn and restores an earlier whole-workspace checkpoint', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'app.txt': 'original\n',
      'keep.txt': 'stay\n'
    })
    await openProject(smart, root)
    const { ide } = smart

    fake.enqueue(
      tool('write_file', { path: 'app.txt', content: 'changed by agent\n' }),
      tool('write_file', { path: 'new.txt', content: 'added by agent\n' }),
      reply('First edits done.')
    )
    await ask(smart, 'First edits')
    await waitTurnDone(smart, 'First edits done.')
    await expect
      .poll(() =>
        ide.evaluate(
          (projectRoot) =>
            window.smartide.checkpoints
              .list([projectRoot])
              .then((list) => Boolean(list[0]?.finalizedAt)),
          root
        )
      )
      .toBe(true)

    fake.enqueue(
      tool('write_file', { path: 'app.txt', content: 'second change\n' }),
      tool('write_file', { path: 'new2.txt', content: 'second added file\n' }),
      reply('Second edits done.')
    )
    await ask(smart, 'Second edits')
    await waitTurnDone(smart, 'Second edits done.')
    await closeMayaPanel(smart)
    await expect
      .poll(() =>
        ide.evaluate(
          (projectRoot) =>
            window.smartide.checkpoints
              .list([projectRoot])
              .then((list) => list.length === 2 && list.every((item) => item.finalizedAt)),
          root
        )
      )
      .toBe(true)
    expect(readFileSync(join(root, 'app.txt'), 'utf8')).toBe('second change\n')
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('added by agent\n')
    expect(readFileSync(join(root, 'new2.txt'), 'utf8')).toBe('second added file\n')

    await treeRow(smart, 'app.txt').click()
    await expect(editor(smart)).toContainText('second change')
    await ide.getByRole('button', { name: 'Checkpoints', exact: true }).click()
    const sheet = ide.locator('.checkpoints-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.checkpoint-row')).toHaveCount(2)
    const first = sheet.locator('.checkpoint-row').filter({ hasText: 'First edits' }).first()
    await expect(first).toBeVisible()
    await expect(first).toContainText('app.txt')
    await expect(first).toContainText('new.txt')
    await expect(first.locator('.checkpoint-change-status.modified')).toHaveCount(1)
    await expect(first.locator('.checkpoint-change-status.added')).toHaveCount(1)
    const second = sheet.locator('.checkpoint-row').filter({ hasText: 'Second edits' }).first()
    await expect(second).toContainText('app.txt')
    await expect(second).toContainText('new2.txt')
    await expect(second).not.toContainText('new.txt')

    await first.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(first.locator('.checkpoint-confirm')).toBeVisible()
    await first.getByRole('button', { name: 'Confirm restore', exact: true }).click()
    await expect(sheet.locator('.checkpoint-result.ok')).toContainText(
      'Restored 1 file and removed 2 added files.'
    )

    expect(readFileSync(join(root, 'app.txt'), 'utf8')).toBe('original\n')
    expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('stay\n')
    expect(existsSync(join(root, 'new.txt'))).toBe(false)
    expect(existsSync(join(root, 'new2.txt'))).toBe(false)
    await expect(editor(smart)).toContainText('original')
    await expect(editor(smart)).not.toContainText('second change')

    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(sheet).toHaveCount(0)
  })

  test('rolls back the latest assistant change from chat with "rollback one"', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'app.txt': 'original\n',
      'keep.txt': 'stay\n'
    })
    await openProject(smart, root)
    const { ide } = smart

    fake.enqueue(
      tool('write_file', { path: 'app.txt', content: 'assistant change\n' }),
      tool('write_file', { path: 'added.txt', content: 'added by assistant\n' }),
      reply('Assistant edits complete.')
    )
    await ask(smart, 'Make edits')
    await waitTurnDone(smart, 'Assistant edits complete.')
    expect(readFileSync(join(root, 'app.txt'), 'utf8')).toBe('assistant change\n')
    expect(existsSync(join(root, 'added.txt'))).toBe(true)
    await expect
      .poll(() =>
        ide.evaluate(
          (projectRoot) =>
            window.smartide.checkpoints
              .list([projectRoot])
              .then((list) => list.length === 1 && Boolean(list[0]?.finalizedAt)),
          root
        )
      )
      .toBe(true)

    await treeRow(smart, 'app.txt').click()
    await expect(editor(smart)).toContainText('assistant change')
    const modelRequestsBefore = fake.messageRequests.length

    await ask(smart, 'rollback one')
    await expect
      .poll(async () => {
        const text = await ide.locator('.chat-entry.assistant').last().textContent()
        return text ?? ''
      }, { timeout: 30_000 })
      .toContain('Rolled back')
    await expect(ide.locator('.chat-working')).toHaveCount(0)
    expect(fake.messageRequests.length).toBe(modelRequestsBefore)

    expect(readFileSync(join(root, 'app.txt'), 'utf8')).toBe('original\n')
    expect(readFileSync(join(root, 'keep.txt'), 'utf8')).toBe('stay\n')
    expect(existsSync(join(root, 'added.txt'))).toBe(false)
    await expect(editor(smart)).toContainText('original')
    await expect(editor(smart)).not.toContainText('assistant change')
    expect(existsSync(join(userDataDir(smart.home), 'checkpoints', 'checkpoints.duckdb'))).toBe(true)

    const records = await ide.evaluate(
      (projectRoot) => window.smartide.checkpoints.list([projectRoot]),
      root
    )
    expect(records).toHaveLength(1)
    expect(records[0]?.rolledBackAt).toBeTruthy()
  })
})

test.describe('project rules and persistent project memory', () => {
  test('injects AGENTS.md rules, remembers project facts and manages memory in the dialog', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'main.py': 'print("hi")\n',
      'AGENTS.md': '# Project Rules\nAlways run pnpm test before merging.\n',
      '.agent/rules/AGENTS.md': 'Never commit real secrets.\n',
      '.agent/rules/style.md': 'Use two-space indentation.\n'
    })
    await openProject(smart, root)
    const { ide } = smart

    fake.enqueue(
      tool('remember_project', {
        kind: 'command',
        text: 'Run npm test before shipping.'
      }),
      reply('Noted the project command.'),
      reply('The remembered command is npm test.')
    )
    await ask(smart, 'Remember the test command')
    await waitTurnDone(smart, 'Noted the project command.')

    const firstRequest = fake.messageRequests[0].body
    expect(firstRequest.tools.map((item: any) => item.name)).toEqual(
      expect.arrayContaining(['remember_project'])
    )
    expect(firstRequest.system).toContain('## Project rules')
    expect(firstRequest.system).toContain('### AGENTS.md')
    expect(firstRequest.system).toContain('Always run pnpm test before merging.')
    expect(firstRequest.system).toContain('### .agent/rules/AGENTS.md')
    expect(firstRequest.system).toContain('Never commit real secrets.')
    expect(firstRequest.system).toContain('### .agent/rules/style.md')
    expect(firstRequest.system).toContain('Use two-space indentation.')
    const remembered = lastToolResult(fake.messageRequests[1].body)
    expect(remembered.is_error).toBeFalsy()
    expect(toolResultText(remembered)).toContain('Remembered command for')
    expect(toolResultText(remembered)).toContain('Run npm test before shipping.')
    await expect(ide.locator('.chat-tool.done').first()).toBeVisible()

    await ask(smart, 'What command should I run?')
    await waitTurnDone(smart, 'The remembered command is npm test.')
    await closeMayaPanel(smart)
    const secondRequest = fake.messageRequests[2].body
    expect(secondRequest.system).toContain('## Project memory')
    expect(secondRequest.system).toMatch(/\[command\] \(.+\) Run npm test before shipping\./)

    await ide.getByRole('button', { name: 'Memory', exact: true }).click()
    const sheet = ide.locator('.memory-sheet')
    await expect(sheet).toBeVisible()
    const agentRow = sheet.locator('.memory-row').filter({ hasText: 'Run npm test before shipping.' })
    await expect(agentRow).toBeVisible()
    await expect(agentRow.locator('.memory-kind.command')).toBeVisible()
    await expect(agentRow.locator('.memory-meta')).toContainText('agent')

    await sheet.getByLabel('Memory kind').selectOption('gotcha')
    await sheet
      .getByLabel('Remembered note')
      .fill('API errors are returned as application/problem+json.')
    await sheet.getByRole('button', { name: 'Add', exact: true }).click()
    const userRow = sheet
      .locator('.memory-row')
      .filter({ hasText: 'API errors are returned as application/problem+json.' })
    await expect(userRow).toBeVisible()
    await expect(userRow.locator('.memory-kind.gotcha')).toBeVisible()
    await expect(userRow.locator('.memory-meta')).toContainText('you')

    await agentRow.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(agentRow).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(sheet).toHaveCount(0)

    fake.reply('Memory answer.')
    await ask(smart, 'Which error format is used?')
    await waitTurnDone(smart, 'Memory answer.')
    const thirdRequest = fake.messageRequests[3].body
    expect(thirdRequest.system).toContain('## Project memory')
    expect(thirdRequest.system).toMatch(
      /\[gotcha\] \(.+\) API errors are returned as application\/problem\+json\./
    )
    expect(thirdRequest.system).not.toContain('Run npm test before shipping.')
    expect(thirdRequest.system).toContain('## Project rules')

    // Side questions stay lean: no rules or project memory injected into /btw.
    fake.reply('Side answer.')
    await ask(smart, '/btw What is the rule for indentation?')
    await waitTurnDone(smart, 'Side answer.')
    const sideRequest = fake.messageRequests[4].body
    expect(sideRequest.system).toContain('This is a quick side question (/btw).')
    expect(sideRequest.system).not.toContain('## Project rules')
    expect(sideRequest.system).not.toContain('## Project memory')
    expect(sideRequest.tools).toBeUndefined()
  })
})
