import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureSafeStorage, expect, makeProject, openProject, test, userDataDir, type SmartIde, openMayaChat, openMayaAgent, closeMayaPanel } from './support/app'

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
  await smart.ide
    .locator('.hub-sheet .sheet-head')
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await expect(smart.ide.locator('.hub-sheet')).toHaveCount(0)
}

function composer(smart: SmartIde) {
  return smart.ide.locator('.chat-compose textarea')
}

async function ask(smart: SmartIde, text: string): Promise<void> {
  await openMayaChat(smart)
  await composer(smart).fill(text)
  await composer(smart).press('Enter')
}

async function openSettings(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
  return smart.overlay
    .locator('.sheet')
    .filter({ has: smart.overlay.getByRole('heading', { name: 'Settings' }) })
    .first()
}

async function choosePreset(
  smart: SmartIde,
  label: 'Read-only' | 'Workspace' | 'Unrestricted'
): Promise<void> {
  const panel = await openSettings(smart)
  const group = panel.getByRole('group', { name: 'Permission preset' })
  await group.getByRole('button', { name: label, exact: true }).click()
  await expect(group.getByRole('button', { name: label, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await panel.getByRole('button', { name: 'Close settings' }).click()
  await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toHaveCount(0)
}

test.describe('Hub — subagents', () => {
  test('opens with five tabs and creates, edits and deletes a custom subagent', async ({
    smart
  }) => {
    const hub = await openHub(smart)
    await expect(hub.getByRole('heading', { name: 'Hub' })).toBeVisible()
    for (const tab of ['Agents', 'Workflows', 'Automations', 'Plugins', 'Remote']) {
      await expect(
        hub.locator('.hub-tabs').getByRole('button', { name: tab, exact: true })
      ).toBeVisible()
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
    await hub
      .getByPlaceholder('Short summary shown in pickers')
      .fill('Writes release notes from merged changes')
    await hub.locator('.hub-section select').selectOption('anthropic')
    await hub.getByPlaceholder('e.g. claude-sonnet-4-5 or provider:model').fill('claude-test-small')
    await hub
      .locator('textarea[placeholder^="Describe how this specialist"]')
      .fill('Write concise release notes grouped by change type and cite affected modules.')
    await hub.getByRole('button', { name: 'Add subagent' }).click()

    const card = hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })
    await expect(card).toBeVisible()
    await expect(card).toContainText('release-scribe')
    await expect(card).toContainText('custom')
    await expect(card).toContainText('anthropic:claude-test-small')
    await expect
      .poll(() =>
        readJsonFile<any[]>(smart, 'subagents.json').some(
          (agent) =>
            agent.name === 'Release Scribe' &&
            agent.provider === 'anthropic' &&
            agent.model === 'claude-test-small'
        )
      )
      .toBe(true)

    // Survives a tab remount (loaded from disk).
    await hub.locator('.hub-tabs').getByRole('button', { name: 'Plugins', exact: true }).click()
    await expect(hub.locator('.hub-plugin-bar')).toBeVisible()
    await hub.locator('.hub-tabs').getByRole('button', { name: 'Agents', exact: true }).click()
    const reloaded = hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })
    await expect(reloaded).toBeVisible()

    // Edit keeps the id and updates storage.
    await reloaded.getByRole('button', { name: 'Edit' }).click()
    await hub
      .getByPlaceholder('Short summary shown in pickers')
      .fill('Edited summary for release notes')
    await hub.getByRole('button', { name: 'Save changes' }).click()
    await expect(hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })).toContainText(
      'Edited summary for release notes'
    )
    await expect.poll(() => readJsonFile<any[]>(smart, 'subagents.json').length).toBe(1)

    // Delete removes it from the list and from disk.
    await hub
      .locator('.hub-card')
      .filter({ hasText: 'Release Scribe' })
      .getByRole('button', { name: 'Delete' })
      .click()
    await expect(hub.locator('.hub-card').filter({ hasText: 'Release Scribe' })).toHaveCount(0)
    await expect(hub.locator('.hub-card')).toHaveCount(5)
    await expect.poll(() => readJsonFile<any[]>(smart, 'subagents.json').length).toBe(0)
  })
})

test.describe('Hub — plugins marketplace', () => {
  test('installs, injects skills into chat, disables, re-enables and uninstalls', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'a.py': 'print(1)\n' })
    await openProject(smart, root)
    const hub = await openHubTab(smart, 'Plugins')
    await expect(hub.locator('.hub-tab-body > .hint').filter({ hasText: 'Source:' })).toContainText(
      'built-in catalog'
    )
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
    expect(
      readJsonFile<any>(smart, join('plugins', 'registry.json')).installedAt['changelog-writer']
    ).toBeGreaterThan(0)

    await closeHub(smart)

    // Installed + enabled plugin skill is attached to the chat system prompt.
    fake.reply('Updated the changelog.')
    await ask(smart, 'Update the changelog for this release')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'Updated the changelog.'
    )
    const withSkill = fake.messageRequests.at(-1)!.body
    expect(JSON.stringify(withSkill.system)).toContain('### Skill: changelog')

    // Disabling removes it from prompts.
    await closeMayaPanel(smart)
    const hub2 = await openHubTab(smart, 'Plugins')
    const card2 = hub2.locator('.hub-card').filter({ hasText: 'Changelog Writer' })
    await card2.getByRole('button', { name: 'Disable' }).click()
    await expect(card2.locator('.hub-pill')).toHaveText('disabled')
    expect(
      readJsonFile<any>(smart, join('plugins', 'registry.json')).enabled['changelog-writer']
    ).toBe(false)
    await closeHub(smart)

    fake.reply('No changelog skill this time.')
    await ask(smart, 'Update the changelog for the release')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'No changelog skill this time.'
    )
    const withoutSkill = fake.messageRequests.at(-1)!.body
    expect(JSON.stringify(withoutSkill.system)).not.toContain('### Skill: changelog')

    // Re-enable then uninstall: files and registry entries are removed.
    await closeMayaPanel(smart)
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

  test('rejects insecure or private registry URLs and keeps the bundled catalog', async ({
    smart
  }) => {
    const hub = await openHubTab(smart, 'Plugins')
    const registry = hub.getByPlaceholder('https://example.com/smartide-plugins.json')
    const warning = hub.locator('.hub-tab-body > .hint.warn')
    const cards = hub.locator('.hub-card')

    await registry.fill('http://127.0.0.1:9/catalog.json')
    await hub.getByRole('button', { name: 'Refresh catalog' }).click()
    await expect(warning).toContainText('Plugin catalog URLs must use https://.')
    await expect(cards).toHaveCount(3)

    await registry.fill('https://127.0.0.1/catalog.json')
    await hub.getByRole('button', { name: 'Refresh catalog' }).click()
    await expect(warning).toContainText(
      'Plugin catalog URLs must not point at local or private network hosts.'
    )
    await expect(cards).toHaveCount(3)

    await registry.fill('https://user:secret@example.com/catalog.json')
    await hub.getByRole('button', { name: 'Refresh catalog' }).click()
    await expect(warning).toContainText('Plugin catalog URLs must not contain credentials.')
    await expect(cards).toHaveCount(3)
  })

  test('replaces an installed plugin cleanly and rolls back when the registry cannot be written', async ({
    smart
  }) => {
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
    const leftovers = () =>
      readdirSync(root).filter(
        (entry) => entry.startsWith('.staging-') || entry.startsWith('.backup-')
      )

    await install(manifest('1.0.0', 'alpha', 'Alpha skill instructions for the first version.'))
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe(
      '1.0.0'
    )
    expect(existsSync(join(target, 'skills', 'alpha', 'SKILL.md'))).toBe(true)

    await install(manifest('1.1.0', 'beta', 'Beta skill instructions for the upgraded version.'))
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe(
      '1.1.0'
    )
    expect(existsSync(join(target, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(target, 'skills', 'alpha'))).toBe(false)
    expect(leftovers()).toEqual([])

    // A directory where registry.json belongs makes the registry write fail after the folder swap.
    const registryFile = userDataFile(smart, join('plugins', 'registry.json'))
    const savedRegistry = readFileSync(registryFile, 'utf8')
    rmSync(registryFile, { force: true })
    mkdirSync(registryFile)
    try {
      const failed = await install(
        manifest('1.2.0', 'gamma', 'Gamma skill instructions for the broken version.')
      )
        .then(() => false)
        .catch(() => true)
      expect(failed).toBe(true)
    } finally {
      rmSync(registryFile, { recursive: true, force: true })
      writeFileSync(registryFile, savedRegistry, 'utf8')
    }
    expect(readJsonFile<any>(smart, join('plugins', 'atomic-demo', 'plugin.json')).version).toBe(
      '1.1.0'
    )
    expect(existsSync(join(target, 'skills', 'beta', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(target, 'skills', 'gamma'))).toBe(false)
    expect(leftovers()).toEqual([])
  })

  test('rejects a non-http registry URL', async ({ smart }) => {
    const hub = await openHubTab(smart, 'Plugins')
    await hub
      .getByPlaceholder('https://example.com/smartide-plugins.json')
      .fill('file:///etc/passwd')
    await hub.getByRole('button', { name: 'Refresh catalog' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText(
      'Plugin catalog URLs must use https://.'
    )
    await expect(hub.locator('.hub-card')).toHaveCount(3)
  })
})

test.describe('Hub — workflows', () => {
  test('creates a two-step workflow, runs it with per-step model and subagent overrides', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)

    const seen: any[] = []
    fake.responder = (body) => {
      if (!body.stream) return { blocks: [{ type: 'text', text: 'not a planner call' }] }
      seen.push(body)
      const last = body.messages.at(-1)
      const toolResult =
        Array.isArray(last?.content) &&
        last.content.some((block: any) => block.type === 'tool_result')
      if (toolResult) return { blocks: [{ type: 'text', text: 'Step finished.' }] }
      const first = body.messages?.[0]
      const task =
        typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '')
      if (task.includes('alpha.txt')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: { path: 'alpha.txt', content: 'alpha\n' }
            }
          ]
        }
      }
      if (task.includes('beta.txt')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: { path: 'beta.txt', content: 'beta\n' }
            }
          ]
        }
      }
      return { blocks: [{ type: 'text', text: 'Nothing matched.' }] }
    }

    const hub = await openHubTab(smart, 'Workflows')
    await expect(hub.locator('.hub-tab-body')).toContainText('No workflows yet.')

    // Validation.
    await hub.getByRole('button', { name: 'Create workflow' }).click()
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText('Name the workflow')

    await hub.getByPlaceholder('Ship feature with review').fill('Ship feature pipeline')
    await hub
      .getByPlaceholder('Optional summary')
      .fill('Two-step workflow with a per-step model override')

    const step1 = hub.locator('.hub-step-card').nth(0)
    await step1.locator('input[placeholder="Implement feature"]').fill('Alpha step')
    await step1.locator('select').selectOption('test-engineer')
    await step1.locator('input[placeholder^="e.g. gemini"]').fill('claude-test-small')
    await step1
      .locator('textarea[placeholder="What should this step deliver?"]')
      .fill('Create alpha.txt with alpha content')

    await hub.getByRole('button', { name: 'Add step' }).click()
    await expect(hub.locator('.hub-step-card')).toHaveCount(2)
    const step2 = hub.locator('.hub-step-card').nth(1)
    await step2.locator('input[placeholder="Implement feature"]').fill('Beta step')
    await step2
      .locator('textarea[placeholder="What should this step deliver?"]')
      .fill('Create beta.txt with beta content')
    await step2.locator('.hub-deps input[type="checkbox"]').check()

    await hub.getByRole('button', { name: 'Create workflow' }).click()

    const workflowsSection = hub.locator('.hub-section').filter({ hasText: /^Workflows/ })
    const workflowCard = workflowsSection
      .locator('.hub-card')
      .filter({ hasText: 'Ship feature pipeline' })
    await expect(workflowCard).toBeVisible()
    await expect(workflowCard.locator('.hub-tag').first()).toHaveText('2 steps')
    await expect(workflowCard.locator('.hub-step-chip')).toHaveText([
      '1. Alpha step · test-engineer · claude-test-small',
      '2. Beta step · after step-1'
    ])
    await expect.poll(() => readJsonFileOrNull<any[]>(smart, 'workflows.json')?.length ?? 0).toBe(1)
    await expect
      .poll(() => readJsonFileOrNull<any[]>(smart, 'workflows.json')?.[0]?.steps?.length ?? 0)
      .toBe(2)
    const stored = readJsonFile<any[]>(smart, 'workflows.json')[0]
    expect(stored.steps[0]).toMatchObject({
      title: 'Alpha step',
      subagent: 'test-engineer',
      model: 'claude-test-small',
      dependsOn: []
    })
    expect(stored.steps[1]).toMatchObject({
      title: 'Beta step',
      subagent: null,
      model: null,
      dependsOn: ['step-1']
    })

    // Run the workflow: step 1 gets claude-test-small + Test Engineer, step 2 runs after it with the default model.
    await workflowCard.getByRole('button', { name: 'Run', exact: true }).click()
    const runsSection = hub.locator('.hub-section').filter({ hasText: /^Runs/ })
    const runCard = runsSection.locator('.hub-card').filter({ hasText: 'Ship feature pipeline' })
    await expect(runCard.locator('.hub-card-head > div > .hub-pill')).toHaveText('done', {
      timeout: 60_000
    })
    await expect(runCard.locator('.hub-run-step')).toHaveCount(2)
    await expect(runCard.locator('.hub-run-step .hub-pill')).toHaveText(['done', 'done'])
    await expect(runCard.locator('.hub-run-step').nth(0)).toContainText(
      'Alpha step · test-engineer · claude-test-small'
    )
    await expect(runCard.locator('.hub-run-step').nth(1)).toContainText('Beta step')

    const alphaRequests = seen.filter((body) =>
      JSON.stringify(body.messages?.[0] ?? '').includes('alpha.txt')
    )
    const betaRequests = seen.filter((body) =>
      JSON.stringify(body.messages?.[0] ?? '').includes('beta.txt')
    )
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
    await expect
      .poll(() => readJsonFile<any[]>(smart, 'workflows.json')[0].description)
      .toBe('Updated summary after the run')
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
    await step1
      .locator('textarea[placeholder="What should this step deliver?"]')
      .fill('Create first.txt with content')
    await hub.getByRole('button', { name: 'Add step' }).click()
    const step2 = hub.locator('.hub-step-card').nth(1)
    await step2.locator('input[placeholder="Implement feature"]').fill('Second step')
    await step2
      .locator('textarea[placeholder="What should this step deliver?"]')
      .fill('Create second.txt with content')
    await step2.locator('.hub-deps input[type="checkbox"]').check()
    await hub.getByRole('button', { name: 'Create workflow' }).click()

    const workflowsSection = hub.locator('.hub-section').filter({ hasText: /^Workflows/ })
    await workflowsSection
      .locator('.hub-card')
      .filter({ hasText: 'Broken pipeline' })
      .getByRole('button', { name: 'Run', exact: true })
      .click()
    const runsSection = hub.locator('.hub-section').filter({ hasText: /^Runs/ })
    const runCard = runsSection.locator('.hub-card').filter({ hasText: 'Broken pipeline' })
    await expect(runCard.locator('.hub-card-head > div > .hub-pill')).toHaveText('failed', {
      timeout: 60_000
    })
    await expect(runCard.locator('.hub-run-step .hub-pill')).toHaveText(['failed', 'blocked'])
    await expect(runCard).toContainText('Prerequisite step')
  })
})

