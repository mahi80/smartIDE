import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { expect, fixtureGitEnv, gitOut, launchSmartIde, makeProject, openProject, test } from './support/app'

/** git run outside any repo (init --bare, clone), with the fixture config. */
function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', env: fixtureGitEnv() }).trim()
}

/**
 * A bin dir whose `git` records the auth-related environment the app hands to
 * each git process, then runs the real git. Returns the dir and the log path.
 */
function recordingGit(): { bin: string; log: string } {
  const bin = mkdtempSync(join(tmpdir(), 'smartide-e2e-gitbin-'))
  const log = join(bin, 'git-env.log')
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  writeFileSync(
    join(bin, 'git'),
    [
      '#!/bin/sh',
      `{ printf 'ARGS %s\\n' "$*"; env | grep -E '^GIT_CONFIG_(COUNT|KEY_|VALUE_)' || true; } >> '${log}'`,
      `exec '${realGit}' "$@"`,
      ''
    ].join('\n')
  )
  chmodSync(join(bin, 'git'), 0o755)
  return { bin, log }
}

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
    await expect(sheet).toContainText('Add a GitHub or GitLab token in Settings to create a new repository')
  })

  test('a plain folder inside another repository is not shown as the parent repo', async ({ smart }) => {
    const parent = makeProject({ 'legacy.txt': 'legacy' }, { git: true })
    gitOut(parent, 'remote', 'add', 'origin', 'https://github.com/legacy/int.git')
    const child = join(parent, 'nested-project')
    mkdirSync(child)
    writeFileSync(join(child, 'a.txt'), 'a')
    const sheet = await openGit(smart, child)
    await expect(sheet).toContainText('This folder is not a Git repository.')
    await expect(sheet).not.toContainText('legacy/int')
  })

  test('creates a new GitHub repository from a plain folder and pushes it', async ({ fake }) => {
    const name = 'demo-published'
    const mirror = mkdtempSync(join(tmpdir(), 'smartide-e2e-push-mirror-'))
    const bare = join(mirror, `${name}.git`)
    git('init', '-q', '--bare', '-b', 'main', bare)
    const smart = await launchSmartIde(fake, { env: { GITHUB_TOKEN: 'ghp_e2e_fake_token' } })
    try {
    writeFileSync(
      join(smart.home, '.gitconfig'),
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
    await smart.app.evaluate((_electron, repoName) => {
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
            name: repoName,
            full_name: `e2e/${repoName}`,
            clone_url: `https://github.com/e2e/${repoName}.git`,
            private: Boolean(body.private),
            description: null,
            default_branch: 'main'
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      }
    }, name)

    const root = makeProject({ 'hello.py': 'print("published")\n' })
    const nested = join(root, 'testing')
    mkdirSync(nested)
    writeFileSync(join(nested, 'sample.txt'), 'sample')
    gitOut(nested, 'init', '-q', '-b', 'main')
    const sheet = await openGit(smart, root)
    const nameInput = sheet.getByLabel('New repository name')
    await expect(nameInput).toBeVisible()
    await nameInput.fill(name)
    await sheet.getByRole('button', { name: 'Create repo & push' }).click()
    await expect(sheet).toContainText(`Created e2e/${name} on GitHub and pushed main.`)
    await expect(sheet).toContainText('Skipped nested Git repository: testing.')
    await expect(sheet.locator('.git-branch')).toHaveText('main')
    await expect(sheet.locator('.git-remote')).toContainText(`${name}.git`)
    expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
      `https://github.com/e2e/${name}.git`
    )

    const request = await smart.app.evaluate(() => (globalThis as any).__createdRepoRequest)
    expect(request.url).toBe('https://api.github.com/user/repos')
    expect(request.body).toEqual({ name, private: true, auto_init: false })
    expect(gitOut(mirror, '--git-dir', bare, 'log', '-1', '--pretty=%s')).toBe('Initial commit')
    const pushed = gitOut(mirror, '--git-dir', bare, 'ls-tree', '-r', '--name-only', 'HEAD')
    expect(pushed).toContain('hello.py')
    expect(pushed).not.toContain('testing')
    } finally {
      await smart.close()
    }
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

  test('commits around a nested Git repository without a commit checked out', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    const nested = join(root, 'testing')
    mkdirSync(nested)
    writeFileSync(join(nested, 'sample.txt'), 'sample')
    gitOut(nested, 'init', '-q', '-b', 'main')
    writeFileSync(join(root, 'b.txt'), 'b')

    const sheet = await openGit(smart, root)
    await expect(sheet.locator('.git-file')).toContainText(['b.txt', 'testing/'])
    await sheet.getByPlaceholder('Describe the change').fill('Commit around corpus folder')
    await sheet.getByRole('button', { name: 'Commit all' }).click()
    await expect(sheet).toContainText('Committed all changes.')
    await expect(sheet).toContainText('Skipped nested Git repository: testing.')
    await expect(sheet.locator('.git-file')).toHaveText(['testing/'])
    expect(gitOut(root, 'log', '-1', '--pretty=%s')).toBe('Commit around corpus folder')
    expect(gitOut(root, 'ls-files')).toContain('b.txt')
    expect(gitOut(root, 'ls-files')).not.toContain('testing')
    expect(existsSync(join(nested, '.git'))).toBe(true)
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
    gitOut(root, 'checkout', '-q', '-b', 'topic')
    writeFileSync(join(root, 'topic.txt'), 'topic')
    gitOut(root, 'add', '-A')
    gitOut(root, 'commit', '-q', '-m', 'topic work')
    gitOut(root, 'checkout', '-q', 'main')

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
    gitOut(root, 'branch', 'other')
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
    git('init', '-q', '--bare', '-b', 'main', bare)
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    gitOut(root, 'remote', 'add', 'origin', bare)
    gitOut(root, 'push', '-q', '-u', 'origin', 'main')
    writeFileSync(join(root, 'b.txt'), 'b')

    const sheet = await openGit(smart, root)
    await expect(sheet.locator('.git-remote')).toHaveText(bare)
    await expect(sheet).toContainText('Only github.com and gitlab.com remotes get API actions.')
    await sheet.getByPlaceholder('Describe the change').fill('add b')
    await sheet.getByRole('button', { name: 'Commit all' }).click()
    await expect(sheet.locator('.git-chip')).toHaveText('↑ 1')
    await sheet.getByRole('button', { name: 'Push' }).click()
    await expect(sheet.locator('.git-chip')).toHaveCount(0)
    expect(git('--git-dir', bare, 'log', '-1', '--pretty=%s')).toBe('add b')

    // Someone else pushes; Pull brings it in.
    const other = mkdtempSync(join(tmpdir(), 'smartide-e2e-other-'))
    git('clone', '-q', bare, other)
    writeFileSync(join(other, 'c.txt'), 'c')
    gitOut(other, 'add', '-A')
    gitOut(other, '-c', 'user.name=Other', '-c', 'user.email=o@example.invalid', 'commit', '-q', '-m', 'from other')
    gitOut(other, 'push', '-q')
    await sheet.getByRole('button', { name: 'Pull' }).click()
    await expect.poll(() => gitOut(root, 'log', '-1', '--pretty=%s')).toBe('from other')
  })

  test('pushes and pulls with an scp-style origin and sends no token to a non-GitHub/GitLab host', async ({ fake }) => {
    // origin is "e2e-host:team/demo.git" (scp syntax), so git really takes its
    // ssh transport. A repo-local core.sshCommand stands in for ssh and runs the
    // remote command against a local folder: no network, no ssh daemon.
    const server = mkdtempSync(join(tmpdir(), 'smartide-e2e-sshsrv-'))
    const serverPosix = server.replace(/\\/g, '/')
    const bare = join(server, 'team', 'demo.git')
    git('init', '-q', '--bare', '-b', 'main', bare)
    const fakeSsh = join(server, 'fake-ssh')
    writeFileSync(
      fakeSsh,
      ['#!/bin/sh', '# simple ssh variant: $1 = host, $2 = remote command', `cd '${serverPosix}' || exit 1`, 'PATH="$(git --exec-path):$PATH" exec sh -c "$2"', ''].join('\n')
    )
    chmodSync(fakeSsh, 0o755)
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    const origin = 'e2e-host:team/demo.git'
    // Windows spawns the command through Git's sh, which needs forward slashes.
    gitOut(root, 'config', 'core.sshCommand', process.platform === 'win32' ? `sh '${fakeSsh.replace(/\\/g, '/')}'` : fakeSsh)
    gitOut(root, 'config', 'ssh.variant', 'simple')
    gitOut(root, 'remote', 'add', 'origin', origin)
    gitOut(root, 'push', '-q', '-u', 'origin', 'main')
    writeFileSync(join(root, 'b.txt'), 'b')

    // On Windows the app resolves its own git.exe, so a PATH wrapper never runs.
    // Trace2 records the app's git argv and a pre-push hook records its env instead.
    const recording = process.platform === 'win32' ? null : recordingGit()
    const trace = join(server, 'git-trace.json')
    const hookLog = join(server, 'hook-env.log')
    if (!recording) {
      writeFileSync(
        join(root, '.git', 'hooks', 'pre-push'),
        [
          '#!/bin/sh',
          `{ printf 'ARGS %s\\n' "$*"; env | grep -E '^GIT_CONFIG_(COUNT|KEY_|VALUE_)' || true; } >> '${hookLog.replace(/\\/g, '/')}'`,
          ''
        ].join('\n')
      )
    }

    // Tokens are configured, so a header would be added if the host matched.
    const smart = await launchSmartIde(fake, {
      env: {
        ...(recording
          ? { PATH: `${recording.bin}${delimiter}${process.env.PATH ?? ''}` }
          : { GIT_TRACE2_EVENT: trace.replace(/\\/g, '/') }),
        GITHUB_TOKEN: 'ghp_e2e_fake_token',
        GITLAB_TOKEN: 'glpat-e2e-fake-token'
      }
    })
    try {
      const sheet = await openGit(smart, root)
      await expect(sheet.locator('.git-remote')).toHaveText(origin)
      await sheet.getByPlaceholder('Describe the change').fill('add b')
      await sheet.getByRole('button', { name: 'Commit all' }).click()
      await expect(sheet.locator('.git-chip')).toHaveText('↑ 1')
      await sheet.getByRole('button', { name: 'Push' }).click()
      await expect(sheet.locator('.git-chip')).toHaveCount(0)
      expect(git('--git-dir', bare, 'log', '-1', '--pretty=%s')).toBe('add b')

      const other = mkdtempSync(join(tmpdir(), 'smartide-e2e-other-'))
      git('clone', '-q', bare, other)
      writeFileSync(join(other, 'c.txt'), 'c')
      gitOut(other, 'add', '-A')
      gitOut(other, 'commit', '-q', '-m', 'from other')
      gitOut(other, 'push', '-q')
      await sheet.getByRole('button', { name: 'Pull' }).click()
      await expect.poll(() => gitOut(root, 'log', '-1', '--pretty=%s')).toBe('from other')

      // The app's own push and pull went through the recording git, with no
      // extra http header config at all.
      if (recording) {
        expect(existsSync(recording.log)).toBe(true)
        const recorded = readFileSync(recording.log, 'utf8')
        expect(recorded).toMatch(/^ARGS -c core\.safecrlf=false -c core\.fsmonitor=false push\b/m)
        expect(recorded).toMatch(/^ARGS -c core\.safecrlf=false -c core\.fsmonitor=false pull\b/m)
        expect(recorded).not.toContain('GIT_CONFIG_COUNT')
        expect(recorded).not.toContain('extraheader')
        expect(recorded).not.toContain('Authorization')
      } else {
        const events = readFileSync(trace, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((line) => JSON.parse(line) as { event?: string; argv?: string[] })
        const argv = events.filter((event) => event.event === 'start' && event.argv).map((event) => event.argv!.join(' '))
        expect(argv.some((line) => / -c core\.safecrlf=false -c core\.fsmonitor=false push\b/.test(line))).toBe(true)
        expect(argv.some((line) => / -c core\.safecrlf=false -c core\.fsmonitor=false pull\b/.test(line))).toBe(true)
        expect(existsSync(hookLog)).toBe(true)
        const env = readFileSync(hookLog, 'utf8')
        expect(env).toMatch(/^ARGS origin\b/m)
        expect(env).not.toContain('GIT_CONFIG_COUNT')
        expect(env).not.toContain('extraheader')
        expect(env).not.toContain('Authorization')
      }
    } finally {
      await smart.close()
    }
  })

  test('a GitHub origin offers to open a pull request', async ({ smart }) => {
    const root = makeProject({ 'a.txt': 'a' }, { git: true })
    gitOut(root, 'remote', 'add', 'origin', 'https://github.com/example/demo.git')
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
    git('clone', '-q', '--bare', source, join(mirror, 'demo.git'))
    const smart = await launchSmartIde(fake)
    try {
      writeFileSync(
        join(smart.home, '.gitconfig'),
        `[user]\n\tname = E2E\n\temail = e2e@example.invalid\n[url "file:///${mirror.replace(/\\/g, '/')}/"]\n\tinsteadOf = https://github.com/e2e/\n`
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
