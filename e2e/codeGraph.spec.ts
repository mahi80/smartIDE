import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, makeProject, openProject, REPO_ROOT, test } from './support/app'

const SHOTS = process.env.SMARTIDE_SHOT_DIR ?? join(REPO_ROOT, 'qa-shots')

test.describe('Code graph canvas', () => {
  test('shows entry points, OOP links, method calls, dragging and what-if simulation', async ({
    smart
  }) => {
    const root = makeProject({
      'src/server.ts': [
        "import { listUsers } from './controllers/UsersController'",
        'const app = express()',
        "app.get('/api/users', listUsers)",
        'app.listen(3000)',
        ''
      ].join('\n'),
      'src/controllers/UsersController.ts': [
        "import type { Repository } from '../repositories/Repository'",
        "import { UserRepository } from '../repositories/UserRepository'",
        'export class UsersController {',
        '  private repo: Repository',
        '  constructor() { this.repo = new UserRepository() }',
        '  listUsers() { return this.repo.findAll() }',
        '}',
        'export function listUsers() {',
        '  const controller = new UsersController()',
        '  return controller.listUsers()',
        '}',
        ''
      ].join('\n'),
      'src/repositories/Repository.ts': 'export interface Repository { findAll(): string[] }\n',
      'src/repositories/UserRepository.ts': [
        "import type { Repository } from './Repository'",
        'export class UserRepository implements Repository {',
        '  findAll() { return [] }',
        '}',
        ''
      ].join('\n')
    })
    await openProject(smart, root)

    await smart.ide.locator('.ide-top').getByRole('button', { name: 'Graph', exact: true }).click()
    const dialog = smart.ide.locator('.codegraph-sheet')
    await expect(dialog.getByRole('heading', { name: 'Code graph' })).toBeVisible()
    await expect(dialog.locator('.codegraph-svg')).toBeVisible()
    await expect(dialog.locator('.codegraph-stats')).toContainText('4 files')
    await expect(dialog.locator('.codegraph-stats')).toContainText('3 classes')
    await expect(dialog.locator('.codegraph-stats')).toContainText('5 methods')
    await expect(dialog.locator('.codegraph-stats')).toContainText('1 entry points')
    await expect(dialog.locator('.codegraph-node')).toHaveCount(4)
    await dialog.screenshot({ path: join(SHOTS, 'codegraph-overview.png') })

    await dialog.getByRole('button', { name: 'File UsersController.ts' }).click()
    const popup = dialog.getByRole('dialog', { name: 'Code graph details' })
    await expect(popup).toBeVisible()
    await expect(popup.locator('.codegraph-entry')).toContainText('GET /api/users')
    await expect(popup.locator('.codegraph-entry')).toContainText('listUsers')

    const classRow = popup.locator('.codegraph-class').filter({ hasText: 'UsersController' }).first()
    await expect(classRow).toContainText('uses')
    await expect(classRow).toContainText('Repository')
    await expect(classRow).toContainText('UserRepository')
    await classRow.locator('.codegraph-symbol-btn').click()

    const classDetail = popup.getByLabel('Selected class')
    await expect(classDetail).toContainText('depends on')
    await expect(classDetail).toContainText('Repository')
    await expect(classDetail).toContainText('UserRepository')
    await classDetail.getByRole('button', { name: 'What if this class changes' }).click()
    const simulation = popup.getByRole('status', { name: 'What-if result' })
    await expect(simulation).toBeVisible()
    await expect(simulation).toContainText('Modifying UsersController affects')
    await expect(simulation).toContainText('GET /api/users')
    await expect(dialog.locator('.codegraph-node.sim-impacted').first()).toBeVisible()

    const methodRow = popup.locator('.codegraph-method').filter({ hasText: 'UsersController.listUsers' }).first()
    await methodRow.locator('.codegraph-symbol-btn').click()
    const methodDetail = popup.getByLabel('Selected method')
    await expect(methodDetail).toContainText('reached by entry points')
    await expect(methodDetail).toContainText('GET /api/users')
    await expect(methodDetail).toContainText('calls')
    await expect(methodDetail).toContainText('Repository.findAll')
    await methodDetail.getByRole('button', { name: 'What if this method changes' }).click()
    await expect(simulation).toContainText('Modifying UsersController.listUsers affects')

    await popup.locator('.codegraph-entry').filter({ hasText: 'GET /api/users' }).click()
    const entryDetail = popup.getByLabel('Selected entry point')
    await expect(entryDetail).toContainText('GET /api/users')
    await expect(entryDetail).toContainText('entry point reaches')
    await expect(entryDetail).toContainText('Repository.findAll')

    await popup.getByRole('button', { name: 'Close code graph details' }).click()
    await expect(popup).toHaveCount(0)

    const repoNode = dialog.getByRole('button', { name: 'File Repository.ts' })
    const before = await repoNode.getAttribute('transform')
    const box = await repoNode.boundingBox()
    expect(box).toBeTruthy()
    await smart.ide.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await smart.ide.mouse.down()
    await smart.ide.mouse.move(box!.x + box!.width / 2 + 140, box!.y + box!.height / 2 + 70, {
      steps: 10
    })
    await smart.ide.mouse.up()
    await expect.poll(() => repoNode.getAttribute('transform')).not.toBe(before)
    await expect(popup).toHaveCount(0)

    await dialog.getByRole('button', { name: 'Reset layout' }).click()
    await expect.poll(() => repoNode.getAttribute('transform')).toBe(before)

    await repoNode.click()
    await expect(popup).toBeVisible()
    await popup.getByRole('button', { name: 'What if this file is removed' }).click()
    await expect(simulation).toContainText(/Removing .*Repository\.ts affects/)
    await expect(simulation).toContainText('UserRepository')
    await expect(dialog.locator('.codegraph-node.sim-impacted').first()).toBeVisible()
  })

  test('blinks changed nodes and shows added and deleted diff lines after a repo edit', async ({
    smart
  }) => {
    test.setTimeout(120_000)
    const root = makeProject(
      {
        'src/app.ts': [
          "import { helper } from './helper'",
          'export function hello() {',
          "  return helper('old')",
          '}',
          ''
        ].join('\n'),
        'src/helper.ts': [
          'export function helper(name: string) {',
          '  return `hi ${name}`',
          '}',
          ''
        ].join('\n')
      },
      { git: true }
    )
    await openProject(smart, root)
    await smart.ide.locator('.ide-top').getByRole('button', { name: 'Graph', exact: true }).click()
    const dialog = smart.ide.locator('.codegraph-sheet')
    await expect(dialog.getByRole('heading', { name: 'Code graph' })).toBeVisible()
    await expect(dialog.locator('.codegraph-node')).toHaveCount(2)
    await expect(dialog.locator('.codegraph-node.live-change')).toHaveCount(0)

    writeFileSync(
      join(root, 'src/app.ts'),
      [
        "import { helper } from './helper'",
        'export function hello(name: string) {',
        '  const value = helper(name)',
        '  return value.toUpperCase()',
        '}',
        ''
      ].join('\n')
    )

    const changed = dialog.locator('.codegraph-node.live-change.fresh-change')
    await expect(changed).toBeVisible({ timeout: 20_000 })
    await expect(changed).toHaveAttribute('data-change', 'modified')
    await expect(changed.locator('.codegraph-node-diff .diff-add')).toHaveText('+3')
    await expect(changed.locator('.codegraph-node-diff .diff-del')).toHaveText('−2')
    await expect(dialog.locator('.codegraph-stats')).toContainText('1 changed')
    await expect
      .poll(() =>
        changed.locator('rect').first().evaluate((el) => getComputedStyle(el).animationName)
      )
      .toContain('codegraphNodeFlash')

    await dialog.getByRole('button', { name: 'File app.ts' }).click()
    const popup = dialog.getByRole('dialog', { name: 'Code graph details' })
    await expect(popup).toBeVisible()
    const diffCard = popup.getByLabel('File changes')
    await expect(diffCard).toContainText('+3 added')
    await expect(diffCard).toContainText('−2 deleted')
    await expect(diffCard.getByLabel('Diff lines')).toContainText('value.toUpperCase()')
    await expect(diffCard.getByLabel('Diff lines')).toContainText('old')
    await expect(diffCard.locator('.codegraph-diff-line.add')).toHaveCount(3)
    await expect(diffCard.locator('.codegraph-diff-line.del')).toHaveCount(2)

    await dialog.screenshot({ path: join(SHOTS, 'codegraph-live-diff.png') })

    await expect(dialog.locator('.codegraph-node.fresh-change')).toHaveCount(0, { timeout: 15_000 })
    await expect(dialog.locator('.codegraph-node.live-change')).toHaveCount(1)
  })
})