test.describe('Hub — scheduled automations', () => {
  test('creates a schedule, pauses, runs now with model/subagent, edits and deletes', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'package.json': '{"name":"demo"}\n' })
    await openProject(smart, root)

    const seen: any[] = []
    fake.responder = (body) => {
      seen.push(body)
      return {
        blocks: [{ type: 'text', text: 'Automated audit complete: no issues.' }]
      }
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
    await hub
      .getByPlaceholder(
        'Audit package.json for outdated or vulnerable dependencies and report findings…'
      )
      .fill('Audit the project files and report findings.')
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
    await expect
      .poll(() => readJsonFileOrNull<any[]>(smart, 'automations.json')?.length ?? 0)
      .toBe(1)
    await expect
      .poll(() => readJsonFileOrNull<any[]>(smart, 'automations.json')?.[0]?.subagent ?? '')
      .toBe('code-reviewer')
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
    await expect(card.locator('pre.hub-output')).toContainText(
      'Automated audit complete: no issues.',
      { timeout: 30_000 }
    )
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
    await expect(
      hub
        .locator('.hub-section')
        .filter({ hasText: /^Edit automation/ })
        .getByRole('heading', { name: 'Edit automation' })
    ).toBeVisible()
    await hub.getByPlaceholder('Nightly dependency audit').fill('Nightly audit v2')
    await hub.getByRole('button', { name: 'Save automation' }).click()
    await expect(hub.getByRole('heading', { name: 'New automation' })).toBeVisible()
    const renamed = section.locator('.hub-card').filter({ hasText: 'Nightly audit v2' })
    await expect(renamed).toBeVisible()
    await expect
      .poll(() => readJsonFile<any[]>(smart, 'automations.json')[0].name)
      .toBe('Nightly audit v2')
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
    await expect(hub.locator('.hub-tab-body > .hint.warn')).toContainText(
      'Host must be a hostname or IP address'
    )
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
    await card
      .getByPlaceholder('Run a command on the host (e.g. ls -la, uname -a)…')
      .fill('echo hello')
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
    await expect
      .poll(() => readJsonFile<any[]>(smart, 'remoteHosts.json')[0].name)
      .toBe('Renamed box')

    // Remove.
    await renamed.getByRole('button', { name: 'Remove' }).click()
    await expect(hub.locator('.hub-card')).toHaveCount(0)
    await expect(hub.locator('.hub-tab-body')).toContainText('No remote hosts yet.')
    await expect.poll(() => readJsonFile<any[]>(smart, 'remoteHosts.json').length).toBe(0)
  })
})

