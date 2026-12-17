import { expect, makeProject, openProject, test } from './support/app'

test.describe('overlay guide', () => {
  test('walks through steps, detects progress and remembers it', async ({ smart, fake }) => {
    const toggle = smart.overlay.locator('.titlebar').getByRole('button', { name: 'Guide' })
    await expect(toggle).toBeVisible()
    await expect(smart.overlay.getByRole('dialog', { name: 'SmartIDE guide' })).toHaveCount(0)

    await toggle.click()
    const guide = smart.overlay.getByRole('dialog', { name: 'SmartIDE guide' })
    await expect(guide).toBeVisible()
    await expect(guide.locator('.guide-heading')).toContainText('SmartIDE guide')
    await expect(guide.locator('.guide-progress-text')).toHaveText('1 of 6 steps done')
    await expect(guide.locator('[data-step="model"]')).toHaveClass(/done/)

    // The avatar's eyes follow pointer events from the main process.
    await smart.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('#overlay'))
      win?.webContents.send('guide:pointer', { x: 1, y: -1, inside: true })
    })
    await expect(guide.locator('.guide-avatar svg g')).toHaveAttribute('transform', 'translate(2.20 -1.40)')

    // Hovering and clicking titlebar targets coaches the user and advances guide state.
    const titlebar = smart.overlay.locator('.titlebar')
    await titlebar.getByRole('button', { name: 'Settings' }).hover()
    await expect(guide.locator('.guide-intro')).toContainText('Settings is where you pick')
    await titlebar.getByRole('button', { name: 'Settings' }).click()
    await expect(smart.overlay.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await smart.overlay.keyboard.press('Escape')
    await expect(guide.locator('.guide-intro')).toContainText('Settings is open')

    // Opening Design from the guide ticks that step once the sheet closes.
    await guide.getByRole('button', { name: 'Open Design' }).click()
    await expect(smart.overlay.locator('.design-sheet')).toBeVisible()
    await smart.overlay.keyboard.press('Escape')
    await expect(smart.overlay.locator('.design-sheet')).toHaveCount(0)
    await expect(guide.locator('[data-step="design"]')).toHaveClass(/done/)
    await expect(guide.locator('.guide-progress-text')).toHaveText('2 of 6 steps done')

    // Asking the overlay a question completes the ask step.
    fake.reply('The guide works.')
    await smart.overlay.locator('.composer textarea').fill('Say hi to the guide')
    await smart.overlay.getByRole('button', { name: 'Send' }).click()
    await expect(smart.overlay.locator('.msg.assistant').last()).toContainText('The guide works.')
    await expect(guide.locator('[data-step="ask"]')).toHaveClass(/done/)

    // Adding a project in the IDE is picked up by the overlay guide.
    const root = makeProject({ 'a.py': 'print(1)\n' })
    await openProject(smart, root)
    await expect(guide.locator('[data-step="project"]')).toHaveClass(/done/, { timeout: 10_000 })

    // Installing a plugin in the IDE is picked up by the overlay guide.
    await smart.ide.evaluate((plugin) => (window as any).smartide.plugins.install(plugin), {
      id: 'guide-demo',
      name: 'Guide Demo',
      version: '1.0.0',
      description: 'Plugin for the guide test.',
      author: 'E2E',
      homepage: '',
      keywords: [],
      skills: [{ name: 'guide-skill', description: 'Guide skill', body: 'Guide skill body text.' }]
    })
    await expect(guide.locator('[data-step="hub"]')).toHaveClass(/done/, { timeout: 10_000 })

    // Clicking the real IDE titlebar button advances the matching step.
    await titlebar.getByRole('button', { name: 'IDE', exact: true }).click()
    await expect(guide.locator('[data-step="ide"]')).toHaveClass(/done/)
    await expect(guide.locator('.guide-progress-text')).toHaveText('6 of 6 steps done')
    await expect(guide.locator('.guide-intro')).toContainText('All steps done.')

    // Closing and reopening keeps the progress.
    await guide.getByRole('button', { name: 'Close guide' }).click()
    await expect(smart.overlay.getByRole('dialog', { name: 'SmartIDE guide' })).toHaveCount(0)
    await toggle.click()
    await expect(guide.locator('.guide-progress-text')).toHaveText('6 of 6 steps done')

    await guide.getByRole('button', { name: 'Reset progress' }).click()
    await expect(guide.locator('.guide-progress-text')).toHaveText('0 of 6 steps done')
    await guide.getByRole('button', { name: 'Mark Open the IDE done' }).click()
    await expect(guide.locator('.guide-progress-text')).toHaveText('1 of 6 steps done')
  })
})
