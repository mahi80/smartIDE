import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, gitOut, launchSmartIde, makeProject, openProject, test } from './support/app'

async function openGit(smart: Parameters<typeof openProject>[0], root: string) {
  await openProject(smart, root)
  await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Git' }).click()
  const sheet = smart.ide.locator('.ide-sheet')
  await expect(sheet.getByRole('heading', { name: 'Git' })).toBeVisible()
  return sheet
}

test.describe('Git panel', () => {
  test('a plain folder is reported as not a repository', async ({ smart }) => {
    const sheet = await openGit(smart, makeProject({ 'a.txt': 'a' }))
    await expect(sheet).toContainText('This folder is not a Git repository.')
  })

  test('shows the branch, a clean tree and no remote', async ({ smart }) => {
    const sheet = await openGit(smart, makeProject({ 'a.txt': 'a' }, { git: true }))
    await expect(sheet.locator('.git-branch')).toHaveText('main')
    await expect(sheet).toContainText('Working tree clean.')
    await expect(sheet).toContainText('No origin remote')
    await expect(sheet.getByRole('button', { name: 'Push' })).toBeDisabled()
    await expect(sheet.getByRole('button', { name: 'Pull' })).toBeDisabled()
    await expect(sheet.getByRole('button', { name: 'Commit all' })).toBeDisabled()
  })

  test('lists changes and commits them all', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    writeFileSync(join(root, 'a.txt'), 'changed')
    writeFileSync(join(root, 'new.txt'), 'new')
    const sheet = await openGit(smart, root)
    await expect(sheet.locator('.git-change')).toHaveCount(2)
    await expect(sheet.locator('.git-file')).toContainText(['a.txt', 'new.txt'])
    await sheet.getByPlaceholder('Describe the change').fill('E2E commit')
    await sheet.getByRole('button', { name: 'Commit all' }).click()
    await expect(sheet).toContainText('Working tree clean.')
    expect(gitOut(root, 'log', '-1', '--pretty=%s')).toBe('E2E commit')
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
  })

  test('Refresh picks up changes made outside the app', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    const sheet = await openGit(smart, root)
    await expect(sheet).toContainText('Working tree clean.')
    writeFileSync(join(root, 'later.txt'), 'later')
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await expect(sheet.locator('.git-file')).toHaveText(['later.txt'])
  })

  test('creates and switches branches', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    const sheet = await openGit(smart, root)
    await sheet.getByPlaceholder('new-branch-name').fill('feature/e2e')
    await sheet.getByRole('button', { name: 'Create branch' }).click()
    await expect(sheet.locator('.git-branch')).toHaveText('feature/e2e')
    expect(gitOut(root, 'branch', '--show-current')).toBe('feature/e2e')

    await sheet.locator('.git-section select').selectOption('main')
    await sheet.getByRole('button', { name: 'Switch' }).click()
    await expect(sheet.locator('.git-branch')).toHaveText('main')
    expect(gitOut(root, 'branch', '--show-current')).toBe('main')
  })

  test('merges another branch after confirmation', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    execFileSync('git', ['checkout', '-q', '-b', 'topic'], { cwd: root })
    writeFileSync(join(root, 'topic.txt'), 'topic')
    execFileSync('git', ['add', '-A'], { cwd: root })
    execFileSync('git', ['commit', '-q', '-m', 'topic work'], { cwd: root })
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: root })

    const sheet = await openGit(smart, root)
    await sheet.getByPlaceholder('branch to bring in').fill('topic')
    let question = ''
    smart.ide.once('dialog', (dialog) => {
      question = dialog.message()
      void dialog.accept()
    })
    await sheet.getByRole('button', { name: 'Merge', exact: true }).click()
    await expect.poll(() => question).toContain('Merge topic into the current branch?')
    await expect.poll(() => gitOut(root, 'log', '--pretty=%s')).toContain('topic work')
  })

  test('declining the merge confirmation leaves the repo untouched', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    execFileSync('git', ['branch', 'other'], { cwd: root })
    const head = gitOut(root, 'rev-parse', 'HEAD')
    const sheet = await openGit(smart, root)
    await sheet.getByPlaceholder('branch to bring in').fill('other')
    smart.ide.once('dialog', (dialog) => void dialog.dismiss())
    await sheet.getByRole('button', { name: 'Merge', exact: true }).click()
    await smart.ide.waitForTimeout(500)
    expect(gitOut(root, 'rev-parse', 'HEAD')).toBe(head)
  })

  test('pushes and pulls with an origin remote', async ({ smart }) => {
    const bare = mkdtempSync(join(tmpdir(), 'smartide-e2e-bare-'))
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: root })
    execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: root })
    writeFileSync(join(root, 'b.txt'), 'b')

    const sheet = await openGit(smart, root)
    await expect(sheet.locator('.git-remote')).toHaveText(bare)
    await expect(sheet).toContainText('Only github.com and gitlab.com remotes get API actions.')
    await sheet.getByPlaceholder('Describe the change').fill('add b')
    await sheet.getByRole('button', { name: 'Commit all' }).click()
    await expect(sheet.locator('.git-chip')).toHaveText('↑ 1')
    await sheet.getByRole('button', { name: 'Push' }).click()
    await expect(sheet.locator('.git-chip')).toHaveCount(0)
    expect(execFileSync('git', ['--git-dir', bare, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' }).trim()).toBe('add b')

    // Someone else pushes; Pull brings it in.
    const other = mkdtempSync(join(tmpdir(), 'smartide-e2e-other-'))
    execFileSync('git', ['clone', '-q', bare, other])
    writeFileSync(join(other, 'c.txt'), 'c')
    execFileSync('git', ['add', '-A'], { cwd: other })
    execFileSync('git', ['-c', 'user.name=Other', '-c', 'user.email=o@example.invalid', 'commit', '-q', '-m', 'from other'], { cwd: other })
    execFileSync('git', ['push', '-q'], { cwd: other })
    await sheet.getByRole('button', { name: 'Pull' }).click()
    await expect.poll(() => gitOut(root, 'log', '-1', '--pretty=%s')).toBe('from other')
  })

  test('a GitHub origin offers to open a pull request', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/example/demo.git'], { cwd: root })
    const sheet = await openGit(smart, root)
    await expect(sheet.getByRole('button', { name: 'Open pull request' })).toBeDisabled()
    await sheet.getByPlaceholder('Title').fill('My PR')
    await expect(sheet.getByRole('button', { name: 'Open pull request' })).toBeEnabled()
  })

  test('Close dismisses the panel', async ({ smart }) => {
    const sheet = await openGit(smart, makeProject({ 'a.txt': 'a' }, { git: true }))
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0)
  })
})

