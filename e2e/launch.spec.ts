import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT, expect, openMayaChat, test } from './support/app'

const version = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version as string

test.describe('app launch', () => {
  test('opens the IDE and the overlay windows', async ({ smart }) => {
    const urls = smart.app.windows().map((page) => page.url().split('#')[1])
    expect(urls).toEqual(expect.arrayContaining(['ide', 'overlay']))
    await expect(smart.ide.locator('.ide-brand')).toContainText('SmartIDE')
    await expect(smart.overlay.locator('body')).toContainText('SmartIDE')
  })

  test('shows the installed version and a trial licence badge', async ({ smart }) => {
    await expect(smart.ide.locator('.ide-version')).toHaveText(`v${version}`)
    await expect(smart.ide.locator('.ide-license')).toHaveText(/^Trial \d+d$/)
  })

  test('starts with an empty workspace and a scratch Python buffer', async ({ smart }) => {
    const { ide } = smart
    await expect(ide.locator('.ide-path')).toHaveText('No folder open')
    await expect(ide.locator('.ide-side-empty')).toContainText('Open a folder or create a new Git project')
    await expect(ide.locator('.ide-foot')).toContainText('No folder')
    await expect(ide.locator('.editor-tab')).toHaveCount(1)
    await expect(ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('untitled.py')
    await expect(ide.locator('.ide-tab-path')).toHaveText('Unsaved scratch file')
    await expect(ide.getByRole('button', { name: 'Git' })).toBeDisabled()
  })

  test('the assistant panel is open by default and chat needs a project to send', async ({ smart }) => {
    const { ide } = smart
    await expect(ide.locator('.ide-chat')).not.toHaveClass(/closed/)
    await expect(ide.locator('.design-workspace')).toBeVisible()
    await openMayaChat(smart)
    await expect(ide.locator('.chat-compose textarea')).toHaveAttribute(
      'placeholder',
      'Open a project folder to chat about the code'
    )
    await ide.locator('.chat-compose textarea').fill('hello')
    await expect(ide.locator('.chat-compose').getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  test('the chat panel toggles from the header', async ({ smart }) => {
    const { ide } = smart
    const chatButton = ide.locator('.ide-actions').getByRole('button', { name: 'Chat' })
    await chatButton.click()
    await expect(ide.locator('.ide-chat')).toHaveClass(/closed/)
    await chatButton.click()
    await expect(ide.locator('.ide-chat')).not.toHaveClass(/closed/)
    await ide.getByRole('button', { name: 'Hide assistant' }).click()
    await expect(ide.locator('.ide-chat')).toHaveClass(/closed/)
  })

  test('the project side panel collapses and expands', async ({ smart }) => {
    const { ide } = smart
    await ide.getByTitle('Collapse the project panel').click()
    await expect(ide.locator('.ide-side')).toHaveClass(/collapsed/)
    await ide.getByTitle('Expand the project panel').click()
    await expect(ide.locator('.ide-side')).not.toHaveClass(/collapsed/)
  })

  test('the chat model picker lists models from the API', async ({ smart }) => {
    await openMayaChat(smart)
    const select = smart.ide.getByLabel('Chat model')
    await expect(select.locator('option')).toContainText(['Claude Test Large', 'Claude Test Small'])
    await expect(select).toHaveValue('claude-test-large')
  })
})
