import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, makeProject, openProject, test, userDataDir, type SmartIde } from './support/app'

function userDataFile(smart: SmartIde, name: string): string {
  return join(userDataDir(smart.home), name)
}

function readJsonFile<T = any>(smart: SmartIde, name: string): T {
  return JSON.parse(readFileSync(userDataFile(smart, name), 'utf8')) as T
}

/** For debounce-persisted stores: returns null until the file has been written. */
function readJsonFileOrNull<T = any>(smart: SmartIde, name: string): T | null {
  const file = userDataFile(smart, name)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

async function openHub(smart: SmartIde) {
  await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Hub', exact: true }).click()
  const hub = smart.ide.locator('.hub-sheet')
  await expect(hub).toBeVisible()
  return hub
}

async function openHubTab(smart: SmartIde, label: string) {
  const hub = await openHub(smart)
  await hub.locator('.hub-tabs').getByRole('button', { name: label, exact: true }).click()
  return hub
}

async function closeHub(smart: SmartIde): Promise<void> {
  await smart.ide.locator('.hub-sheet .sheet-head').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(smart.ide.locator('.hub-sheet')).toHaveCount(0)
}

function composer(smart: SmartIde) {
  return smart.ide.locator('.chat-compose textarea')
}

async function ask(smart: SmartIde, text: string): Promise<void> {
  await composer(smart).fill(text)
  await composer(smart).press('Enter')
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return smart.overlay.locator('.sheet').filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) }).first()
}

async function choosePreset(smart: SmartIde, label: 'Read-only' | 'Workspace' | 'Unrestricted'): Promise<void> {
  const panel = await openSettings(smart)
  const group = panel.getByRole('group', { name: 'Permission preset' })
  await group.getByRole('button', { name: label, exact: true }).click()
  await expect(group.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await panel.getByRole('button', { name: 'Close settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toHaveCount(0)
}

test.describe('Hub — subagents', () => {
  test('opens with five tabs and creates, edits and deletes a custom subagent', async ({ smart }) => {
    const hub = await openHub(smart)
    await expect(hub.getByRole('heading', { name: 'Hub' })).toBeVisible()
    for (const tab of ['Agents', 'Workflows', 'Automations', 'Plugins', 'Remote']) {
      await expect(hub.locator('.hub-tabs').getByRole('button', { name: tab, exact: true })).toBeVisible()
    }

    // Built-in roles load and are read-only.
    const reviewer = hub.locator('.hub-card').filter({ hasText: 'Code Reviewer' })
    await expect(reviewer).toBeVisible()
    await expect(reviewer).toContainText('built-in')
    await expect(reviewer.getByRole('button', { name: 'Delete' })).toHaveCount(0)
    await expect(hub.locator('.hub-card')).toHaveCount(5)

    // Validation error is shown instead of saving.
    await hub.getByPlaceholder('Release notes editor').fill('Release Scribe')
    await hub.getByRole('button', { name: 'Add subagent' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('at least 10 characters')

    // Create with provider and model overrides.
    await hub.getByPlaceholder('Short summary shown in pickers').fill('Writes release notes from merged changes')
    await hub.locator('.hub-section select').selectOption('anthropic')
    await hub.getByPlaceholder('e.g. claude-sonnet-4-5 or provider:model').fill('claude-test-small')
    await hub.locator('textarea[placeholder^="Describe how this specialist"]').fill(
      'Write concise release notes grouped by change type and cite affected modules.'
    )
    await hub.getByRole('button', { name: 'Add subagent' }).click()

    const card = hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })
    await expect(card).toBeVisible()
    await expect(card).toContainText('release-scribe')
    await expect(card).toContainText('custom')
    await expect(card).toContainText('anthropic:claude-test-small')
    await expect.poll(() =>
      readJsonFile<any[]>(smart, 'subagents.json').some(
        (agent) => agent.name === 'Release Scribe' && agent.provider === 'anthropic' && agent.model === 'claude-test-small'
      )
    ).toBe(true)

    // Survives a tab remount (loaded from disk).
    await hub.locator('.hub-tabs').getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(hub.locator('.hub-plugin-bar')).toBeVisible()
    await hub.locator('.hub-tabs').getByRole('button', { name: 'Agents', exact: true }).click()
    const reloaded = hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })
    await expect(reloaded).toBeVisible()

    // Edit keeps the id and updates storage.
    await reloaded.getByRole('button', { name: 'Edit' }).click()
    await hub.getByPlaceholder('Short summary shown in pickers').fill('Edited summary for release notes')
    await hub.getByRole('button', { name: 'Save changes' }).click()
    await expect(hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })).toContainText('Edited summary for release notes')
    await expect.poll(() => readJsonFile<any[]>(smart, 'subagents.json').length).toBe(1)

    // Delete removes it from the list and from disk.
    await hub.locator('.hub-card').filter({ hasText: 'Release Scribe' }).getByRole('button', { name: 'Delete' }).click()
    await expect(hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })).toHaveCount(0)
    await expect(hub.locator('.hub-card')).toHaveCount(5)
    await expect.poll(() => readJsonFile<any[]>(smart, 'subagents.json').length).toBe(0)
  })
})

