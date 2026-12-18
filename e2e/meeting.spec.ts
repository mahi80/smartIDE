import { readFileSync } from 'node:fs'
import {
  expect,
  launchSmartIde,
  makeProject,
  openProject,
  test,
  type SmartIde
} from './support/app'
import { fakeCloudflared } from './support/fakeCloudflared'

async function openShare(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: /^(Share|Live|L=\d+|Guest|Reconnecting)$/ }).click()
  const sheet = smart.overlay.locator('.ide-sheet')
  await expect(sheet.getByRole('heading', { name: 'Live session' })).toBeVisible()
  return sheet
}

async function openMeet(smart: SmartIde) {
  await smart.overlay.locator('.titlebar').getByRole('button', { name: 'Meet', exact: true }).click()
  const sheet = smart.overlay.locator('.meet-sheet')
  await expect(sheet.getByRole('heading', { name: 'Meeting' })).toBeVisible()
  return sheet
}

async function joinMeet(smart: SmartIde) {
  const sheet = await openMeet(smart)
  await sheet.getByRole('button', { name: 'Join meeting' }).click()
  await expect(sheet.getByRole('button', { name: 'Leave meeting' })).toBeVisible({ timeout: 20_000 })
  return sheet
}

test('meeting room shares audio, screen and editor-style chat between host and guest', async ({ fake }) => {
  const cf = fakeCloudflared()
  const env = { SMARTIDE_CLOUDFLARED: cf.binary, SMARTIDE_E2E_FAKE_MEDIA: '1', SMARTIDE_E2E_FAKE_INPUT: '1' }
  const root = makeProject({ 'shared.py': 'value = 1\n' })
  const host = await launchSmartIde(fake, { env })
  let guest: SmartIde | null = null
  try {
    await openProject(host, root)
    const hostShare = await openShare(host)
    await hostShare.getByRole('button', { name: 'Start sharing' }).click()
    const inviteInput = hostShare.locator('label.field', { hasText: 'Invite link' }).locator('input')
    await expect(inviteInput).toHaveValue(/^https:\/\/e2e-tunnel\.trycloudflare\.com\/#.+/, { timeout: 30_000 })
    const port = readFileSync(cf.portFile, 'utf8').trim()
    const invite = (await inviteInput.inputValue()).replace('https://e2e-tunnel.trycloudflare.com', `http://127.0.0.1:${port}`)

    guest = await launchSmartIde(fake, { env })
    const guestShare = await openShare(guest)
    await guestShare.getByRole('button', { name: 'Join a session' }).click()
    await guestShare.getByPlaceholder('https://….trycloudflare.com/#…').fill(invite)
    await guestShare.getByPlaceholder('Guest').fill('Ada')
    await guestShare.getByRole('button', { name: 'Join', exact: true }).click()
    await expect(guestShare).toContainText('Connected to', { timeout: 30_000 })
    await guestShare.getByRole('button', { name: 'Close' }).click()
    await hostShare.getByRole('button', { name: 'Close' }).click()

    // Host joins the meeting first, then the guest joins the same room.
    const hostMeet = await joinMeet(host)
    await expect(hostMeet.locator('.meet-peer[data-peer="Host"]')).toContainText('Host (you)')
    const guestMeet = await joinMeet(guest)
    await expect(guestMeet.locator('.meet-peer[data-peer="Ada"]')).toContainText('Ada (you)')
    await expect(guestMeet.locator('.meet-peer[data-peer="Host"]')).toBeVisible({ timeout: 20_000 })
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toBeVisible({ timeout: 20_000 })

    // WebRTC connects and remote audio arrives (fake microphone device).
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toHaveAttribute('data-connection', 'connected', { timeout: 30_000 })
    await expect
      .poll(
        () =>
          guest!.overlay.evaluate(() => {
            const el = document.querySelector('audio[data-meet-audio="host"]') as HTMLAudioElement | null
            const stream = el?.srcObject as MediaStream | null
            return stream ? stream.getAudioTracks().length : 0
          }),
        { timeout: 30_000 }
      )
      .toBeGreaterThan(0)

    // Expandable chat: editor-like monospace, whitespace preserved, copyable.
    const code = 'Hello from Ada\n\tconst x = 1\nconsole.log(x)'
    await guestMeet.getByRole('button', { name: 'Expand chat' }).click()
    await expect(guestMeet).toHaveClass(/chat-expanded/)
    await expect(guestMeet.getByRole('button', { name: 'Collapse chat' })).toBeVisible()
    await guestMeet.getByLabel('Meeting message').fill(code)
    await guestMeet.getByRole('button', { name: 'Send' }).click()
    const ownText = guestMeet.locator('.meet-message-text').last()
    await expect(ownText).toBeVisible()
    expect(await ownText.textContent()).toBe(code)
    const textStyle = await ownText.evaluate((el) => {
      const style = getComputedStyle(el)
      return { whiteSpace: style.whiteSpace, fontFamily: style.fontFamily }
    })
    expect(textStyle.whiteSpace).toBe('pre-wrap')
    expect(textStyle.fontFamily.toLowerCase()).toContain('mono')
    await guestMeet.locator('.meet-message .meet-copy').last().click()
    await expect
      .poll(() => guest!.overlay.evaluate(() => window.smartide.readClipboard()))
      .toBe(code)
    await guestMeet.getByRole('button', { name: 'Collapse chat' }).click()
    await expect(guestMeet).not.toHaveClass(/chat-expanded/)

    const hostSeesAda = hostMeet.locator('.meet-message').filter({ hasText: 'Hello from Ada' })
    await expect(hostSeesAda).toBeVisible({ timeout: 10_000 })
    await expect(hostSeesAda.locator('.meet-message-head strong')).toHaveText('Ada')
    expect(await hostSeesAda.locator('.meet-message-text').textContent()).toBe(code)

    await hostMeet.getByLabel('Meeting message').fill('Hi Ada')
    await hostMeet.getByRole('button', { name: 'Send' }).click()
    const guestSeesHost = guestMeet.locator('.meet-message').filter({ hasText: 'Hi Ada' })
    await expect(guestSeesHost).toBeVisible({ timeout: 10_000 })
    await expect(guestSeesHost.locator('.meet-message-head strong')).toHaveText('Host')

    // Mute state propagates to the other side.
    await guestMeet.getByRole('button', { name: 'Mute mic' }).click()
    await expect(guestMeet.getByRole('button', { name: 'Unmute mic' })).toBeVisible()
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toContainText('Muted')
    await guestMeet.getByRole('button', { name: 'Unmute mic' }).click()
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).not.toContainText('Muted')

    // Share screen defaults to the entire screen; the guest sees the live preview.
    await hostMeet.getByRole('button', { name: 'Share screen' }).click()
    await expect(hostMeet.locator('.meet-share-banner')).toContainText('You are sharing your screen.', { timeout: 20_000 })
    await expect(hostMeet.locator('.meet-local-screen')).toBeVisible()
    await expect(hostMeet.getByRole('button', { name: 'Stop sharing' })).toBeVisible()
    const remoteTile = guestMeet.locator('.meet-screens .meet-screen[data-peer="Host"]')
    await expect(remoteTile).toBeVisible({ timeout: 30_000 })
    await expect(remoteTile.locator('.meet-screen-title')).toHaveText('Host is sharing a screen')
    await expect
      .poll(
        () => remoteTile.locator('video').evaluate((el) => (el as HTMLVideoElement).videoWidth),
        { timeout: 20_000 }
      )
      .toBeGreaterThan(0)
    await expect(hostMeet.locator('.meet-peer[data-peer="Host"]')).toContainText('Sharing screen')
    await expect(guestMeet.locator('.meet-peer[data-peer="Host"]')).toContainText('Sharing screen')

    await hostMeet.getByRole('button', { name: 'Stop sharing' }).click()
    await expect(hostMeet.locator('.meet-share-banner')).toHaveCount(0)
    await expect(remoteTile).toHaveCount(0, { timeout: 20_000 })
    await expect(guestMeet.locator('.meet-peer[data-peer="Host"]')).not.toContainText('Sharing screen')

    // The source picker can still target a specific window.
    await hostMeet.getByRole('button', { name: 'Choose source' }).click()
    await expect(hostMeet.locator('.meet-source')).toHaveCount(2, { timeout: 10_000 })
    await hostMeet.getByRole('button', { name: /Test window/ }).click()
    await expect(remoteTile).toBeVisible({ timeout: 30_000 })
    await hostMeet.getByRole('button', { name: 'Stop sharing' }).click()
    await expect(remoteTile).toHaveCount(0, { timeout: 20_000 })

    // Remote control: the guest asks, the host approves, and input reaches the host injector.
    const readInputLog = (): Promise<Array<Record<string, unknown>>> =>
      host.app.evaluate(
        () =>
          ((globalThis as Record<string, unknown>).__smartideRemoteInput ?? []) as Array<
            Record<string, unknown>
          >
      )
    await guestMeet.getByRole('button', { name: 'Request control' }).click()
    await expect(guestMeet.locator('.meet-control-banner')).toContainText(
      'Waiting for Host to allow remote control'
    )
    await expect(hostMeet.locator('.meet-control-banner')).toContainText(
      'Ada wants to control your screen'
    )
    await hostMeet.getByRole('button', { name: 'Allow control' }).click()
    await expect(guestMeet.locator('.meet-control-banner')).toContainText(
      "You are controlling Host's screen"
    )
    await expect(guestMeet.getByRole('button', { name: 'Paste clipboard to host' })).toBeVisible()
    await expect(hostMeet.locator('.meet-control-banner')).toContainText(
      'Ada is controlling your computer'
    )
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toContainText('Controlling')
    await expect(guestMeet.locator('.meet-peer[data-peer="Ada"]')).toContainText('Controlling')

    // The host shares again so the guest gets an interactive overlay on the live screen tile.
    await hostMeet.getByRole('button', { name: 'Share screen' }).click()
    const controlTile = guestMeet.locator('.meet-screens .meet-screen[data-peer="Host"]')
    await expect(controlTile).toBeVisible({ timeout: 30_000 })
    const layer = controlTile.locator('.meet-control-layer')
    await expect(layer).toBeVisible({ timeout: 20_000 })
    const box = await layer.boundingBox()
    expect(box).not.toBeNull()
    await guest.overlay.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await expect
      .poll(
        async () => {
          const log = await readInputLog()
          return log.filter((entry) => entry.type === 'mouseButton' && entry.button === 'left')
            .length
        },
        { timeout: 10_000 }
      )
      .toBeGreaterThanOrEqual(2)
    const mouseLog = await readInputLog()
    const leftDown = mouseLog.find((entry) => entry.type === 'mouseButton' && entry.down === true)
    expect(leftDown).toBeTruthy()
    expect(Number(leftDown!.x)).toBeGreaterThan(0.4)
    expect(Number(leftDown!.x)).toBeLessThan(0.6)
    expect(Number(leftDown!.y)).toBeGreaterThan(0.4)
    expect(Number(leftDown!.y)).toBeLessThan(0.6)

    // Typing goes through as text plus Enter as a key press.
    await guest.overlay.keyboard.type('const answer = 42')
    await guest.overlay.keyboard.press('Enter')
    await expect
      .poll(
        async () => {
          const log = await readInputLog()
          const text = log
            .filter((entry) => entry.type === 'text')
            .map((entry) => String(entry.text))
            .join('')
          const enter = log.some(
            (entry) => entry.type === 'key' && entry.key === 'Enter' && entry.down === true
          )
          return text.includes('const answer = 42') && enter
        },
        { timeout: 10_000 }
      )
      .toBe(true)

    // Pasting sends the guest clipboard content as one paste event.
    await guest.app.evaluate(({ clipboard }) => {
      clipboard.writeText('print("hi")\n')
    })
    await guestMeet.getByRole('button', { name: 'Paste clipboard to host' }).click()
    await expect
      .poll(
        async () =>
          (await readInputLog()).some(
            (entry) => entry.type === 'paste' && entry.text === 'print("hi")\n'
          ),
        { timeout: 10_000 }
      )
      .toBe(true)

    // The host can revoke control at any time; nothing is forwarded afterwards.
    await hostMeet.getByRole('button', { name: 'Stop control' }).click()
    await expect(guestMeet.locator('.meet-control-banner')).toHaveCount(0, { timeout: 10_000 })
    await expect(guestMeet.getByRole('button', { name: 'Request control' })).toBeVisible()
    await expect(hostMeet.locator('.meet-control-banner')).toHaveCount(0)
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).not.toContainText('Controlling')
    await expect(layer).toHaveCount(0)
    const beforeRevoked = (await readInputLog()).length
    await controlTile.locator('video').click()
    await guest.overlay.keyboard.type('x')
    await guest.ide.waitForTimeout(400)
    expect((await readInputLog()).length).toBe(beforeRevoked)

    // Stopping the screen share also revokes control.
    await guestMeet.getByRole('button', { name: 'Request control' }).click()
    await expect(hostMeet.locator('.meet-control-banner')).toContainText(
      'Ada wants to control your screen'
    )
    await hostMeet.getByRole('button', { name: 'Allow control' }).click()
    await expect(hostMeet.locator('.meet-control-banner')).toContainText(
      'Ada is controlling your computer'
    )
    await hostMeet.getByRole('button', { name: 'Stop sharing' }).click()
    await expect(hostMeet.locator('.meet-control-banner')).toHaveCount(0, { timeout: 10_000 })
    await expect(guestMeet.locator('.meet-control-banner')).toHaveCount(0, { timeout: 10_000 })
    await expect(guestMeet.getByRole('button', { name: 'Request control' })).toBeVisible()
    await expect(remoteTile).toHaveCount(0, { timeout: 20_000 })

    // Leaving the meeting keeps the live session, and rejoining works.
    await guestMeet.getByRole('button', { name: 'Leave meeting' }).click()
    await expect(guestMeet.getByRole('button', { name: 'Join meeting' })).toBeVisible()
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toHaveCount(0, { timeout: 10_000 })
    await expect(guest.overlay.locator('.titlebar').getByRole('button', { name: 'Guest' })).toBeVisible()
    await guestMeet.getByRole('button', { name: 'Join meeting' }).click()
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toBeVisible({ timeout: 20_000 })
    await expect(hostMeet.locator('.meet-peer[data-peer="Ada"]')).toHaveAttribute('data-connection', 'connected', { timeout: 30_000 })
  } finally {
    await guest?.close()
    await host.close()
  }
})
