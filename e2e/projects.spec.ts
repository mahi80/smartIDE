import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  expect,
  fixtureGitEnv,
  gitOut,
  launchSmartIde,
  makeProject,
  openProject,
  test,
  treeRow, openMayaAgent, closeMayaPanel, openMayaChat } from './support/app'

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', env: fixtureGitEnv() }).trim()
}

function writeGitHubMirrorConfig(home: string, mirror: string): void {
  writeFileSync(
    join(home, '.gitconfig'),
    [
      '[user]',
      '\tname = E2E Tester',
      '\temail = e2e@example.invalid',
      '[init]',
      '\tdefaultBranch = main',
      `[url "file://${mirror.replace(/\\/g, '/')}/"]`,
      '\tinsteadOf = https://github.com/e2e/',
      ''
    ].join('\n')
  )
}

async function mockCreateGithubRepo(
  smart: Awaited<ReturnType<typeof launchSmartIde>>,
  repoName: string
): Promise<void> {
  await smart.app.evaluate((_electron, name) => {
    ;(globalThis as any).fetch = async (url: any, init: any) => {
      const body = JSON.parse(String(init?.body ?? '{}'))
      ;(globalThis as any).__createdRepoRequest = {
        url: String(url),
        method: init?.method,
        body
      }
      return new Response(
        JSON.stringify({
          id: 1,
          name,
          full_name: `e2e/${name}`,
          clone_url: `https://github.com/e2e/${name}.git`,
          private: Boolean(body.private),
          description: null,
          default_branch: 'main'
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    }
  }, repoName)
}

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
    const sheet = smart.ide.locator('.ide-sheet')
    await expect(sheet.getByRole('heading', { name: 'Add project' })).toBeVisible()
    await sheet.getByRole('button', { name: 'Choose folder & open' }).click()
    await expect(sheet).toBeVisible()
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
    const sheet = smart.ide.locator('.ide-sheet')
    await sheet.getByRole('button', { name: 'Choose folder & open' }).click()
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

  test('Maya detaches on close, resumes a saved project and can start fresh', async ({ smart, fake }) => {
    const a = makeProject({ 'a.py': 'a = 1\n' })
    const b = makeProject({ 'b.py': 'b = 2\n' })
    const { ide } = smart
    const close = (root: string) => ide.getByRole('button', { name: `Close ${basename(root)}`, exact: true }).click()
    const live = (root: string) => ide.evaluate((path) => window.smartide.maya.liveState(path), root)
    const memory = ide.locator('.maya-arch-memory')
    const monitor = ide.locator('.maya-monitor')
    await openProject(smart, a)
    await openMayaAgent(smart)
    await expect(memory).toContainText('DuckDB memory')
    await monitor.getByRole('button', { name: 'Checkpoint memory' }).click()
    await expect(monitor.getByRole('button', { name: 'Checkpoint memory' })).toBeEnabled()
    const original = await live(a)
    expect(original?.sessionId).toBeTruthy()
    await openMayaChat(smart)
    fake.reply('Previous session response.')
    const composer = ide.locator('.maya-panel .chat-compose textarea')
    await composer.fill('Original session question')
    await composer.press('Enter')
    await expect(ide.locator('.maya-panel .chat-entry.assistant')).toContainText('Previous session response.')
    await closeMayaPanel(smart)
    await expect.poll(() => ide.evaluate((root) => window.smartide.conversations.list(root), a)).toHaveLength(1)
    await openProject(smart, b)
    await openMayaAgent(smart)
    await expect(memory).toBeVisible()
    expect((await live(b))?.sessionId).not.toEqual(original?.sessionId)
    await ide.evaluate((path) => window.smartide.designDoc(path), a)
    expect(await live(a)).toBeNull()
    await closeMayaPanel(smart)
    await close(b)
    await openMayaAgent(smart)
    await expect(memory).toBeVisible()
    expect((await live(a))?.sessionId).toEqual(original?.sessionId)
    await closeMayaPanel(smart)
    await close(a)
    await openMayaAgent(smart)
    await expect(monitor).toContainText('No project open')
    await expect(memory).toHaveCount(0)
    await expect(monitor.getByRole('button', { name: 'Audit now' })).toHaveCount(0)
    expect(await live(a)).toBeNull()
    expect(await ide.evaluate(() => window.smartide.maya.liveState(null))).toBeNull()
    await closeMayaPanel(smart)
    await openProject(smart, a)
    await openMayaAgent(smart)
    await monitor.getByRole('button', { name: 'Resume previous session' }).press('Enter')
    await expect(memory).toBeVisible()
    const resumed = await live(a)
    expect(resumed?.sessionId).toEqual(original?.sessionId)
    expect(resumed!.memory.checkpoints).toBeGreaterThan(original!.memory.checkpoints)
    await openMayaChat(smart)
    await expect(ide.locator('.maya-panel .chat-entry.assistant')).toContainText('Previous session response.')
    await closeMayaPanel(smart)
    await close(a)
    await openProject(smart, a)
    await openMayaAgent(smart)
    await monitor.getByRole('button', { name: 'Start fresh' }).click()
    await expect(memory).toBeVisible()
    const fresh = await live(a)
    expect(fresh?.sessionId).not.toEqual(original?.sessionId)
    expect(fresh!.journey.some((item) => item.title === 'Manual memory checkpoint')).toBe(false)
    await openMayaChat(smart)
    await ide.locator('.maya-panel').getByRole('button', { name: 'Chats' }).click()
    await expect(ide.locator('.chat-nav-title')).toContainText('Original session question')
    await expect(ide.locator('.maya-panel .chat-entry')).toHaveCount(0)
    fake.reply('Fresh response.')
    await composer.fill('New session question')
    await composer.press('Enter')
    await expect(ide.locator('.maya-panel .chat-entry.assistant')).toContainText('Fresh response.')
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages)).not.toMatch(/Original session question|Previous session response/)
    await closeMayaPanel(smart)
    await close(a)
    await openProject(smart, a)
    await openMayaAgent(smart)
    const history = monitor.getByLabel('Saved Maya sessions')
    await expect(history).toHaveValue(fresh!.sessionId)
    await history.selectOption(original!.sessionId)
    await monitor.getByRole('button', { name: 'Resume previous session' }).click()
    await expect(memory).toBeVisible()
    expect((await live(a))?.sessionId).toEqual(original?.sessionId)
    await openMayaChat(smart)
    await expect(ide.locator('.maya-panel .chat-entry.assistant')).toContainText('Previous session response.')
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

    const chat = ide.locator('.maya-panel')
    const openProjectChat = async () => {
      await openMayaAgent(smart)
      const resume = chat.getByRole('button', { name: 'Resume previous session' })
      await expect(resume.or(chat.getByRole('region', { name: 'What Maya sees' }))).toBeVisible()
      if (await resume.isVisible()) await resume.click()
      await openMayaChat(smart)
    }
    await picker.selectOption(first)
    await openProjectChat()
    const composer = chat.locator('.chat-compose textarea')
    await chat.getByRole('button', { name: 'Chats' }).click()
    const nav = chat.locator('.chat-nav')
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(first)}`)
    await expect(nav.locator('.chat-nav-empty')).toContainText('No conversations in this project')

    fake.reply('First project reply.')
    await composer.fill('First project question')
    await composer.press('Enter')
    await expect(chat.locator('.chat-entry.assistant').last()).toContainText('First project reply.')
    await expect(nav.locator('.chat-nav-open')).toHaveCount(1)
    await expect(nav.locator('.chat-nav-title')).toContainText('First project question')

    await picker.selectOption(second)
    await openProjectChat()
    await chat.getByRole('button', { name: 'Chats' }).click()
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(second)}`)
    await expect(nav.locator('.chat-nav-empty')).toContainText('No conversations in this project')
    await expect(chat.locator('.chat-entry')).toHaveCount(0)
    await expect(chat.locator('.chat-user-bubble')).toHaveCount(0)

    fake.reply('Second project reply.')
    await composer.fill('Second project question')
    await composer.press('Enter')
    await expect(chat.locator('.chat-entry.assistant').last()).toContainText('Second project reply.')
    await expect(nav.locator('.chat-nav-open')).toHaveCount(1)
    await expect(nav.locator('.chat-nav-title')).toContainText('Second project question')

    const firstList = await ide.evaluate((scope) => window.smartide.conversations.list(scope), first)
    const secondList = await ide.evaluate((scope) => window.smartide.conversations.list(scope), second)
    expect(firstList).toHaveLength(1)
    expect(secondList).toHaveLength(1)
    expect(firstList[0].title).toContain('First project question')
    expect(secondList[0].title).toContain('Second project question')

    await picker.selectOption(first)
    await openProjectChat()
    await chat.getByRole('button', { name: 'Chats' }).click()
    await expect(nav.locator('.chat-nav-scope')).toHaveText(`Project: ${basename(first)}`)
    await expect(nav.locator('.chat-nav-title')).toContainText('First project question')
    await expect(chat.locator('.chat-entry.assistant').last()).toContainText('First project reply.')

    await picker.selectOption(second)
    await openProjectChat()
    await chat.getByRole('button', { name: 'Chats' }).click()
    await expect(nav.locator('.chat-nav-title')).toContainText('Second project question')
    await expect(chat.locator('.chat-entry.assistant').last()).toContainText('Second project reply.')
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
      await openMayaAgent(first)
      await expect(first.ide.locator('.maya-arch-memory')).toBeVisible()
    } finally {
      await first.app.close()
    }
    const second = await launchSmartIde(fake, { home })
    try {
      await expect(second.ide.locator('.ide-project-title')).toHaveText(basename(root))
      await expect(treeRow(second, 'main.py')).toBeVisible()
      await openMayaAgent(second)
      await expect(second.ide.getByRole('button', { name: 'Resume previous session' })).toBeVisible()
    } finally {
      await second.app.close()
    }
  })

  test('Add Project creates a new Git project and copies it to GitHub', async ({ fake }) => {
    const name = 'new-git-project'
    const mirror = mkdtempSync(join(tmpdir(), 'smartide-e2e-newproj-mirror-'))
    const bare = join(mirror, `${name}.git`)
    git('init', '-q', '--bare', '-b', 'main', bare)
    const parent = makeProject({ 'legacy.txt': 'legacy\n' }, { git: true })
    gitOut(parent, 'remote', 'add', 'origin', 'https://github.com/legacy/int.git')
    const smart = await launchSmartIde(fake, { env: { GITHUB_TOKEN: 'ghp_e2e_fake_token' } })
    try {
      writeGitHubMirrorConfig(smart.home, mirror)
      await mockCreateGithubRepo(smart, name)

      await smart.ide.getByRole('button', { name: 'Add Project' }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await expect(sheet.getByRole('heading', { name: 'Add project' })).toBeVisible()
      await sheet.getByRole('tab', { name: 'New project' }).click()
      await sheet.getByLabel('Project name').fill(name)
      await smart.pickOpen([parent])
      await sheet.getByRole('button', { name: 'Choose…' }).click()
      await expect(sheet.getByLabel('Project location')).toHaveValue(parent)
      await sheet.getByLabel('Copy to GitHub').check()
      await sheet.getByLabel('GitHub repository name').fill(name)
      await sheet.getByLabel('Private repository').uncheck()
      await sheet.getByRole('button', { name: 'Create & copy to GitHub' }).click()

      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText(name)
      await expect(smart.ide.locator('.ide-foot')).toContainText(
        `Created ${name} and copied it to GitHub (e2e/${name}).`
      )
      await expect(treeRow(smart, 'README.md')).toBeVisible()

      const root = join(parent, name)
      expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe(`# ${name}\n`)
      expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
        `https://github.com/e2e/${name}.git`
      )
      expect(gitOut(root, 'log', '-1', '--pretty=%s')).toBe('Initial commit')
      expect(gitOut(parent, 'config', '--get', 'remote.origin.url')).toBe(
        'https://github.com/legacy/int.git'
      )
      expect(gitOut(mirror, '--git-dir', bare, 'ls-tree', '-r', '--name-only', 'HEAD')).toBe(
        'README.md'
      )
      const request = await smart.app.evaluate(() => (globalThis as any).__createdRepoRequest)
      expect(request.url).toBe('https://api.github.com/user/repos')
      expect(request.body).toEqual({ name, private: false, auto_init: false })

      await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Git' }).click()
      const gitSheet = smart.ide.locator('.ide-sheet')
      await expect(gitSheet.getByRole('heading', { name: 'Git' })).toBeVisible()
      await expect(gitSheet.locator('.git-branch')).toHaveText('main')
      await expect(gitSheet.locator('.git-remote')).toContainText(`${name}.git`)
      await expect(gitSheet.locator('.git-remote')).not.toContainText('legacy/int')
    } finally {
      await smart.close()
    }
  })

  test('Add Project loads an existing folder and copies it to GitHub', async ({ fake }) => {
    const repoName = 'copied-folder'
    const mirror = mkdtempSync(join(tmpdir(), 'smartide-e2e-copyproj-mirror-'))
    const bare = join(mirror, `${repoName}.git`)
    git('init', '-q', '--bare', '-b', 'main', bare)
    const root = makeProject({ 'hello.py': 'print("copied")\n' })
    const smart = await launchSmartIde(fake, { env: { GITHUB_TOKEN: 'ghp_e2e_fake_token' } })
    try {
      writeGitHubMirrorConfig(smart.home, mirror)
      await mockCreateGithubRepo(smart, repoName)

      await smart.ide.getByRole('button', { name: 'Add Project' }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await sheet.getByLabel('Copy to GitHub').check()
      await sheet.getByLabel('GitHub repository name').fill(repoName)
      await smart.pickOpen([root])
      await sheet.getByRole('button', { name: 'Choose folder & open' }).click()

      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText(basename(root))
      await expect(smart.ide.locator('.ide-foot')).toContainText(
        `${basename(root)} opened. Created e2e/${repoName} on GitHub and pushed main.`
      )
      await expect(treeRow(smart, 'hello.py')).toBeVisible()
      expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
        `https://github.com/e2e/${repoName}.git`
      )
      expect(gitOut(mirror, '--git-dir', bare, 'ls-tree', '-r', '--name-only', 'HEAD')).toContain(
        'hello.py'
      )
    } finally {
      await smart.close()
    }
  })

  test('Add Project copies a folder inside another repo to its own public GitHub repo', async ({ fake }) => {
    const repoName = 'nested-public-copy'
    const mirror = mkdtempSync(join(tmpdir(), 'smartide-e2e-nested-mirror-'))
    const bare = join(mirror, `${repoName}.git`)
    git('init', '-q', '--bare', '-b', 'main', bare)
    const parent = makeProject({ 'legacy.txt': 'legacy\n' }, { git: true })
    gitOut(parent, 'remote', 'add', 'origin', 'https://github.com/legacy/int.git')
    const root = join(parent, repoName)
    mkdirSync(root)
    writeFileSync(join(root, 'hello.py'), 'print("nested")\n')
    const smart = await launchSmartIde(fake, { env: { GITHUB_TOKEN: 'ghp_e2e_fake_token' } })
    try {
      writeGitHubMirrorConfig(smart.home, mirror)
      await mockCreateGithubRepo(smart, repoName)

      await smart.ide.getByRole('button', { name: 'Add Project' }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await sheet.getByLabel('Copy to GitHub').check()
      await sheet.getByLabel('GitHub repository name').fill(repoName)
      await sheet.getByLabel('Private repository').uncheck()
      await smart.pickOpen([root])
      await sheet.getByRole('button', { name: 'Choose folder & open' }).click()

      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText(repoName)
      await expect(smart.ide.locator('.ide-foot')).toContainText(
        `${repoName} opened. Created e2e/${repoName} on GitHub and pushed main.`
      )
      const request = await smart.app.evaluate(() => (globalThis as any).__createdRepoRequest)
      expect(request.url).toBe('https://api.github.com/user/repos')
      expect(request.body).toEqual({ name: repoName, private: false, auto_init: false })
      expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
        `https://github.com/e2e/${repoName}.git`
      )
      expect(gitOut(parent, 'config', '--get', 'remote.origin.url')).toBe(
        'https://github.com/legacy/int.git'
      )
      expect(gitOut(mirror, '--git-dir', bare, 'ls-tree', '-r', '--name-only', 'HEAD')).toBe(
        'hello.py'
      )

      await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Git' }).click()
      const gitSheet = smart.ide.locator('.ide-sheet')
      await expect(gitSheet.getByRole('heading', { name: 'Git' })).toBeVisible()
      await expect(gitSheet.locator('.git-branch')).toHaveText('main')
      await expect(gitSheet.locator('.git-remote')).toContainText(`${repoName}.git`)
      await expect(gitSheet.locator('.git-remote')).not.toContainText('legacy/int')
    } finally {
      await smart.close()
    }
  })
})