test.describe('Hub — plugins marketplace', () => {
  test('installs, injects skills into chat, disables, re-enables and uninstalls', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': 'print(1)\n' })
    await openProject(smart, root)
    const hub = await openHubTab(smart, 'Plugins')
    await expect(hub.locator('.hub-tab-body > .hint').filter({ hasText: 'Source:' })).toContainText('built-in catalog')
    await expect(hub.locator('.hub-card')).toHaveCount(3)

    // Search filters the catalog.
    const search = hub.getByPlaceholder('e.g. changelog, sql, accessibility')
    await search.fill('changelog')
    await expect(hub.locator('.hub-card')).toHaveCount(1)
    await expect(hub.locator('.hub-card')).toContainText('Changelog Writer')
    await search.fill('no-such-plugin-xyz')
    await expect(hub.locator('.hub-card')).toHaveCount(0)
    await expect(hub.locator('.hub-tab-body')).toContainText('No plugins match this search.')
    await search.fill('')

    // Install the bundled plugin.
    const card = hub.locator('.hub-card').filter({ hasText: 'Changelog Writer' })
    await card.getByRole('button', { name: 'Install' }).click()
    await expect(card.locator('.hub-pill')).toHaveText('installed')
    await expect(card.getByRole('button', { name: 'Disable' })).toBeVisible()
    const pluginDir = join(userDataDir(smart.home), 'plugins', 'changelog-writer')
    expect(existsSync(join(pluginDir, 'plugin.json'))).toBe(true)
    const skillFile = join(pluginDir, 'skills', 'changelog', 'SKILL.md')
    expect(existsSync(skillFile)).toBe(true)
    expect(readFileSync(skillFile, 'utf8')).toContain('name: changelog')
    expect(readJsonFile<any>(smart, join('plugins', 'registry.json')).installedAt['changelog-writer']).toBeGreaterThan(0)

    await closeHub(smart)

    // Installed + enabled plugin skill is attached to the chat system prompt.
    fake.reply('Updated the changelog.')
    await ask(smart, 'Update the changelog for this release')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Updated the changelog.')
    const withSkill = fake.messageRequests.at(-1)!.body
    expect(JSON.stringify(withSkill.system)).toContain('### Skill: changelog')

    // Disabling removes it from prompts.
    const hub2 = await openHubTab(smart, 'Plugins')
    const card2 = hub2.locator('.hub-card').filter({ hasText: 'Changelog Writer' })
    await card2.getByRole('button', { name: 'Disable' }).click()
    await expect(card2.locator('.hub-pill')).toHaveText('disabled')
    expect(readJsonFile<any>(smart, join('plugins', 'registry.json')).enabled['changelog-writer']).toBe(false)
    await closeHub(smart)

    fake.reply('No changelog skill this time.')
    await ask(smart, 'Update the changelog for the release')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('No changelog skill this time.')
    const withoutSkill = fake.messageRequests.at(-1)!.body
    expect(JSON.stringify(withoutSkill.system)).not.toContain('### Skill: changelog')

    // Re-enable then uninstall: files and registry entries are removed.
    const hub3 = await openHubTab(smart, 'Plugins')
    const card3 = hub3.locator('.hub-card').filter({ hasText: 'Changelog Writer' })
    await card3.getByRole('button', { name: 'Enable' }).click()
    await expect(card3.locator('.hub-pill')).toHaveText('installed')
    await card3.getByRole('button', { name: 'Uninstall' }).click()
    await expect(card3.locator('.hub-pill')).toHaveCount(0)
    await expect(card3.getByRole('button', { name: 'Install' })).toBeVisible()
    expect(existsSync(pluginDir)).toBe(false)
    expect(readJsonFile<any>(smart, join('plugins', 'registry.json')).installedAt).toEqual({})
  })

  test('refreshes from a registry URL, reports skipped entries and installs a registry plugin', async ({ smart }) => {
    const catalog = {
      plugins: [
        {
          id: 'release-notes-helper',
          name: 'Release Notes Helper',
          version: '1.2.0',
          description: 'Formats release notes from merged change titles.',
          author: 'E2E Registry',
          homepage: 'https://example.com/release-notes',
          keywords: ['release', 'notes'],
          skills: [
            {
              name: 'release-notes',
              description: 'Format release notes for a version',
              body: 'When asked to format release notes, group entries under Added, Changed, Fixed and Removed and list migration steps.'
            }
          ]
        },
        { id: 'NOT VALID', name: '', version: 'x', skills: [] }
      ]
    }
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(catalog))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const hub = await openHubTab(smart, 'Plugins')
      const url = `http://127.0.0.1:${port}/catalog.json`
      await hub.getByPlaceholder('https://example.com/smartide-plugins.json').fill(url)
      await hub.getByRole('button', { name: 'Refresh catalog' }).click()
      await expect(hub.locator('.hub-tab-body > .hint').filter({ hasText: 'Source:' })).toContainText('Source: registry')
      await expect(hub.locator('.hub-tab-body > .hint').filter({ hasText: 'Source:' })).toContainText('1 invalid entries skipped')
      await expect(hub.locator('.hub-card')).toHaveCount(1)
      const card = hub.locator('.hub-card').filter({ hasText: 'Release Notes Helper' })
      await expect(card).toContainText('E2E Registry')
      await expect(card).toContainText('1.2.0')
      await card.getByRole('button', { name: 'Install' }).click()
      await expect(card.locator('.hub-pill')).toHaveText('installed')
      expect(existsSync(join(userDataDir(smart.home), 'plugins', 'release-notes-helper', 'skills', 'release-notes', 'SKILL.md'))).toBe(true)
      expect(existsSync(join(userDataDir(smart.home), 'plugins', 'catalog-cache.json'))).toBe(true)

      // Clearing the URL falls back to the bundled catalog.
      await hub.getByPlaceholder('https://example.com/smartide-plugins.json').fill('')
      await hub.getByRole('button', { name: 'Refresh catalog' }).click()
      await expect(hub.locator('.hub-tab-body > .hint').filter({ hasText: 'Source:' })).toContainText('Source: built-in catalog')
      await expect(hub.locator('.hub-card')).toHaveCount(3)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('replaces an installed plugin cleanly and rolls back when the registry cannot be written', async ({ smart }) => {
    const manifest = (version: string, skill: string, body: string) => ({
      id: 'atomic-demo',
      name: 'Atomic Demo',
      version,
      description: 'Plugin used to verify atomic replacement.',
      author: 'E2E',
      homepage: '',
      keywords: [],
      skills: [{ name: skill, description: `${skill} skill`, body }]
    })
    const install = (value: ReturnType<typeof manifest>) =>
      smart.ide.evaluate((plugin) => (window as any).smartide.plugins.install(plugin), value)

    const root = join(userDataDir(smart.home), 'plugins')
    const target = join(root, 'atomic-demo')
    const leftovers = () => readdirSync(root).filter((entry) => entry.startsWith('.staging-') || entry.startsWith('.backup-'))

    await install(manifest('1.0.0', 'alpha', 'Alpha skill instructions for the first version.'))
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe('1.0.0')
    expect(existsSync(join(target, 'skills', 'alpha', 'SKILL.md'))).toBe(true)

    await install(manifest('1.1.0', 'beta', 'Beta skill instructions for the upgraded version.'))
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe('1.1.0')
    expect(existsSync(join(target, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(target, 'skills', 'alpha'))).toBe(false)
    expect(leftovers()).toEqual([])

    // A directory where registry.json belongs makes the registry write fail after the folder swap.
    const registryFile = userDataFile(smart, join('plugins', 'registry.json'))
    const savedRegistry = readFileSync(registryFile, 'utf8')
    rmSync(registryFile, { force: true })
    mkdirSync(registryFile)
    try {
      const failed = await install(manifest('1.2.0', 'gamma', 'Gamma skill instructions for the broken version.'))
        .then(() => false)
        .catch(() => true)
      expect(failed).toBe(true)
    } finally {
      rmSync(registryFile, { recursive: true, force: true })
      writeFileSync(registryFile, savedRegistry, 'utf8')
    }
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe('1.1.0')
    expect(existsSync(join(target, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(target, 'skills', 'gamma'))).toBe(false)
    expect(leftovers()).toEqual([])
  })

  test('rejects a non-http registry URL', async ({ smart }) => {
    const hub = await openHubTab(smart, 'Plugins')
    await hub.getByPlaceholder('https://example.com/smartide-plugins.json').fill('file:///etc/passwd')
    await hub.getByRole('button', { name: 'Refresh catalog' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('Only https links can be opened.')
    await expect(hub.locator('.hub-card')).toHaveCount(3)
  })
})

test.describe('Hub — workflows', () => {
  test('creates a two-step workflow, runs it with per-step model and subagent overrides', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)

    const seen: any[] = []
    fake.responder = (body) => {
      if (!body.stream) return { blocks: [{ type: 'text', text: 'not a planner call' }] }
      seen.push(body)
      const last = body.messages.at(-1)
      const toolResult =
        Array.isArray(last?.content) && last.content.some((block: any) => block.type === 'tool_result')
      if (toolResult) return { blocks: [{ type: 'text', text: 'Step finished.' }] }
      const first = body.messages?.[0]
      const task = typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '')
      if (task.includes('alpha.txt')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'alpha.txt', content: 'alpha\n' } }] }
      }
      if (task.includes('beta.txt')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'beta.txt', content: 'beta\n' } }] }
      }
      return { blocks: [{ type: 'text', text: 'Nothing matched.' }] }
    }

    const hub = await openHubTab(smart, 'Workflows')
    await expect(hub.locator('.hub-tab-body')).toContainText('No workflows yet.')

    // Validation.
    await hub.getByRole('button', { name: 'Create workflow' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('Name the workflow')

    await hub.getByPlaceholder('Ship feature with review').fill('Ship feature pipeline')
    await hub.getByPlaceholder('Optional summary').fill('Two-step workflow with a per-step model override')

    const step1 = hub.locator('.hub-step-card').nth(0)
    await step1.locator('input[placeholder="Implement feature"]').fill('Alpha step')
    await step1.locator('select').selectOption('test-engineer')
    await step1.locator('input[placeholder^="e.g. gemini"]').fill('claude-test-small')
    await step1.locator('textarea[placeholder="What should this step deliver?"]').fill('Create alpha.txt with alpha content')

    await hub.getByRole('button', { name: 'Add step' }).click()
    await expect(hub.locator('.hub-step-card')).toHaveCount(2)
    const step2 = hub.locator('.hub-step-card').nth(1)
    await step2.locator('input[placeholder="Implement feature"]').fill('Beta step')
    await step2.locator('textarea[placeholder="What should this step deliver?"]').fill('Create beta.txt with beta content')
    await step2.locator('.hub-deps input[type="checkbox"]').check()

    await hub.getByRole('button', { name: 'Create workflow' }).click()

    const workflowsSection = hub.locator('.hub-section').filter({ hasText: /^Workflows/ })
    const workflowCard = workflowsSection.locator('.hub-card').filter({ hasText: 'Ship feature pipeline' })
    await expect(workflowCard).toBeVisible()
    await expect(workflowCard.locator('.hub-tag').first()).toHaveText('2 steps')
    await expect(workflowCard.locator('.hub-step-chip')).toHaveText([
      '1. Alpha step · test-engineer · claude-test-small',
      '2. Beta step · after step-1'
    ])
    await expect.poll(() => readJsonFileOrNull<any[]>(smart, 'workflows.json')?.length ?? 0).toBe(1)
    await expect.poll(() => readJsonFileOrNull<any[]>(smart, 'workflows.json')?.[0]?.steps?.length ?? 0).toBe(2)
    const stored = readJsonFile<any[]>(smart, 'workflows.json')[0]
    expect(stored.steps[0]).toMatchObject({ title: 'Alpha step', subagent: 'test-engineer', model: 'claude-test-small', dependsOn: [] })
    expect(stored.steps[1]).toMatchObject({ title: 'Beta step', subagent: null, model: null, dependsOn: ['step-1'] })

    // Run the workflow: step 1 gets claude-test-small + Test Engineer, step 2 runs after it with the default model.
    await workflowCard.getByRole('button', { name: 'Run', exact: true }).click()
    const runsSection = hub.locator('.hub-section').filter({ hasText: /^Runs/ })
    const runCard = runsSection.locator('.hub-card').filter({ hasText: 'Ship feature pipeline' })
    await expect(runCard.locator('.hub-card-head > div > .hub-pill')).toHaveText('done', { timeout: 60_000 })
    await expect(runCard.locator('.hub-run-step')).toHaveCount(2)
    await expect(runCard.locator('.hub-run-step .hub-pill')).toHaveText(['done', 'done'])
    await expect(runCard.locator('.hub-run-step').nth(0)).toContainText('Alpha step · test-engineer · claude-test-small')
    await expect(runCard.locator('.hub-run-step').nth(1)).toContainText('Beta step')

    const alphaRequests = seen.filter((body) => JSON.stringify(body.messages?.[0] ?? '').includes('alpha.txt'))
    const betaRequests = seen.filter((body) => JSON.stringify(body.messages?.[0] ?? '').includes('beta.txt'))
    expect(alphaRequests.length).toBeGreaterThan(0)
    expect(betaRequests.length).toBeGreaterThan(0)
    expect(alphaRequests[0].model).toBe('claude-test-small')
    expect(JSON.stringify(alphaRequests[0].system)).toContain('Subagent role: Test Engineer')
    expect(JSON.stringify(alphaRequests[0].messages[0])).toContain('Alpha step')
    expect(betaRequests[0].model).toBe('claude-test-large')
    expect(JSON.stringify(betaRequests[0].system)).not.toContain('Subagent role: Test Engineer')
    expect(JSON.stringify(betaRequests[0].messages[0])).toContain('Alpha step')

    // Edit the workflow description and confirm the change persists.
    await workflowCard.getByRole('button', { name: 'Edit' }).click()
    await hub.getByPlaceholder('Optional summary').fill('Updated summary after the run')
    await hub.getByRole('button', { name: 'Save workflow' }).click()
    await expect(workflowCard).toContainText('Updated summary after the run')
    await expect.poll(() => readJsonFile<any[]>(smart, 'workflows.json')[0].description).toBe('Updated summary after the run')
  })

  test('a failing workflow step blocks its dependents', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': '' }, { git: true })
    await openProject(smart, root)
    fake.responder = (body) => {
      if (!body.stream) return { blocks: [{ type: 'text', text: 'unused' }] }
      return { blocks: [], status: 500 }
    }
    const hub = await openHubTab(smart, 'Workflows')
    await hub.getByPlaceholder('Ship feature with review').fill('Broken pipeline')
    const step1 = hub.locator('.hub-step-card').nth(0)
    await step1.locator('input[placeholder="Implement feature"]').fill('First step')
    await step1.locator('textarea[placeholder="What should this step deliver?"]').fill('Create first.txt with content')
    await hub.getByRole('button', { name: 'Add step' }).click()
    const step2 = hub.locator('.hub-step-card').nth(1)
    await step2.locator('input[placeholder="Implement feature"]').fill('Second step')
    await step2.locator('textarea[placeholder="What should this step deliver?"]').fill('Create second.txt with content')
    await step2.locator('.hub-deps input[type="checkbox"]').check()
    await hub.getByRole('button', { name: 'Create workflow' }).click()

    const workflowsSection = hub.locator('.hub-section').filter({ hasText: /^Workflows/ })
    await workflowsSection.locator('.hub-card').filter({ hasText: 'Broken pipeline' }).getByRole('button', { name: 'Run', exact: true }).click()
    const runsSection = hub.locator('.hub-section').filter({ hasText: /^Runs/ })
    const runCard = runsSection.locator('.hub-card').filter({ hasText: 'Broken pipeline' })
    await expect(runCard.locator('.hub-card-head > div > .hub-pill')).toHaveText('failed', { timeout: 60_000 })
    await expect(runCard.locator('.hub-run-step .hub-pill')).toHaveText(['failed', 'blocked'])
    await expect(runCard).toContainText('Prerequisite step')
  })
})