test.describe('permission presets', () => {
  test('read-only blocks agent edits, commands and terminal input; workspace allows writes again', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'a.py': 'print(1)\n' })
    await openProject(smart, root)

    // Switch to read-only in the Settings dialog of the overlay window.
    const panel = await openSettings(smart)
    const group = panel.getByRole('group', { name: 'Permission preset' })
    await expect(group.getByRole('button', { name: 'Workspace', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await group.getByRole('button', { name: 'Read-only', exact: true }).click()
    await expect(group.getByRole('button', { name: 'Read-only', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await expect(panel).toContainText(
      'Agents can read, search and draft plans, but file edits and commands that change anything are blocked'
    )
    await expect
      .poll(() => {
        try {
          return readJsonFile<any>(smart, 'settings.json').permissionPreset
        } catch {
          return undefined
        }
      })
      .toBe('read-only')
    await panel.getByRole('button', { name: 'Close settings' }).click()

    // Chat: write_file is denied and the model is told why.
    fake.enqueue(
      {
        blocks: [
          {
            type: 'tool_use',
            name: 'write_file',
            input: { path: 'blocked.txt', content: 'nope' }
          }
        ]
      },
      { blocks: [{ type: 'text', text: 'Write blocked as expected.' }] }
    )
    await ask(smart, 'Create blocked.txt')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'Write blocked as expected.',
      { timeout: 30_000 }
    )
    expect(existsSync(join(root, 'blocked.txt'))).toBe(false)
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).toContain(
      'read-only permission preset blocks file edits'
    )

    // Chat: run_command is denied outright, without an approval card.
    fake.enqueue(
      {
        blocks: [
          {
            type: 'tool_use',
            name: 'run_command',
            input: { command: 'echo hi > blocked-cmd.txt' }
          }
        ]
      },
      { blocks: [{ type: 'text', text: 'Command blocked as expected.' }] }
    )
    await ask(smart, 'Run the command')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'Command blocked as expected.',
      { timeout: 30_000 }
    )
    await expect(smart.ide.locator('.chat-approval')).toHaveCount(0)
    expect(existsSync(join(root, 'blocked-cmd.txt'))).toBe(false)
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).toContain(
      'read-only permission preset blocks'
    )

    // Terminal: write commands are blocked, read-only commands still run.
    const term = smart.ide.locator('.dock-terminal .xterm')
    await expect(term).toBeVisible({ timeout: 20_000 })
    await term.click()
    const rows = smart.ide.locator('.dock-terminal .xterm-rows')
    await smart.ide.keyboard.type('echo BLOCKED > blocked-term.txt\n')
    await expect(rows).toContainText(
      '[read-only permission preset] blocked: echo BLOCKED > blocked-term.txt',
      { timeout: 20_000 }
    )
    expect(existsSync(join(root, 'blocked-term.txt'))).toBe(false)
    await smart.ide.keyboard.type('echo READONLY_OK\n')
    await expect(rows).toContainText('READONLY_OK', { timeout: 20_000 })

    // Workspace preset: the write goes through again.
    await choosePreset(smart, 'Workspace')
    await expect
      .poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset ?? 'workspace')
      .toBe('workspace')
    fake.enqueue(
      {
        blocks: [
          {
            type: 'tool_use',
            name: 'write_file',
            input: { path: 'ok.txt', content: 'written\n' }
          }
        ]
      },
      { blocks: [{ type: 'text', text: 'Wrote ok.txt.' }] }
    )
    await ask(smart, 'Create ok.txt')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Wrote ok.txt.', {
      timeout: 30_000
    })
    expect(readFileSync(join(root, 'ok.txt'), 'utf8')).toBe('written\n')
    expect(JSON.stringify(fake.messageRequests.at(-1)!.body.messages.at(-1))).not.toContain(
      'read-only permission preset blocks'
    )

    // Unrestricted preset persists too.
    await choosePreset(smart, 'Unrestricted')
    await expect
      .poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset)
      .toBe('unrestricted')
    const panel2 = await openSettings(smart)
    await expect(
      panel2
        .getByRole('group', { name: 'Permission preset' })
        .getByRole('button', { name: 'Unrestricted', exact: true })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(panel2).toContainText('without asking for approval')
  })

  test('a saved preset survives an app restart', async ({ smart }) => {
    await choosePreset(smart, 'Read-only')
    await expect
      .poll(() => readJsonFile<any>(smart, 'settings.json').permissionPreset)
      .toBe('read-only')
    // Same profile, fresh launch: the Settings dialog shows the stored preset.
    await smart.app.close().catch(() => undefined)
    const { launchSmartIde } = await import('./support/app')
    const second = await launchSmartIde(null, { home: smart.home })
    try {
      const panel = await openSettings(second)
      await expect(
        panel
          .getByRole('group', { name: 'Permission preset' })
          .getByRole('button', { name: 'Read-only', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await second.app.close().catch(() => undefined)
      rmSync(second.home, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})

test.describe('Hub — per-step model choice for plans', () => {
  test('pending plan steps use the chosen provider, model and subagent', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)
    const plan = {
      title: 'Add one and two modules',
      steps: [
        {
          id: 'first',
          title: 'First module',
          task: 'Create one.py with value one',
          requirements: [],
          dependsOn: []
        },
        {
          id: 'second',
          title: 'Second module',
          task: 'Create two.py with value two',
          requirements: [],
          dependsOn: ['first']
        }
      ]
    }
    const seen: any[] = []
    fake.responder = (body) => {
      if (!body.stream) {
        return {
          blocks: [
            {
              type: 'text',
              text: '```json\n' + JSON.stringify(plan) + '\n```'
            }
          ]
        }
      }
      seen.push(body)
      const last = body.messages.at(-1)
      const toolResult =
        Array.isArray(last?.content) &&
        last.content.some((block: any) => block.type === 'tool_result')
      if (toolResult) return { blocks: [{ type: 'text', text: 'Step complete.' }] }
      const first = body.messages?.[0]
      const task =
        typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '')
      if (task.includes('one.py')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: { path: 'one.py', content: 'ONE = 1\n' }
            }
          ]
        }
      }
      if (task.includes('two.py')) {
        return {
          blocks: [
            {
              type: 'tool_use',
              name: 'write_file',
              input: { path: 'two.py', content: 'TWO = 2\n' }
            }
          ]
        }
      }
      return { blocks: [{ type: 'text', text: 'Step complete.' }] }
    }

    await smart.ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
    const panel = smart.ide.locator('.ide-runs')
    await expect(panel).not.toHaveClass(/closed/)
    await panel
      .getByRole('group', { name: 'Composer mode' })
      .getByRole('button', { name: 'Plan' })
      .click()
    await panel.locator('.runs-compose textarea').fill('Add one and two helper modules')
    await panel.getByRole('button', { name: 'Make plan' }).click()

    await expect(panel.locator('.runs-plan-name')).toHaveText('Add one and two modules', {
      timeout: 30_000
    })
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
    expect(storedStep).toMatchObject({
      provider: 'anthropic',
      model: 'claude-test-small',
      subagent: 'test-engineer'
    })

    await panel.getByRole('button', { name: 'Run plan' }).click()
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('done', {
      timeout: 60_000
    })
    await expect(panel.locator('.runs-plan-progress')).toHaveText('2/2')

    const oneRequests = seen.filter((body) =>
      JSON.stringify(body.messages?.[0] ?? '').includes('one.py')
    )
    const twoRequests = seen.filter((body) =>
      JSON.stringify(body.messages?.[0] ?? '').includes('two.py')
    )
    expect(oneRequests.length).toBeGreaterThan(0)
    expect(twoRequests.length).toBeGreaterThan(0)
    expect(oneRequests[0].model).toBe('claude-test-small')
    expect(JSON.stringify(oneRequests[0].system)).toContain('Subagent role: Test Engineer')
    expect(twoRequests[0].model).toBe('claude-test-large')
    expect(JSON.stringify(twoRequests[0].system)).not.toContain('Subagent role: Test Engineer')
  })
})

