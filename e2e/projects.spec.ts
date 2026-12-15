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
