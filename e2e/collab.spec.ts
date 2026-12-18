import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  editor,
  expect,
  launchSmartIde,
  makeProject,
  openProject,
  setEditorText,
  test,
  treeRow,
  type SmartIde,
  MOD
} from './support/app'
import { fakeCloudflared } from './support/fakeCloudflared'

async function openShare(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: /^(Share|Live|L=\d+|Guest|Reconnecting)$/ }).click()
  const sheet = smart.overlay.locator('.ide-sheet')
  await expect(sheet.getByRole('heading', { name: 'Live session' })).toBeVisible()
  return sheet
}

test.describe('live session dialog', () => {
  test('sharing needs an open project', async ({ smart }) => {
    await expect(smart.ide.locator('.ide-actions').getByRole('button', { name: /^(Share|Meet|Live|Guest|Reconnecting)$/ })).toHaveCount(0)
    const sheet = await openShare(smart)
    await expect(sheet).toContainText('Open a project folder first.')
    await expect(sheet.getByRole('button', { name: 'Start sharing' })).toBeDisabled()
  })

  test('lists the folders that will be shared', async ({ smart }) => {
    const root = makeProject({ 'a.py': '' })
    await openProject(smart, root)
    const sheet = await openShare(smart)
    await expect(sheet.locator('.collab-roots li')).toHaveText([root])
    await expect(sheet.getByRole('button', { name: 'Start sharing' })).toBeEnabled()
  })

  test('joining with a malformed invite shows an error', async ({ smart }) => {
    const sheet = await openShare(smart)
    await sheet.getByRole('button', { name: 'Join a session' }).click()
    await sheet.getByPlaceholder('https://….trycloudflare.com/#…').fill('not a link')
    await sheet.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(sheet.locator('.hint.warn')).toBeVisible()
    await expect(smart.overlay.locator('.titlebar').getByRole('button', { name: 'Share' })).toBeVisible()
  })
})

test.describe('live session between two SmartIDE instances', () => {
  test('a guest joins, browses, edits a shared file and leaves', async ({ fake }) => {
    const cf = fakeCloudflared()
    const root = makeProject({ 'shared.py': 'value = "host"\n', 'lib/helper.py': 'def helper():\n    pass\n' })
    const host = await launchSmartIde(fake, { env: { SMARTIDE_CLOUDFLARED: cf.binary } })
    let guest: SmartIde | null = null
    try {
      await openProject(host, root)
      const hostSheet = await openShare(host)
      await hostSheet.getByRole('button', { name: 'Start sharing' }).click()
      const inviteInput = hostSheet.locator('label.field', { hasText: 'Invite link' }).locator('input')
      await expect(inviteInput).toHaveValue(/^https:\/\/e2e-tunnel\.trycloudflare\.com\/#.+/, { timeout: 30_000 })
      await expect(hostSheet).toContainText('No one connected yet')
      await expect(host.overlay.locator('.titlebar').getByRole('button', { name: 'Live' })).toBeVisible()

      const port = readFileSync(cf.portFile, 'utf8').trim()
      const invite = (await inviteInput.inputValue()).replace('https://e2e-tunnel.trycloudflare.com', `http://127.0.0.1:${port}`)

      guest = await launchSmartIde(fake)
      const guestSheet = await openShare(guest)
      await guestSheet.getByRole('button', { name: 'Join a session' }).click()
      await guestSheet.getByPlaceholder('https://….trycloudflare.com/#…').fill(invite)
      await guestSheet.getByPlaceholder('Guest').fill('Ada')
      await guestSheet.getByRole('button', { name: 'Join', exact: true }).click()
      await expect(guestSheet).toContainText('Connected to', { timeout: 30_000 })
      await guestSheet.getByRole('button', { name: 'Close' }).click()

      // The host sees the guest.
      await expect(host.overlay.locator('.titlebar').getByRole('button', { name: 'L=1' })).toBeVisible()
      await expect(hostSheet.locator('.collab-guest')).toHaveText(['Ada'])

      // The guest sees the host's project tree, without host-only actions.
      await expect(guest.ide.locator('.ide-project-title')).toHaveText(basename(root))
      await expect(guest.overlay.locator('.titlebar').getByRole('button', { name: 'Guest' })).toBeVisible()
      await expect(guest.ide.getByRole('button', { name: 'Add Project' })).toHaveCount(0)
      await expect(guest.ide.getByRole('button', { name: 'Git', exact: true })).toHaveCount(0)
      await expect(guest.ide.locator('.dock-terminal')).toContainText('The terminal runs on the host')

      // Open, edit and save a file on the host from the guest.
      await treeRow(guest, 'shared.py').click()
      await expect(editor(guest)).toContainText('value = "host"')
      await setEditorText(guest, 'value = "edited by guest"\n')
      await guest.ide.keyboard.press(`${MOD}+S`)
      await expect.poll(() => readFileSync(join(root, 'shared.py'), 'utf8')).toBe('value = "edited by guest"\n')

      // Leaving restores the guest's own workspace and frees the host's slot.
      const again = await openShare(guest)
      await again.getByRole('button', { name: 'Leave session' }).click()
      await expect(guest.overlay.locator('.titlebar').getByRole('button', { name: 'Share' })).toBeVisible({ timeout: 20_000 })
      await expect(guest.ide.locator('.ide-project-row')).toHaveCount(0)
      await expect(host.overlay.locator('.titlebar').getByRole('button', { name: 'Live' })).toBeVisible({ timeout: 20_000 })

      // The host stops sharing.
      await hostSheet.getByRole('button', { name: 'Stop sharing' }).click()
      await expect(host.overlay.locator('.titlebar').getByRole('button', { name: 'Share' })).toBeVisible()
    } finally {
      await guest?.close()
      await host.close()
    }
  })
})