test.describe('voice mode', () => {
  test('shows a notice when the microphone is unavailable and can be dismissed', async ({
    smart
  }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaChat(smart)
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
    await openMayaChat(smart)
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
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText(
      'Voice reply is ready.',
      { timeout: 30_000 }
    )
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
  test('Maya rejects stale discovery, changed designs and mismatched worker rosters', async ({ smart, fake }) => {
    const root = makeProject({ 'menu.txt': 'Bakery' }, { git: true })
    await openProject(smart, root)
    fake.responder = (body) => {
      if (body.stream) return undefined
      const discovery = String(body.system).startsWith('You are Maya, the user')
      const data = discovery ? { summary: 'Bakery menu', outcomes: ['Read the menu'], roles: ['frontend', 'qa'] }
        : { title: 'Wrong team', steps: [{ id: 'qa', title: 'Review', task: 'Review menu' }, { id: 'frontend', title: 'Make menu', task: 'Build menu' }] }
      return { blocks: [{ type: 'text', text: JSON.stringify(data) }] }
    }
    const discover = () => smart.ide.evaluate((scope) => window.smartide.plans.discover(scope, 'Bakery website', 'business'), root)
    const prepare = (id: string) => smart.ide.evaluate(({ scope, id }) => window.smartide.plans.prepareTeam(scope, id, []), { scope: root, id })
    const first = await discover()
    expect(first.brief.checkpoints).toHaveLength(0)
    const second = await discover()
    await expect(prepare(first.id)).rejects.toThrow(/review this project again/)
    await expect(prepare(second.id)).rejects.toThrow(/tasks must match/)
    await smart.ide.evaluate((scope) => window.smartide.designSave('# Menu\nFR-1: Add payments', scope), root)
    await expect(prepare(second.id)).rejects.toThrow(/design changed/)
    const payment = await discover()
    expect(payment.brief.roles).toEqual(expect.arrayContaining(['security', 'integration']))
    expect(payment.brief.checkpoints).toEqual([expect.stringMatching(/payment limits/)])
    expect(await smart.ide.evaluate((scope) => window.smartide.plans.history(scope), root)).toEqual({ versions: [], builds: [] })
  })

  test('Maya guide explains missing version history without touching an existing folder', async ({ smart }, info) => {
    const root = makeProject({ 'notes.txt': 'Keep these notes' })
    await openProject(smart, root)
    const page = smart.ide
    await page.getByRole('button', { name: 'Build with Maya', exact: true }).click()
    const guide = page.getByTestId('maya-guide')
    const idea = guide.getByLabel('Your idea')
    await expect(idea).toBeFocused()
    await idea.fill('Menu')
    const ask = guide.getByRole('button', { name: 'Ask Maya' })
    await expect(ask).toBeDisabled()
    await idea.fill('A weekend menu for my bakery')
    await guide.getByRole('radio', { name: /Enterprise/ }).check()
    await ask.click()
    await expect(guide.getByRole('alert')).toContainText('Initialize Git repository')
    await page.screenshot({ path: info.outputPath('setup.png') })
    await page.keyboard.press('Escape')
    await guide.getByRole('button', { name: 'Keep editing' }).click()
    await expect(idea).toHaveValue('A weekend menu for my bakery')
    await expect(idea).toBeFocused()
    await page.keyboard.press('Escape')
    await guide.getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(guide).toHaveCount(0)
    await expect(page.getByTestId('final-plan')).toBeVisible()
    expect(existsSync(join(root, '.git'))).toBe(false)
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('Keep these notes')
  })

  test('opens beside Chat, saves the design document, shows Acceptance and generates from Plan', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await expect(dock.locator('.design-workspace')).toBeVisible()
    await expect(dock.locator('.chat-compose')).toHaveCount(0)

    // Plan is the first tab and the default; Design comes next.
    const designTabs = dock.locator('.design-tabs').getByRole('button')
    await expect(designTabs).toHaveText(['Plan', 'Design', 'Acceptance', 'Final plan'])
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

    await dock
      .locator('.design-tabs')
      .getByRole('button', { name: 'Acceptance', exact: true })
      .click()
    const row = dock.locator('.acceptance-row[data-requirement="FR-1"]')
    await expect(row).toBeVisible()
    await expect(row).toContainText('Users can create tasks.')

    await dock.getByRole('button', { name: 'Open editor' }).click()
    const acceptanceDialog = smart.ide.getByRole('dialog', { name: 'Acceptance criteria editor' })
    await expect(acceptanceDialog).toBeVisible()
    await expect(acceptanceDialog.locator('.design-chat-large')).toBeVisible()
    await expect(acceptanceDialog.getByLabel('Design change request')).toBeVisible()
    const requirementText = acceptanceDialog.getByLabel('Requirement FR-1 text')
    await expect(requirementText).toHaveValue('Users can create tasks.')
    await requirementText.fill('Users can create and prioritize tasks.')
    await expect(acceptanceDialog.locator('.design-state')).toHaveText('Unsaved changes')
    await acceptanceDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(acceptanceDialog.locator('.design-state')).toHaveText(/^Saved /)
    await expect(requirementText).toHaveValue('Users can create and prioritize tasks.')
    const savedAfterEdit = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(savedAfterEdit.text).toContain('FR-1 Users can create and prioritize tasks.')
    await acceptanceDialog.getByRole('button', { name: 'Close acceptance editor' }).click()
    await expect(acceptanceDialog).toHaveCount(0)
    await expect(row).toContainText('Users can create and prioritize tasks.')

    fake.reply(
      '# Task Tracker\n\n## 1. Requirements\n- FR-1 Users can create tasks.\n- FR-2 Users can complete tasks.\n'
    )
    await dock.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
    await dock.getByLabel('Plan prompt').fill('A small task tracker used by one team.')
    await dock.getByRole('button', { name: 'Generate design' }).click()
    await expect(
      dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(dock.getByLabel('Design document')).toHaveValue(/# Task Tracker/)
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    await openMayaChat(smart)
    const maya = smart.ide.getByRole('dialog', { name: 'Maya' })
    const mayaTabs = maya.getByRole('tablist', { name: 'Maya assistant view' })
    await expect(mayaTabs.getByRole('tab')).toHaveText(['Agent', 'Chat', 'Eval'])
    await expect(mayaTabs.getByRole('tab', { name: 'Chat' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(maya.locator('.chat-compose textarea')).toBeVisible()

    await mayaTabs.getByRole('tab', { name: 'Eval', exact: true }).click()
    await expect(maya.locator('.eval-panel .eval-head')).toBeVisible()

    await maya.getByRole('button', { name: 'Turn interview assistant off' }).click()
    await expect(maya.locator('.maya-view-tabs')).toHaveCount(0)
    await expect(maya.locator('.maya-see')).toBeVisible()
    await maya.getByRole('button', { name: 'Turn interview assistant on' }).click()
    await expect(maya.locator('.maya-view-tabs')).toBeVisible()
  })

  test('reads a referenced workspace task file and shows Maya working while generating', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'TASK.md':
        '# Scientific Evidence Investigator\n\nBuild an LLM system that retrieves evidence and cites abstracts.\n'
    })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('can u check task.md from current')
    fake.enqueue({
      blocks: [
        {
          type: 'text',
          text: '# Design Document — Scientific Evidence Investigator\n\n> Summary: Investigates claims with cited evidence.\n\n## 1. Plan prompt (verbatim)\ncan u check task.md from current\n\n## 2. Functional requirements\n- FR-1 Retrieve evidence and cite abstracts.\n'
        }
      ],
      delayMs: 8_000
    })
    await dock.getByRole('button', { name: 'Generate design' }).click()

    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await expect(avatar).toHaveAttribute('data-mood', 'working')
    await avatar.click()
    const panel = smart.ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-speech')).toContainText(/design document is being generated/i)
    await expect(panel.locator('.maya-see')).toContainText(
      'Assistant: generating the design document.'
    )
    await expect(panel.locator('.maya-see')).not.toContainText('Assistant: idle.')
    await expect(panel.locator('.maya-see')).not.toContainText('Nothing is running right now.')

    await expect(
      dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
    await expect(dock.getByLabel('Design document')).toHaveValue(
      /# Design Document — Scientific Evidence Investigator/
    )
    const sent = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(sent).toContain('### TASK.md')
    expect(sent).toContain('retrieves evidence and cites abstracts')
    expect(sent).toContain('do not design a utility that merely reads or checks the file')
    expect(sent).toContain('### Ask interpretation')
    expect(sent).toContain('Primary ask')
    expect(sent).toContain('optional hardening')
    await panel.getByRole('button', { name: 'Close Maya' }).click()
  })

  test('shows key requirements and required behaviors with live design coverage', async ({
    smart
  }) => {
    const task = [
      '# Support triage assistant',
      '',
      '## Requirements',
      '- Ingest tickets from data/tickets.jsonl.',
      '- Summarize each ticket in one sentence.',
      '- Never expose customer secrets.',
      '',
      '## Required behaviors and outcomes',
      '- A support agent opens a ticket and sees a one-sentence summary with a citation.',
      ''
    ].join('\n')
    const root = makeProject({ 'TASK.md': task })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('check TASK.md')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const editor = dock.getByLabel('Design document')
    const ask = dock.locator('.design-ask')
    await expect(ask).toBeVisible()
    await expect(ask.locator('.design-ask-from')).toContainText('TASK.md')
    const keyPanel = ask.locator('[data-ask-panel="key-requirements"]')
    const behaviorPanel = ask.locator('[data-ask-panel="required-behaviors"]')
    await expect(keyPanel).toContainText('Key requirements')
    await expect(behaviorPanel).toContainText('Required behaviors and outcomes')

    const baseDesign = [
      '# Support triage assistant',
      '',
      '## 1. Plan prompt (verbatim)',
      task,
      '',
      '### Ask interpretation',
      '- Required behaviors and outcomes: Ingest data/tickets.jsonl, summarize each ticket, never expose customer secrets, show a citation.',
      '',
      '## 2. Working slice',
      '- Reads data/tickets.jsonl and summarizes each ticket in one sentence.',
      '- A support agent opens a ticket and sees a one-sentence summary with citation links.',
      ''
    ].join('\n')
    await editor.fill(baseDesign)
    await expect(keyPanel.locator('li[data-coverage]')).toHaveCount(3)
    await expect(behaviorPanel.locator('li[data-coverage]')).toHaveCount(1)
    await expect(keyPanel.locator('li[data-coverage]').first()).toHaveAttribute(
      'data-coverage',
      'missing'
    )
    await expect(keyPanel.locator('li[data-coverage]').first()).toContainText(
      'Never expose customer secrets.'
    )
    await expect(
      keyPanel.locator('li[data-coverage]', {
        hasText: 'Ingest tickets from data/tickets.jsonl.'
      })
    ).toHaveAttribute('data-coverage', 'covered')
    await expect(
      keyPanel.locator('li[data-coverage]', {
        hasText: 'Summarize each ticket in one sentence.'
      })
    ).toHaveAttribute('data-coverage', 'covered')
    const secretRow = keyPanel.locator('li[data-coverage]', {
      hasText: 'Never expose customer secrets.'
    })
    await expect(secretRow).toHaveAttribute('data-coverage', 'missing')
    await expect(secretRow).toContainText('Not covered')
    await expect(behaviorPanel.locator('li[data-coverage]')).toHaveAttribute(
      'data-coverage',
      'covered'
    )
    await expect(behaviorPanel.locator('.design-ask-evidence')).toContainText('Design:')
    await expect(ask.locator('[data-ask-total]')).toHaveText('3/4 covered')

    await ask.getByRole('button', { name: 'Hide' }).click()
    await expect(keyPanel).toHaveCount(0)
    await ask.getByRole('button', { name: 'Show' }).click()
    await expect(keyPanel).toBeVisible()

    await editor.fill(`${baseDesign}- Never expose customer secrets.\n`)
    await expect(secretRow).toHaveAttribute('data-coverage', 'covered', {
      timeout: 10_000
    })
    await expect(ask.locator('[data-ask-total]')).toHaveText('4/4 covered')
  })

  test('orders uncovered asks first, adds rich criteria, and supports manual add and delete', async ({
    smart
  }) => {
    const task = [
      '# Support triage assistant',
      '',
      '## Requirements',
      '- Ingest tickets from data/tickets.jsonl.',
      '- Never expose customer secrets.',
      '',
      '## Required behaviors and outcomes',
      '- A support agent opens a ticket and sees a one-sentence summary with a citation.',
      '- Deep evaluation reports precision, recall and F1 on a golden dataset.',
      ''
    ].join('\n')
    const root = makeProject({ 'TASK.md': task })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('check TASK.md')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const editor = dock.getByLabel('Design document')
    await editor.fill(
      [
        '# Support triage assistant',
        '',
        '## 1. Requirements',
        '- FR-1: Ingests tickets from data/tickets.jsonl.',
        '- FR-2: A support agent opens a ticket and sees a one-sentence summary with a citation.',
        ''
      ].join('\n')
    )
    await dock.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    await dock
      .locator('.design-tabs')
      .getByRole('button', { name: 'Acceptance', exact: true })
      .click()
    await expect(dock.locator('.acceptance-row[data-requirement="FR-1"]')).toBeVisible()
    await dock.getByRole('button', { name: 'Open editor' }).click()
    const dialog = smart.ide.getByRole('dialog', { name: 'Acceptance criteria editor' })
    await expect(dialog).toBeVisible()

    const keyPanel = dialog.locator('[data-ask-panel="key-requirements"]')
    const behaviorPanel = dialog.locator('[data-ask-panel="required-behaviors"]')
    const keyItems = keyPanel.locator('li[data-coverage]')
    const behaviorItems = behaviorPanel.locator('li[data-coverage]')
    await expect(keyItems).toHaveCount(2)
    await expect(behaviorItems).toHaveCount(2)
    await expect(keyItems.first()).toHaveAttribute('data-coverage', 'missing')
    await expect(keyItems.first()).toContainText('Never expose customer secrets.')
    await expect(keyItems.nth(1)).toHaveAttribute('data-coverage', 'covered')
    await expect(behaviorItems.first()).toHaveAttribute('data-coverage', 'missing')
    await expect(behaviorItems.first()).toContainText('Deep evaluation reports')
    await expect(behaviorItems.nth(1)).toHaveAttribute('data-coverage', 'covered')

    await behaviorItems
      .first()
      .getByRole('button', { name: /Add to acceptance criteria: Deep evaluation reports/ })
      .click()
    const evalRow = dialog.locator('.acceptance-row[data-requirement="EVAL-1"]')
    await expect(evalRow).toBeVisible()
    const evalText = dialog.getByLabel('Requirement EVAL-1 text')
    await expect(evalText).toBeFocused()
    const enriched = await evalText.inputValue()
    expect(enriched).toContain('Deep evaluation reports precision, recall and F1')
    expect(enriched).toContain('Functional:')
    expect(enriched).toContain('Non-functional:')
    expect(enriched).toContain('Business impact if omitted:')
    expect(enriched).toContain('golden or held-out dataset')
    expect(enriched).toContain('precision, recall and F1')
    const edited = `${enriched} Owner: QA.`
    expect(edited.length).toBeLessThanOrEqual(400)
    await evalText.fill(edited)

    const composer = dialog.locator('.acceptance-add')
    await composer.getByLabel('New criterion category').selectOption('non-functional')
    await composer
      .getByLabel('New acceptance criterion')
      .fill('p95 response latency stays under 2s')
    await expect(composer.getByRole('checkbox', { name: 'Add impact guidance' })).toBeChecked()
    await composer.getByRole('button', { name: 'Add criterion' }).click()
    const nfrRow = dialog.locator('.acceptance-row[data-requirement="NFR-1"]')
    await expect(nfrRow).toBeVisible()
    const nfrText = dialog.getByLabel('Requirement NFR-1 text')
    await expect(nfrText).toBeFocused()
    await expect(nfrText).toHaveValue(/p95 response latency stays under 2s/)
    await expect(nfrText).toHaveValue(/Non-functional:/)
    await expect(nfrText).toHaveValue(/Business impact if omitted:/)
    await expect(nfrText).toHaveValue(/SLA or cost targets/)

    await dialog.getByRole('button', { name: 'Delete requirement NFR-1' }).click()
    await expect(dialog.locator('.acceptance-row[data-requirement="NFR-1"]')).toHaveCount(0)
    await expect(dialog).toContainText('Deleted NFR-1 from the design draft.')
    await expect(evalRow).toBeVisible()

    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog.locator('.design-state')).toHaveText(/^Saved /)
    const saved = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(saved.text).toContain('## Acceptance criteria')
    expect(saved.text).toContain(`EVAL-1: ${edited}`)
    expect(saved.text).not.toContain('NFR-1')
    expect(saved.text).not.toContain('p95 response latency stays under 2s')
    await expect(dialog.getByLabel('Requirement EVAL-1 text')).toHaveValue(edited)
  })

  test('opens a large design editor popup with coverage panels and design chat beside the document', async ({
    smart,
    fake
  }) => {
    const task = [
      '# Support triage assistant',
      '',
      '## Requirements',
      '- Ingest tickets from data/tickets.jsonl.',
      '- Summarize each ticket in one sentence.',
      '- Never expose customer secrets.',
      '',
      '## Required behaviors and outcomes',
      '- A support agent opens a ticket and sees a one-sentence summary with a citation.',
      ''
    ].join('\n')
    const root = makeProject({ 'TASK.md': task })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('check TASK.md')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const editor = dock.getByLabel('Design document')
    const baseDesign = [
      '# Support triage assistant',
      '',
      '## 1. Working slice',
      '- Reads data/tickets.jsonl and summarizes each ticket in one sentence with a citation.',
      ''
    ].join('\n')
    await editor.fill(baseDesign)
    await dock.getByRole('button', { name: 'Open editor' }).click()

    const dialog = smart.ide.getByRole('dialog', {
      name: 'Edit design document'
    })
    await expect(dialog).toBeVisible()
    const keyPanel = dialog.locator('[data-ask-panel="key-requirements"]')
    const behaviorPanel = dialog.locator('[data-ask-panel="required-behaviors"]')
    await expect(keyPanel).toContainText('Key requirements')
    await expect(behaviorPanel).toContainText('Required behaviors and outcomes')
    await expect(keyPanel.locator('li[data-coverage]')).toHaveCount(3)
    await expect(behaviorPanel.locator('li[data-coverage]')).toHaveCount(1)
    await expect(dialog.getByRole('button', { name: 'Hide' })).toHaveCount(0)

    const popupEditor = dialog.getByLabel('Design document editor')
    await expect(popupEditor).toHaveValue(/# Support triage assistant/)
    await expect(dialog.getByRole('checkbox', { name: /Web search/ })).toBeChecked()
    const dockBox = await editor.boundingBox()
    const popupBox = await popupEditor.boundingBox()
    if (!dockBox || !popupBox) throw new Error('Expected design editors to have visible bounds')
    expect(popupBox.width).toBeGreaterThan(600)
    expect(popupBox.height).toBeGreaterThan(250)
    expect(popupBox.width).toBeGreaterThan(dockBox.width)
    expect(popupBox.height).toBeGreaterThan(dockBox.height)

    const chat = dialog.locator('.design-chat')
    await expect(chat).toBeVisible()
    const chatBox = await chat.boundingBox()
    if (!chatBox) throw new Error('Expected the popup design chat to have visible bounds')
    expect(chatBox.y).toBeGreaterThanOrEqual(popupBox.y + popupBox.height - 1)
    expect(chatBox.height).toBeGreaterThan(80)

    await popupEditor.fill(`${baseDesign}- Never expose customer secrets.\n`)
    await expect(
      keyPanel.locator('li[data-coverage]', {
        hasText: 'Never expose customer secrets.'
      })
    ).toHaveAttribute('data-coverage', 'covered', { timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog.locator('.design-state')).toHaveText(/^Saved /)
    const saved = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(saved.text).toContain('Never expose customer secrets.')

    fake.reply(
      [
        '# Support triage assistant',
        '',
        '## 1. Working slice',
        '- Reads data/tickets.jsonl and summarizes each ticket in one sentence with a citation.',
        '- Never expose customer secrets.',
        '- Retries failed ticket summaries up to three times.',
        ''
      ].join('\n')
    )
    const chatInput = chat.getByLabel('Design change request')
    await chatInput.fill('Add a retry limit of three attempts for failed ticket summaries.')
    await expect(chat.getByRole('button', { name: 'Update', exact: true })).toBeVisible()
    await chat.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(popupEditor).toHaveValue(/Retries failed ticket summaries up to three times/, {
      timeout: 30_000
    })
    await expect(chat.locator('.design-chat-msg.assistant').last()).toContainText('Saved', {
      timeout: 30_000
    })
    await expect(dialog.locator('.design-state')).toHaveText(/^Saved /)
    const revised = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(revised.text).toContain('Retries failed ticket summaries up to three times.')

    fake.reply('{"queries":[]}')
    fake.reply(
      JSON.stringify({
        verdict: 'needs_changes',
        summary: 'Summary flow is defined, but secrets handling is not tested.',
        expertLens:
          'This is a support-operations workflow handling customer tickets, so an SME expects ticket summarisation to preserve customer context, redact credentials and keep an auditable retry path. Current practice treats PII and secret handling as a release gate, not an implementation detail, because a summary can leak sensitive fields into downstream systems. Confirm the applicable privacy and retention requirements, and make redaction an explicit tested control in the working slice.',
        checks: [
          {
            id: 'brief-fidelity',
            status: 'pass',
            note: 'Matches TASK.md ticket-summary requirements.',
            example: 'Keep ticket subject/body fields mapped to the summary input.'
          },
          {
            id: 'required-behaviors',
            status: 'pass',
            note: 'Covers ticketed summaries with retry behavior.',
            example: 'Summarize a sample ticket and retry failed ticket summaries up to three times.'
          },
          {
            id: 'over-scope',
            status: 'pass',
            note: 'Stays within the brief.',
            example: 'Keep optional notifications out of the working slice.'
          },
          {
            id: 'missing-decisions',
            status: 'pass',
            note: 'Retry limit is explicit.',
            example: 'State the three-attempt limit and what happens after the final failed summary.'
          },
          {
            id: 'contradictions',
            status: 'pass',
            note: 'Consistent steps.',
            example: 'Use the same ticket schema in ingestion, summary and retry sections.'
          },
          {
            id: 'risks-unvalidated',
            status: 'concern',
            note: 'Secret redaction is untested.',
            example: 'Add a fixture ticket containing a token and assert it never appears in the summary.'
          }
        ],
        strengths: ['Retry limit is stated.'],
        findings: [
          {
            category: 'risks-unvalidated',
            severity: 'high',
            title: 'Secret redaction has no test',
            evidence: 'No check proves secrets never reach the summary.',
            fix: 'Add a test with a secret-bearing ticket.'
          }
        ]
      })
    )
    await dialog.getByRole('button', { name: 'Second opinion' }).click()
    const popupReview = smart.ide.locator('.design-review-panel')
    await expect(popupReview).toBeVisible({ timeout: 30_000 })
    await expect(popupEditor).toBeVisible()
    await expect(popupReview.locator('.design-review-dragbar')).toContainText('Second opinion')
    await expect(popupReview.getByRole('checkbox', { name: /Web search/ })).toBeChecked()
    await expect(popupReview.locator('.design-review-meta')).toContainText('Needs changes')
    const popupLens = popupReview.getByLabel('Industry / SME lens')
    await expect(popupLens).toBeVisible()
    await expect(popupLens).toHaveValue(/support-operations workflow/)
    const reviewWindowBox = await popupReview.boundingBox()
    const lensBox = await popupLens.boundingBox()
    if (!reviewWindowBox || !lensBox) {
      throw new Error('Expected the review window and lens to have bounds')
    }
    const viewport = await smart.ide.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight
    }))
    const expectedWidth = Math.min(1240, viewport.width - 96)
    const expectedHeight = Math.min(860, viewport.height - 96)
    expect(reviewWindowBox.width).toBeGreaterThan(expectedWidth - 4)
    expect(reviewWindowBox.height).toBeGreaterThan(expectedHeight - 4)
    expect(lensBox.height).toBeGreaterThan(70)
    const lensFits = await popupLens.evaluate((node) => {
      const textarea = node as HTMLTextAreaElement
      return textarea.scrollHeight <= textarea.clientHeight + 2
    })
    expect(lensFits).toBe(true)
    await popupLens.fill('Edited SME lens while reviewing.')
    await expect(popupLens).toHaveValue('Edited SME lens while reviewing.')
    await expect(popupReview.getByLabel('Strength 1')).toHaveValue('Retry limit is stated.')
    await expect(popupReview.getByLabel('Finding 1 title')).toHaveValue(
      'Secret redaction has no test'
    )
    await expect(popupReview.getByLabel('Finding 1 fix')).toHaveValue(
      'Add a test with a secret-bearing ticket.'
    )
    await expect(popupReview.getByLabel('Risks and numbers example')).toHaveValue(
      /Add a fixture ticket containing a token/
    )

    await popupReview.getByRole('button', { name: 'Expand' }).click()
    await expect(popupReview.getByRole('button', { name: 'Restore' })).toBeVisible()
    const expandedBox = await popupReview.boundingBox()
    if (!expandedBox) throw new Error('Expected the expanded review window to have bounds')
    expect(expandedBox.width).toBeGreaterThan(reviewWindowBox.width + 10)
    expect(expandedBox.height).toBeGreaterThan(reviewWindowBox.height + 10)
    await popupReview.getByRole('button', { name: 'Restore' }).click()
    await expect(popupReview.getByRole('button', { name: 'Expand' })).toBeVisible()
    const restoredBox = await popupReview.boundingBox()
    if (!restoredBox) throw new Error('Expected the restored review window to have bounds')
    expect(Math.abs(restoredBox.width - reviewWindowBox.width)).toBeLessThanOrEqual(2)
    expect(Math.abs(restoredBox.height - reviewWindowBox.height)).toBeLessThanOrEqual(2)

    const dragbar = popupReview.locator('.design-review-dragbar')
    const dragBox = await dragbar.boundingBox()
    const beforeDrag = await popupReview.boundingBox()
    if (!dragBox || !beforeDrag) throw new Error('Expected the review window to have bounds')
    await smart.ide.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2)
    await smart.ide.mouse.down()
    await smart.ide.mouse.move(
      dragBox.x + dragBox.width / 2 + 48,
      dragBox.y + dragBox.height / 2 + 56,
      { steps: 4 }
    )
    await smart.ide.mouse.up()
    const afterDrag = await popupReview.boundingBox()
    if (!afterDrag) throw new Error('Expected the review window to stay visible after drag')
    expect(afterDrag.x).toBeGreaterThan(beforeDrag.x + 20)
    expect(afterDrag.y).toBeGreaterThan(beforeDrag.y + 20)

    await popupReview.getByRole('button', { name: 'Back to design' }).click()
    await expect(popupReview).toBeHidden()
    await expect(popupEditor).toBeVisible()
    await expect(popupEditor).toHaveValue(/Retries failed ticket summaries up to three times/)

    await smart.ide.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)
  })

  test('keeps a second opinion editable while the design changes and reruns when stale', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'TASK.md': [
        '# Claim verifier',
        '',
        'Build a verifier over data/corpus.jsonl with cited answers.',
        ''
      ].join('\n')
    })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('check TASK.md')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const editor = dock.getByLabel('Design document')
    await editor.fill(
      [
        '# Claim verifier',
        '',
        '## 1. Working slice',
        '- Reads data/corpus.jsonl with cited answers.',
        ''
      ].join('\n')
    )

    const needsChanges = {
      verdict: 'needs_changes',
      summary: 'Core slice is right, but the run steps are still missing.',
      expertLens:
        'This is an evidence-verification workflow for scientific claims, so an SME judges it on source provenance, reproducibility, review ownership and an explicit insufficient-evidence outcome. Current practice keeps corpus lineage and human review traceable, and treats agreement against a small expert-labelled set as the minimum quality check. The design names citations but needs run steps and references to source version and validation data before the result is decision-grade.',
      checks: [
        {
          id: 'brief-fidelity',
          status: 'pass',
          note: 'Matches TASK.md claim verifier.',
          example: 'Keep data/corpus.jsonl claim verification as the primary flow.'
        },
        {
          id: 'required-behaviors',
          status: 'pass',
          note: 'Covers citations.',
          example: 'Return cited corpus row ids and quotes for each claim verdict.'
        },
        {
          id: 'over-scope',
          status: 'pass',
          note: 'No mandatory cloud platform.',
          example: 'Keep enterprise monitoring out of the local verifier slice.'
        },
        {
          id: 'missing-decisions',
          status: 'concern',
          note: 'No exact run command.',
          example: 'Add pip install -r requirements.txt and a CLI command over three corpus claims.'
        },
        {
          id: 'contradictions',
          status: 'pass',
          note: 'JSONL is consistent.',
          example: 'Use corpus.jsonl fields in both retrieval and citation output.'
        },
        {
          id: 'risks-unvalidated',
          status: 'pass',
          note: 'No invented targets.',
          example: 'Label any accuracy target as a proposed goal to measure on sample claims.'
        }
      ],
      strengths: ['Uses the supplied JSONL corpus.'],
      findings: [
        {
          category: 'missing-decisions',
          severity: 'medium',
          title: 'Missing run command',
          evidence: 'Working slice has no install or run step.',
          fix: 'Add the exact pip and CLI commands.'
        }
      ]
    }
    fake.reply('{"queries":[]}')
    fake.reply(JSON.stringify(needsChanges))
    const webToggle = dock.getByRole('checkbox', { name: /Web search/ })
    await expect(webToggle).toBeChecked()
    await webToggle.click()
    await expect(webToggle).not.toBeChecked()
    await webToggle.click()
    await expect(webToggle).toBeChecked()
    await dock.getByRole('button', { name: 'Second opinion' }).click()
    const panel = smart.ide.locator('.design-review-panel')
    await expect(panel).toBeVisible({ timeout: 30_000 })
    await expect(panel.locator('.design-review-dragbar')).toContainText('Second opinion')
    await expect(panel.getByRole('checkbox', { name: /Web search/ })).toBeChecked()
    await expect(editor).toBeVisible()
    await expect(editor).toBeEditable()
    await expect(panel.locator('.design-review-meta')).toContainText('Needs changes')
    await expect(panel.locator('.design-review-meta')).toContainText('Reviewer:')
    const lens = panel.getByLabel('Industry / SME lens')
    await expect(lens).toBeVisible()
    await expect(lens).toHaveValue(/evidence-verification workflow/)
    const summary = panel.getByLabel('Review summary')
    await expect(summary).toHaveValue(/run steps are still missing/)
    await expect(panel.locator('[data-review-check="missing-decisions"]')).toContainText('Concern')
    const checkNote = panel.getByLabel('Missing decisions note')
    await expect(checkNote).toHaveValue('No exact run command.')
    const exampleField = panel.getByLabel('Missing decisions example')
    await expect(exampleField).toHaveValue(/Add pip install -r requirements.txt/)
    await summary.fill('Edited summary while reviewing.')
    await lens.fill('Edited SME lens while reviewing.')
    await checkNote.fill('Edited note while reviewing.')
    await exampleField.fill(
      'Add pip install -r requirements.txt and a CLI command over three corpus claims. (edited)'
    )
    await expect(summary).toHaveValue('Edited summary while reviewing.')
    await expect(lens).toHaveValue('Edited SME lens while reviewing.')
    await expect(checkNote).toHaveValue('Edited note while reviewing.')
    await expect(exampleField).toHaveValue(
      'Add pip install -r requirements.txt and a CLI command over three corpus claims. (edited)'
    )

    await expect(panel.locator('.design-review-strengths')).toBeVisible()
    const strength = panel.getByLabel('Strength 1')
    await expect(strength).toHaveValue('Uses the supplied JSONL corpus.')
    await strength.fill('Edited strength while reviewing.')
    await expect(strength).toHaveValue('Edited strength while reviewing.')

    await expect(
      panel.locator('[data-review-check="missing-decisions"] .design-review-example')
    ).toBeVisible()
    const exampleCopy = panel
      .locator('[data-review-check="missing-decisions"] .design-review-example')
      .getByRole('checkbox', { name: 'Copy to design document' })
    await expect(exampleCopy).not.toBeChecked()
    await exampleCopy.check()
    await expect(exampleCopy).toBeChecked()
    await expect(editor).toHaveValue(
      /Add pip install -r requirements\.txt and a CLI command over three corpus claims\. \(edited\)/
    )
    await expect(dock.locator('.design-state')).toContainText('Unsaved changes')
    await exampleCopy.uncheck()
    await expect(exampleCopy).not.toBeChecked()
    await expect(editor).not.toHaveValue(/\(edited\)/)

    const findingTitle = panel.getByLabel('Finding 1 title')
    const findingEvidence = panel.getByLabel('Finding 1 evidence')
    const findingFix = panel.getByLabel('Finding 1 fix')
    await expect(findingTitle).toHaveValue('Missing run command')
    await expect(findingEvidence).toHaveValue('Working slice has no install or run step.')
    await expect(findingFix).toHaveValue('Add the exact pip and CLI commands.')
    await findingTitle.fill('Edited finding title')
    await findingEvidence.fill('Edited finding evidence')
    await findingFix.fill('Edited finding fix')
    await expect(findingTitle).toHaveValue('Edited finding title')
    await expect(findingEvidence).toHaveValue('Edited finding evidence')
    await expect(findingFix).toHaveValue('Edited finding fix')

    const reviewRequest = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(reviewRequest).toContain('independent principal architect')
    expect(reviewRequest).toContain('McKinsey, BCG or Kearney')
    expect(reviewRequest).toContain('senior industry subject-matter expert')
    expect(reviewRequest).toContain('### TASK.md')
    expect(reviewRequest).toContain('data/corpus.jsonl with cited answers')
    expect(reviewRequest).toContain('Reads data/corpus.jsonl with cited answers.')

    await editor.fill(
      [
        '# Claim verifier',
        '',
        '## 1. Working slice',
        '- Reads data/corpus.jsonl.',
        '- Run: pip install -r requirements.txt',
        ''
      ].join('\n')
    )
    await expect(panel).toBeVisible()
    await expect(panel.locator('.design-review-stale')).toBeVisible()
    await expect(summary).toHaveValue('Edited summary while reviewing.')
    await panel.getByRole('button', { name: 'Back to design' }).click()
    await expect(panel).toBeHidden()
    fake.reply('{"queries":[]}')
    fake.reply(
      JSON.stringify({
        verdict: 'sound',
        summary: 'The working slice is complete and matches the brief.',
        expertLens:
          'This is an evidence-verification workflow for scientific claims, so an SME expects a reproducible run path, cited corpus rows and a clear insufficient-evidence outcome. With the install and run commands now defined, the working slice is credible for a local pilot, provided any accuracy claim is measured on an expert-labelled sample before broader use.',
        checks: [
          {
            id: 'brief-fidelity',
            status: 'pass',
            note: 'Matches TASK.md claim verifier.',
            example: 'Keep data/corpus.jsonl claim verification as the primary flow.'
          },
          {
            id: 'required-behaviors',
            status: 'pass',
            note: 'Covers citations.',
            example: 'Return cited corpus row ids and quotes for each claim verdict.'
          },
          {
            id: 'over-scope',
            status: 'pass',
            note: 'Scoped to the brief.',
            example: 'Keep enterprise monitoring out of the local verifier slice.'
          },
          {
            id: 'missing-decisions',
            status: 'pass',
            note: 'Run command included.',
            example: 'Run the three-claim smoke test with the documented CLI command.'
          },
          {
            id: 'contradictions',
            status: 'pass',
            note: 'JSONL is consistent.',
            example: 'Use corpus.jsonl fields in both retrieval and citation output.'
          },
          {
            id: 'risks-unvalidated',
            status: 'pass',
            note: 'No invented targets.',
            example: 'Label any accuracy target as a proposed goal to measure on sample claims.'
          }
        ],
        strengths: ['Uses the supplied JSONL corpus.', 'Exact run command present.'],
        findings: []
      })
    )
    await dock.getByRole('button', { name: 'Second opinion' }).click()
    await expect(panel.locator('.design-review-meta')).toContainText('Sound', {
      timeout: 30_000
    })
    const rerunRequest = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(rerunRequest).toContain('Run: pip install -r requirements.txt')
  })

  test('Web search checkbox OFF skips online query planning', async ({ smart, fake }) => {
    const root = makeProject({ 'TASK.md': '# Support triage\n\nSummarize tickets.\n' })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.getByLabel('Plan prompt').fill('check TASK.md')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    await dock
      .getByLabel('Design document')
      .fill('# Support triage\n\n## 1. Working slice\n- Summarizes each ticket with a citation.\n')
    const checks = [
      'brief-fidelity',
      'required-behaviors',
      'over-scope',
      'missing-decisions',
      'contradictions',
      'risks-unvalidated'
    ].map((id) => ({
      id,
      status: 'pass',
      note: `The working slice covers ${id} with a concrete ticket summary flow and cited output.`,
      example: `Add a smoke test that checks ${id} against a sample ticket summary.`
    }))
    fake.reply(
      JSON.stringify({
        verdict: 'needs_changes',
        summary: 'Working slice is defined and ready for a local smoke test.',
        expertLens:
          'This is a support-triage workflow, so an SME expects ticket summaries to preserve context and cite the source ticket. The design is credible for a local pilot once the summary contract is tested against sample tickets.',
        checks,
        strengths: ['Summarizes each ticket with a citation.'],
        findings: []
      })
    )
    const toggle = dock.getByRole('checkbox', { name: /Web search/ })
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    const before = fake.messageRequests.length
    await dock.getByRole('button', { name: 'Second opinion' }).click()
    const panel = smart.ide.locator('.design-review-panel')
    await expect(panel.getByRole('checkbox', { name: /Web search/ })).not.toBeChecked()
    await expect(panel.locator('.design-review-meta')).toContainText('Needs changes', {
      timeout: 30_000
    })
    expect(fake.messageRequests.length - before).toBe(1)
    const sent = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(sent).not.toContain('Return ONLY one JSON object with this shape: {"queries"')
    expect(sent).not.toContain('Live web search evidence')
  })

  test('uploads BRD, email and notes files into the Plan tab and generates from them', async ({
    smart,
    fake
  }) => {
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
    await expect(
      dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true })
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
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
    const remaining = await smart.ide.evaluate(
      (scope) => window.smartide.designSources(scope),
      root
    )
    expect(remaining.map((source: { name: string }) => source.name)).toEqual(['BRD-credit-card.md'])

    await dock.getByRole('button', { name: 'Clear' }).click()
    await expect(dock.locator('.design-source')).toHaveCount(0)
    await expect(dock.getByRole('button', { name: 'Generate design' })).toBeDisabled()
  })
})

