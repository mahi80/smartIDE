import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { expect, makeProject, openProject, test } from './support/app'

function tool(name: string, input: Record<string, unknown> = {}) {
  return { blocks: [{ type: 'tool_use' as const, name, input }] }
}

function reply(text: string) {
  return { blocks: [{ type: 'text' as const, text }] }
}

test.describe('browser walkthroughs and acceptance', () => {
  test('recording frames become a tagged walkthrough in Acceptance and the PDF', async ({
    smart,
    fake
  }) => {
    const html = [
      '<!doctype html><html><head><title>Walkthrough Demo</title></head><body>',
      '<h1>Walkthrough Demo</h1>',
      '<button id="run">Run</button>',
      '<div id="out">Idle</div>',
      '<script>',
      "document.getElementById('run').addEventListener('click', function () {",
      "  document.getElementById('out').textContent = 'Done';",
      '});',
      '</script></body></html>'
    ].join('\n')
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/demo`
    const root = makeProject({ 'main.py': 'print("hi")\n' })
    try {
      await openProject(smart, root)
      const { ide } = smart

      await ide.getByRole('button', { name: 'Browser', exact: true }).click()
      const panel = ide.locator('.ide-browser')
      await panel.getByRole('button', { name: 'Recordings', exact: true }).click()
      await panel.getByRole('button', { name: '● Record', exact: true }).click()
      await expect(panel.getByRole('button', { name: /Stop/ })).toBeVisible()
      await panel.getByTitle('Close browser panel').click()

      fake.enqueue(
        tool('browser_open', { url: pageUrl }),
        tool('browser_click', { selector: '#run' }),
        reply('Walkthrough capture finished.')
      )
      const compose = ide.locator('.chat-compose textarea')
      await compose.fill('/browser Capture a walkthrough of the demo button')
      await compose.press('Enter')
      await expect(ide.locator('.chat-entry.assistant').last()).toContainText(
        'Walkthrough capture finished.',
        { timeout: 30_000 }
      )
      await expect(ide.locator('.chat-working')).toHaveCount(0)

      await ide.getByRole('button', { name: 'Browser', exact: true }).click()
      await panel.getByRole('button', { name: /Stop/ }).click()
      await expect(panel.locator('.bw-banner')).toContainText(/frames/)
      await panel.getByRole('button', { name: 'Open', exact: true }).first().click()
      await expect(panel.locator('.bw-event-kind.action').first()).toBeVisible()

      const checkbox = panel.getByRole('checkbox', { name: /^SEC-1 / })
      await expect(checkbox).toBeVisible({ timeout: 20_000 })
      await checkbox.check()
      await expect(checkbox).toBeChecked()
      await panel.getByRole('button', { name: 'Save tags' }).click()
      await expect(panel.locator('.bw-banner')).toContainText('Walkthrough requirements saved')
      await panel.getByTitle('Close browser panel').click()

      const recordings = await ide.evaluate(async () => {
        const api = (window as any).smartide.browser
        return api.recordings()
      })
      expect(recordings.length).toBeGreaterThan(0)
      const rec = recordings[0]
      expect(rec.root.toLowerCase()).toBe(root.toLowerCase())
      expect(rec.frameCount).toBeGreaterThanOrEqual(2)
      expect(rec.requirements).toContain('SEC-1')
      expect(rec.walkthrough).toBeTruthy()
      expect(existsSync(rec.walkthrough)).toBe(true)
      const markdown = readFileSync(rec.walkthrough, 'utf8')
      expect(markdown).toContain('# Browser walkthrough:')
      expect(markdown).toContain('SEC-1')
      expect(markdown).toContain('Title: Walkthrough Demo')
      expect(markdown).toContain(`URL: \`${pageUrl}\``)
      expect(markdown).toContain('button#run')
      const framesDir = dirname(rec.walkthrough)
      const frameLinks = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+\.png)\)/g)].map(
        (match) => match[1]
      )
      expect(frameLinks.length).toBeGreaterThanOrEqual(2)
      for (const link of frameLinks) {
        expect(existsSync(join(framesDir, link))).toBe(true)
      }

      const dock = ide.locator('.ide-chat')
      await dock
        .getByRole('tablist', { name: 'Assistant view' })
        .getByRole('tab', { name: 'Design' })
        .click()
      await dock.locator('.design-tabs').getByRole('button', { name: 'Acceptance', exact: true }).click()
      const acceptance = dock.locator('.acceptance-panel')
      const row = acceptance.locator('.acceptance-row[data-requirement="SEC-1"]')
      await expect(row).toBeVisible({ timeout: 20_000 })
      await expect(row.locator('.acceptance-badge.walked')).toHaveText('walkthrough')
      await expect(row.locator('.acceptance-citation')).toContainText(
        /browser walkthrough ".+" captured \(\d+ frames, \d+ URLs\)/
      )
      const walkthrough = row.locator('.acceptance-walkthrough')
      await expect(walkthrough).toBeVisible()
      await expect(walkthrough.locator('.acceptance-walkthrough-head')).toContainText(/\d+ frames/)
      await expect(walkthrough.locator('figure.acceptance-shot')).not.toHaveCount(0)
      const img = walkthrough.locator('img').first()
      await expect(img).toBeVisible()
      await expect
        .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0)
      await expect(walkthrough.locator('figcaption').filter({ hasText: 'button#run' })).toBeVisible()

      const pdfPath = join(smart.home, 'walkthrough-acceptance.pdf')
      await smart.pickSave(pdfPath)
      await acceptance.getByRole('button', { name: 'Export PDF' }).click()
      await expect(acceptance).toContainText('Saved walkthrough-acceptance.pdf', {
        timeout: 30_000
      })
      expect(existsSync(pdfPath)).toBe(true)
      expect(readFileSync(pdfPath).subarray(0, 5).toString('latin1')).toBe('%PDF-')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
