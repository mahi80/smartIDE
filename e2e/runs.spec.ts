import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, gitOut, makeProject, openProject, test, type SmartIde } from './support/app'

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
    await dock.getByRole('tablist', { name: 'Assistant view' }).getByRole('tab', { name: 'Design' }).click()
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