test.describe('Hub — scheduled automations', () => {
  test('creates a schedule, pauses, runs now with model/subagent, edits and deletes', async ({ smart, fake }) => {
    const root = makeProject({ 'package.json': '{"name":"demo"}\n' })
    await openProject(smart, root)

    const seen: any[] = []
    fake.responder = (body) => {
      seen.push(body)
      return { blocks: [{ type: 'text', text: 'Automated audit complete: no issues.' }] }
    }

    const hub = await openHubTab(smart, 'Automations')
    await expect(hub.locator('.hub-tab-body')).toContainText('No automations yet.')

    // Validation first.
    await hub.getByRole('button', { name: 'Schedule automation' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('Name the automation')

    // Schedule kind segmented control swaps the inputs.
    await hub.getByRole('button', { name: 'Daily at', exact: true }).click()
    await expect(hub.locator('input[type="time"]')).toBeVisible()
    await hub.getByRole('button', { name: 'Once at', exact: true }).click()
    await expect(hub.locator('input[type="datetime-local"]')).toBeVisible()
    await hub.getByRole('button', { name: 'Every N minutes', exact: true }).click()
    await expect(hub.locator('input[type="number"]')).toHaveValue('60')

    await hub.getByPlaceholder('Nightly dependency audit').fill('Nightly audit')
    await hub.getByLabel('Subagent').selectOption('code-reviewer')
    await hub.getByPlaceholder('e.g. anthropic:claude-sonnet-4-5').fill('claude-test-small')
    await hub.getByPlaceholder('Audit package.json for outdated or vulnerable dependencies and report findings…').fill(
      'Audit the project files and report findings.'
    )
    await hub.getByRole('button', { name: 'Schedule automation' }).click()

    const section = hub.locator('.hub-section').filter({ hasText: /^Automations/ })
    const card = section.locator('.hub-card').filter({ hasText: 'Nightly audit' })
    await expect(card).toBeVisible()
    await expect(card.locator('.hub-pill')).toHaveText('enabled')
    await expect(card).toContainText('Every 1 hour')
    await expect(card).toContainText('Runs: 0')
    await expect(card).toContainText('code-reviewer')
    await expect(card).toContainText('claude-test-small')
    await expect(card.getByRole('button', { name: 'Run now' })).toBeDisabled()
    await expect.poll(() => readJsonFileOrNull<any[]>(smart, 'automations.json')?.length ?? 0).toBe(1)
    await expect.poll(() => readJsonFileOrNull<any[]>(smart, 'automations.json')?.[0]?.subagent ?? '').toBe('code-reviewer')
    const first = readJsonFile<any[]>(smart, 'automations.json')[0]
    expect(first).toMatchObject({
      name: 'Nightly audit',
      enabled: true,
      subagent: 'code-reviewer',
      model: 'claude-test-small',
      schedule: { kind: 'interval', everyMinutes: 60 }
    })

    // Pause makes manual runs available and persists enabled=false.
    await card.getByRole('button', { name: 'Pause', exact: true }).click()
    await expect(card.locator('.hub-pill')).toHaveText('paused')
    await expect(card).toContainText('Next: paused')
    await expect.poll(() => readJsonFile<any[]>(smart, 'automations.json')[0].enabled).toBe(false)
    await expect(card.getByRole('button', { name: 'Run now' })).toBeEnabled()

    // Run once now against the fake Anthropic API.
    await card.getByRole('button', { name: 'Run now' }).click()
    await expect(card.locator('pre.hub-output')).toContainText('Automated audit complete: no issues.', { timeout: 30_000 })
    await expect(card).toContainText('(ok)')
    await expect(card).toContainText('Runs: 1')
    expect(seen.length).toBeGreaterThan(0)
    const request = seen.at(-1)!
    expect(request.model).toBe('claude-test-small')
    expect(JSON.stringify(request.system ?? '')).toContain('Subagent role: Code Reviewer')
    expect(JSON.stringify(request.messages?.[0] ?? '')).toContain('scheduled automation')
    await expect.poll(() => readJsonFile<any[]>(smart, 'automations.json')[0].lastStatus).toBe('ok')
    expect(readJsonFile<any[]>(smart, 'automations.json')[0].runCount).toBe(1)

    // Re-enable, edit the name, then delete.
    await card.getByRole('button', { name: 'Enable', exact: true }).click()
    await expect(card.locator('.hub-pill')).toHaveText('enabled')
    await card.getByRole('button', { name: 'Edit' }).click()
    await expect(hub.locator('.hub-section').filter({ hasText: /^Edit automation/ }).getByRole('heading', { name: 'Edit automation' })).toBeVisible()
    await hub.getByPlaceholder('Nightly dependency audit').fill('Nightly audit v2')
    await hub.getByRole('button', { name: 'Save automation' }).click()
    await expect(hub.getByRole('heading', { name: 'New automation' })).toBeVisible()
    const renamed = section.locator('.hub-card').filter({ hasText: 'Nightly audit v2' })
    await expect(renamed).toBeVisible()
    await expect.poll(() => readJsonFile<any[]>(smart, 'automations.json')[0].name).toBe('Nightly audit v2')
    await renamed.getByRole('button', { name: 'Delete' }).click()
    await expect(section.locator('.hub-card')).toHaveCount(0)
    await expect(section).toContainText('No automations yet.')
    await expect.poll(() => readJsonFile<any[]>(smart, 'automations.json').length).toBe(0)
  })
})

test.describe('Hub — remote SSH hosts', () => {
  test('validates, saves, tests, runs, browses, edits and removes a host', async ({ smart }) => {
    const hub = await openHubTab(smart, 'Remote')
    await expect(hub.locator('.hub-tab-body')).toContainText('No remote hosts yet.')

    // Validation: host and user are required.
    await hub.getByRole('button', { name: 'Add host' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('Host must be a hostname or IP address')
    await hub.getByPlaceholder('192.168.1.20 or build.example.com').fill('127.0.0.1')
    await hub.getByRole('button', { name: 'Add host' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('SSH user is required')

    await hub.getByPlaceholder('Build server').fill('Closed port box')
    await hub.getByPlaceholder('deploy').fill('e2e')
    await hub.locator('input[type="number"]').fill('1')
    await hub.getByPlaceholder('~ or /srv/app').fill('/srv/app')
    await hub.getByRole('button', { name: 'Add host' }).click()

    const card = hub.locator('.hub-card').filter({ hasText: 'Closed port box' })
    await expect(card).toBeVisible()
    await expect(card).toContainText('e2e@127.0.0.1:1')
    await expect(card).toContainText('/srv/app')
    await expect.poll(() => readJsonFile<any[]>(smart, 'remoteHosts.json').length).toBe(1)
    expect(readJsonFile<any[]>(smart, 'remoteHosts.json')[0]).toMatchObject({
      name: 'Closed port box',
      host: '127.0.0.1',
      port: 1,
      user: 'e2e',
      remoteRoot: '/srv/app'
    })

    // Test against a closed port: must fail cleanly and quickly (or report missing OpenSSH).
    await card.getByRole('button', { name: 'Test', exact: true }).click()
    const output = card.locator('.hub-remote-output')
    await expect(output).toContainText('Failed ·', { timeout: 30_000 })
    await expect(output).toContainText(/SSH could not connect|OpenSSH client/)

    // Running a remote command reports the same clean failure.
    await card.getByPlaceholder('Run a command on the host (e.g. ls -la, uname -a)…').fill('echo hello')
    await card.locator('.hub-remote-run').getByRole('button', { name: 'Run', exact: true }).click()
    await expect(output).toContainText('Failed ·', { timeout: 30_000 })

    // Browse returns an error state instead of crashing.
    await card.getByRole('button', { name: 'Browse' }).click()
    const browse = card.locator('.hub-browse')
    await expect(browse).toBeVisible({ timeout: 30_000 })
    await expect(browse).toContainText('/srv/app')
    await expect(browse.locator('.hint.warn')).toBeVisible()

    // Edit the display name.
    await card.getByRole('button', { name: 'Edit' }).click()
    await expect(hub.getByRole('heading', { name: 'Edit host' })).toBeVisible()
    await hub.getByPlaceholder('Build server').fill('Renamed box')
    await hub.getByRole('button', { name: 'Save host' }).click()
    const renamed = hub.locator('.hub-card').filter({ hasText: 'Renamed box' })
    await expect(renamed).toBeVisible()
    await expect.poll(() => readJsonFile<any[]>(smart, 'remoteHosts.json')[0].name).toBe('Renamed box')

    // Remove.
    await renamed.getByRole('button', { name: 'Remove' }).click()
    await expect(hub.locator('.hub-card')).toHaveCount(0)
    await expect(hub.locator('.hub-tab-body')).toContainText('No remote hosts yet.')
    await expect.poll(() => readJsonFile<any[]>(smart, 'remoteHosts.json').length).toBe(0)
  })
})

test.describe('permission presets', () => {
  test('read-only blocks agent edits, commands and terminal input; workspace allows writes again', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': 'print(1)\n' })
    await openProject(smart, root)

    // Switch to read-only in the Settings dialog of the overlay window.
    const panel = await openSettings(smart)
    const group = panel.getByRole('group', { name: 'Permission preset' })
    await expect(group.getByRole('button', { name: 'Workspace', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await group.getByRole('button', { name: 'Read-only', exact: true }).click()
    await expect(group.getByRole('button', { name: 'Read-only', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel).toContainText('Agents can read, search and draft plans, but file edits and commands that change anything are blocked')
    await expect.poll(() => {
      try {
        return readJsonFile<any>(smart, 'settings.json').permissionPreset
      } catch {
        return undefined
      }
    }).toBe('read-only')
    await panel.getByRole('button', { name: 'Close settings' }).click()

    // Chat: write_file is denied and the model is told why.
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'blocked.txt', content: 'nope' } }] },
      { blocks: [{ type: 'text', text: 'Write blocked as expected.' }] }
    )
    await ask(smart, 'Create blocked.txt')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Write blocked as expected.', { timeout: 30_000 })
    expect(existsSync(join(root, 'blocked.txt'))).toBe(false)
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).toContain('read-only permission preset blocks file edits')

    // Chat: run_command is denied outright, without an approval card.
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'run_command', input: { command: 'echo hi > blocked-cmd.txt' } }] },
      { blocks: [{ type: 'text', text: 'Command blocked as expected.' }] }
    )
    await ask(smart, 'Run the command')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Command blocked as expected.', { timeout: 30_000 })
    await expect(smart.ide.locator('.chat-approval')).toHaveCount(0)
    expect(existsSync(join(root, 'blocked-cmd.txt'))).toBe(false)
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).toContain('read-only permission preset blocks')

    // Terminal: write commands are blocked, read-only commands still run.
    const term = smart.ide.locator('.dock-terminal .xterm')
    await expect(term).toBeVisible({ timeout: 20_000 })
    await term.click()
    const rows = smart.ide.locator('.dock-terminal .xterm-rows')
    await smart.ide.keyboard.type('echo BLOCKED > blocked-term.txt\n')
    await expect(rows).toContainText('[read-only permission preset] blocked: echo BLOCKED > blocked-term.txt', { timeout: 20_000 })
    expect(existsSync(join(root, 'blocked-term.txt'))).toBe(false)
    await smart.ide.keyboard.type('echo READONLY_OK\n')
    await expect(rows).toContainText('READONLY_OK', { timeout: 20_000 })

    // Workspace preset: the write goes through again.
    await choosePreset(smart, 'Workspace')
    await expect.poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset ?? 'workspace').toBe('workspace')
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'ok.txt', content: 'written\n' } }] },
      { blocks: [{ type: 'text', text: 'Wrote ok.txt.' }] }
    )
    await ask(smart, 'Create ok.txt')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Wrote ok.txt.', { timeout: 30_000 })
    expect(readFileSync(join(root, 'ok.txt'), 'utf8')).toBe('written\n')
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).not.toContain('read-only permission preset blocks')

    // Unrestricted preset persists too.
    await choosePreset(smart, 'Unrestricted')
    await expect.poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset).toBe('unrestricted')
    const panel2 = await openSettings(smart)
    await expect(panel2.getByRole('group', { name: 'Permission preset' }).getByRole('button', { name: 'Unrestricted', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel2).toContainText('without asking for approval')
  })

  test('a saved preset survives an app restart', async ({ smart }) => {
    await choosePreset(smart, 'Read-only')
    await expect.poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset).toBe('read-only')
    // Same profile, fresh launch: the Settings dialog shows the stored preset.
    await smart.app.close().catch(() => undefined)
    const { launchSmartIde } = await import('./support/app')
    const second = await launchSmartIde(null, { home: smart.home })
    try {
      const panel = await openSettings(second)
      await expect(
        panel.getByRole('group', { name: 'Permission preset' }).getByRole('button', { name: 'Read-only', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await second.app.close().catch(() => undefined)
      rmSync(second.home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})

test.describe('Hub — per-step model choice for plans', () => {
  test('pending plan steps use the chosen provider, model and subagent', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)
    const plan = {
      title: 'Add one and two modules',
      steps: [
        { id: 'first', title: 'First module', task: 'Create one.py with value one', requirements: [], dependsOn: [] },
        { id: 'second', title: 'Second module', task: 'Create two.py with value two', requirements: [], dependsOn: ['first'] }
      ]
    }
    const seen: any[] = []
    fake.responder = (body) => {
      if (!body.stream) {
        return { blocks: [{ type: 'text', text: '```json\n' + JSON.stringify(plan) + '\n```' }] }
      }
      seen.push(body)
      const last = body.messages.at(-1)
      const toolResult =
        Array.isArray(last?.content) && last.content.some((block: any) => block.type === 'tool_result')
      if (toolResult) return { blocks: [{ type: 'text', text: 'Step complete.' }] }
      const first = body.messages?.[0]
      const task = typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '')
      if (task.includes('one.py')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'one.py', content: 'ONE = 1\n' } }] }
      }
      if (task.includes('two.py')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'two.py', content: 'TWO = 2\n' } }] }
      }
      return { blocks: [{ type: 'text', text: 'Step complete.' }] }
    }

    await smart.ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
    const panel = smart.ide.locator('.ide-runs')
    await expect(panel).not.toHaveClass(/closed/)
    await panel.getByRole('group', { name: 'Composer mode' }).getByRole('button', { name: 'Plan' }).click()
    await panel.locator('.runs-compose textarea').fill('Add one and two helper modules')
    await panel.getByRole('button', { name: 'Make plan' }).click()

    await expect(panel.locator('.runs-plan-name')).toHaveText('Add one and two modules', { timeout: 30_000 })
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('draft')
    await expect(panel.locator('.plan-card-title')).toHaveText(['First module', 'Second module'])
    await expect(panel.locator('.plan-step-model-row')).toHaveCount(0)

    // Open the per-step panel and configure step #1.
    await panel.getByRole('button', { name: 'Step models (2)' }).click()
    await expect(panel.locator('.plan-step-model-row')).toHaveCount(2)
    await expect(panel.locator('.plan-step-model-name')).toHaveText(['#1', '#2'])
    const row = panel.locator('.plan-step-model-row').first()
    await row.getByLabel('Provider for #1').selectOption('anthropic')
    await row.getByLabel('Model for #1').fill('claude-test-small')
    await row.getByLabel('Subagent for #1').selectOption({ label: 'Test Engineer' })
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.locator('.runs-notice')).toContainText('Step #1 options saved.')
    await expect(panel.getByRole('button', { name: 'Hide step models' })).toBeVisible()

    // The saved options are reflected in the persisted plan.
    const storedPlans = readJsonFile<any[]>(smart, join('checkpoints', 'plan-checkpoints.json'))
    const storedStep = storedPlans[0].steps.find((step: any) => step.id === 'first')
    expect(storedStep).toMatchObject({ provider: 'anthropic', model: 'claude-test-small', subagent: 'test-engineer' })

    await panel.getByRole('button', { name: 'Run plan' }).click()
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('done', { timeout: 60_000 })
    await expect(panel.locator('.runs-plan-progress')).toHaveText('2/2')

    const oneRequests = seen.filter((body) => JSON.stringify(body.messages?.[0] ?? '').includes('one.py'))
    const twoRequests = seen.filter((body) => JSON.stringify(body.messages?.[0] ?? '').includes('two.py'))
    expect(oneRequests.length).toBeGreaterThan(0)
    expect(twoRequests.length).toBeGreaterThan(0)
    expect(oneRequests[0].model).toBe('claude-test-small')
    expect(JSON.stringify(oneRequests[0].system)).toContain('Subagent role: Test Engineer')
    expect(twoRequests[0].model).toBe('claude-test-large')
    expect(JSON.stringify(twoRequests[0].system)).not.toContain('Subagent role: Test Engineer')
  })
})

