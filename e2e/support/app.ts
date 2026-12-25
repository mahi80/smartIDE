import { test as base, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { resolvePython } from '../../src/main/pythonPath'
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
  writeFileSync(join(userDataDir(home), 'settings.json'), JSON.stringify({ provider: 'anthropic', model: 'claude-test-large' }))
  return home
}

export async function launchSmartIde(fake: FakeAnthropic | null, options: LaunchOptions = {}): Promise<SmartIde> {
  const home = options.home ?? makeHome()
  const withKey = options.withKey ?? true
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (/^(ANTHROPIC_|OPENROUTER_|GROQ_|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|GL_TOKEN|OPENAI_|OPENCODE_|GEMINI_|GOOGLE_|VERTEX_|AWS_|COPILOT_|SMARTIDE_(?!PYTHON$))/.test(key)) continue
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
  if (process.platform === 'win32' && !options.env?.SMARTIDE_PYTHON) {
    // The isolated LOCALAPPDATA hides the machine's Python from the app's own lookup.
    const python = resolvePython()
    if (spawnSync(python, ['--version'], { stdio: 'ignore', windowsHide: true, timeout: 10_000 }).status === 0) {
      env.SMARTIDE_PYTHON = python
    }
  }
  if (fake) env.ANTHROPIC_BASE_URL = fake.url
  if (withKey && fake) env.ANTHROPIC_API_KEY = 'sk-ant-e2e-fake'
  Object.assign(env, options.env ?? {})

  const app = await electron.launch({
    // basic password store: safeStorage works without a desktop keyring (CI, Xvfb).
    args: [REPO_ROOT, `--user-data-dir=${userDataDir(home)}`, '--no-sandbox', '--disable-gpu', '--password-store=basic'],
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

  const downloadsDir = join(home, 'Downloads')
  mkdirSync(downloadsDir, { recursive: true })
  await app.evaluate(({ app: electronApp }, dir) => {
    const original = electronApp.getPath.bind(electronApp)
    electronApp.getPath = ((name: string) =>
      name === 'downloads' ? dir : original(name as Parameters<typeof original>[0])) as typeof electronApp.getPath
  }, downloadsDir)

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
  supportedPlatform: void
  fake: FakeAnthropic
  smart: SmartIde
}

export const UNSUPPORTED_PLATFORM =
  process.platform === 'win32' && process.env.SMARTIDE_E2E_WINDOWS !== '1'
    ? 'The E2E suite supports Linux and macOS only: it drives bash, POSIX tools (pwd, touch) and a bash fake of cloudflared. Set SMARTIDE_E2E_WINDOWS=1 to run platform-neutral specs (e.g. hub.spec.ts) on Windows.'
    : ''

const extended = base.extend<Fixtures>({
  // Runs before every test, including ones that launch the app themselves.
  supportedPlatform: [
    async ({}, use, testInfo) => {
      testInfo.skip(!!UNSUPPORTED_PLATFORM, UNSUPPORTED_PLATFORM)
      await use()
    },
    { auto: true }
  ],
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

/**
 * Supported: Linux (run in CI under Xvfb) and macOS (same code paths, not run in
 * CI). Windows is skipped: the terminal, collab and python tests drive bash,
 * POSIX tools and a bash fake of cloudflared.
 */
export const test = extended

export { expect } from '@playwright/test'

/** Open a project folder through the Add Project dialog and mocked native folder picker. */
export async function openProject(smart: SmartIde, root: string): Promise<void> {
  await smart.pickOpen([root])
  await smart.ide.getByRole('button', { name: 'Add Project' }).click()
  const sheet = smart.ide.locator('.ide-sheet')
  await sheet.getByRole('button', { name: 'Choose folder & open' }).click()
  await smart.ide.locator('.ide-project-row').filter({ hasText: basename(root) }).waitFor()
}

/** Click a file or folder row in the project tree. */
export function treeRow(smart: SmartIde, name: string) {
  return smart.ide.locator('.ide-row').filter({ has: smart.ide.locator('.ide-file-name', { hasText: new RegExp(`^${escapeRe(name)}$`) }) })
}

export function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Headless Linux runners have no OS keyring; allow Electron's test-only plain-text key store. */
export async function ensureSafeStorage(smart: SmartIde): Promise<void> {
  const available = await smart.app.evaluate(({ safeStorage }) => safeStorage.isEncryptionAvailable())
  if (!available) await smart.app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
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

/** Open Maya's panel and switch to its Chat tab when Memory and Interview assistant are on. */
export async function openMayaChat(smart: SmartIde): Promise<void> {
  const { ide } = smart
  const panel = ide.locator('.maya-panel')
  if ((await panel.count()) === 0) {
    await ide.getByRole('button', { name: 'Maya assistant' }).click()
  }
  const tabs = panel.getByRole('tablist', { name: 'Maya assistant view' })
  await tabs.waitFor({ state: 'visible', timeout: 15_000 })
  const chat = tabs.getByRole('tab', { name: 'Chat', exact: true })
  if ((await chat.getAttribute('aria-selected')) !== 'true') await chat.click()
  await panel.locator('.maya-panel-chat .chat-compose textarea').waitFor({ state: 'visible' })
}

/** Open Maya's panel if needed and switch to its Agent tab. */
export async function openMayaAgent(smart: SmartIde): Promise<void> {
  const { ide } = smart
  const panel = ide.locator('.maya-panel')
  if ((await panel.count()) === 0) {
    await ide.getByRole('button', { name: 'Maya assistant' }).click()
  }
  const tabs = panel.getByRole('tablist', { name: 'Maya assistant view' })
  if ((await tabs.count()) > 0 && (await tabs.isVisible())) {
    const agent = tabs.getByRole('tab', { name: 'Agent', exact: true })
    if ((await agent.getAttribute('aria-selected')) !== 'true') await agent.click()
  }
  await panel.locator('.maya-log').waitFor({ state: 'visible' })
}

/** Close Maya's open panel if it is showing. */
export async function closeMayaPanel(smart: SmartIde): Promise<void> {
  const panel = smart.ide.locator('.maya-panel')
  if ((await panel.count()) > 0) {
    await panel.getByRole('button', { name: 'Close Maya' }).click()
  }
}
