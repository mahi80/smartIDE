import { editor, expect, makeProject, openProject, test, treeRow, openMayaChat } from './support/app'

test.describe('theme', () => {
  test('light theme recolors the workbench, editor and code blocks and syncs across windows', async ({ smart, fake }) => {
    const root = makeProject({ 'main.py': 'def greet(name):\n    return "hi " + name\n' })
    await openProject(smart, root)
    await treeRow(smart, 'main.py').click()
    const { ide, overlay } = smart
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'dark')
    const editorKeyword = editor(smart).locator('span').filter({ hasText: /^def$/ }).first()
    await expect(editorKeyword).toBeVisible()
    expect(await editorKeyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(198, 120, 221)')

    fake.reply('Entry point:\n\n```python\ndef greet(name):\n    return "hi " + name\n```')
    await openMayaChat(smart)
    const composer = ide.locator('.chat-compose textarea')
    await composer.fill('Show the entry point')
    await composer.press('Enter')
    const codeBlock = ide.locator('.md .tok-keyword').first()
    await expect(codeBlock).toHaveText('def')
    expect(await codeBlock.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(198, 120, 221)')

    const toggle = ide.locator('.ide-theme-toggle')
    await expect(toggle).toHaveText('Light theme')
    await toggle.click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(toggle).toHaveText('Blue theme')
    expect(await ide.evaluate(() => localStorage.getItem('smartide.theme'))).toBe('light')
    expect(await ide.evaluate(() => document.documentElement.style.colorScheme)).toBe('light')
    expect(await ide.locator('.ide').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(238, 241, 245)')
    expect(await editorKeyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(207, 34, 46)')
    expect(await codeBlock.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(207, 34, 46)')

    // The separate overlay window shares the persisted choice and Settings can change it too.
    await expect(overlay.locator('html')).toHaveAttribute('data-theme', 'light')
    await overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
    const panel = overlay.locator('.sheet').filter({ has: overlay.getByRole('heading', { name: 'Settings' }) }).first()
    const group = panel.getByRole('group', { name: 'Theme' })
    await expect(group.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true')
    await group.getByRole('button', { name: 'Dark' }).click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(overlay.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await ide.evaluate(() => localStorage.getItem('smartide.theme'))).toBe('dark')
    await group.getByRole('button', { name: 'Light' }).click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'light')
    expect(await editorKeyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(207, 34, 46)')
  })

  test('light theme syntax colors artifacts, HTML source and hooks JSON', async ({ smart }) => {
    const root = makeProject({
      'main.py': 'print("hi")\n',
      '.smartide/artifacts/demo.html':
        '<!doctype html><html><body><h1 id="title">Hello</h1></body></html>',
      '.smartide/artifacts/guide.md':
        '# Guide\n\n```js\nconst answer = 42\nconsole.log("hi")\n```\n'
    })
    await openProject(smart, root)
    const { ide, overlay } = smart
    await ide.locator('.ide-theme-toggle').click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'light')

    await ide.getByRole('button', { name: 'Artifacts', exact: true }).click()
    const sheet = ide.locator('.artifacts-sheet')
    await sheet.locator('.artifacts-item').filter({ hasText: 'Guide' }).click()
    const keyword = sheet.locator('.artifacts-markdown .tok-keyword').filter({ hasText: 'const' })
    await expect(keyword).toBeVisible()
    expect(await keyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(207, 34, 46)')
    expect(
      await sheet.locator('.artifacts-markdown .code').evaluate((el) => getComputedStyle(el).backgroundColor)
    ).not.toBe('rgb(40, 44, 52)')

    await sheet.locator('.artifacts-item').filter({ hasText: 'demo.html' }).click()
    await sheet.getByRole('button', { name: 'Source', exact: true }).click()
    const tag = sheet.locator('.artifacts-source .tok-tag').first()
    await expect(tag).toBeVisible()
    expect(await tag.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(17, 99, 41)')
    expect(
      await sheet.locator('.artifacts-source').evaluate((el) => getComputedStyle(el).backgroundColor)
    ).toBe('rgb(250, 251, 252)')
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()

    await overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
    const panel = overlay.locator('.sheet').filter({ has: overlay.getByRole('heading', { name: 'Settings' }) }).first()
    const hooks = panel.getByLabel('Hooks JSON')
    await hooks.fill('[{"event":"PreToolUse","matcher":"bash*","command":"node check.js"}]')
    expect(await hooks.inputValue()).toContain('PreToolUse')
    const hookHighlight = panel.locator('.hooks-highlight')
    expect(await hookHighlight.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)')
    const hookString = hookHighlight.locator('.tok-string').filter({ hasText: 'PreToolUse' })
    await expect(hookString).toBeVisible()
    expect(await hookString.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(10, 48, 105)')
    const hookKey = hookHighlight.locator('.tok-variable').filter({ hasText: 'event' }).first()
    await expect(hookKey).toBeVisible()
    expect(await hookKey.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(31, 35, 40)')
  })

  test('light theme recolors browser panel, recordings and hover states', async ({ smart }) => {
    const root = makeProject({ 'main.py': 'print("hi")\n' })
    await openProject(smart, root)
    const { ide } = smart
    await ide.locator('.ide-theme-toggle').click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'light')

    await ide.getByRole('button', { name: 'Browser', exact: true }).click()
    const panel = ide.locator('.ide-browser')
    await expect(panel).toBeVisible()
    expect(await panel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(236, 238, 244)')

    await panel.getByRole('button', { name: 'Recordings', exact: true }).click()
    await panel.getByRole('button', { name: '● Record', exact: true }).click()
    const stop = panel.getByRole('button', { name: /Stop/ })
    await expect(stop).toBeVisible()
    await stop.click()
    const open = panel.getByRole('button', { name: 'Open', exact: true })
    await expect(open).toBeVisible()
    await open.click()
    const detail = panel.locator('.bw-event-detail').filter({ hasText: 'recording started' }).first()
    await expect(detail).toBeVisible()
    expect(await detail.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(87, 96, 106)')
    const time = panel.locator('.bw-event-time').first()
    expect(await time.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(87, 96, 106)')

    const newTab = panel.locator('.bw-icon[title="New tab"]')
    await newTab.hover()
    expect(await newTab.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(31, 35, 40)')
    await expect
      .poll(async () => newTab.evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe('rgb(227, 231, 239)')
    const history = panel.getByRole('button', { name: 'History', exact: true })
    await history.hover()
    expect(await history.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(31, 35, 40)')
    await expect
      .poll(async () => history.evaluate((el) => getComputedStyle(el).backgroundColor))
      .toBe('rgb(227, 231, 239)')
  })

  test('blue theme recolors the workbench with dark Atlassian-blue surfaces and syncs across windows', async ({ smart, fake }) => {
    const root = makeProject({ 'main.py': 'def greet(name):\n    return "hi " + name\n' })
    await openProject(smart, root)
    await treeRow(smart, 'main.py').click()
    const { ide, overlay } = smart
    const toggle = ide.locator('.ide-theme-toggle')
    await expect(toggle).toHaveText('Light theme')
    await toggle.click()
    await expect(toggle).toHaveText('Blue theme')
    await toggle.click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'blue')
    await expect(toggle).toHaveText('Dark theme')
    expect(await ide.evaluate(() => localStorage.getItem('smartide.theme'))).toBe('blue')
    expect(await ide.evaluate(() => document.documentElement.style.colorScheme)).toBe('dark')
    expect(await ide.locator('.ide').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(15, 41, 78)')
    expect(await ide.locator('.ide-side').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(13, 36, 68)')

    const editorKeyword = editor(smart).locator('span').filter({ hasText: /^def$/ }).first()
    await expect(editorKeyword).toBeVisible()
    expect(await editorKeyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 123, 134)')
    expect(await ide.locator('.editor-host .cm-editor').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgb(10, 27, 54)'
    )
    expect(
      await ide.locator('.editor-host .cm-gutters').evaluate((el) => getComputedStyle(el).backgroundColor)
    ).toBe('rgb(13, 36, 68)')

    fake.reply('Entry point:\n\n```python\ndef greet(name):\n    return "hi " + name\n```')
    await openMayaChat(smart)
    const composer = ide.locator('.chat-compose textarea')
    await composer.fill('Show the entry point')
    await composer.press('Enter')
    const codeBlock = ide.locator('.md .tok-keyword').first()
    await expect(codeBlock).toHaveText('def')
    expect(await codeBlock.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 123, 134)')
    expect(await ide.locator('.md .code').first().evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgb(10, 27, 54)'
    )

    await expect(overlay.locator('html')).toHaveAttribute('data-theme', 'blue')
    await overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
    const panel = overlay.locator('.sheet').filter({ has: overlay.getByRole('heading', { name: 'Settings' }) }).first()
    const group = panel.getByRole('group', { name: 'Theme' })
    await expect(group.getByRole('button', { name: 'Blue' })).toHaveAttribute('aria-pressed', 'true')
    await group.getByRole('button', { name: 'Dark' }).click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(overlay.locator('html')).toHaveAttribute('data-theme', 'dark')
    await group.getByRole('button', { name: 'Blue' }).click()
    await expect(ide.locator('html')).toHaveAttribute('data-theme', 'blue')
    await expect(overlay.locator('html')).toHaveAttribute('data-theme', 'blue')
    expect(await ide.evaluate(() => localStorage.getItem('smartide.theme'))).toBe('blue')
    expect(await editorKeyword.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 123, 134)')
  })
})