test.describe('voice mode', () => {
  test('shows a notice when the microphone is unavailable and can be dismissed', async ({ smart }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await smart.ide.evaluate(() => {
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          throw new DOMException('Requested device not found', 'NotFoundError')
        }
      })
    })
    const button = smart.ide.locator('.chat-voice-btn')
    await expect(button).toHaveText('Voice')
    await button.click()
    const bar = smart.ide.locator('.chat-voice-bar')
    await expect(bar).toContainText('Microphone unavailable: Requested device not found')
    await expect(button).toHaveText('Voice')
    expect(await smart.ide.evaluate(() => typeof window.smartide.transcribe)).toBe('function')
    await smart.ide.locator('.chat-voice-bar').getByRole('button', { name: 'Dismiss' }).click()
    await expect(smart.ide.locator('.chat-voice-bar')).toHaveCount(0)
  })

  test('toggles listening, speaks the reply aloud and stops cleanly', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    fake.reply('Voice reply is ready.')
    await smart.ide.evaluate(() => {
      const w = window as any
      w.__spoken = []
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: async () => {
          const ctx = new AudioContext()
          const oscillator = ctx.createOscillator()
          const gain = ctx.createGain()
          gain.gain.value = 0
          oscillator.connect(gain)
          const destination = ctx.createMediaStreamDestination()
          gain.connect(destination)
          oscillator.start()
          w.__voiceCtx = ctx
          return destination.stream
        }
      })
      const synth = window.speechSynthesis
      synth.speak = (utterance: SpeechSynthesisUtterance) => {
        w.__spoken.push(utterance.text)
        setTimeout(() => utterance.onend?.(new Event('end') as SpeechSynthesisEvent), 400)
      }
      synth.cancel = () => undefined
    })

    const button = smart.ide.locator('.chat-voice-btn')
    await button.click()
    await expect(button).toHaveText('Listening')
    const bar = smart.ide.locator('.chat-voice-bar')
    await expect(bar).toHaveClass(/on/)
    await expect(bar).toContainText('Listening — pause to send, replies are read aloud')

    // A typed message still works while voice is on; the reply is read aloud.
    await ask(smart, 'Say hello')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Voice reply is ready.', { timeout: 30_000 })
    await expect(button).toHaveText('Speaking', { timeout: 10_000 })
    await expect(bar).toContainText('Speaking reply — microphone paused')
    await expect(button).toHaveText('Listening', { timeout: 10_000 })
    await expect(bar).toContainText('Listening — pause to send, replies are read aloud')
    const spoken = await smart.ide.evaluate(() => (window as any).__spoken as string[])
    expect(spoken.length).toBeGreaterThan(0)
    expect(spoken.join(' ')).toContain('Voice reply is ready.')

    // Stop voice returns to idle and hides the bar.
    await bar.getByRole('button', { name: 'Stop voice' }).click()
    await expect(button).toHaveText('Voice')
    await expect(smart.ide.locator('.chat-voice-bar')).toHaveCount(0)
  })
})