test.describe('Clone dialog', () => {
  test('validates the URL and destination before cloning', async ({ smart }) => {
    await smart.ide.getByRole('button', { name: 'Clone', exact: true }).click()
    const sheet = smart.ide.locator('.ide-sheet')
    await expect(sheet.getByRole('heading', { name: 'Clone a repository' })).toBeVisible()
    await sheet.getByRole('button', { name: 'Clone', exact: true }).click()
    await expect(sheet.locator('.hint.warn')).toHaveText('Pick a repository or paste a URL.')
    await sheet.getByPlaceholder(/owner\/repo/).fill('https://example.com/x/y')
    await sheet.getByRole('button', { name: 'Clone', exact: true }).click()
    await expect(sheet.locator('.hint.warn')).toContainText(/Use an https URL on github.com|Choose a folder/)
  })

  test('clones a repository into the chosen folder and opens it', async ({ fake }) => {
    // Point "https://github.com/e2e/" at a local bare repo so no network is needed.
    const mirror = mkdtempSync(join(tmpdir(), 'smartide-e2e-mirror-'))
    const source = makeProject({ 'hello.py': 'print("cloned")\n' }, { git: true })
    execFileSync('git', ['clone', '-q', '--bare', source, join(mirror, 'demo.git')])
    const smart = await launchSmartIde(fake)
    try {
      writeFileSync(
        join(smart.home, '.gitconfig'),
        `[user]\n\tname = E2E\n\temail = e2e@example.invalid\n[url "file://${mirror}/"]\n\tinsteadOf = https://github.com/e2e/\n`
      )
      const dest = mkdtempSync(join(tmpdir(), 'smartide-e2e-dest-'))
      await smart.ide.getByRole('button', { name: 'Clone', exact: true }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await sheet.getByPlaceholder(/owner\/repo/).fill('e2e/demo')
      await smart.pickOpen([dest])
      await sheet.getByRole('button', { name: 'Choose…' }).click()
      await expect(sheet.getByPlaceholder('Choose a folder')).toHaveValue(dest)
      await sheet.getByRole('button', { name: 'Clone', exact: true }).click()
      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText('demo')
      await expect(smart.ide.locator('.ide-foot')).toContainText('demo cloned and opened.')
      await expect(smart.ide.locator('.ide-file-name', { hasText: 'hello.py' })).toBeVisible()
    } finally {
      await smart.close()
    }
  })
})
