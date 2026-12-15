import { test as base, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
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

/**
 * SMARTIDE_E2E_EXE=<path to an installed SmartIDE executable> runs the suite
 * against that packaged build instead of the development build in out/.
 */
export const PACKAGED_EXE = process.env.SMARTIDE_E2E_EXE?.trim() || ''

export interface SmartIde {
  app: ElectronApplication
  ide: Page
  overlay: Page
  home: string
  /** Make the next native open dialog pick these paths (or cancel when null). */
  pickOpen(paths: string[] | null): Promise<void>
  /** Make the next native save dialog pick this path (or cancel when null). */
  pickSave(path: string | null): Promise<void>
  /**
   * Quit the app and remove its temporary home. Resolves true when the app did
   * not quit within QUIT_TIMEOUT_MS and its process tree had to be killed.
   */
  close(): Promise<boolean>
  mainLog: string[]
}

/**
 * Where the app keeps settings.json and license.json during a test. It is pinned
 * with --user-data-dir so no OS (Linux XDG, macOS ~/Library, Windows %APPDATA%)
 * can fall back to the developer's real profile.
 */
export function userDataDir(home: string): string {
  return join(home, 'userData')
}

/** Shortcut modifier the app binds as CodeMirror "Mod": Cmd on macOS, Ctrl elsewhere. */
export const MOD = 'ControlOrMeta'

/** Git settings a shell or CI runner can inject through the environment. */
const INHERITED_GIT_CONFIG = /^(GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)|GIT_ASKPASS|SSH_ASKPASS)$/

function withoutInheritedGitConfig(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !INHERITED_GIT_CONFIG.test(key)))
}

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'smartide-e2e-home-'))
  for (const dir of ['.config', 'AppData/Roaming', 'AppData/Local']) mkdirSync(join(home, dir), { recursive: true })
  writeFileSync(
    join(home, '.gitconfig'),
    ['[user]', '\tname = E2E Tester', '\temail = e2e@example.invalid', '[init]', '\tdefaultBranch = main', ''].join('\n')
  )
  mkdirSync(userDataDir(home), { recursive: true })
  writeFileSync(join(userDataDir(home), 'settings.json'), JSON.stringify({ model: 'claude-test-large' }))
  return home
}

export async function launchSmartIde(fake: FakeAnthropic | null, options: LaunchOptions = {}): Promise<SmartIde> {
  const home = options.home ?? makeHome()
  const withKey = options.withKey ?? true
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/^(ANTHROPIC_|OPENROUTER_|GROQ_|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GL_TOKEN|SMARTIDE_)/.test(key)) continue
    if (INHERITED_GIT_CONFIG.test(key)) continue
    env[key] = value
  }
  Object.assign(env, {
    // Every per-user location the app or git could read, on every OS.
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost',
    // Keep the phone bridge and updater quiet in tests.
    SMARTIDE_PHONE: '0',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  })
  if (process.platform !== 'win32') env.SHELL = '/bin/bash'
  if (fake) env.ANTHROPIC_BASE_URL = fake.url
  if (withKey && fake) env.ANTHROPIC_API_KEY = 'sk-ant-e2e-fake'
  Object.assign(env, options.env ?? {})

  // basic password store: safeStorage works without a desktop keyring (CI, Xvfb).
  // Keep Chromium's own network offline: its component updater, and in a
  // packaged build the app updater, which uses Electron's net. A dead proxy
  // blocks them; loopback, where the fakes listen, always bypasses it.
  const flags = [
    `--user-data-dir=${userDataDir(home)}`,
    '--no-sandbox',
    '--disable-gpu',
    '--password-store=basic',
    '--disable-component-update',
    '--proxy-server=http://127.0.0.1:9'
  ]
  const app = await electron.launch({
    ...(PACKAGED_EXE ? { executablePath: PACKAGED_EXE, args: flags } : { args: [REPO_ROOT, ...flags] }),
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

  const close = async (): Promise<boolean> => {
    const pid = app.process().pid
    let timer: NodeJS.Timeout | undefined
    const quit = app.close().then(
      () => false,
      () => false
    )
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), QUIT_TIMEOUT_MS)
    })
    const forced = await Promise.race([quit, timeout])
    clearTimeout(timer)
    if (forced && pid) killTree(pid)
    if (!options.home) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    return forced
  }

  return { app, ide, overlay, home, pickOpen, pickSave, close, mainLog }
}

/** How long a test waits for the app to quit before killing it. */
const QUIT_TIMEOUT_MS = 30_000

function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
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
        env: fixtureGitEnv()
      })
    }
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'initial')
  }
  return root
}

let fixtureGitConfig: string | undefined

/**
 * Environment for git commands the tests run themselves: a fixed identity (CI
 * runners have none) and an empty global config, so the developer's own
 * signing, hooks or url rewrites never leak into fixtures.
 */
export function fixtureGitEnv(): NodeJS.ProcessEnv {
  if (!fixtureGitConfig) {
    fixtureGitConfig = join(mkdtempSync(join(tmpdir(), 'smartide-e2e-gitcfg-')), 'gitconfig')
    writeFileSync(fixtureGitConfig, '[init]\n\tdefaultBranch = main\n')
  }
  return {
    ...withoutInheritedGitConfig(process.env),
    GIT_CONFIG_GLOBAL: fixtureGitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'E2E',
    GIT_AUTHOR_EMAIL: 'e2e@example.invalid',
    GIT_COMMITTER_NAME: 'E2E',
    GIT_COMMITTER_EMAIL: 'e2e@example.invalid'
  }
}

/** Run git in a test fixture (see fixtureGitEnv). */
export function gitOut(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: fixtureGitEnv() }).trim()
}

type Fixtures = {
  fake: FakeAnthropic
  smart: SmartIde
}

const extended = base.extend<Fixtures>({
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
      // Reporters cut long attachment lines; print the main-process log whole
      // so CI logs show the full error.
      console.error(`--- main process log ---\n${smart.mainLog.join('').slice(-8000)}`)
    }
    if (await smart.close()) {
      // Not a test failure, but never silent: the report and the CI log show it.
      const note = `SmartIDE did not quit within ${QUIT_TIMEOUT_MS / 1000}s and was killed.`
      testInfo.annotations.push({ type: 'slow-quit', description: note })
      console.error(`${note}\n--- main process log ---\n${smart.mainLog.join('').slice(-8000)}`)
    }
    if (consoleErrors.length) {
      throw new Error(`Uncaught renderer errors:\n${consoleErrors.join('\n')}`)
    }
  }
})

/**
 * Runs on Linux (CI, under Xvfb), Windows (CI) and macOS (not in CI). Tests that
 * need bash or POSIX tools call posixOnly() and are skipped on Windows.
 */
export const test = extended

/** Skip the current test on Windows, with the reason it needs a POSIX system. */
export function posixOnly(reason: string): void {
  test.skip(process.platform === 'win32', `Needs a POSIX system: ${reason}`)
}

export { expect } from '@playwright/test'

/** Open a project folder through the (mocked) native folder picker. */
export async function openProject(smart: SmartIde, root: string): Promise<void> {
  await smart.pickOpen([root])
  await smart.ide.getByRole('button', { name: 'Add Project' }).click()
  await smart.ide.locator('.ide-project-row').filter({ hasText: basename(root) }).waitFor()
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
  await smart.ide.keyboard.press(`${MOD}+A`)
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
