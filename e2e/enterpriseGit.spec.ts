import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ensureSafeStorage,
  expect,
  fixtureGitEnv,
  gitOut,
  launchSmartIde,
  makeProject,
  openProject,
  REPO_ROOT,
  test,
  userDataDir,
  type SmartIde
} from './support/app'

const SHOTS = process.env.SMARTIDE_SHOT_DIR ?? join(REPO_ROOT, 'qa-shots')
mkdirSync(SHOTS, { recursive: true })

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: fixtureGitEnv() }).trim()
}

function writeMirrorConfig(home: string, hostPrefix: string, mirror: string): void {
  writeFileSync(
    join(home, '.gitconfig'),
    [
      '[user]',
      '\tname = E2E Tester',
      '\temail = e2e@example.invalid',
      '[init]',
      '\tdefaultBranch = main',
      `[url "file:///${mirror.replace(/\\/g, '/')}/"]`,
      `\tinsteadOf = ${hostPrefix}`,
      ''
    ].join('\n')
  )
}

function makeMirror(prefix: string, repoName: string, mode: 'clone' | 'create') {
  const mirror = mkdtempSync(join(tmpdir(), prefix))
  const target = join(mirror, `${repoName}.git`)
  if (mode === 'create') {
    git(mirror, 'init', '--bare', '-b', 'main', target)
  } else {
    const source = makeProject({ 'hello.py': 'print("published")\n' }, { git: true })
    git(mirror, 'clone', '-q', '--bare', source, target)
  }
  return { mirror }
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return smart.overlay
    .locator('.sheet')
    .filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) })
    .first()
}

async function openGit(smart: SmartIde, root: string) {
  await openProject(smart, root)
  await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Git', exact: true }).click()
  const sheet = smart.ide.locator('.ide-sheet')
  await expect(sheet.getByRole('heading', { name: 'Git', exact: true })).toBeVisible()
  return sheet
}

