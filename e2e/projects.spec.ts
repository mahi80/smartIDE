import { basename, join } from 'node:path'
import { expect, launchSmartIde, makeProject, openProject, test, treeRow } from './support/app'

const files = {
  'main.py': 'print("hello")\n',
  'pkg/util.py': 'def add(a, b):\n    return a + b\n',
  'pkg/deep/leaf.txt': 'leaf\n',
  'README.md': '# Demo\n'
}

test.describe('projects and file tree', () => {
  test('Add Project opens a folder and lists its files', async ({ smart }) => {
    const root = makeProject(files)
    await openProject(smart, root)
    const { ide } = smart
    await expect(ide.locator('.ide-project-title')).toHaveText(basename(root))
    for (const name of ['main.py', 'pkg', 'util.py', 'deep', 'leaf.txt', 'README.md']) {
      await expect(treeRow(smart, name)).toBeVisible()
    }
    await expect(ide.locator('.ide-path')).toHaveText(root)
    const header = await ide.locator('.ide-top').evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      titleHeight: el.querySelector('.ide-project-name')?.getBoundingClientRect().height ?? 99
    }))
    expect(header.titleHeight).toBeLessThan(22)
    expect(header.scrollHeight).toBeLessThanOrEqual(header.clientHeight + 1)
    await expect(ide.locator('.ide-foot')).toContainText(`${basename(root)} opened.`)
    await expect(ide.locator('.ide-foot')).toContainText('1 project ·')
  })

  test('cancelling the folder picker changes nothing', async ({ smart }) => {
    await smart.pickOpen(null)
    await smart.ide.getByRole('button', { name: 'Open Folder' }).click()
    await expect(smart.ide.locator('.ide-path')).toHaveText('No folder open')
    await expect(smart.ide.locator('.ide-project-row')).toHaveCount(0)
  })

  test('folders collapse and expand', async ({ smart }) => {
    await openProject(smart, makeProject(files))
    await treeRow(smart, 'pkg').click()
    await expect(treeRow(smart, 'util.py')).toHaveCount(0)
    await expect(treeRow(smart, 'leaf.txt')).toHaveCount(0)
    await treeRow(smart, 'pkg').click()
    await expect(treeRow(smart, 'util.py')).toBeVisible()
  })

  test('a whole project collapses from its header row', async ({ smart }) => {
    const root = makeProject(files)
    await openProject(smart, root)
    await smart.ide.locator('.ide-project-row').click()
    await expect(treeRow(smart, 'main.py')).toHaveCount(0)
    await smart.ide.locator('.ide-project-row').click()
    await expect(treeRow(smart, 'main.py')).toBeVisible()
  })

  test('opening the same folder twice reports it is already open', async ({ smart }) => {
    const root = makeProject(files)
    await openProject(smart, root)
    await smart.pickOpen([root])
    await smart.ide.getByRole('button', { name: 'Add Project' }).click()
    await expect(smart.ide.locator('.ide-foot')).toContainText(`${basename(root)} is already open.`)
    await expect(smart.ide.locator('.ide-project-row')).toHaveCount(1)
  })

  test('several projects can be open together and closed one by one', async ({ smart }) => {
    const first = makeProject({ 'a.py': 'a = 1\n' })
    const second = makeProject({ 'b.py': 'b = 2\n' })
    await openProject(smart, first)
    await openProject(smart, second)
    const { ide } = smart
    await expect(ide.locator('.ide-project-row')).toHaveCount(2)
    await expect(ide.locator('.ide-project-name')).toHaveText('2 projects')
    await ide.getByRole('button', { name: `Close ${basename(first)}`, exact: true }).click()
    await expect(ide.locator('.ide-project-row')).toHaveCount(1)
    await expect(treeRow(smart, 'a.py')).toHaveCount(0)
    await expect(treeRow(smart, 'b.py')).toBeVisible()
  })

  test('active project switch scopes design and conversations per project', async ({ smart, fake }) => {
    const first = makeProject({ 'a.py': 'a = 1\n' })
    const second = makeProject({ 'b.py': 'b = 2\n' })
    await openProject(smart, first)
    await expect(smart.ide.locator('.ide-project-select')).toHaveCount(0)
    await openProject(smart, second)

    const { ide } = smart
    const picker = ide.getByLabel('Active project')
    await expect(picker).toHaveValue(second)
    await expect(ide.locator('.ide-path')).toHaveText(second)
    await expect(
      ide.locator('.ide-project-group.active .ide-project-title')
    ).toHaveText(basename(second))
    await expect(ide.locator('.ide-project-active')).toHaveCount(1)

    // Design documents and plan prompts are isolated per project.
    const dock = ide.locator('.ide-chat')
    await dock.getByRole('tab', { name: 'Design' }).click()
    await expect(dock.locator('.design-scope')).toContainText(basename(second))
    const planPrompt = dock.getByLabel('Plan prompt')
    await planPrompt.fill('Second project plan prompt.')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const designEditor = dock.getByLabel('Design document')
    await designEditor.fill('# Second design\n\n## Requirements\n- FR-2 Second project requirement.\n')
    await dock.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    await picker.selectOption(first)
    await expect(ide.locator('.ide-path')).toHaveText(first)
    await expect(dock.locator('.design-scope')).toContainText(basename(first))
    await expect(dock.getByLabel('Plan prompt')).toHaveValue('')
    await dock.getByLabel('Plan prompt').fill('First project plan prompt.')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    await expect(dock.getByLabel('Design document')).not.toHaveValue(/Second project requirement/)
    await dock.getByLabel('Design document').fill('# First design\n\n## Requirements\n- FR-1 First project requirement.\n')
    await dock.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    const firstDoc = await ide.evaluate((scope) => window.smartide.designDoc(scope), first)
    const secondDoc = await ide.evaluate((scope) => window.smartide.designDoc(scope), second)
    expect(firstDoc.text).toContain('First project requirement.')
    expect(firstDoc.text).not.toContain('Second project requirement.')
    expect(secondDoc.text).toContain('Second project requirement.')
    expect(secondDoc.text).not.toContain('First project requirement.')

    await picker.selectOption(second)
    await expect(dock.getByLabel('Plan prompt')).toHaveValue('Second project plan prompt.')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    await expect(dock.getByLabel('Design document')).toHaveValue(/Second project requirement/)

    // Conversations are listed, saved and restored per active project.
    await picker.selectOption(first)
    await dock.getByRole('tab', { name: 'Chat' }).click()
    const composer = dock.locator('.chat-compose textarea')
    await dock.getByRole('button', { name: 'Chats' }).click()
    const nav = dock.locator('.chat-nav')
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(first)}`)
    await expect(nav.locator('.chat-nav-empty')).toContainText('No conversations in this project')

    fake.reply('First project reply.')
    await composer.fill('First project question')
    await composer.press('Enter')
    await expect(dock.locator('.chat-entry.assistant').last()).toContainText('First project reply.')
    await expect(nav.locator('.chat-nav-open')).toHaveCount(1)
    await expect(nav.locator('.chat-nav-title')).toContainText('First project question')

    await picker.selectOption(second)
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(second)}`)
    await expect(nav.locator('.chat-nav-empty')).toContainText('No conversations in this project')
    await expect(dock.locator('.chat-entry')).toHaveCount(0)
    await expect(dock.locator('.chat-user-bubble')).toHaveCount(0)

    fake.reply('Second project reply.')
    await dock.locator('.chat-compose textarea').fill('Second project question')
    await dock.locator('.chat-compose textarea').press('Enter')
    await expect(dock.locator('.chat-entry.assistant').last()).toContainText('Second project reply.')
    await expect(nav.locator('.chat-nav-open')).toHaveCount(1)
    await expect(nav.locator('.chat-nav-title')).toContainText('Second project question')

    const firstList = await ide.evaluate((scope) => window.smartide.conversations.list(scope), first)
    const secondList = await ide.evaluate((scope) => window.smartide.conversations.list(scope), second)
    expect(firstList).toHaveLength(1)
    expect(secondList).toHaveLength(1)
    expect(firstList[0].title).toContain('First project question')
    expect(secondList[0].title).toContain('Second project question')

    await picker.selectOption(first)
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(first)}`)
    await expect(nav.locator('.chat-nav-title')).toContainText('First project question')
    await expect(dock.locator('.chat-entry.assistant').last()).toContainText('First project reply.')

    await picker.selectOption(second)
    await expect(nav.locator('.chat-nav-title')).toContainText('Second project question')
    await expect(dock.locator('.chat-entry.assistant').last()).toContainText('Second project reply.')
  })

  test('clicking a file opens it in a new editor tab', async ({ smart }) => {
    const root = makeProject(files)
    await openProject(smart, root)
    await treeRow(smart, 'util.py').click()
    const { ide } = smart
    await expect(ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('util.py')
    await expect(ide.locator('.ide-tab-path')).toHaveText(join(root, 'pkg', 'util.py'))
    await expect(ide.locator('.editor-host .cm-content')).toContainText('def add(a, b):')
  })

  test('open projects are restored after a restart', async ({ fake }) => {
    const root = makeProject(files)
    const first = await launchSmartIde(fake, {})
    const home = first.home
    try {
      await openProject(first, root)
    } finally {
      await first.app.close()
    }
    const second = await launchSmartIde(fake, { home })
    try {
      await expect(second.ide.locator('.ide-project-title')).toHaveText(basename(root))
      await expect(treeRow(second, 'main.py')).toBeVisible()
    } finally {
      await second.app.close()
    }
  })
})
