import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, TestInfo } from '@playwright/test'
import { expect, gitOut, launchSmartIde, makeProject, openProject, test, type SmartIde } from './support/app'
import type { FakeAnthropic } from './support/fakeAnthropic'

async function openRuns(smart: SmartIde) {
  await smart.ide.locator('.ide-actions').getByRole('button', { name: /^Runs/ }).click()
  const panel = smart.ide.locator('.ide-runs')
  await expect(panel).not.toHaveClass(/closed/)
  return panel
}

/** The default team lead review reuses a run's worktree and blocks discard/merge until it finishes. */
async function disableTeamLeadReview(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Settings' }).click()
  const toggle = smart.overlay.getByRole('group', { name: 'Team lead review' })
  await toggle.getByRole('button', { name: 'Off' }).click()
  await expect(toggle.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true')
  await smart.overlay.getByRole('button', { name: 'Close settings' }).click()
}

/** The text of the first user message (the task the agent was given). */
function firstUserText(body: any): string {
  const first = body.messages?.[0]
  if (!first) return ''
  return typeof first.content === 'string' ? first.content : JSON.stringify(first.content)
}

function lastIsToolResult(body: any): boolean {
  const last = body.messages?.at(-1)
  return Array.isArray(last?.content) && last.content.some((block: any) => block.type === 'tool_result')
}

test.describe('background runs', () => {
  test('the panel explains runs and needs a project to start one', async ({ smart }) => {
    const panel = await openRuns(smart)
    await expect(panel.locator('.runs-tab-empty')).toHaveText('No runs yet')
    await expect(panel.locator('.runs-empty')).toContainText('its own Git worktree')
    await expect(panel.getByLabel('Project for the run')).toBeDisabled()
    await expect(panel.getByRole('button', { name: 'Start run' })).toBeDisabled()
    await panel.getByRole('button', { name: 'Hide runs' }).click()
    await expect(panel).toHaveClass(/closed/)
  })

  test('a run that is not in a git repository is refused', async ({ smart }) => {
    await openProject(smart, makeProject({ 'a.py': '' }))
    const panel = await openRuns(smart)
    await panel.locator('.runs-compose textarea').fill('Add a file')
    await panel.getByRole('button', { name: 'Start run' }).click()
    await expect(panel.locator('.runs-notice')).toContainText(/Git/i)
  })

  test('a run works in its own worktree and merges back into the branch', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)
    await disableTeamLeadReview(smart)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'feature.py', content: 'FEATURE = True\n' } }] },
      { blocks: [{ type: 'text', text: 'Added feature.py.' }] }
    )
    const panel = await openRuns(smart)
    await panel.locator('.runs-compose textarea').fill('Add a feature flag module')
    await panel.getByRole('button', { name: 'Start run' }).click()

    await expect(panel.locator('.runs-tab')).toHaveCount(1)
    await expect(panel.locator('.runs-status').first()).toHaveText('done', { timeout: 30_000 })
    await expect(panel.locator('.runs-entry.task')).toContainText('Add a feature flag module')
    await expect(panel.locator('.runs-entry.assistant').last()).toContainText('Added feature.py.')

    // The project's own working tree is untouched until the merge.
    expect(existsSync(join(root, 'feature.py'))).toBe(false)
    const worktree = (await panel.locator('.runs-path').textContent())!.trim()
    expect(worktree).not.toBe(root)
    expect(readFileSync(join(worktree, 'feature.py'), 'utf8')).toBe('FEATURE = True\n')

    await panel.getByRole('button', { name: 'Diff', exact: true }).click()
    await expect(panel.locator('.runs-diff-files li')).toContainText(['feature.py'])
    await expect(panel.locator('.runs-diff-text')).toContainText('+FEATURE = True')

    await panel.getByRole('button', { name: 'Merge to main' }).click()
    await expect(panel.locator('.runs-notice')).toContainText('Run merged into the current branch')
    expect(readFileSync(join(root, 'feature.py'), 'utf8')).toBe('FEATURE = True\n')
    expect(gitOut(root, 'branch', '--show-current')).toBe('main')
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
    await expect.poll(() => existsSync(worktree)).toBe(false)
  })

  test('commands in a run need approval inside the run tab', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': '' }, { git: true })
    await openProject(smart, root)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'run_command', input: { command: 'echo checked > check.txt' } }] },
      { blocks: [{ type: 'text', text: 'Checked.' }] }
    )
    const panel = await openRuns(smart)
    await panel.locator('.runs-compose textarea').fill('Run the checks')
    await panel.getByRole('button', { name: 'Start run' }).click()
    const card = panel.locator('.chat-approval')
    await expect(card.locator('.chat-approval-command')).toHaveText('echo checked > check.txt', { timeout: 30_000 })
    await card.getByRole('button', { name: 'Allow' }).click()
    await expect(panel.locator('.runs-status').first()).toHaveText('done', { timeout: 30_000 })
    const worktree = (await panel.locator('.runs-path').textContent())!.trim()
    expect(readFileSync(join(worktree, 'check.txt'), 'utf8').trim()).toBe('checked')
  })

  test('a finished run can be discarded, removing its worktree', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': '' }, { git: true })
    await openProject(smart, root)
    await disableTeamLeadReview(smart)
    fake.enqueue(
      { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'junk.txt', content: 'junk' } }] },
      { blocks: [{ type: 'text', text: 'Done.' }] }
    )
    const panel = await openRuns(smart)
    await panel.locator('.runs-compose textarea').fill('Make junk')
    await panel.getByRole('button', { name: 'Start run' }).click()
    await expect(panel.locator('.runs-status').first()).toHaveText('done', { timeout: 30_000 })
    const worktree = (await panel.locator('.runs-path').textContent())!.trim()
    smart.ide.once('dialog', (dialog) => void dialog.accept())
    await panel.getByRole('button', { name: 'Discard' }).click()
    await expect.poll(() => existsSync(worktree)).toBe(false)
    expect(existsSync(join(root, 'junk.txt'))).toBe(false)
  })

  test('Stop cancels a running run', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': '' }, { git: true })
    await openProject(smart, root)
    fake.enqueue({ blocks: [{ type: 'text', text: 'slow' }], delayMs: 10_000 })
    const panel = await openRuns(smart)
    await panel.locator('.runs-compose textarea').fill('Something slow')
    await panel.getByRole('button', { name: 'Start run' }).click()
    await expect(panel.locator('.runs-status').first()).toHaveText('running', { timeout: 30_000 })
    await panel.locator('.runs-run-actions').getByRole('button', { name: 'Stop' }).click()
    await expect(panel.locator('.runs-status').first()).toHaveText(/cancel|stopp/i, { timeout: 20_000 })
  })

  test('two parallel runners editing the same file surface a merge conflict', async ({ smart, fake }) => {
    const root = makeProject({ 'shared.py': 'VALUE = "base"\n' }, { git: true })
    await openProject(smart, root)
    await disableTeamLeadReview(smart)
    const plan = {
      title: 'Edit shared config in parallel',
      steps: [
        {
          id: 'alpha',
          title: 'Write alpha',
          task: 'Write alpha into shared.py',
          owns: ['shared.py'],
          dependsOn: []
        },
        {
          id: 'beta',
          title: 'Write beta',
          task: 'Write beta into shared.py',
          owns: ['shared.py'],
          dependsOn: []
        }
      ]
    }
    fake.responder = (body) => {
      if (!body.stream) {
        return { blocks: [{ type: 'text', text: '```json\n' + JSON.stringify(plan) + '\n```' }] }
      }
      const task = firstUserText(body)
      if (lastIsToolResult(body)) return { blocks: [{ type: 'text', text: 'Step complete.' }] }
      if (task.includes('Write alpha')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'shared.py', content: 'VALUE = "alpha"\n' } }] }
      }
      if (task.includes('Write beta')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'shared.py', content: 'VALUE = "beta"\n' } }] }
      }
      return undefined
    }

    const panel = await openRuns(smart)
    await panel.getByRole('group', { name: 'Composer mode' }).getByRole('button', { name: 'Plan' }).click()
    await panel.locator('.runs-compose textarea').fill('Edit shared config in parallel')
    await panel.getByRole('button', { name: 'Make plan' }).click()
    await expect(panel.locator('.runs-plan-name')).toHaveText('Edit shared config in parallel', { timeout: 30_000 })
    await expect(panel.locator('.plan-card-title')).toHaveText(['Write alpha', 'Write beta'])
    await expect(panel.locator('.plan-layer')).toHaveCount(1)

    await panel.getByRole('button', { name: 'Run plan' }).click()
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('done', { timeout: 60_000 })
    await expect(panel.locator('.runs-plan-progress')).toHaveText('2/2')
    expect(readFileSync(join(root, 'shared.py'), 'utf8')).toBe('VALUE = "base"\n')

    smart.ide.once('dialog', (dialog) => void dialog.accept())
    await panel.locator('.runs-plan-actions').getByRole('button', { name: 'Merge to main' }).click()
    await expect(panel.locator('.runs-notice')).toContainText(/conflict/i, { timeout: 30_000 })
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('done')
    expect(readFileSync(join(root, 'shared.py'), 'utf8')).toBe('VALUE = "alpha"\n')
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
  })

  test('Final plan imports Jira tasks and confirms Jira and Confluence updates separately', async ({ smart }, info) => {
    test.skip(process.platform === 'linux', 'The Linux test profile uses unencrypted basic storage.')
    const root = makeProject({ 'app.py': '' }, { git: true })
    await openProject(smart, root)
    await smart.app.evaluate(({ dialog }) => {
      const posts: string[] = []
      const confirmations: string[] = []
      Object.assign(globalThis, { trackerTest: { posts, confirmations } })
      dialog.showMessageBox = async (...args: any[]) => {
        const detail = args.at(-1).detail
        if (!detail?.includes('fixture.atlassian.net')) return { response: 0, checkboxChecked: false }
        confirmations.push(detail)
        return { response: confirmations.length === 1 ? 0 : 1, checkboxChecked: false }
      }
      globalThis.fetch = async (input, options) => {
        const url = new URL(String(input))
        if (url.origin !== 'https://fixture.atlassian.net') throw new Error('Unexpected fixture site')
        const path = url.pathname
        if (options?.method === 'POST') {
          posts.push(path + ' ' + options.body)
          if (path === '/rest/api/3/issue') return Response.json({ key: 'TEST-3' }, { status: 201 })
          if (path === '/wiki/api/v2/pages') return Response.json({ id: '9876' }, { status: 201 })
          return new Response(null, { status: 204 })
        }
        const fields = { summary: 'Test reports', status: { name: 'Open' }, description: { type: 'text', text: 'Add CSV' } }
        if (path.endsWith('/myself')) return Response.json({ displayName: 'Fixture' })
        if (path.endsWith('/jql')) return Response.json({ issues: [{ key: 'TEST-1', fields }] })
        if (path.endsWith('/issue/TEST-2')) return Response.json({ key: 'TEST-2', fields })
        if (path.endsWith('/transitions')) return Response.json({ transitions: [{ id: '31', name: 'In review' }] })
        if (path.endsWith('/spaces')) return Response.json({ results: [{ key: 'DEV', id: '99', homepageId: '1234' }] })
        if (path.endsWith('/pages/1234')) return Response.json({ title: 'Release log', spaceId: '99' })
        throw new Error('Unexpected fixture path')
      }
    })
    const recorded = () => smart.app.evaluate(() => (globalThis as any).trackerTest)
    const page = smart.ide
    await page.locator('.design-tabs').getByRole('button', { name: 'Final plan' }).click()
    const modal = page.getByTestId('final-plan')
    const goal = modal.getByTestId('final-plan-goal')
    await goal.fill('Original goal')
    const open = modal.getByRole('button', { name: 'Jira & Confluence' })
    await open.click()
    const tracker = page.getByTestId('tracker')
    const click = (name: string) => tracker.getByRole('button', { name, exact: true }).click()
    await tracker.getByLabel('Cloud site').fill('fixture.invalid')
    await tracker.getByLabel('Account email').fill('tester@example.invalid')
    await tracker.getByLabel('API token').fill('fake-token-only')
    await click('Verify and connect')
    await expect(tracker.getByRole('alert')).toContainText('Atlassian Cloud site')
    await tracker.getByLabel('Cloud site').fill('fixture.atlassian.net')
    await click('Verify and connect')
    await click('Assigned to me')
    await tracker.getByLabel('Jira tasks').selectOption('TEST-1')
    await expect(tracker.getByLabel('Issue key')).toHaveValue('TEST-1')
    await tracker.getByLabel('Issue key').fill('TEST-2')
    await click('Look up key')
    await expect(tracker.getByText('TEST-2 · Open · Test reports', { exact: true }).first()).toBeAttached()
    await tracker.getByLabel('Confluence page ID').fill('https://fixture.atlassian.net/wiki/spaces/DEV/overview')
    await click('Save links')
    await expect(tracker.getByLabel('Confluence page ID')).toHaveValue('1234')
    await tracker.screenshot({ path: info.outputPath('desktop.png') })
    await click('Append linked task to goal')
    await expect(goal).toHaveValue('Original goal\n\nTEST-2: Test reports\nAdd CSV')
    await open.click()
    await expect(tracker.getByLabel('Issue key')).toHaveValue('TEST-2')
    expect(await page.evaluate(async (dir) => Object.keys(await window.smartide.tracker.status(dir)), root)).not.toContain('token')
    await tracker.getByLabel('GitHub PR or GitLab MR URL').fill('https://git.example.invalid/team/repo/pull/42')
    await tracker.getByLabel('Work completed and checks').fill('CSV export verified')
    await click('Load Jira workflow')
    await tracker.getByLabel('Jira transition').selectOption('31')
    await page.setViewportSize({ width: 420, height: 650 })
    expect(await tracker.locator('fieldset').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('narrow.png') })
    await click('Review Jira update')
    await expect(tracker.getByRole('status')).toHaveText('Not sent.')
    expect((await recorded()).posts).toEqual([])
    await click('Review Jira update')
    await expect(tracker.getByRole('status')).toHaveText('Jira updated.')
    await click('Review Confluence update')
    await expect(tracker.getByRole('status')).toHaveText('Confluence updated.')
    const { confirmations, posts } = await recorded()
    expect(confirmations).toHaveLength(3)
    expect(confirmations[1]).toContain('TEST-2 · In review')
    expect(confirmations[2]).toContain('Release log')
    expect(posts).toHaveLength(2)
    expect(posts[0]).toMatch(/TEST-2\/transitions .*PR #42.*CSV export verified/)
    expect(posts[1]).toMatch(/footer-comments .*1234.*PR #42.*CSV export verified/)
    const action = tracker.getByLabel('Tracker action')
    await action.selectOption('Jira')
    await expect(tracker.getByLabel('Issue description')).toHaveValue(/Original goal[\s\S]*Add CSV/)
    await expect(tracker.getByLabel('Project key')).toHaveValue('TEST')
    await tracker.getByLabel('Title').fill('Export reports')
    await click('Review issue')
    await expect(tracker.getByRole('status')).toContainText('/browse/TEST-3')
    await action.selectOption('Confluence')
    await tracker.getByLabel('Space key').fill('DEV')
    await tracker.getByLabel('Parent page').fill('1234')
    await tracker.getByLabel('Page content').fill('A < B & C')
    expect(await tracker.locator('fieldset').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await tracker.screenshot({ path: info.outputPath('page-draft.png') })
    await click('Review page')
    await expect(tracker.getByRole('status')).toContainText('/wiki/spaces/DEV/pages/9876')
    const created = await recorded()
    expect(created.confirmations[3]).toContain('Jira project TEST')
    expect(created.confirmations[4]).toContain('parent page 1234')
    expect(created.posts[2]).toMatch(/issue .*Export reports.*Add CSV/)
    expect(created.posts[3]).toContain('A &lt; B &amp; C')
    await smart.app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => new Promise((resolve) => {
        Object.assign(globalThis, { finishConfirmation: () => resolve({ response: 1, checkboxChecked: false }) })
      })
    })
    await tracker.getByLabel('Title').fill('Second page')
    await click('Review page')
    await expect.poll(() => smart.app.evaluate(() => !!(globalThis as any).finishConfirmation)).toBe(true)
    await page.evaluate(dir => window.smartide.tracker.connect(dir, { site: 'fixture.atlassian.net', email: 'second@example.invalid', token: 'fixture-only' }), root)
    await smart.app.evaluate(() => (globalThis as any).finishConfirmation())
    await expect(tracker.getByRole('alert')).toContainText('Workspace links changed')
    expect((await recorded()).posts).toHaveLength(4)
    await action.selectOption('links')
    await click('Disconnect')
    await expect(tracker.getByLabel('API token')).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(tracker).toHaveCount(0)
    await expect(goal).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByTestId('final-plan-confirm').getByRole('button', { name: 'Cancel' }).click()
    await expect(goal).toHaveValue(/TEST-2/)
  })

  test('Final plan freezes a draft, runs its pinned base and integrates away from the active branch', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    const base = gitOut(root, 'rev-parse', 'HEAD').trim()
    await openProject(smart, root)
    const plan = {
      title: 'Reports',
      contracts: [{ path: 'api.txt', summary: 'Names', content: 'reports' }],
      steps: [
        { id: 'report', title: 'Add report', task: 'Write the report', owns: ['report.py'], requirements: ['NFR-1'], dependsOn: [] },
        { id: 'review', title: 'Check report', task: 'Check the report', owns: ['test.py'], dependsOn: ['report'] }
      ]
    }
    let finishReport!: () => void
    const schedulingResumed = new Promise<void>((resolve) => { finishReport = resolve })
    fake.responder = (body) => {
      if (!body.stream) return { blocks: [{ type: 'text', text: JSON.stringify(plan) }] }
      if (firstUserText(body).includes('Write report.py') && !lastIsToolResult(body)) {
        return {
          waitFor: schedulingResumed,
          blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'report.py', content: 'print("report")\n' } }]
        }
      }
      return { blocks: [{ type: 'text', text: 'Verdict: approve — no changes' }] }
    }
    const page = smart.ide
    const open = page.locator('.design-tabs').getByRole('button', { name: 'Final plan' })
    await open.click()
    const modal = page.getByTestId('final-plan')
    await modal.getByTestId('final-plan-goal').fill('Create and check reports')
    await modal.getByTestId('final-plan-prepare').click()
    await modal.getByTestId('final-plan-task').first().fill('Write report.py for the user')
    await modal.getByTestId('final-plan-save').click()
    await expect(modal.getByTestId('final-plan-version').locator('option:checked')).toContainText('Draft 2')
    await modal.getByTestId('final-plan-publish').click()
    await expect(modal.getByTestId('final-plan-run')).toBeVisible()
    await modal.getByTestId('final-plan-fork').click()
    await expect(modal.getByTestId('final-plan-version').locator('option:checked')).toContainText('v1.1')
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)
    await open.click()
    const select = modal.getByTestId('final-plan-version')
    await expect(select.locator('option')).toHaveCount(4)
    await select.selectOption({ index: 1 })
    await expect(select.locator('option:checked')).toContainText('v1.0 · Published')
    gitOut(root, 'commit', '--allow-empty', '-m', 'Move fixture HEAD')
    const moved = gitOut(root, 'rev-parse', 'HEAD').trim()
    expect(moved).not.toBe(base)
    const accept = page.getByTestId('final-plan-confirm').locator('button[value="accept"]')
    await modal.getByTestId('final-plan-run').click()
    await page.keyboard.press('Escape')
    await expect(modal.getByTestId('final-plan-monitor')).toHaveCount(0)
    await modal.getByTestId('final-plan-run').click()
    await accept.click()
    const pause = modal.getByRole('button', { name: 'Pause new workers' })
    try {
      await pause.click()
      await modal.getByRole('button', { name: 'Resume scheduling' }).click()
      await expect(pause).toBeEnabled()
    } finally {
      finishReport()
    }
    const integrate = modal.getByTestId('final-plan-integrate')
    await expect(integrate).toBeEnabled({ timeout: 60000 })
    await integrate.click()
    await accept.click()
    await expect(modal.getByTestId('final-plan-candidate')).toHaveText(/^[a-f0-9]{40,64}$/, { timeout: 30000 })
    await modal.getByRole('button', { name: 'Request changes' }).click()
    await accept.click()
    await expect(modal.getByTestId('final-plan-pr-notes')).toHaveCount(0)
    await modal.getByTestId('final-plan-approve-ux').click()
    await accept.click()
    await expect(modal.getByTestId('final-plan-pr-notes')).toHaveValue(/Local UX decision: Approved/)
    await modal.getByRole('button', { name: 'Jira & Confluence' }).click()
    await expect(page.getByTestId('tracker').getByLabel('Cloud site')).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('tracker')).toHaveCount(0)
    const dir = await modal.getByTestId('final-plan-worktree').innerText()
    expect(gitOut(dir, 'merge-base', 'HEAD', moved).trim()).toBe(base)
    expect(readFileSync(join(dir, 'report.py'), 'utf8')).toContain('report')
    expect(gitOut(dir, 'log', '--format=%B')).toContain('SmartIDE-Version: v1.0')
    expect(gitOut(root, 'rev-parse', 'HEAD').trim()).toBe(moved)
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
    await modal.getByTestId('final-plan-close').click()
  })

  test('guided delivery accepts editable suggestions and recovers a nine-person plan after cutoffs', async ({ smart, fake }, info) => {
    const root = makeProject({ 'catalog.txt': 'Example abstracts' }, { git: true })
    const page = smart.ide
    await page.setViewportSize({ width: 1280, height: 850 })
    await openProject(smart, root)
    await page.evaluate((scope) => window.smartide.designSave('## Evidence\nFR-1: Show the matching abstracts.', scope), root)
    const roles = ['frontend', 'backend', 'ux', 'data', 'ai', 'operations', 'security', 'docs', 'qa']
    const suggestions = [
      { question: 'Who will use the review?', suggestion: 'Start with research staff only.' },
      { question: 'How many matches?', suggestion: 'Show the ten closest abstracts first.' },
      { question: 'Where should results go?', suggestion: 'Export an example report.' }
    ]
    const brief = { summary: 'Review evidence for a claim.', questions: suggestions, roles,
      outcomes: ['Show the matching abstracts.'], checkpoints: ['Confirm review scope.'], parallel: 2 }
    const contracts = [{ path: 'results.txt', summary: 'Evidence', content: 'Result: id, excerpt' }]
    const steps = roles.map((id, i) => ({ id, title: `Review ${id}`, task: 'Short outline', model: 'override',
      designRef: 'Evidence', owns: [`${id}/`], requirements: i ? [] : ['FR-1'], dependsOn: i ? ['frontend'] : [] }))
    const batches: string[][] = []
    const prompts: string[] = []
    let discovery = 0
    let reviews = 0
    fake.responder = (body) => {
      if (body.stream) return undefined
      const prompt = firstUserText(body)
      const system = String(body.system)
      prompts.push(prompt)
      const json = (value: unknown) => ({ blocks: [{ type: 'text' as const, text: JSON.stringify(value) }] })
      const cutoff = { blocks: [], stopReason: 'max_tokens' as const }
      if (system.startsWith('You are Maya, the user')) {
        if (JSON.parse(prompt).review) return ++reviews <= 2 ? cutoff : json({ ...brief, questions: [], checkpoints: [] })
        return ++discovery === 1 ? cutoff : json(brief)
      }
      if (system.includes('Outline stage:')) return json({ title: 'Evidence review', contracts, steps })
      if (system.includes('Task detail stage:')) {
        const ids = JSON.parse(prompt.split('Requested IDs: ')[1]) as string[]
        batches.push(ids)
        return json({ steps: [...ids].reverse().map((id) => ({ id, task: `Check the evidence for ${id}`, owns: ['wrong'] })) })
      }
      return cutoff
    }
    await page.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
    await page.locator('.design-plan').getByRole('button', { name: 'Build with Maya', exact: true }).click()
    const guide = page.getByTestId('maya-guide')
    await guide.getByLabel('Your idea').fill('Build a web portal with an API for scientific claim review.')
    await guide.getByRole('button', { name: 'Ask Maya' }).click()
    const [first, second, third] = suggestions.map(({ question }) => guide.getByRole('textbox', { name: question }))
    const prepare = guide.getByRole('button', { name: 'Prepare my plan' })
    await expect(first).toHaveAttribute('placeholder', suggestions[0].suggestion)
    await expect(first).toHaveValue('')
    await expect(prepare).toBeDisabled()
    await page.screenshot({ path: info.outputPath('answers-desktop.png') })
    await page.setViewportSize({ width: 420, height: 650 })
    await page.screenshot({ path: info.outputPath('answers-compact.png') })
    expect(await guide.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
    await first.press('Shift+Tab')
    await expect(first).toHaveValue('')
    await first.press('Tab')
    await expect(first).toBeFocused()
    await expect(first).toHaveValue(suggestions[0].suggestion)
    const edited = 'Start with invited reviewers only.'
    await first.fill(edited)
    await first.press('Tab')
    await expect(first).not.toBeFocused()
    await expect(first).toHaveValue(edited)
    await guide.getByRole('button', { name: 'Use suggestion: How many matches?' }).click()
    await expect(second).toHaveValue(suggestions[1].suggestion)
    await expect(second).toBeFocused()
    await third.press('Escape')
    await third.press('Tab')
    await expect(third).toHaveValue('')
    await expect(third).not.toBeFocused()
    await expect(prepare).toBeDisabled()
    await third.fill('Local preview only.')
    await prepare.click()
    await expect(guide.getByRole('alert')).toContainText('output limit')
    await expect(first).toHaveValue(edited)
    await expect(second).toHaveValue(suggestions[1].suggestion)
    const history = () => page.evaluate((scope) => window.smartide.plans.history(scope), root)
    expect((await history()).versions).toHaveLength(0)
    await page.setViewportSize({ width: 1280, height: 850 })
    await prepare.click()
    await expect(page.getByTestId('final-plan-task')).toHaveCount(roles.length, { timeout: 30000 })
    const { versions, builds } = await history()
    expect(versions).toHaveLength(1)
    expect(builds).toEqual([])
    const plan = versions[0].plan
    expect(plan.team?.answers).toEqual([edited, suggestions[1].suggestion, 'Local preview only.'])
    expect(plan.team?.brief.checkpoints).toContain('Confirm review scope.')
    expect(prompts.join(' ')).not.toContain(suggestions[2].suggestion)
    expect(batches).toEqual([roles.slice(0, 3), roles.slice(3, 6), roles.slice(6)])
    expect(plan.contracts).toEqual(contracts)
    expect(plan.steps.map((s) => s.id)).toEqual(roles)
    expect(plan.steps.map((s) => s.task)).toEqual(roles.map((id) => `Check the evidence for ${id}`))
    expect(plan.steps[0].requirements).toEqual(['FR-1'])
    expect(plan.steps[4].owns).toEqual(['ai/'])
    expect(plan.steps[4].dependsOn).toEqual(['frontend'])
    expect(plan.steps.at(-1)?.dependsOn).toEqual(roles.slice(0, -1))
    expect(plan.steps.every((s) => !s.model && !s.provider && !s.subagent)).toBe(true)
  })

  function mockGuidedBooking(fake: FakeAnthropic, confirmation: string) {
    const brief = {
      summary: 'Reserve an available appointment and show a confirmation.',
      questions: ['Who can book?'],
      outcomes: ['A booking for an available slot shows the confirmed time.'],
      roles: ['fullstack', 'qa'], parallel: 1, risks: [], checkpoints: []
    }
    // Security and database are independently eligible after fullstack. Only the team limit serializes them.
    const steps = [
      { id: 'fullstack', title: 'Book a slot', task: 'Write the booking confirmation', owns: ['booking.txt'], dependsOn: [] },
      { id: 'security', title: 'Limit access', task: 'Record the booking access rule', owns: ['access.txt'], dependsOn: ['fullstack'] },
      { id: 'database', title: 'Define retention', task: 'Record the retention limit', owns: ['retention.txt'], dependsOn: ['fullstack'] },
      { id: 'qa', title: 'Review bookings', task: 'Check the confirmed slot independently', owns: ['checks.txt'], dependsOn: ['fullstack', 'security', 'database'] }
    ]
    const command = 'echo staff-only> access.txt'
    fake.responder = (body) => {
      if (!body.stream) {
        const discovery = typeof body.system === 'string' && body.system.startsWith('You are Maya, the user')
        const revised = firstUserText(body).includes('synthetic patient records')
          ? { ...brief, questions: [], outcomes: ['Only staff can confirm an available time.'] } : brief
        return { blocks: [{ type: 'text', text: JSON.stringify(discovery ? revised : { title: 'Appointment booking', steps }) }] }
      }
      const task = firstUserText(body)
      if (task.includes('Team lead review:')) return { blocks: [{ type: 'text', text: 'Verdict: approve — no changes' }] }
      const step = steps.find((s) => task.includes(s.task))
      if (!step) return undefined
      if (step.id === 'qa') {
        // Review what actually arrived in QA's worktree, not the planned output.
        if (!lastIsToolResult(body)) return { blocks: [{ type: 'tool_use', name: 'read_file', input: { path: 'booking.txt' } }] }
        const result = JSON.stringify(body.messages.at(-1).content)
        const text = result.includes('Confirmed 10:00')
          ? 'Evidence: booking.txt confirms the available 10:00 slot.\nVerdict: approve'
          : 'Evidence: no confirmed appointment time in booking.txt.\nVerdict: blocked'
        return { blocks: [{ type: 'text', text }] }
      }
      if (lastIsToolResult(body)) return { blocks: [{ type: 'text', text: 'Step complete.' }] }
      if (step.id === 'security') return { blocks: [{ type: 'tool_use', name: 'run_command', input: { command } }] }
      const content = step.id === 'database' ? '30 days\n' : confirmation
      return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: step.owns[0], content } }] }
    }
    return command
  }

  async function guidedDelivery(smart: SmartIde, fake: FakeAnthropic, confirmation: string, info?: TestInfo) {
    const root = makeProject({ 'slots.txt': '10:00\n' }, { git: true })
    const base = gitOut(root, 'rev-parse', 'HEAD')
    const page = smart.ide
    const desktop = { width: 1280, height: 850 }
    await page.setViewportSize(desktop)
    await openProject(smart, root)
    const command = mockGuidedBooking(fake, confirmation)

    async function capture(stage: string, target: Locator) {
      if (!info) return
      await target.scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath(`${stage}-desktop.png`) })
      await page.setViewportSize({ width: 420, height: 650 })
      await target.scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath(`${stage}-420.png`) })
      await page.setViewportSize(desktop)
    }

    await page.locator('.design-tabs').getByRole('button', { name: 'Plan', exact: true }).click()
    await page.locator('.design-plan').getByRole('button', { name: 'Build with Maya', exact: true }).click()
    const guide = page.getByTestId('maya-guide')
    await expect(guide.getByRole('radio', { name: /^Business/ })).toBeChecked()
    await guide.getByRole('textbox', { name: 'Your idea' }).fill('Let people book an available appointment.')
    await guide.getByRole('button', { name: 'Ask Maya' }).click()
    const question = guide.getByLabel('Who can book?')
    await expect(question).toBeVisible()
    await expect(guide.locator('summary')).toContainText('2 specialists')
    const prepare = guide.getByRole('button', { name: 'Prepare my plan' })
    await expect(prepare).toBeDisabled()
    await capture('guide-questions', question)
    const answer = 'Only staff may book using synthetic patient records.'
    await question.fill(answer)
    await prepare.click()

    const modal = page.getByTestId('final-plan')
    const team = modal.getByTestId('maya-team')
    await expect(team).toContainText(answer)
    await expect(team).toContainText('Only staff can confirm an available time.')
    await expect(team).toContainText('4 specialists · Up to 1 at once')
    await expect(modal.getByTestId('final-plan-task')).toHaveCount(4)
    await modal.getByTestId('final-plan-publish').click()
    const confirm = page.getByTestId('final-plan-confirm')
    const accept = confirm.locator('button[value="accept"]')
    const monitor = modal.getByTestId('final-plan-monitor')
    const decision = monitor.getByTestId('team-decision')
    const approve = decision.getByRole('button', { name: 'Approve and start' })
    const runs = () => page.evaluate(() => window.smartide.runs.list())
    async function startBuild() {
      await modal.getByTestId('final-plan-run').click()
      await accept.click()
      await expect(approve).toBeEnabled({ timeout: 30_000 })
      await expect(decision).toContainText('who can see it')
      await expect(decision).toContainText(answer)
      await expect(modal.getByTestId('final-plan-build').locator('option:checked')).toContainText('waiting for you')
      await expect(monitor.locator('.fp-worker summary strong')).toHaveText([/pending/, /pending/, /pending/, /pending/])
      expect(await runs()).toEqual([])
      return modal.getByTestId('final-plan-build').inputValue()
    }
    const firstBuild = await startBuild()
    await capture('waiting-approval', decision)

    async function rejectAndRetry() {
      await approve.click()
      await confirm.getByRole('button', { name: 'Cancel' }).click()
      await expect(confirm).toHaveCount(0)
      await expect(approve).toBeEnabled()
      expect(await runs()).toEqual([])
      await decision.getByRole('button', { name: 'Request plan changes' }).click()
      await accept.click()
      await expect(monitor.locator('.fp-status')).toHaveText('cancelled')
      expect(await runs()).toEqual([])
      const retry = await startBuild()
      expect(retry).not.toBe(firstBuild)
      return retry
    }

    async function approveBuild() {
      await approve.click()
      await accept.click()
      const allow = monitor.getByRole('button', { name: 'Allow once' })
      await expect(allow).toBeVisible({ timeout: 60_000 })
      await expect(monitor).toContainText(command)
      await expect(monitor.locator('.fp-worker summary strong')).toHaveText([/done/, /running/, /pending/, /pending/])
      const waiting = await runs()
      expect(waiting.map((run) => run.stepId).sort()).toEqual(['fullstack', 'security'])
      const security = waiting.find((run) => run.stepId === 'security')!
      expect(security.pendingApproval?.command).toBe(command)
      expect(existsSync(join(security.worktree!, 'access.txt'))).toBe(false)
      await allow.click()
    }
    return { root, base, modal, monitor, accept, runs, rejectAndRetry, approveBuild }
  }

  test('guided delivery runs a simple website with only a developer and QA after plan approval', async ({ smart, fake }) => {
    test.setTimeout(90_000)
    const root = makeProject({ 'menu.txt': 'Sourdough' }, { git: true })
    await openProject(smart, root)
    await disableTeamLeadReview(smart)
    const brief = { summary: 'Bakery menu', outcomes: ['Read the menu'], roles: ['frontend', 'qa'] }
    const steps = [
      { id: 'frontend', title: 'Build menu', task: 'Publish menu locally in index.html', owns: ['index.html'] },
      { id: 'qa', title: 'Check menu', task: 'Verify the local menu' }
    ]
    fake.responder = (body) => {
      if (!body.stream) {
        const data = String(body.system).startsWith('You are Maya, the user') ? brief : { title: 'Menu', steps }
        return { blocks: [{ type: 'text', text: JSON.stringify(data) }] }
      }
      if (firstUserText(body).includes('Independent quality reviewer')) {
        if (!lastIsToolResult(body)) return { blocks: [{ type: 'tool_use', name: 'read_file', input: { path: 'index.html' } }] }
        const verified = JSON.stringify(body.messages.at(-1).content).includes('Sourdough')
        return { blocks: [{ type: 'text', text: verified ? 'Found Sourdough on the menu.\nVerdict: approve' : 'Missing bread.\nVerdict: blocked' }] }
      }
      if (lastIsToolResult(body)) return { blocks: [{ type: 'text', text: 'Menu ready.' }] }
      return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: '<h1>Menu</h1><p>Sourdough</p>' } }] }
    }
    const build = await smart.ide.evaluate(async (root) => {
      const plans = window.smartide.plans
      const session = await plans.discover(root, 'Bakery website', 'business')
      const draft = await plans.prepareTeam(root, session.id, [])
      const version = await plans.publish(root, draft.id)
      return plans.build(root, version.id)
    }, root)
    expect(build.team?.brief.roles).toEqual(['frontend', 'qa'])
    expect(build.team?.brief.checkpoints).toEqual([])
    expect(build.steps[0].runId).toBeTruthy()
    await expect.poll(() => smart.ide.evaluate(async () => (await window.smartide.plans.list())[0]?.status), { timeout: 55_000 }).toBe('done')
    const result = await smart.ide.evaluate(({ root, id }) => window.smartide.plans.integrate(root, id), { root, id: build.id })
    expect(readFileSync(join(result.delivery!.directory, 'index.html'), 'utf8')).toContain('Sourdough')
    expect(existsSync(join(root, 'index.html'))).toBe(false)
  })

  test('guided delivery keeps enterprise approval pending across restart and resume', async ({ fake }) => {
    test.setTimeout(120_000)
    const root = makeProject({ 'menu.txt': 'Bakery' }, { git: true })
    const first = await launchSmartIde(fake)
    const brief = { summary: 'Bakery menu', outcomes: ['Read the menu'], roles: ['frontend', 'qa'] }
    const steps = ['frontend', 'security', 'operations', 'qa'].map((id) => ({ id, title: id, task: `Check the menu for ${id}` }))
    fake.responder = (body) => {
      if (body.stream) return undefined
      const data = String(body.system).startsWith('You are Maya, the user') ? brief : { title: 'Menu', steps }
      return { blocks: [{ type: 'text', text: JSON.stringify(data) }] }
    }
    try {
      await openProject(first, root)
      const build = await first.ide.evaluate(async (root) => {
        const plans = window.smartide.plans
        const session = await plans.discover(root, 'Bakery website', 'enterprise')
        const draft = await plans.prepareTeam(root, session.id, [])
        const version = await plans.publish(root, draft.id)
        return plans.build(root, version.id)
      }, root)
      expect(build.team?.brief.checkpoints).toEqual([expect.stringMatching(/accountable owner/)])
      expect(build.steps.every((step) => !step.runId)).toBe(true)
      await first.app.close()
      const second = await launchSmartIde(fake, { home: first.home })
      try {
        const resumed = await second.ide.evaluate((id) => window.smartide.plans.resume(id), build.id)
        expect(resumed.team).toEqual(build.team)
        expect(resumed.delivery?.teamDecision).toBeUndefined()
        expect(resumed.status).toBe('running')
        expect(await second.ide.evaluate(() => window.smartide.runs.list())).toEqual([])
        const rejected = await second.ide.evaluate(({ root, id }) => window.smartide.plans.decideTeam(root, id, false), { root, id: build.id })
        expect(rejected.status).toBe('cancelled')
      } finally {
        await second.close()
      }
    } finally {
      await first.close()
    }
  })

  test('guided delivery waits for a decision, retries a rejected build and integrates serial workers after QA', async ({ smart, fake }, info) => {
    test.setTimeout(180_000)
    const { root, base, modal, accept, runs, rejectAndRetry, approveBuild } =
      await guidedDelivery(smart, fake, 'Confirmed 10:00\n', info)
    const build = await rejectAndRetry()
    await approveBuild()
    const integrate = modal.getByTestId('final-plan-integrate')
    await expect(integrate).toBeEnabled({ timeout: 60_000 })
    const workers = (await runs()).filter((run) => !run.leadReview).sort((a, b) => a.createdAt - b.createdAt)
    expect(workers.map((run) => run.stepId)).toEqual(['fullstack', 'security', 'database', 'qa'])
    const roles = ['Application developer', 'Privacy and access specialist', 'Database specialist', 'Independent quality reviewer']
    const requests = fake.messageRequests.filter(({ body }) => body.stream)
    const prompts = requests.map(({ body }) => firstUserText(body))
    const qaRequest = requests.find(({ body }) => firstUserText(body).includes('Independent quality reviewer'))
    expect(qaRequest?.body.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(['list_files', 'read_file', 'run_command', 'search_files'])
    expect(requests.every(({ body }) => !body.tools?.some((tool: { name: string }) => tool.name === 'delegate_subagent'))).toBe(true)
    for (const [i, worker] of workers.entries()) {
      expect(worker.planId).toBe(build)
      expect(worker.status).toBe('done')
      expect(prompts.find((prompt) => prompt.includes(worker.task))).toContain(roles[i])
      if (i) expect(worker.startedAt).toBeGreaterThanOrEqual(workers[i - 1].finishedAt!)
    }
    expect(workers.at(-1)?.summary).toMatch(/Evidence: .*10:00.*\nVerdict: approve$/)
    await integrate.click()
    await accept.click()
    await expect(modal.getByTestId('final-plan-candidate')).toHaveText(/^[a-f0-9]{40,64}$/, { timeout: 30_000 })
    const dir = await modal.getByTestId('final-plan-worktree').innerText()
    expect(gitOut(dir, 'rev-parse', 'HEAD^{tree}')).toBe(gitOut(dir, 'rev-parse', `${workers.at(-1)!.baseSha}^{tree}`))
    expect(readFileSync(join(dir, 'booking.txt'), 'utf8').trim()).toBe('Confirmed 10:00')
    expect(readFileSync(join(dir, 'access.txt'), 'utf8').trim()).toBe('staff-only')
    expect(readFileSync(join(dir, 'retention.txt'), 'utf8').trim()).toBe('30 days')
    const review = modal.locator('.fp-review')
    await review.getByText('Independent review', { exact: true }).click()
    await expect(review.getByText(/10:00.*Verdict: approve/s)).toBeVisible()
    await review.getByRole('button', { name: 'Request changes', exact: true }).click()
    await accept.click()
    await expect(review.getByRole('status')).toContainText('Changes requested')
    await expect(modal.getByTestId('final-plan-pr-notes')).toHaveCount(0)
    await modal.getByTestId('final-plan-approve-ux').click()
    await accept.click()
    await expect(modal.getByTestId('final-plan-pr-notes')).toHaveValue(/Local UX decision: Approved/)
    expect(gitOut(root, 'rev-parse', 'HEAD')).toBe(base)
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
    await modal.getByTestId('final-plan-close').click()
  })

  test('guided delivery blocks integration and UX review when independent QA reports a failure', async ({ smart, fake }) => {
    test.setTimeout(150_000)
    const { root, base, modal, monitor, runs, approveBuild } = await guidedDelivery(smart, fake, 'Confirmed\n')
    await approveBuild()
    await expect(monitor.locator('.fp-status')).toHaveText('failed', { timeout: 60_000 })
    await expect(monitor.locator('[data-step-id="qa"] summary')).toContainText('Gate failed')
    expect((await runs()).find((run) => run.stepId === 'qa')?.summary).toMatch(/\nVerdict: blocked$/)
    await expect(modal.getByTestId('final-plan-integrate')).toHaveCount(0)
    await expect(modal.getByTestId('final-plan-candidate')).toHaveText('Not integrated')
    await expect(modal.getByTestId('final-plan-approve-ux')).toHaveCount(0)
    expect(gitOut(root, 'rev-parse', 'HEAD')).toBe(base)
    expect(gitOut(root, 'status', '--porcelain')).toBe('')
  })

  test('a plan is drafted as a dependency graph, runs every step and merges', async ({ smart, fake }) => {
    const root = makeProject({ 'app.py': 'print("app")\n' }, { git: true })
    await openProject(smart, root)
    const plan = {
      title: 'Add greeting and farewell',
      steps: [
        {
          id: 'greet',
          title: 'Add greeting',
          task: 'Create greet.py with a greet function',
          requirements: ['NFR-1', 'SEC-1'],
          dependsOn: []
        },
        {
          id: 'bye',
          title: 'Add farewell',
          task: 'Create bye.py with a bye function',
          requirements: ['EVAL-1'],
          dependsOn: ['greet']
        }
      ]
    }
    fake.responder = (body) => {
      if (!body.stream) {
        // The planner call.
        return { blocks: [{ type: 'text', text: '```json\n' + JSON.stringify(plan) + '\n```' }] }
      }
      const task = firstUserText(body)
      if (lastIsToolResult(body)) return { blocks: [{ type: 'text', text: 'Step complete.' }] }
      if (task.includes('greet.py')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'greet.py', content: 'def greet():\n    return "hi"\n' } }] }
      }
      if (task.includes('bye.py')) {
        return { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'bye.py', content: 'def bye():\n    return "bye"\n' } }] }
      }
      return undefined
    }

    const panel = await openRuns(smart)
    await panel.getByRole('group', { name: 'Composer mode' }).getByRole('button', { name: 'Plan' }).click()
    await panel.locator('.runs-compose textarea').fill('Add greeting and farewell helpers')
    await panel.getByRole('button', { name: 'Make plan' }).click()

    await expect(panel.locator('.runs-plan-name')).toHaveText('Add greeting and farewell', { timeout: 30_000 })
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('draft')
    await expect(panel.locator('.plan-card-title')).toHaveText(['Add greeting', 'Add farewell'])
    await expect(panel.locator('.plan-card-deps')).toHaveText('after #1')
    await expect(panel.locator('.plan-layer')).toHaveCount(2)

    await panel.getByRole('button', { name: 'Run plan' }).click()
    await expect(panel.locator('.runs-plan .runs-status')).toHaveText('done', { timeout: 60_000 })
    await expect(panel.locator('.runs-plan-progress')).toHaveText('2/2')

    // The default team lead review starts automatically once the plan completes; merging waits for it.
    await expect(panel.locator('.runs-tab:has(.runs-lead-badge) .runs-dot.done')).toHaveCount(1, { timeout: 30_000 })

    smart.ide.once('dialog', (dialog) => void dialog.accept())
    await panel.locator('.runs-plan-actions').getByRole('button', { name: 'Merge to main' }).click()
    await expect(panel.locator('.runs-notice')).toContainText('Plan merged into the current branch', { timeout: 30_000 })
    await expect(panel.locator('.runs-plan-actions')).toContainText('merged')
    expect(readFileSync(join(root, 'greet.py'), 'utf8')).toContain('def greet')
    expect(readFileSync(join(root, 'bye.py'), 'utf8')).toContain('def bye')
    expect(gitOut(root, 'status', '--porcelain')).toBe('')

    const dock = smart.ide.locator('.ide-chat')
    await dock.locator('.design-tabs').getByRole('button', { name: 'Acceptance', exact: true }).click()
    const acceptance = dock.locator('.acceptance-panel')
    const nfrRow = acceptance.locator('.acceptance-row[data-requirement="NFR-1"]')
    await expect(nfrRow).toBeVisible({ timeout: 20_000 })
    await expect(nfrRow.locator('.acceptance-citation')).toContainText(
      /Design §\S+ NFR-1, implemented in step #1/
    )
    await expect(acceptance.locator('.acceptance-row[data-requirement="SEC-1"]')).toBeVisible()
    const evalRow = acceptance.locator('.acceptance-row[data-requirement="EVAL-1"]')
    await expect(evalRow.locator('.acceptance-citation')).toContainText(
      /Design §\S+ EVAL-1, implemented in step #2/
    )

    const pdfPath = join(smart.home, 'acceptance-matrix.pdf')
    await smart.pickSave(pdfPath)
    await acceptance.getByRole('button', { name: 'Export PDF' }).click()
    await expect(acceptance).toContainText('Saved acceptance-matrix.pdf', {
      timeout: 30_000
    })
    expect(existsSync(pdfPath)).toBe(true)
    expect(readFileSync(pdfPath).subarray(0, 5).toString('latin1')).toBe('%PDF-')
  })
})