test.describe('Enterprise Git hosts', () => {
  test('Settings saves GitHub and GitLab Enterprise URLs and tokens encrypted', async ({ smart }) => {
    await ensureSafeStorage(smart)
    const panel = await openSettings(smart)
    await panel.locator('details.settings-advanced summary').click()
    await expect(panel.getByLabel('GitHub Enterprise server URL')).toBeVisible()

    await panel.getByLabel('GitHub Enterprise server URL').fill('https://ghe.corp.example/')
    await panel.getByRole('button', { name: 'Save GitHub Enterprise URL' }).click()
    await expect(panel.getByText('GitHub Enterprise URL saved.')).toBeVisible()
    await expect(panel.getByText(/Using https:\/\/ghe\.corp\.example/)).toBeVisible()

    await panel.getByLabel('GitHub Enterprise token — enterprise repos only').fill('ghp_e2e_ghe_token_12345')
    await panel.getByRole('button', { name: 'Save GitHub Enterprise token' }).click()
    await expect(panel.getByText('GitHub Enterprise token encrypted and saved.')).toBeVisible()

    await panel.getByLabel('GitLab Enterprise server URL').fill('https://gitlab.corp.example')
    await panel.getByRole('button', { name: 'Save GitLab Enterprise URL' }).click()
    await expect(panel.getByText('GitLab Enterprise URL saved.')).toBeVisible()
    await expect(panel.getByText(/Using https:\/\/gitlab\.corp\.example/)).toBeVisible()

    await panel.getByLabel('GitLab Enterprise token — enterprise projects only').fill('glpat-e2e-gle-token-12345')
    await panel.getByRole('button', { name: 'Save GitLab Enterprise token' }).click()
    await expect(panel.getByText('GitLab Enterprise token encrypted and saved.')).toBeVisible()

    const settingsFile = join(userDataDir(smart.home), 'settings.json')
    const saved = readFileSync(settingsFile, 'utf8')
    expect(saved).toContain('githubEnterpriseUrl')
    expect(saved).toContain('githubEnterpriseTokenEnc')
    expect(saved).toContain('gitlabEnterpriseUrl')
    expect(saved).toContain('gitlabEnterpriseTokenEnc')
    expect(saved).not.toContain('ghp_e2e_ghe_token_12345')
    expect(saved).not.toContain('glpat-e2e-gle-token-12345')

    await panel.getByText('GitHub Enterprise token — enterprise repos only').scrollIntoViewIfNeeded()
    await smart.overlay.screenshot({ path: join(SHOTS, 'enterprise-settings.png') })
  })

  test('Clone offers all four hosts and clones a full enterprise URL using local git config', async ({ smart }) => {
    const repoName = 'enterprise-demo'
    const { mirror } = makeMirror('smartide-e2e-enterprise-clone-', repoName, 'clone')
    writeMirrorConfig(smart.home, 'https://gitlab.corp.test/team/', mirror)

    await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Clone', exact: true }).click()
    const sheet = smart.ide.locator('.ide-sheet')
    await expect(sheet.getByRole('heading', { name: 'Clone a repository' })).toBeVisible()
    const hostGroup = sheet.getByRole('group', { name: 'Repository host' })
    await expect(hostGroup.getByRole('button')).toHaveText([
      'GitHub',
      'GitHub Enterprise',
      'GitLab',
      'GitLab Enterprise'
    ])
    await hostGroup.getByRole('button', { name: 'GitHub Enterprise', exact: true }).click()
    await expect(sheet).toContainText('Set your GitHub Enterprise server URL and token in Settings')
    await sheet.screenshot({ path: join(SHOTS, 'clone-enterprise-selector.png') })

    await hostGroup.getByRole('button', { name: 'GitLab Enterprise', exact: true }).click()
    await expect(sheet).toContainText('Set your GitLab Enterprise server URL and token in Settings')
    const dest = mkdtempSync(join(tmpdir(), 'smartide-e2e-enterprise-dest-'))
    await sheet.getByLabel('Repository URL or path').fill(`https://gitlab.corp.test/team/${repoName}.git`)
    await smart.pickOpen([dest])
    await sheet.getByRole('button', { name: 'Choose…' }).click()
    await expect(sheet.getByPlaceholder('Choose a folder')).toHaveValue(dest)
    await sheet.getByRole('button', { name: 'Clone', exact: true }).click()

    await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
    await expect(smart.ide.locator('.ide-project-title')).toHaveText(repoName)
    await expect(smart.ide.locator('.ide-foot')).toContainText(`${repoName} cloned and opened.`)
  })

  test('Clone accepts an SSH repository address and uses local git credentials', async ({ fake }) => {
    const repoName = 'ssh-demo'
    const { mirror } = makeMirror('smartide-e2e-enterprise-ssh-', repoName, 'clone')
    const smart = await launchSmartIde(fake, {
      env: { GITHUB_ENTERPRISE_URL: 'https://ghe.corp.test' }
    })
    try {
      writeMirrorConfig(smart.home, 'git@ghe.corp.test:team/', mirror)
      await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Clone', exact: true }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await sheet
        .getByRole('group', { name: 'Repository host' })
        .getByRole('button', { name: 'GitHub Enterprise', exact: true })
        .click()
      await sheet.getByLabel('Repository URL or path').fill(`git@ghe.corp.test:team/${repoName}.git`)
      const dest = mkdtempSync(join(tmpdir(), 'smartide-e2e-enterprise-ssh-dest-'))
      await smart.pickOpen([dest])
      await sheet.getByRole('button', { name: 'Choose…' }).click()
      await expect(sheet.getByPlaceholder('Choose a folder')).toHaveValue(dest)
      await sheet.getByRole('button', { name: 'Clone', exact: true }).click()

      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText(repoName)
      await expect(smart.ide.locator('.ide-foot')).toContainText(`${repoName} cloned and opened.`)
      expect(gitOut(join(dest, repoName), 'config', '--get', 'remote.origin.url')).toBe(
        `git@ghe.corp.test:team/${repoName}`
      )
    } finally {
      await smart.close()
    }
  })

  test('Git panel creates and pushes a GitHub Enterprise repository', async ({ fake }) => {
    const name = 'ghe-demo'
    const { mirror } = makeMirror('smartide-e2e-ghe-mirror-', name, 'create')
    const smart = await launchSmartIde(fake, {
      env: {
        GITHUB_ENTERPRISE_URL: 'https://ghe.corp.test',
        GITHUB_ENTERPRISE_TOKEN: 'ghp_e2e_ghe_token_12345'
      }
    })
    try {
      writeMirrorConfig(smart.home, 'https://ghe.corp.test/e2e/', mirror)
      await smart.app.evaluate((_electron, repoName) => {
        ;(globalThis as any).fetch = async (url: any, init: any) => {
          const body = JSON.parse(String(init?.body ?? '{}'))
          ;(globalThis as any).__enterpriseRepoRequest = {
            url: String(url),
            method: init?.method,
            authorization: init?.headers?.Authorization,
            body
          }
          return new Response(
            JSON.stringify({
              id: 11,
              name: repoName,
              full_name: `e2e/${repoName}`,
              clone_url: `https://ghe.corp.test/e2e/${repoName}.git`,
              private: Boolean(body.private),
              description: null,
              default_branch: 'main'
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
      }, name)

      const root = makeProject({ 'hello.py': 'print("ghe published")\n' })
      const sheet = await openGit(smart, root)
      const hostGroup = sheet.getByRole('group', { name: 'Repository host' })
      await expect(hostGroup.getByRole('button')).toHaveText([
        'GitHub',
        'GitHub Enterprise',
        'GitLab',
        'GitLab Enterprise'
      ])
      await hostGroup.getByRole('button', { name: 'GitHub Enterprise', exact: true }).click()
      await sheet.getByLabel('New repository name').fill(name)
      await sheet.getByRole('button', { name: 'Create repo & push' }).click()
      await expect(sheet).toContainText(`Created e2e/${name} on GitHub Enterprise and pushed main.`)
      await sheet.screenshot({ path: join(SHOTS, 'git-github-enterprise-create.png') })

      expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
        `https://ghe.corp.test/e2e/${name}.git`
      )
      expect(git(join(mirror, `${name}.git`), '--git-dir', '.', 'ls-tree', '-r', '--name-only', 'HEAD')).toContain(
        'hello.py'
      )
      const request = await smart.app.evaluate(() => (globalThis as any).__enterpriseRepoRequest)
      expect(request.url).toBe('https://ghe.corp.test/api/v3/user/repos')
      expect(request.authorization).toBe('Bearer ghp_e2e_ghe_token_12345')
      expect(request.body).toEqual({ name, private: true, auto_init: false })
    } finally {
      await smart.close()
    }
  })

  test('Git panel creates and pushes a GitLab Enterprise project', async ({ fake }) => {
    const name = 'gle-demo'
    const { mirror } = makeMirror('smartide-e2e-gle-mirror-', name, 'create')
    const smart = await launchSmartIde(fake, {
      env: {
        GITLAB_ENTERPRISE_URL: 'https://gitlab.corp.test',
        GITLAB_ENTERPRISE_TOKEN: 'glpat-e2e-gle-token-12345'
      }
    })
    try {
      writeMirrorConfig(smart.home, 'https://gitlab.corp.test/e2e/', mirror)
      await smart.app.evaluate((_electron, repoName) => {
        ;(globalThis as any).fetch = async (url: any, init: any) => {
          const body = JSON.parse(String(init?.body ?? '{}'))
          ;(globalThis as any).__enterpriseRepoRequest = {
            url: String(url),
            method: init?.method,
            token: init?.headers?.['PRIVATE-TOKEN'],
            body
          }
          return new Response(
            JSON.stringify({
              id: 22,
              name: repoName,
              path_with_namespace: `e2e/${repoName}`,
              http_url_to_repo: `https://gitlab.corp.test/e2e/${repoName}.git`,
              visibility: body.visibility,
              description: null,
              default_branch: 'main'
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
      }, name)

      const root = makeProject({ 'hello.py': 'print("gle published")\n' })
      const sheet = await openGit(smart, root)
      const hostGroup = sheet.getByRole('group', { name: 'Repository host' })
      await hostGroup.getByRole('button', { name: 'GitLab Enterprise', exact: true }).click()
      await sheet.getByLabel('New repository name').fill(name)
      await sheet.getByRole('button', { name: 'Create repo & push' }).click()
      await expect(sheet).toContainText(`Created e2e/${name} on GitLab Enterprise and pushed main.`)
      await sheet.screenshot({ path: join(SHOTS, 'git-gitlab-enterprise-create.png') })

      expect(gitOut(root, 'config', '--get', 'remote.origin.url')).toBe(
        `https://gitlab.corp.test/e2e/${name}.git`
      )
      expect(git(join(mirror, `${name}.git`), '--git-dir', '.', 'ls-tree', '-r', '--name-only', 'HEAD')).toContain(
        'hello.py'
      )
      const request = await smart.app.evaluate(() => (globalThis as any).__enterpriseRepoRequest)
      expect(request.url).toBe('https://gitlab.corp.test/api/v4/projects')
      expect(request.token).toBe('glpat-e2e-gle-token-12345')
      expect(request.body).toEqual({
        name,
        path: name,
        visibility: 'private',
        initialize_with_readme: false
      })
    } finally {
      await smart.close()
    }
  })

  test('Add Project copies a new project to GitHub Enterprise', async ({ fake }) => {
    const name = 'ghe-new-project'
    const { mirror } = makeMirror('smartide-e2e-ghe-newproj-mirror-', name, 'create')
    const smart = await launchSmartIde(fake, {
      env: {
        GITHUB_ENTERPRISE_URL: 'https://ghe.corp.test',
        GITHUB_ENTERPRISE_TOKEN: 'ghp_e2e_ghe_token_12345'
      }
    })
    try {
      writeMirrorConfig(smart.home, 'https://ghe.corp.test/e2e/', mirror)
      await smart.app.evaluate((_electron, repoName) => {
        ;(globalThis as any).fetch = async (_url: any, init: any) => {
          const body = JSON.parse(String(init?.body ?? '{}'))
          return new Response(
            JSON.stringify({
              id: 33,
              name: repoName,
              full_name: `e2e/${repoName}`,
              clone_url: `https://ghe.corp.test/e2e/${repoName}.git`,
              private: Boolean(body.private),
              description: null,
              default_branch: 'main'
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          )
        }
      }, name)

      const parent = makeProject({ 'legacy.txt': 'legacy\n' }, { git: true })
      gitOut(parent, 'remote', 'add', 'origin', 'https://github.com/legacy/int.git')
      await smart.ide.getByRole('button', { name: 'Add Project' }).click()
      const sheet = smart.ide.locator('.ide-sheet')
      await expect(sheet.getByRole('heading', { name: 'Add project' })).toBeVisible()
      await sheet.getByRole('tab', { name: 'New project' }).click()
      await sheet.getByLabel('Project name').fill(name)
      await smart.pickOpen([parent])
      await sheet.getByRole('button', { name: 'Choose…' }).click()
      await expect(sheet.getByLabel('Project location')).toHaveValue(parent)
      await sheet.getByLabel('Copy to GitHub Enterprise').check()
      const hostGroup = sheet.getByRole('group', { name: 'Repository host' })
      await expect(hostGroup.getByRole('button')).toHaveText([
        'GitHub',
        'GitHub Enterprise',
        'GitLab',
        'GitLab Enterprise'
      ])
      await hostGroup.getByRole('button', { name: 'GitHub Enterprise', exact: true }).click()
      await sheet.getByLabel('GitHub Enterprise repository name').fill(name)
      await sheet.screenshot({ path: join(SHOTS, 'add-project-enterprise-host.png') })
      await sheet.getByRole('button', { name: 'Create & copy to GitHub Enterprise' }).click()

      await expect(smart.ide.locator('.ide-sheet')).toHaveCount(0, { timeout: 30_000 })
      await expect(smart.ide.locator('.ide-project-title')).toHaveText(name)
      await expect(smart.ide.locator('.ide-foot')).toContainText(
        `Created ${name} and copied it to GitHub Enterprise (e2e/${name}).`
      )
      expect(gitOut(join(parent, name), 'config', '--get', 'remote.origin.url')).toBe(
        `https://ghe.corp.test/e2e/${name}.git`
      )
    } finally {
      await smart.close()
    }
  })
})
