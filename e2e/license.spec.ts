import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, launchSmartIde, test } from './support/app'

test.describe('licence', () => {
  test('the trial badge opens the licence dialog with the machine ID', async ({ smart }) => {
    const { ide } = smart
    await ide.locator('.ide-license').click()
    const card = ide.locator('.license-sheet .license-card')
    await expect(card.getByRole('heading', { name: 'SmartIDE licence' })).toBeVisible()
    await expect(card.locator('.license-status')).toHaveText(/Free trial · \d+ days left/)
    await expect(card.locator('.license-id')).toHaveText(/\S{8,}/)
    await expect(card.getByRole('button', { name: 'Activate licence' })).toBeDisabled()
    await card.getByRole('button', { name: 'Close licence' }).click()
    await expect(ide.locator('.license-sheet')).toHaveCount(0)
  })

  test('an invalid licence key is rejected', async ({ smart }) => {
    const { ide } = smart
    await ide.locator('.ide-license').click()
    const card = ide.locator('.license-sheet .license-card')
    await card.getByPlaceholder('SMARTIDE-…').fill('SMARTIDE-not-a-real-key')
    await card.getByRole('button', { name: 'Activate licence' }).click()
    await expect(card.locator('p.hint').last()).not.toHaveText('Licence activated on this machine.')
    await expect(card.locator('p.hint').last()).toHaveText(/.+/)
    await expect(ide.locator('.ide-license')).toHaveText(/^Trial \d+d$/)
  })

  test('an expired trial blocks the IDE behind the activation wall', async ({ fake }) => {
    const home = mkdtempSync(join(tmpdir(), 'smartide-e2e-home-'))
    const userData = join(home, '.config', 'smartide')
    mkdirSync(userData, { recursive: true })
    writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = E2E\n\temail = e2e@example.invalid\n')
    const now = Date.now()
    writeFileSync(
      join(userData, 'license.json'),
      JSON.stringify({ v: 1, data: { firstRunAt: now - 120 * 24 * 3600 * 1000, lastSeenAt: now } })
    )
    const smart = await launchSmartIde(fake, { home })
    try {
      const wall = smart.ide.getByRole('dialog', { name: 'Activate SmartIDE' })
      await expect(wall).toBeVisible()
      await expect(wall.getByRole('heading', { name: 'Your free trial has ended' })).toBeVisible()
      await expect(smart.ide.locator('.ide-license')).toHaveText('Trial ended')
      // The wall has no close button.
      await expect(wall.getByRole('button', { name: 'Close licence' })).toHaveCount(0)
    } finally {
      await smart.close()
    }
  })
})
