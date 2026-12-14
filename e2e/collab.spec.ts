import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

/**
 * A stand-in for cloudflared: prints a quick-tunnel URL like the real binary
 * and writes the local port it was asked to expose, so the guest can connect
 * straight to the host over loopback.
 */
function fakeCloudflared(): { binary: string; portFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'smartide-e2e-cf-'))
  const portFile = join(dir, 'port')
  const binary = join(dir, 'cloudflared')
  writeFileSync(
    binary,
    [
      '#!/bin/bash',
      'for arg in "$@"; do case "$arg" in http://127.0.0.1:*) echo "${arg##*:}" > ' + JSON.stringify(portFile) + ';; esac; done',
      'echo "INF |  https://e2e-tunnel.trycloudflare.com  |" >&2',
      'exec sleep 3600',
      ''
    ].join('\n')
  )
  chmodSync(binary, 0o755)
  return { binary, portFile }
}

async function openShare(smart: SmartIde) {
  await smart.ide.locator('.ide-actions').getByRole('button', { name: /^(Share|Live|L=\d+|Guest|Reconnecting)$/ }).click()
  const sheet = smart.ide.locator('.ide-sheet')
  await expect(sheet.getByRole('heading', { name: 'Live session' })).toBeVisible()
  return sheet
}

test.describe('live session dialog', () => {
  test('sharing needs an open project', async ({ smart }) => {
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
    await expect(smart.ide.locator('.ide-actions').getByRole('button', { name: 'Share' })).toBeVisible()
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
      await expect(host.ide.locator('.ide-actions').getByRole('button', { name: 'Live' })).toBeVisible()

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
      await expect(host.ide.locator('.ide-actions').getByRole('button', { name: 'L=1' })).toBeVisible()
      await expect(hostSheet.locator('.collab-guest')).toHaveText(['Ada'])

      // The guest sees the host's project tree, without host-only actions.
      await expect(guest.ide.locator('.ide-project-title')).toHaveText(basename(root))
      await expect(guest.ide.locator('.ide-actions').getByRole('button', { name: 'Guest' })).toBeVisible()
      await expect(guest.ide.getByRole('button', { name: 'Add Project' })).toHaveCount(0)
      await expect(guest.ide.getByRole('button', { name: 'Git', exact: true })).toHaveCount(0)
      await expect(guest.ide.locator('.dock-terminal')).toContainText('The terminal runs on the host')

      // Open, edit and save a file on the host from the guest.
      await treeRow(guest, 'shared.py').click()
      await expect(editor(guest)).toContainText('value = "host"')
      await setEditorText(guest, 'value = "edited by guest"\n')
      await guest.ide.keyboard.press(`${MOD}+S`)
      await expect.poll(() => readFileSync(join(root, 'shared.py'), 'utf8')).toBe('value = "edited by guest"\n')

      // The guest can ask the shared assistant for an edit, but only the host can approve it.
      fake.enqueue(
        { blocks: [{ type: 'tool_use', name: 'write_file', input: { path: 'shared.py', content: 'value = "by agent"\n' } }] },
        { blocks: [{ type: 'text', text: 'Agent edit done.' }] }
      )
      await guest.ide.locator('.chat-compose textarea').fill('Change the value')
      await guest.ide.locator('.chat-compose textarea').press('Enter')
      const guestCard = guest.ide.locator('.chat-approval')
      await expect(guestCard.locator('.chat-approval-decision')).toHaveText('Waiting for the host to decide', { timeout: 30_000 })
      await expect(guestCard.getByRole('button', { name: 'Allow' })).toHaveCount(0)
      expect(readFileSync(join(root, 'shared.py'), 'utf8')).toBe('value = "edited by guest"\n')
      await hostSheet.getByRole('button', { name: 'Close' }).click()
      await host.ide.locator('.chat-approval').getByRole('button', { name: 'Allow' }).click()
      await expect(guest.ide.locator('.chat-entry.assistant').last()).toContainText('Agent edit done.', { timeout: 30_000 })
      expect(readFileSync(join(root, 'shared.py'), 'utf8')).toBe('value = "by agent"\n')

      // Leaving restores the guest's own workspace and frees the host's slot.
      const again = await openShare(guest)
      await again.getByRole('button', { name: 'Leave session' }).click()
      await expect(guest.ide.locator('.ide-actions').getByRole('button', { name: 'Share' })).toBeVisible({ timeout: 20_000 })
      await expect(guest.ide.locator('.ide-project-row')).toHaveCount(0)
      await expect(host.ide.locator('.ide-actions').getByRole('button', { name: 'Live' })).toBeVisible({ timeout: 20_000 })

      // The host stops sharing.
      const hostAgain = await openShare(host)
      await hostAgain.getByRole('button', { name: 'Stop sharing' }).click()
      await expect(host.ide.locator('.ide-actions').getByRole('button', { name: 'Share' })).toBeVisible()
    } finally {
      await guest?.close()
      await host.close()
    }
  })
})