test.describe('Maya avatar', () => {
  test('archiving Maya sessions requires separate consent and falls back locally', async ({ smart }) => {
    await ensureSafeStorage(smart)
    const panel = await openSettings(smart)
    await panel.locator('summary').filter({ hasText: 'More keys' }).click()
    const archive = panel.getByRole('button', { name: 'Archive Maya sessions to PostgreSQL' })
    await expect(archive).toBeDisabled()
    await panel.getByLabel(/PostgreSQL URL/).fill('postgres://127.0.0.1:1/maya_test')
    await panel.getByRole('button', { name: 'Save PostgreSQL URL' }).click()
    await expect(archive).toBeEnabled()
    await archive.click()
    await expect(panel.getByRole('button', { name: 'Stop archiving Maya sessions' })).toBeEnabled()
    await panel.getByRole('button', { name: 'Close settings' }).click()
    await openProject(smart, makeProject({ 'a.py': '' }))
    await openMayaAgent(smart)
    await expect(smart.ide.locator('.maya-arch-memory')).toContainText('PostgreSQL unavailable, saved locally')
    const reopened = await openSettings(smart)
    await reopened.locator('summary').filter({ hasText: 'More keys' }).click()
    const memory = smart.ide.locator('.maya-arch-memory')
    await reopened.getByRole('button', { name: 'Stop archiving Maya sessions' }).click()
    await expect(archive).toBeEnabled()
    await expect(memory).not.toContainText('PostgreSQL')
    await archive.click()
    await expect(memory).toContainText('PostgreSQL archive on close')
    await reopened.getByLabel(/PostgreSQL URL/).fill('postgres://127.0.0.1:1/other_test')
    await reopened.getByRole('button', { name: 'Save PostgreSQL URL' }).click()
    await expect(archive).toBeEnabled()
    await expect(memory).not.toContainText('PostgreSQL')
  })

  test('checks plan and design for gaps and applies approved fixes', async ({ smart, fake }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    const planPrompt = dock.getByLabel('Plan prompt')
    await expect(planPrompt).toBeVisible()
    await planPrompt.fill(
      'Credit card underwriting app. FR-1 apply, FR-2 KYC. NFR-8 audit logs kept 180 days.'
    )
    await expect
      .poll(() =>
        smart.ide.evaluate(() => {
          const key = Object.keys(window.localStorage).find(
            (name) =>
              name.startsWith('smartide.design.planPrompt.v1:') &&
              name.length > 'smartide.design.planPrompt.v1:'.length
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
    await expect(panel.locator('.maya-gap')).toHaveCount(2, {
      timeout: 30_000
    })
    await expect(panel.locator('.maya-gap').first()).toContainText(
      'NFR-8 audit log retention missing'
    )
    const gapRequest = JSON.stringify(fake.messageRequests.at(-1)?.body ?? {})
    expect(gapRequest).toContain('Credit card underwriting app')
    expect(gapRequest).toContain('NFR-8 audit logs kept 180 days')
    expect(gapRequest).toContain('Maya')

    await panel.getByRole('button', { name: 'Add to plan' }).click()
    const planProposal = panel.locator('.maya-proposal').last()
    await expect(planProposal).toContainText(
      'Add "NFR-8 audit log retention missing" to the plan prompt?'
    )
    await planProposal.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(planProposal).toContainText('Added to the plan prompt in Design > Plan.')
    await expect(planPrompt).toHaveValue(
      /NFR-8 audit log retention missing: Keep audit logs for 180 days\./
    )
    const storedPlan = await smart.ide.evaluate(() => {
      const key = Object.keys(window.localStorage).find(
        (name) =>
          name.startsWith('smartide.design.planPrompt.v1:') &&
          name.length > 'smartide.design.planPrompt.v1:'.length
      )
      return key ? window.localStorage.getItem(key) : null
    })
    expect(storedPlan).toContain('NFR-8 audit log retention missing: Keep audit logs for 180 days.')

    fake.reply(
      '<<<DESIGN_DOC\n# Design\n\n## Requirements\n- NFR-9 Fraud review finishes within 300 ms.\n>>>DESIGN_DOC'
    )
    await panel.getByRole('button', { name: 'Fix in design' }).click()
    const fixProposal = panel.locator('.maya-proposal').last()
    await expect(fixProposal).toContainText(
      'Fix "NFR-9 fraud review SLA missing" in the design document?'
    )
    await fixProposal.getByRole('button', { name: 'Approve', exact: true }).click()
    await expect(fixProposal).toContainText('Saved into the design document', {
      timeout: 30_000
    })
    const savedDoc = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(savedDoc.text).toContain('NFR-9 Fraud review finishes within 300 ms.')

    await panel.getByRole('button', { name: 'Close Maya' }).click()
    await expect(smart.ide.getByRole('dialog', { name: 'Maya' })).toHaveCount(0)
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    await expect(dock.getByLabel('Design document')).toHaveValue(
      /NFR-9 Fraud review finishes within 300 ms/
    )
  })

  test('answers codebase questions without changing the design and still applies change requests', async ({
    smart,
    fake
  }) => {
    const root = makeProject({
      'TASK.md': '# Cache service\n\nExplain and maintain the cache key helper.\n',
      'src/cache.ts': [
        'export function resolveCacheKey(id: string): string {',
        '  return `cache:${id}`',
        '}',
        ''
      ].join('\n'),
      'src/format.ts':
        'export function formatLabel(value: string): string {\n  return value.trim()\n}\n'
    })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Design', exact: true }).click()
    const editor = dock.getByLabel('Design document')
    const baseDoc = '# Design\n\n## 1. Requirements\n- FR-1 Cache lookups use stable keys.\n'
    await editor.fill(baseDoc)
    await dock.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)

    let answerPrompt = ''
    fake.responder = (body) => {
      const raw = JSON.stringify(body ?? {})
      if (!raw.includes('Where is resolveCacheKey implemented?')) return undefined
      answerPrompt = raw
      return {
        blocks: [
          {
            type: 'text',
            text: '`resolveCacheKey` builds `cache:<id>` keys in `src/cache.ts:1-3`.'
          }
        ]
      }
    }
    const chat = dock.locator('.design-chat')
    const input = chat.getByLabel('Design change request')
    await input.fill('Where is resolveCacheKey implemented?')
    await chat.getByRole('button', { name: 'Ask', exact: true }).click()
    const answer = chat.locator('.design-chat-msg.assistant.answer')
    await expect(answer).toContainText('src/cache.ts:1-3', { timeout: 30_000 })
    expect(answerPrompt).toContain('resolveCacheKey')
    expect(answerPrompt).toContain('export function resolveCacheKey')
    expect(answerPrompt).toContain('cache:${id}')
    await expect(editor).toHaveValue(baseDoc)
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)
    const afterAnswer = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(afterAnswer.text).toBe(baseDoc)

    fake.responder = null
    fake.reply(
      '# Design\n\n## 1. Requirements\n- FR-1 Cache lookups use stable keys.\n- FR-2 Cache entries expire after a configurable TTL.\n'
    )
    await input.fill('Add a configurable TTL for cache entries.')
    await expect(chat.getByRole('button', { name: 'Update', exact: true })).toBeVisible()
    await chat.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(editor).toHaveValue(/FR-2 Cache entries expire after a configurable TTL/, {
      timeout: 30_000
    })
    await expect(dock.locator('.design-state')).toHaveText(/^Saved /)
    const afterRevise = await smart.ide.evaluate((scope) => window.smartide.designDoc(scope), root)
    expect(afterRevise.text).toContain('FR-2 Cache entries expire after a configurable TTL.')
  })

  test('mood follows live work and pausing waits for approval', async ({ smart, fake }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await expect(avatar).toHaveAttribute('data-mood', 'idle')

    fake.enqueue({
      blocks: [{ type: 'text', text: 'late answer' }],
      delayMs: 6_000
    })
    await ask(smart, 'take your time')
    await expect(smart.ide.locator('.chat-working')).toBeVisible()
    await expect(avatar).toHaveAttribute('data-mood', 'working')

    await openMayaAgent(smart)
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
    await expect(smart.ide.locator('.chat-entry.assistant.error')).toContainText(
      'The API key was rejected (401)'
    )
    await expect(avatar).toHaveAttribute('data-mood', 'alert')

    fake.reply('Back online.')
    await ask(smart, 'again')
    await expect(smart.ide.locator('.chat-entry.assistant').last()).toContainText('Back online.')
    await expect(avatar).toHaveAttribute('data-mood', 'happy')
    await expect(avatar.locator('.maya-girl-happy .maya-hand-thumb')).toBeAttached()
  })

  test('Maya tracks design, acceptance and mandatory compliance gaps through resolution', async ({ smart }) => {
    const root = makeProject({ 'app.py': 'print("ok")\n' }, { git: true })
    await openProject(smart, root)
    const dock = smart.ide.locator('.ide-chat')
    const prompt = dock.getByLabel('Plan prompt')
    await prompt.fill('SEC-937: retain audit logs for 180 days')
    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await expect(avatar).toHaveAttribute('data-mood', 'alert', { timeout: 25000 })
    await openMayaAgent(smart)
    const panel = smart.ide.getByRole('dialog', { name: 'Maya' })
    const log = panel.getByRole('list', { name: 'Compliance log' })
    await expect(panel.locator('.maya-surface')).toContainText(/Acceptance/i)
    await expect(panel.locator('.maya-arch-findings')).toContainText('Mandatory')
    await expect(log).toContainText('SEC-937')
    await expect(log).toContainText('opened')
    await expect(panel.getByRole('list', { name: 'Journey timeline' }).locator('li').first()).toBeAttached()
    await closeMayaPanel(smart)
    await prompt.fill('')
    await openMayaAgent(smart)
    await expect(log).toContainText('resolved', { timeout: 25000 })
  })

  test('monitors the build as tech architect, checkpoints DuckDB memory and gets angry on critical risk', async ({
    smart,
    fake
  }) => {
    const root = makeProject({ '.env': 'SAFE=1\n', 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)
    const avatar = smart.ide.getByRole('button', { name: 'Maya assistant' })
    await avatar.click()
    const panel = smart.ide.getByRole('dialog', { name: 'Maya' })
    const architect = panel.locator('.maya-architect')
    await expect(architect).toBeVisible()
    await expect(architect.locator('.maya-arch-verdict')).toHaveText('watch')
    await expect(architect.locator('.maya-arch-findings')).toContainText(
      'Design requirements are not planned yet'
    )
    await expect(architect.locator('.maya-arch-memory')).toContainText(
      /DuckDB memory: \d+ episodes/
    )

    await architect.getByRole('button', { name: 'Audit now' }).click()
    await expect(architect.locator('.maya-arch-verdict')).toHaveText('watch')
    await architect.getByRole('button', { name: 'Checkpoint memory' }).click()
    await expect(architect.locator('.maya-arch-memory')).toContainText(/last checkpoint just now/)
    await expect(architect.locator('.maya-arch-memory')).toContainText(/[1-9]\d* checkpoints/)
    await panel.getByRole('button', { name: 'Close Maya' }).click()

    await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
    const toggle = smart.overlay.getByRole('group', {
      name: 'Team lead review'
    })
    await toggle.getByRole('button', { name: 'Off' }).click()
    await smart.overlay.getByRole('button', { name: 'Close settings' }).click()

    fake.enqueue(
      {
        blocks: [
          {
            type: 'tool_use',
            name: 'run_command',
            input: { command: 'echo TEST_ONLY=1 > .env' }
          }
        ]
      },
      { blocks: [{ type: 'text', text: 'Updated .env.' }] }
    )
    await smart.ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
    const runs = smart.ide.locator('.ide-runs')
    await runs.locator('.runs-compose textarea').fill('Update env config')
    await runs.getByRole('button', { name: 'Start run' }).click()
    const approval = runs.locator('.chat-approval')
    await expect(approval.locator('.chat-approval-command')).toHaveText('echo TEST_ONLY=1 > .env', {
      timeout: 30_000
    })
    await approval.getByRole('button', { name: 'Allow' }).click()
    await expect(runs.locator('.runs-status').first()).toHaveText('done', {
      timeout: 30_000
    })

    expect(await smart.ide.evaluate(async () => (await window.smartide.runs.list()).flatMap((run) => run.changedFiles.map((file) => file.path)))).toContain('.env')
    await expect(avatar).toHaveAttribute('data-mood', 'angry', {
      timeout: 30_000
    })
    await expect(avatar.locator('.maya-girl-angry .maya-anger-mark')).toBeAttached()
    await avatar.click()
    const angryPanel = smart.ide.getByRole('dialog', { name: 'Maya' })
    await expect(angryPanel.locator('.maya-headline')).toHaveText('Critical problem')
    await expect(angryPanel.locator('.maya-speech')).toContainText("I'm angry — fix this now")
    await expect(angryPanel.locator('.maya-arch-verdict')).toHaveText('critical')
    await expect(angryPanel.locator('.maya-arch-findings')).toContainText(
      'Credential or key file changed'
    )
    await expect(angryPanel.locator('.maya-arch-findings')).toContainText('Fix:')
    await expect(angryPanel.locator('.maya-arch-recent')).toContainText(
      'Run "Update env config" finished'
    )
  })

  test('shows only the active project plan and renders answers as bullets', async ({
    smart,
    fake
  }) => {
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
        return {
          blocks: [
            {
              type: 'text',
              text: '```json\n' + JSON.stringify(plan) + '\n```'
            }
          ]
        }
      }
      return undefined
    }
    const { ide } = smart
    await ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
    const runs = ide.locator('.ide-runs')
    await expect(runs).not.toHaveClass(/closed/)
    await runs
      .getByRole('group', { name: 'Composer mode' })
      .getByRole('button', { name: 'Plan' })
      .click()
    await runs.locator('.runs-compose textarea').fill('Scope this plan to the first project')
    await runs.getByRole('button', { name: 'Make plan' }).click()
    await expect(runs.locator('.runs-plan-name')).toHaveText('Scoped plan title', {
      timeout: 30_000
    })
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
    await expect(answer.locator('ul.md-list li')).toHaveCount(2, {
      timeout: 15_000
    })
    await expect(answer.locator('ul.md-list li').first()).toContainText('The assistant is idle.')
    await expect(answer.locator('ul.md-list li').last()).toContainText(
      'No background runs are active.'
    )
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

    await ide
      .getByRole('button', {
        name: `Close ${first.split(/[\\/]/).pop()}`,
        exact: true
      })
      .click()
    await expect(ide.locator('.chat-agents')).toHaveCount(0)
    await ide
      .getByRole('button', {
        name: `Close ${second.split(/[\\/]/).pop()}`,
        exact: true
      })
      .click()
    await expect(ide.locator('.ide-path')).toHaveText('No folder open')
    avatar = ide.getByRole('button', { name: 'Maya assistant' })
    await avatar.click()
    panel = ide.getByRole('dialog', { name: 'Maya' })
    await expect(panel.locator('.maya-speech')).toContainText('No project open.')
    await expect(panel).not.toContainText('Scoped plan title')
    await expect(panel.locator('.maya-see')).toHaveCount(0)
  })
})