test.describe('Design tab in the assistant', () => {
  test('opens beside Chat, saves the design document, shows Acceptance and generates from Plan', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    const viewTabs = dock.getByRole('tablist', { name: 'Assistant view' })
    await expect(viewTabs.getByRole('tab')).toHaveText(['Design', 'Chat'])
    await expect(viewTabs.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true')
    await viewTabs.getByRole('tab', { name: 'Design' }).click()
    await expect(viewTabs.getByRole('tab', { name: 'Design' })).toHaveAttribute('aria-selected', 'true')
    await expect(dock.locator('.chat-compose')).toHaveCount(0)

    // Plan is the first tab and the default; Design comes next.
    const designTabs = dock.locator('.design-tabs').getByRole('button')
    await expect(designTabs).toHaveText(['Plan', 'Design', 'Acceptance', 'Eval'])
    await expect(designTabs.first()).toHaveAttribute('aria-pressed', 'true')
    await expect(dock.getByLabel('Plan prompt')).toBeVisible()
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()

    const editor = dock.getByLabel('Design document')
    await expect(editor).toBeVisible()
    await editor.fill('# Design\n\n## 1. Requirements\n- FR-1 Users can create tasks.\n')
    await expect(dock.locator('.design-state')).toHaveText('Unsaved changes')
    await dock.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)
    const saved = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(saved.text).toContain('FR-1 Users can create tasks.')

    await dock.locator('.design-tabs').getByRole('button', { name: 'Acceptance', exact: true }).click()
    const row = dock.locator('.acceptance-row[data-requirement="FR-1"]')
    await expect(row).toBeVisible()
    await expect(row).toContainText('Users can create tasks.')

    fake.reply('# Task Tracker\n\n## 1. Requirements\n- FR-1 Users can create tasks.\n- FR-2 Users can complete tasks.\n')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
    await dock.getByLabel('Plan prompt').fill('A small task tracker used by one team.')
    await dock.getByRole('button', { name: 'Generate design' }).click()
    await expect(dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(dock.getByLabel('Design document')).toHaveValue(/# Task Tracker/)
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    await dock.locator('.design-tabs').getByRole('button', { name: 'Eval', exact: true }).click()
    await expect(dock.locator('.eval-panel .eval-head')).toBeVisible()

    await viewTabs.getByRole('tab', { name: 'Chat' }).click()
    await expect(dock.locator('.chat-compose textarea')).toBeVisible()
    await expect(viewTabs.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true')
  })

  test('uploads BRD, email and notes files into the Plan tab and generates from them', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const notesFile = join(smart.home, 'BRD-credit-card.md')
    writeFileSync(
      notesFile,
      '# Business requirements\n- FR-40 Applicants upload pay stubs.\n- NFR-40 Fraud checks finish under 300 ms.\n'
    )
    const emailFile = join(smart.home, 'underwriting-email.eml')
    writeFileSync(
      emailFile,
      'From: risk@example.com\nSubject: Underwriting rules\nManual review is required when the score is below 600.\n'
    )

    const dock = smart.ide.locator('.ide-chat')
    await dock.getByRole('tab', { name: 'Design' }).click()
    await expect(dock.getByLabel('Plan prompt')).toBeVisible()
    await expect(dock.getByRole('button', { name: 'Generate design' })).toBeDisabled()

    await smart.pickOpen([notesFile, emailFile])
    await dock.getByRole('button', { name: 'Upload documents' }).click()
    await expect(dock.locator('.design-source')).toHaveCount(2)
    await expect(dock.locator('.design-source-list')).toContainText('BRD-credit-card.md')
    await expect(dock.locator('.design-source-list')).toContainText('underwriting-email.eml')
    await expect(dock.getByRole('button', { name: 'Generate design' })).toBeEnabled()

    fake.reply(
      '# Credit card underwriting\n\n## 11. Functional requirements\n- FR-1 Applicants upload pay stubs.\n- FR-4 Manual review below a score of 600.\n'
    )
    await dock.getByRole('button', { name: 'Generate design' }).click()
    await expect(dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(dock.getByLabel('Design document')).toHaveValue(/# Credit card underwriting/)

    const sent = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(sent).toContain('Attached source documents')
    expect(sent).toContain('FR-40 Applicants upload pay stubs.')
    expect(sent).toContain('Manual review is required when the score is below 600.')
    expect(sent).toContain('appending FR-4, FR-5')

    await dock.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
    await dock.getByRole('button', { name: 'Remove underwriting-email.eml' }).click()
    await expect(dock.locator('.design-source')).toHaveCount(1)
    await expect(dock.locator('.design-source-list')).not.toContainText('underwriting-email.eml')
    const remaining = await smart.ide.evaluate((scope) => window.smartide.designSources(scope), root)
    expect(remaining.map((source: { name: string }) => source.name)).toEqual(['BRD-credit-card.md'])

    await dock.getByRole('button', { name: 'Clear' }).click()
    await expect(dock.locator('.design-source')).toHaveCount(0)
    await expect(dock.getByRole('button', { name: 'Generate design' })).toBeDisabled()
  })
})

test.describe('Maya avatar', () => {
  test('checks plan and design for gaps and applies approved fixes', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByRole('tab', { name: 'Design' }).click()
    const planPrompt = dock.getByLabel('Plan prompt')
    await expect(planPrompt).toBeVisible()
    await planPrompt.fill(
      'Credit card underwriting app. FR-1 apply, FR-2 KYC. NFR-8 audit logs kept 180 days.'
    )
    await expect
      .poll(() =>
        smart.ide.evaluate(() => {
          const key = Object.keys(window.localStorage).find(
            (name) => name.startsWith('smartide.design.planPrompt.v1:') && name.length > 'smartide.design.planPrompt.v1:'.length
          )
          return key ? window.localStorage.getItem(key) : null
        })
      )
      .toContain('Credit card underwriting app')

    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await expect(avatar).toBeVisible()
    await expect(avatar).toHaveAttribute('data-mood', 'idle')
    await avatar.click()
    const panel = smart.ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel).toBeVisible()
    await expect(panel.locator('.maya-see')).toContainText('Design document:')
    await expect(panel.locator('.maya-see')).toContainText('Plan prompt:')

    await panel.getByRole('button', { name: "What's running?" }).click()
    await expect(panel.locator('.maya-say').last()).toContainText("Here's what I see:")

    fake.reply(
      JSON.stringify({
        summary: 'Two gaps found between the plan and the design document.',
        gaps: [
          {
            severity: 'high',
            area: 'plan',
            title: 'NFR-8 audit log retention missing',
            detail: 'The plan asks for 180 days of audit logs but is not numbered.',
            fix: 'Keep audit logs for 180 days.'
          },
          {
            severity: 'high',
            area: 'design',
            title: 'NFR-9 fraud review SLA missing',
            detail: 'The design document does not cover fraud review latency.',
            fix: 'State that fraud checks finish within 300 ms.'
          }
        ]
      })
    )
    await panel.getByRole('button', { name: 'Check plan & design' }).click()
    await expect(panel.locator('.maya-gap')).toHaveCount(2, { timeout: 30_000 })
    await expect(panel.locator('.maya-gap').first()).toContainText('NFR-8 audit log retention missing')
    const gapRequest = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(gapRequest).toContain('Credit card underwriting app')
    expect(gapRequest).toContain('NFR-8 audit logs kept 180 days')
    expect(gapRequest).toContain('Maya')

    await panel.getByRole('button', { name: 'Add to plan' }).click()
    const planProposal = panel.locator('.maya-proposal').last()
    await expect(planProposal).toContainText('Add "NFR-8 audit log retention missing" to the plan prompt?')
    await planProposal.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(planProposal).toContainText('Added to the plan prompt in Design > Plan.')
    await expect(planPrompt).toHaveValue(/NFR-8 audit log retention missing: Keep audit logs for 180 days\./)
    const storedPlan = await smart.ide.evaluate(() => {
      const key = Object.keys(window.localStorage).find(
        (name) => name.startsWith('smartide.design.planPrompt.v1:') && name.length > 'smartide.design.planPrompt.v1:'.length
      )
      return key ? window.localStorage.getItem(key) : null
    })
    expect(storedPlan).toContain('NFR-8 audit log retention missing: Keep audit logs for 180 days.')

    fake.reply(
      '<<<DESIGN_DOC\n# Design\n\n## Requirements\n- NFR-9 Fraud review finishes within 300 ms.\n>>>DESIGN_DOC'
    )
    await panel.getByRole('button', { name: 'Fix in design' }).click()
    const fixProposal = panel.locator('.maya-proposal').last()
    await expect(fixProposal).toContainText('Fix "NFR-9 fraud review SLA missing" in the design document?')
    await fixProposal.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(fixProposal).toContainText('Saved into the design document', { timeout: 30_000 })
    const savedDoc = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(savedDoc.text).toContain('NFR-9 Fraud review finishes within 300 ms.')

    await panel.getByRole('button', { name: 'Close Maya' }).click()
    await expect(smart.ide.getByRole('dialog', { name: 'Maya' })).toHaveCount(0)
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    await expect(dock.getByLabel('Design document')).toHaveValue(/NFR-9 Fraud review finishes within 300 ms/)
  })

  test('mood follows live work and pausing waits for approval', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await expect(avatar).toHaveAttribute('data-mood', 'idle')

    fake.enqueue({ blocks: [{ type: 'text', text: 'late answer' }], delayMs: 6_000 })
    await ask(smart, 'take your time')
    await expect(smart.ide.locator('.chat-working')).toBeVisible()
    await expect(avatar).toHaveAttribute('data-mood', 'working')

    await avatar.click()
    const panel = smart.ide.getByRole('dialog', { name: 'Maya' })
    await panel.getByRole('button', { name: 'Pause everything' }).click()
    const proposal = panel.locator('.maya-proposal').last()
    await expect(proposal).toContainText('Pause active work?')
    await proposal.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(proposal).toContainText('Stopped the current assistant reply.')
    await expect(smart.ide.locator('.chat-working')).toHaveCount(0)
    await expect(avatar).toHaveAttribute('data-mood', 'idle')
    await panel.getByRole('button', { name: 'Close Maya' }).click()

    fake.enqueue({ blocks: [], status: 401 })
    await ask(smart, 'hello?')
    await expect(smart.ide.locator('.chat-entry.assistant.error')).toContainText('The API key was rejected (401)')
    await expect(avatar).toHaveAttribute('data-mood', 'alert')

    fake.reply('Back online.')
    await ask(smart, 'again')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Back online.')
    await expect(avatar).toHaveAttribute('data-mood', 'happy')
  })

  test('shows only the active project plan and renders answers as bullets', async ({ smart, fake }) => {
    const first = makeProject({ 'a.py': '' })
    const second = makeProject({ 'b.py': '' })
    await openProject(smart, first)
    const plan = {
      title: 'Scoped plan title',
      steps: [
        {
          id: 'step-1',
          title: 'Scoped plan step',
          task: 'Update a.py',
          dependsOn: []
        },
        {
          id: 'step-2',
          title: 'Scoped plan followup',
          task: 'Check a.py',
          dependsOn: ['step-1']
        }
      ]
    }
    fake.responder = (body) => {
      if (!body.stream) {
        return { blocks: [{ type: 'text', text: '```json\n' + JSON.stringify(plan) + '\n```' }] }
      }
      return undefined
    }
    const { ide } = smart
    await ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
    const runs = ide.locator('.ide-runs')
    await expect(runs).not.toHaveClass(/closed/)
    await runs.getByRole('group', { name: 'Composer mode' }).getByRole('button', { name: 'Plan' }).click()
    await runs.locator('.runs-compose textarea').fill('Scope this plan to the first project')
    await runs.getByRole('button', { name: 'Make plan' }).click()
    await expect(runs.locator('.runs-plan-name')).toHaveText('Scoped plan title', { timeout: 30_000 })
    await runs.getByRole('button', { name: 'Hide runs' }).click()

    let avatar = ide.getByRole('button', { name: 'Maya assistant' })
    await avatar.click()
    let panel = ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-see')).toContainText('Plan "Scoped plan title"')
    await expect(ide.locator('.chat-agents')).toContainText('Scoped plan step')

    fake.reply('The assistant is idle. No background runs are active.')
    await panel.getByLabel('Ask Maya').fill('Tell me about the design.')
    await panel.getByRole('button', { name: 'Send', exact: true }).click()
    const answer = panel.locator('.maya-say').last()
    await expect(answer.locator('ul.md-list li')).toHaveCount(2, { timeout: 15_000 })
    await expect(answer.locator('ul.md-list li').first()).toContainText('The assistant is idle.')
    await expect(answer.locator('ul.md-list li').last()).toContainText('No background runs are active.')
    expect(JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})).toContain(
      'Always answer as a bullet list'
    )

    await openProject(smart, second)
    await expect(avatar).toBeVisible()
    await expect(ide.locator('.chat-agents')).toHaveCount(0)
    await avatar.click()
    panel = ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-see')).not.toContainText('Scoped plan title')
    await expect(panel.locator('.maya-see')).toContainText('Nothing is running right now.')

    await ide.getByLabel('Active project').selectOption(first)
    avatar = ide.getByRole('button', { name: 'Maya assistant' })
    await avatar.click()
    panel = ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-see')).toContainText('Plan "Scoped plan title"')
    await expect(ide.locator('.chat-agents')).toContainText('Scoped plan step')

    await ide.getByRole('button', { name: `Close ${first.split(/[\\/]/).pop()}`, exact: true }).click()
    await expect(ide.locator('.chat-agents')).toHaveCount(0)
    await ide.getByRole('button', { name: `Close ${second.split(/[\\/]/).pop()}`, exact: true }).click()
    await expect(ide.locator('.ide-path')).toHaveText('No folder open')
    avatar = ide.getByRole('button', { name: 'Maya assistant' })
    await avatar.click()
    panel = ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-see')).not.toContainText('Scoped plan title')
    await expect(panel.locator('.maya-see')).toContainText('Nothing is running right now.')
  })
})
