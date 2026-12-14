import { test as base, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { FakeAnthropic } from './fakeAnthropic'

export const REPO_ROOT = resolve(__dirname, '..', '..')

export interface LaunchOptions {
  /** Pass the fake Anthropic key and base URL. Default true. */
  withKey?: boolean
  /** Extra environment variables for the Electron main process. */
  env?: Record<string, string>
  /** Reuse an existing home directory (to test persistence across restarts). */
  home?: string
}

export interface SmartIde {
  app: ElectronApplication
  ide: Page
  overlay: Page
  home: string
  /** Make the next native open dialog pick these paths (or cancel when null). */
  pickOpen(paths: string[] | null): Promise<void>
  /** Make the next native save dialog pick this path (or cancel when null). */
  pickSave(path: string | null): Promise<void>
  /** Answer window.confirm() in the IDE page. */
  close(): Promise<void>
  mainLog: string[]
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'smartide-e2e-home-'))
  mkdirSync(join(home, '.config'), { recursive: true })
  writeFileSync(
    join(home, '.gitconfig'),
    ['[user]', '\tname = E2E Tester', '\temail = e2e@example.invalid', '[init]', '\tdefaultBranch = main', ''].join('\n')
  )
  // Electron's userData on Linux is $XDG_CONFIG_HOME/<package name>.
  mkdirSync(join(home, '.config', 'smartide'), { recursive: true })
  writeFileSync(join(home, '.config', 'smartide', 'settings.json'), JSON.stringify({ model: 'claude-test-large' }))
  return home
}

export async function launchSmartIde(fake: FakeAnthropic | null, options: LaunchOptions = {}): Promise<SmartIde> {
  const home = options.home ?? makeHome()
  const withKey = options.withKey ?? true
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/^(ANTHROPIC_|OPENROUTER_|GROQ_|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GL_TOKEN|SMARTIDE_)/.test(key)) continue
    env[key] = value
  }
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    SHELL: '/bin/bash',
    // Keep the phone bridge and updater quiet in tests.
    SMARTIDE_PHONE: '0',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  })
  if (fake) env.ANTHROPIC_BASE_URL = fake.url
  if (withKey && fake) env.ANTHROPIC_API_KEY = 'sk-ant-e2e-fake'
  Object.assign(env, options.env ?? {})

  const app = await electron.launch({
    // basic password store: safeStorage works without a desktop keyring (CI, Xvfb).
    args: [REPO_ROOT, '--no-sandbox', '--disable-gpu', '--password-store=basic'],
    cwd: REPO_ROOT,
    env,
    timeout: 60_000
  })
  const mainLog: string[] = []
  app.process().stdout?.on('data', (data) => mainLog.push(String(data)))
  app.process().stderr?.on('data', (data) => mainLog.push(String(data)))

  const ide = await waitForWindow(app, '#ide')
  const overlay = await waitForWindow(app, '#overlay')
  await ide.waitForSelector('.ide-top')

  const pickOpen = async (paths: string[] | null): Promise<void> => {
    await app.evaluate(({ dialog }, picked) => {
      ;(dialog as any).showOpenDialog = async () =>
        picked ? { canceled: false, filePaths: picked } : { canceled: true, filePaths: [] }
    }, paths)
  }
  const pickSave = async (path: string | null): Promise<void> => {
    await app.evaluate(({ dialog }, picked) => {
      ;(dialog as any).showSaveDialog = async () =>
        picked ? { canceled: false, filePath: picked } : { canceled: true, filePath: undefined }
    }, path)
  }

  const close = async (): Promise<void> => {
    await app.close().catch(() => undefined)
    if (!options.home) rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }

  return { app, ide, overlay, home, pickOpen, pickSave, close, mainLog }
}

async function waitForWindow(app: ElectronApplication, hash: string): Promise<Page> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const found = app.windows().find((page) => page.url().includes(hash))
    if (found) {
      await found.waitForLoadState('domcontentloaded')
      return found
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Window ${hash} did not open`)
}

/** Create a throwaway project folder, optionally a git repo with one commit. */
export function makeProject(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'smartide-e2e-proj-'))
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, content)
  }
  if (options.git) {
    const git = (...args: string[]): void => {
      execFileSync('git', args, {
        cwd: root,
        stdio: 'ignore',
        env: { ...process.env, GIT_AUTHOR_NAME: 'E2E', GIT_AUTHOR_EMAIL: 'e2e@example.invalid', GIT_COMMITTER_NAME: 'E2E', GIT_COMMITTER_EMAIL: 'e2e@example.invalid' }
      })
    }
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'initial')
  }
  return root
}

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'E2E',
  GIT_AUTHOR_EMAIL: 'e2e@example.invalid',
  GIT_COMMITTER_NAME: 'E2E',
  GIT_COMMITTER_EMAIL: 'e2e@example.invalid'
}

/** Run git in a test fixture with a fixed identity (CI runners have no global one). */
export function gitOut(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_IDENTITY } }).trim()
}

type Fixtures = {
  fake: FakeAnthropic
  smart: SmartIde
}

export const test = base.extend<Fixtures>({
  fake: async ({}, use) => {
    const fake = new FakeAnthropic()
    await fake.start()
    await use(fake)
    await fake.stop()
  },
  smart: async ({ fake }, use, testInfo) => {
    const smart = await launchSmartIde(fake)
    const consoleErrors: string[] = []
    for (const page of [smart.ide, smart.overlay]) {
      page.on('pageerror', (error) => consoleErrors.push(`${page.url()}: ${error.message}`))
    }
    await use(smart)
    if (testInfo.status !== testInfo.expectedStatus) {
      await testInfo.attach('ide.png', { body: await smart.ide.screenshot().catch(() => Buffer.alloc(0)), contentType: 'image/png' })
      await testInfo.attach('main.log', { body: smart.mainLog.join(''), contentType: 'text/plain' })
    }
    await smart.close()
    if (consoleErrors.length) {
      throw new Error(`Uncaught renderer errors:\n${consoleErrors.join('\n')}`)
    }
  }
})

export { expect } from '@playwright/test'

/** Open a project folder through the (mocked) native folder picker. */
export async function openProject(smart: SmartIde, root: string): Promise<void> {
  await smart.pickOpen([root])
  await smart.ide.getByRole('button', { name: 'Add Project' }).click()
  await smart.ide.locator('.ide-project-row').filter({ hasText: root.split('/').pop()! }).waitFor()
}

/** Click a file or folder row in the project tree. */
export function treeRow(smart: SmartIde, name: string) {
  return smart.ide.locator('.ide-row').filter({ has: smart.ide.locator('.ide-file-name', { hasText: new RegExp(`^${escapeRe(name)}$`) }) })
}

export function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The CodeMirror content element of the active editor. */
export function editor(smart: SmartIde) {
  return smart.ide.locator('.editor-host .cm-content')
}

/** Replace the active editor buffer with text, typed through the keyboard. */
export async function setEditorText(smart: SmartIde, text: string): Promise<void> {
  const content = editor(smart)
  await content.click()
  await smart.ide.keyboard.press('Control+A')
  await smart.ide.keyboard.press('Delete')
  // insertText avoids auto-indent and bracket auto-close changing the text.
  await smart.ide.keyboard.insertText(text)
}

export async function editorText(smart: SmartIde): Promise<string> {
  return smart.ide.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.editor-host .cm-line'))
    return lines.map((line) => line.textContent ?? '').join('\n')
  })
}
