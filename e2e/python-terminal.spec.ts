import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MOD, expect, makeProject, openProject, setEditorText, test } from './support/app'

test.describe('Python console', () => {
  test('Run executes the buffer and shows stdout', async ({ smart }) => {
    await setEditorText(smart, 'print("hello from e2e")\nprint(6 * 7)')
    await smart.ide.locator('.editor-bar').getByRole('button', { name: 'Run' }).click()
    const out = smart.ide.locator('.editor-output-body pre.out')
    await expect(out).toContainText('hello from e2e', { timeout: 45_000 })
    await expect(out).toContainText('42')
  })

  test('Ctrl+Enter runs and errors show the traceback', async ({ smart }) => {
    await setEditorText(smart, 'raise ValueError("boom")')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    const err = smart.ide.locator('.editor-output-body pre.err')
    await expect(err).toContainText('ValueError', { timeout: 45_000 })
    await expect(err).toContainText('boom')
  })

  test('the kernel keeps state between runs until it is restarted', async ({ smart }) => {
    const out = smart.ide.locator('.editor-output-body pre.out')
    await setEditorText(smart, 'counter = 41')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    await expect(smart.ide.locator('.editor-output-body')).toContainText(/No output\.|^$/, { timeout: 45_000 })

    await setEditorText(smart, 'print(counter + 1)')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    await expect(out).toHaveText('42', { timeout: 45_000 })

    await smart.ide.getByRole('button', { name: 'Restart Kernel' }).click()
    await setEditorText(smart, 'print(counter)')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    await expect(smart.ide.locator('.editor-output-body pre.err')).toContainText('NameError', { timeout: 45_000 })
  })

  test('running a selection runs only the selected code', async ({ smart }) => {
    await setEditorText(smart, 'print("first")\nprint("second")')
    // Select the first line only.
    await smart.ide.keyboard.press(`${MOD}+Home`)
    await smart.ide.keyboard.press('Shift+End')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    const out = smart.ide.locator('.editor-output-body pre.out')
    await expect(out).toHaveText('first', { timeout: 45_000 })
  })

  test('an empty buffer is not sent to the kernel', async ({ smart }) => {
    await setEditorText(smart, '   ')
    await smart.ide.keyboard.press(`${MOD}+Enter`)
    await expect(smart.ide.locator('.editor-status')).toContainText('Nothing to run')
  })

  test('Clear empties the output and Hide/Show toggles the dock', async ({ smart }) => {
    const { ide } = smart
    await setEditorText(smart, 'print("x")')
    await ide.keyboard.press(`${MOD}+Enter`)
    await expect(ide.locator('.editor-output-body pre.out')).toHaveText('x', { timeout: 45_000 })
    await ide.locator('.dock-output').getByRole('button', { name: 'Clear' }).click()
    await expect(ide.locator('.editor-output-body pre')).toHaveCount(0)
    await ide.locator('.dock-output').getByRole('button', { name: 'Hide' }).click()
    await expect(ide.locator('.editor-dock-collapsed')).toBeVisible()
    await ide.locator('.editor-dock-collapsed').getByRole('button', { name: 'Show' }).click()
    await expect(ide.locator('.dock-output')).toBeVisible()
  })
})

test.describe('terminal', () => {
  test('without a project the terminal asks for a folder', async ({ smart }) => {
    await expect(smart.ide.locator('.dock-terminal')).toContainText('Open a folder to start a terminal.')
  })

  test('opening a project starts a shell in its folder that runs commands', async ({ smart }) => {
    const root = makeProject({ 'marker.txt': 'm' })
    await openProject(smart, root)
    const term = smart.ide.locator('.dock-terminal .xterm')
    await expect(term).toBeVisible({ timeout: 20_000 })
    await term.click()
    // The typed line itself must not contain "E2E_42", so only the shell's output can.
    const command = process.platform === 'win32' ? 'cd > pwd.out && echo E2E_4^2' : 'pwd > pwd.out && echo E2E_$((40+2))'
    await smart.ide.keyboard.type(`${command}\n`)
    await expect(smart.ide.locator('.dock-terminal .xterm-rows')).toContainText('E2E_42', { timeout: 20_000 })
    await expect.poll(() => existsSync(join(root, 'pwd.out'))).toBe(true)
    expect(readFileSync(join(root, 'pwd.out'), 'utf8').trim()).toBe(root)
  })

  test('Restart starts a fresh shell after confirmation', async ({ smart }) => {
    const root = makeProject({})
    await openProject(smart, root)
    const rows = smart.ide.locator('.dock-terminal .xterm-rows')
    await expect(smart.ide.locator('.dock-terminal .xterm')).toBeVisible({ timeout: 20_000 })
    await smart.ide.locator('.dock-terminal .xterm').click()
    await smart.ide.keyboard.type('echo BEFORE_RESTART\n')
    await expect(rows).toContainText('BEFORE_RESTART', { timeout: 20_000 })
    smart.ide.once('dialog', (dialog) => void dialog.accept())
    await smart.ide.locator('.dock-terminal').getByRole('button', { name: 'Restart' }).click()
    await expect(rows).not.toContainText('BEFORE_RESTART', { timeout: 20_000 })
  })
})
