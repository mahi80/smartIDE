import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  CloudProvider,
  CloudPublishResult,
  GitActionResult,
  GitChange,
  GitStatusInfo,
  PullRequestResult
} from '../shared/types'
import { gitBinary } from './binaries'
import { cleanChildEnv } from './childEnv'
import { createCloudRepo, createPullRequest, enterpriseHosts, gitAuthEnv, tokenFor } from './cloud'
import { normalizeNewRepoName } from './cloudCore'
import { cloudLabel } from '../shared/cloudHostCore'
import { parseRemote } from './gitRemote'
import { logError } from './log'
import { parseNameStatus } from './runCore'

const execFileAsync = promisify(execFile)
const READ_TIMEOUT_MS = 20_000
const NETWORK_TIMEOUT_MS = 300_000

const CRLF_WARNING = /^(?:warning: .*(?:LF will be replaced by CRLF|CRLF will be replaced by LF)|warning: in the working copy of |hint:)/i

function describe(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr
  const stdout = (error as { stdout?: unknown })?.stdout
  const message = error instanceof Error ? error.message : ''
  const text = [stderr, stdout]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n')
  const cleanLines = (raw: string): string[] =>
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !CRLF_WARNING.test(line))
      .filter((line) => !/^Command failed:/i.test(line))
  let lines = cleanLines(text)
  if (!lines.length) lines = cleanLines(message)
  const code = (error as { code?: unknown })?.code
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return 'git produced too much output (buffer limit exceeded).'
  }
  if ((error as { killed?: unknown })?.killed) {
    return 'git command timed out.'
  }
  return (lines.slice(-4).join(' ') || 'git failed.').slice(0, 400)
}

const WORKTREE_EXCLUDES = [
  ':(exclude,glob)**/.venv/**',
  ':(exclude,glob)**/venv/**',
  ':(exclude,glob)**/node_modules/**',
  ':(exclude,glob)**/__pycache__/**',
  ':(exclude,glob)**/.pytest_cache/**',
  ':(exclude,glob)**/.mypy_cache/**',
  ':(exclude,glob)**/.ruff_cache/**',
  ':(exclude,glob)**/.tox/**',
  ':(exclude,glob)**/.nox/**',
  ':(exclude,glob)**/.next/**',
  ':(exclude,glob)**/.nuxt/**',
  ':(exclude,glob)**/.turbo/**'
]

const NESTED_SCAN_SKIP = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.nox',
  '.next',
  '.nuxt',
  '.turbo'
])

async function findNestedRepoDirs(root: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (dir !== root && entries.some((entry) => entry.name.toLowerCase() === '.git')) {
      found.push(relative(root, dir).split(sep).join('/'))
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (NESTED_SCAN_SKIP.has(entry.name.toLowerCase())) continue
      await walk(join(dir, entry.name))
    }
  }
  await walk(root)
  return found.sort()
}

async function trackedGitlinks(root: string): Promise<Set<string>> {
  const out = await git(root, ['ls-files', '-s', '-z'], READ_TIMEOUT_MS)
  const links = new Set<string>()
  for (const line of out.split('\0')) {
    if (!line.startsWith('160000 ')) continue
    const tab = line.indexOf('\t')
    if (tab >= 0) links.add(line.slice(tab + 1))
  }
  return links
}

// Git cannot index a nested repository's files. Exclude those paths so one
// stray .git folder inside a project or attached corpus does not block staging.
async function nestedRepoExcludes(root: string): Promise<string[]> {
  const candidates = await findNestedRepoDirs(root)
  if (!candidates.length) return []
  const links = await trackedGitlinks(root).catch(() => new Set<string>())
  return candidates.filter((path) => !links.has(path))
}

async function stageWorktree(dir: string, extraArgs: string[] = []): Promise<string[]> {
  const skipped = await nestedRepoExcludes(dir)
  await git(
    dir,
    [
      'add',
      '-A',
      ...extraArgs,
      '--',
      '.',
      ...skipped.map((path) => `:(exclude,literal)${path}`),
      ...WORKTREE_EXCLUDES
    ],
    120_000
  )
  return skipped
}

function skippedReposNote(skipped: string[]): string {
  if (!skipped.length) return ''
  const noun = skipped.length === 1 ? 'repository' : 'repositories'
  return ` Skipped nested Git ${noun}: ${skipped.join(', ')}. Remove the nested .git folder to include those files.`
}

const FALLBACK_IDENTITY = [
  '-c',
  'user.name=SmartIDE',
  '-c',
  'user.email=smartide@localhost'
]

// App-driven commits must work on a fresh machine where Git has no user.name/user.email.
async function identityArgs(dir: string): Promise<string[]> {
  try {
    await git(dir, ['var', 'GIT_AUTHOR_IDENT'], READ_TIMEOUT_MS)
    await git(dir, ['var', 'GIT_COMMITTER_IDENT'], READ_TIMEOUT_MS)
    return []
  } catch {
    return [...FALLBACK_IDENTITY]
  }
}

function scopedGitEnv(root: string, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base = env ?? cleanChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0' })
  const parent = dirname(resolve(root))
  const ceiling = [parent, base.GIT_CEILING_DIRECTORIES].filter(Boolean).join(delimiter)
  return { ...base, GIT_CEILING_DIRECTORIES: ceiling }
}

// GIT_CEILING_DIRECTORIES stops discovery at the project's parent, so a plain project
// folder nested inside another repository is not mistaken for that ancestor repo.
async function git(
  root: string,
  args: string[],
  timeout = READ_TIMEOUT_MS,
  env?: NodeJS.ProcessEnv
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      gitBinary(),
      ['-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', ...args],
      {
        cwd: root,
        env: scopedGitEnv(root, env),
        windowsHide: true,
        timeout,
        maxBuffer: 16 * 1024 * 1024
      }
    )
    return stdout
  } catch (error) {
    const detail = describe(error)
    logError('git', new Error(`${args.join(' ')} (cwd ${root}): ${detail}`))
    throw new Error(detail)
  }
}

const NOT_A_REPO: GitStatusInfo = {
  isRepo: false,
  branch: '',
  remote: null,
  host: null,
  owner: null,
  repo: null,
  changes: [],
  ahead: 0,
  behind: 0,
  branches: []
}

function changeKind(xy: string): string {
  if (xy.includes('U')) return 'conflict'
  const letter = xy[1] !== '.' ? xy[1] : xy[0]
  switch (letter) {
    case 'A':
      return 'added'
    case 'M':
      return 'modified'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    default:
      return letter && letter !== '.' ? letter : 'changed'
  }
}

function parseStatus(out: string): Pick<GitStatusInfo, 'branch' | 'ahead' | 'behind' | 'changes'> {
  let branch = ''
  let ahead = 0
  let behind = 0
  const changes: GitChange[] = []
  for (const line of out.split('\n')) {
    if (!line) continue
    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length).trim()
      branch = value === '(detached)' ? 'detached HEAD' : value
      continue
    }
    if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(line)
      if (match) {
        ahead = Number(match[1])
        behind = Number(match[2])
      }
      continue
    }
    if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const [metaPart] = line.split('\t')
      const tokens = metaPart.split(' ')
      const xy = tokens[1] ?? '..'
      const width = line.startsWith('1 ') ? 8 : line.startsWith('2 ') ? 9 : 11
      const path = tokens.slice(width).join(' ').trim()
      changes.push({
        path: path.trim(),
        status: line.startsWith('u ') ? 'conflict' : changeKind(xy),
        staged: xy[0] !== '.' && xy[0] !== '?'
      })
      continue
    }
    if (line.startsWith('? ')) {
      changes.push({ path: line.slice(2).trim(), status: 'new', staged: false })
    }
  }
  return { branch, ahead, behind, changes: changes.slice(0, 500) }
}

export async function issueOrigin(root: string) {
  const url = await git(root, ['remote', 'get-url', 'origin']).catch(() => '')
  const remote = parseRemote(url, enterpriseHosts())
  if (!remote?.host) return null
  const { host, hostName, owner, repo } = remote
  if (![...owner.split('/'), repo].every((part) => /^[\w.-]{1,255}$/.test(part) && !/^\.+$/.test(part))) return null
  return { host, owner, repo, origin: `${hostName}/${owner}/${repo}` }
}

export async function gitStatus(root: string): Promise<GitStatusInfo> {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree'])
  } catch {
    return { ...NOT_A_REPO, changes: [], branches: [] }
  }
  const [statusOut, branchOut, remoteOut] = await Promise.all([
    git(root, ['-c', 'core.quotepath=false', 'status', '--porcelain=v2', '--branch']),
    git(root, ['branch', '--format=%(refname:short)']).catch(() => ''),
    git(root, ['remote', 'get-url', 'origin']).catch(() => '')
  ])
  const parsed = parseStatus(statusOut)
  const remote = parseRemote(remoteOut.trim() || null, enterpriseHosts())
  return {
    isRepo: true,
    branch: parsed.branch,
    ahead: parsed.ahead,
    behind: parsed.behind,
    changes: parsed.changes,
    branches: branchOut
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    remote: remoteOut.trim() || null,
    host: remote?.host ?? null,
    owner: remote?.owner ?? null,
    repo: remote?.repo ?? null
  }
}

// Push and pull work with any origin git understands (local paths, file://,
// self-hosted servers). The parsed host only picks a GitHub/GitLab token.
async function originAuthEnv(root: string): Promise<NodeJS.ProcessEnv> {
  const url = (await git(root, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
  if (!url) throw new Error('This repository has no origin remote.')
  return gitAuthEnv(parseRemote(url)?.hostName ?? '')
}

function safeBranch(name: string): string {
  const trimmed = name.trim()
  if (
    !trimmed ||
    trimmed.length > 120 ||
    !/^[A-Za-z0-9._/-]+$/.test(trimmed) ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes('..')
  ) {
    throw new Error('Use a valid branch name (letters, digits, . _ / -).')
  }
  return trimmed
}

export async function gitCommit(root: string, message: string): Promise<GitActionResult> {
  const text = message.trim()
  if (!text) throw new Error('Write a commit message first.')
  let skipped: string[] = []
  try {
    skipped = await stageWorktree(root)
    const staged = await git(root, ['status', '--porcelain', '--untracked-files=no'], READ_TIMEOUT_MS)
    if (!staged.trim() && skipped.length > 0) {
      throw new Error(
        `Nothing to commit outside the nested Git ${skipped.length === 1 ? 'repository' : 'repositories'}: ${skipped.join(', ')}. Remove the nested .git folder to include those files.`
      )
    }
    await git(root, [...(await identityArgs(root)), 'commit', '-m', text], 120_000)
  } catch (error) {
    throw new Error(describe(error))
  }
  return { ok: true, message: `Committed all changes.${skippedReposNote(skipped)}` }
}

export async function gitPush(root: string): Promise<GitActionResult> {
  const env = await originAuthEnv(root)
  try {
    await git(root, ['push', '-u', 'origin', 'HEAD'], NETWORK_TIMEOUT_MS, env)
  } catch (error) {
    throw new Error(describe(error))
  }
  return { ok: true, message: 'Pushed the current branch to origin.' }
}

async function initRepoWithCommit(
  root: string,
  commitMessage: string
): Promise<{ branch: string; skipped: string[] }> {
  if (!(await gitIsRepo(root))) {
    await git(root, ['init', '-b', 'main'], 120_000)
  }
  let branch = ''
  try {
    branch = await gitCurrentBranch(root)
  } catch {
    throw new Error('Check out a branch before creating a repository from this folder.')
  }

  const skipped = await stageWorktree(root)
  const staged = await git(root, ['status', '--porcelain', '--untracked-files=no'], 120_000)
  const hasCommits = await gitHasCommits(root)
  if (staged.trim() || !hasCommits) {
    const message = commitMessage.trim() || 'Initial commit'
    await git(
      root,
      [
        ...(await identityArgs(root)),
        '-c',
        'commit.gpgsign=false',
        'commit',
        ...(staged.trim() ? [] : ['--allow-empty']),
        '-m',
        message
      ],
      120_000
    )
  }
  return { branch, skipped }
}

export async function gitInitProject(
  root: string,
  commitMessage = 'Initial commit'
): Promise<GitActionResult> {
  const { branch, skipped } = await initRepoWithCommit(root, commitMessage)
  return {
    ok: true,
    message: `Initialized Git repository on ${branch}.${skippedReposNote(skipped)}`
  }
}

export async function gitCreateRepoFromFolder(
  root: string,
  provider: CloudProvider,
  rawName: string,
  isPrivate: boolean,
  commitMessage = 'Initial commit'
): Promise<CloudPublishResult> {
  const name = normalizeNewRepoName(rawName)
  if (!tokenFor(provider)) {
    throw new Error(
      `Add a ${cloudLabel(provider)} token in Settings to create a repository.`
    )
  }
  const existingOrigin = (await git(root, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
  if (existingOrigin) throw new Error('This folder already has an origin remote.')

  const { branch, skipped } = await initRepoWithCommit(root, commitMessage)

  const repo = await createCloudRepo(provider, name, isPrivate, false)
  await git(root, ['remote', 'add', 'origin', repo.url], READ_TIMEOUT_MS)
  try {
    await gitPush(root)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Created ${repo.fullName}, but the first push failed: ${detail} The origin remote is set; use Push to retry.`
    )
  }
  return {
    ok: true,
    repo,
    message: `Created ${repo.fullName} on ${cloudLabel(provider)} and pushed ${branch}.${skippedReposNote(skipped)}`
  }
}

export async function gitPull(root: string): Promise<GitActionResult> {
  const env = await originAuthEnv(root)
  try {
    await git(root, ['pull', '--ff-only'], NETWORK_TIMEOUT_MS, env)
  } catch (error) {
    throw new Error(describe(error))
  }
  return { ok: true, message: 'Pulled the latest commits.' }
}

export async function gitCreateBranch(root: string, name: string): Promise<GitActionResult> {
  const branch = safeBranch(name)
  try {
    await git(root, ['checkout', '-b', branch], READ_TIMEOUT_MS)
  } catch (error) {
    throw new Error(describe(error))
  }
  return { ok: true, message: `Switched to new branch ${branch}.` }
}

export async function gitCheckout(root: string, name: string): Promise<GitActionResult> {
  const branch = safeBranch(name)
  try {
    await git(root, ['checkout', branch], READ_TIMEOUT_MS)
  } catch (error) {
    throw new Error(describe(error))
  }
  return { ok: true, message: `Switched to ${branch}.` }
}

export async function gitMerge(root: string, branch: string): Promise<GitActionResult> {
  const target = safeBranch(branch)
  try {
    await git(root, [...(await identityArgs(root)), 'merge', '--no-edit', target], NETWORK_TIMEOUT_MS)
  } catch (error) {
    const detail = describe(error)
    throw new Error(
      /conflict/i.test(detail)
        ? `Merge stopped with conflicts. Resolve them, then commit. ${detail}`
        : detail
    )
  }
  return { ok: true, message: `Merged ${target}.` }
}

export async function gitCurrentBranch(root: string): Promise<string> {
  const out = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], READ_TIMEOUT_MS)).trim()
  if (!out) throw new Error('Check out a branch before merging run work.')
  return out
}

export async function gitHasTrackedChanges(root: string, includeUntracked = false): Promise<boolean> {
  const out = await git(root, ['status', '--porcelain', includeUntracked ? '--untracked-files=normal' : '--untracked-files=no'], READ_TIMEOUT_MS)
  return out.trim().length > 0
}

export async function gitBranchIsMerged(root: string, branch: string): Promise<boolean> {
  try {
    await git(root, ['merge-base', '--is-ancestor', branch, 'HEAD'], READ_TIMEOUT_MS)
    return true
  } catch {
    return false
  }
}

export async function gitMergeBranchIntoHead(
  root: string,
  branch: string,
  message: string
): Promise<void> {
  const target = safeBranch(branch)
  try {
    // --no-ff keeps an attributable merge commit even when the branch is directly ahead.
    await git(
      root,
      [...(await identityArgs(root)), '-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', '-m', message, target],
      NETWORK_TIMEOUT_MS
    )
  } catch (error) {
    const detail = describe(error)
    const conflicted = await git(root, ['diff', '--name-only', '--diff-filter=U'], READ_TIMEOUT_MS)
      .then((out) => out.trim().split('\n').filter(Boolean))
      .catch(() => [] as string[])
    await git(root, ['merge', '--abort'], READ_TIMEOUT_MS).catch(() => '')
    if (conflicted.length > 0) {
      throw new Error(
        `Merge of ${target} stopped with conflicts in ${conflicted.join(', ')}; it was aborted and your branch is unchanged. ${detail}`
      )
    }
    throw new Error(detail)
  }
}

export async function gitRebase(root: string, branch: string): Promise<GitActionResult> {
  const target = safeBranch(branch)
  try {
    await git(root, [...(await identityArgs(root)), 'rebase', target], NETWORK_TIMEOUT_MS)
  } catch (error) {
    const detail = describe(error)
    throw new Error(
      /conflict/i.test(detail)
        ? `Rebase stopped with conflicts. Resolve them, then run git rebase --continue. ${detail}`
        : detail
    )
  }
  return { ok: true, message: `Rebased onto ${target}.` }
}

export async function gitCreatePullRequest(
  root: string,
  title: string,
  base: string
): Promise<PullRequestResult> {
  if (!title.trim()) return { ok: false, error: 'Give the change a title first.' }
  const status = await gitStatus(root)
  if (!status.isRepo) return { ok: false, error: 'This folder is not a Git repository.' }
  if (!status.host || !status.owner || !status.repo) {
    return {
      ok: false,
      error: 'Set origin to a GitHub, GitHub Enterprise, GitLab or GitLab Enterprise repository first.'
    }
  }
  if (!status.branch || status.branch === 'detached HEAD') {
    return { ok: false, error: 'Check out a branch before opening a pull request.' }
  }
  return createPullRequest(
    { host: status.host, owner: status.owner, repo: status.repo },
    status.branch,
    base.trim() || 'main',
    title.trim(),
    ''
  )
}

export async function gitIsRepo(root: string): Promise<boolean> {
  try {
    const out = await git(root, ['rev-parse', '--is-inside-work-tree'])
    return out.trim() === 'true'
  } catch {
    return false
  }
}

export async function gitHasCommits(root: string): Promise<boolean> {
  try {
    await git(root, ['rev-parse', '--verify', 'HEAD'])
    return true
  } catch {
    return false
  }
}

export async function gitAddWorktree(
  root: string,
  dir: string,
  branch: string,
  base = 'HEAD'
): Promise<void> {
  await git(root, ['worktree', 'add', '-b', branch, dir, base], 120_000)
}

export async function gitMergeInto(dir: string, branch: string): Promise<void> {
  try {
    await git(dir, [...(await identityArgs(dir)), '-c', 'commit.gpgsign=false', 'merge', '--no-edit', branch], 120_000)
  } catch (error) {
    throw new Error(`Could not merge ${branch} into the step worktree: ${describe(error)}`)
  }
}

export async function gitResolveRef(dir: string, ref: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--verify', '--quiet', ref], READ_TIMEOUT_MS)).trim()
}

export async function gitRemoveWorktree(root: string, dir: string): Promise<void> {
  try {
    await git(root, ['worktree', 'remove', '--force', dir], 120_000)
  } catch (error) {
    throw new Error(describe(error))
  }
  await git(root, ['worktree', 'prune'], READ_TIMEOUT_MS).catch(() => '')
}

export async function gitDeleteBranch(root: string, branch: string): Promise<void> {
  await git(root, ['branch', '-D', branch], READ_TIMEOUT_MS).catch(() => '')
}

export async function gitWorktreeChanges(
  dir: string,
  baseSha?: string | null
): Promise<{ files: GitChange[]; diff: string }> {
  await stageWorktree(dir, ['-N'])
  const base = baseSha || 'HEAD'
  const [statusOut, diffOut] = await Promise.all([
    git(dir, ['-c', 'core.quotepath=false', 'diff', '--name-status', base], 120_000),
    git(dir, ['-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', base], 120_000)
  ])
  return { files: parseNameStatus(statusOut), diff: diffOut }
}

export async function gitCommitWorktree(dir: string, message: string): Promise<boolean> {
  await stageWorktree(dir)
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=no'], 120_000)
  if (!status.trim()) return false
  // Runs are unattended: skip hooks and signing so a global user config cannot block the checkpoint.
  await git(
    dir,
    [...(await identityArgs(dir)), '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', message],
    120_000
  )
  return true
}

export async function gitDeliveryCommit(dir: string, message: string, paths?: string[]): Promise<string> {
  if (paths) await git(dir, ['add', '--', ...paths], READ_TIMEOUT_MS)
  else await stageWorktree(dir)
  const staged = await git(dir, ['diff', '--cached', '--name-only', '-z'], READ_TIMEOUT_MS)
  const files = staged.split('\0').filter(Boolean)
  if (files.some((path) => /(?:^|\/)(?:\.env(?:\.(?!example$)[^/]*)?|credentials\.json|id_rsa|[^/]+\.(?:pem|pfx|key))$/i.test(path))) {
    throw new Error('Review sensitive files in the build worktree before committing.')
  }
  if (files.length) await git(dir, [...(await identityArgs(dir)), 'commit', '-m', message], 120_000)
  return gitHeadSha(dir)
}

export async function gitIntegrateCommit(dir: string, sha: string, message: string): Promise<void> {
  if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('Missing verified step commit.')
  await git(dir, [...(await identityArgs(dir)), 'merge', '--no-ff', '-m', message, sha], NETWORK_TIMEOUT_MS)
}

export async function gitCommitPaths(
  root: string,
  paths: string[],
  message: string
): Promise<boolean> {
  const clean = paths
    .map((item) => String(item ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim())
    .filter(Boolean)
  if (!clean.length) return false
  await git(root, ['add', '--', ...clean], READ_TIMEOUT_MS)
  const staged = await git(root, ['status', '--porcelain', '--', ...clean], READ_TIMEOUT_MS)
  if (!staged.trim()) return false
  await git(
    root,
    [...(await identityArgs(root)), '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', message, '--', ...clean],
    120_000
  )
  return true
}

export async function gitHeadSha(root: string): Promise<string> {
  return (await git(root, ['rev-parse', 'HEAD'], READ_TIMEOUT_MS)).trim()
}

export async function gitRebaseOnto(dir: string, target: string): Promise<void> {
  const branch = safeBranch(target)
  try {
    await git(dir, [...(await identityArgs(dir)), '-c', 'commit.gpgsign=false', 'rebase', branch], NETWORK_TIMEOUT_MS)
  } catch (error) {
    const detail = describe(error)
    const conflicted = await git(dir, ['diff', '--name-only', '--diff-filter=U'], READ_TIMEOUT_MS)
      .then((out) => out.trim().split('\n').filter(Boolean))
      .catch(() => [] as string[])
    await git(dir, ['rebase', '--abort'], READ_TIMEOUT_MS).catch(() => '')
    if (conflicted.length > 0) {
      throw new Error(
        `Rebase onto ${branch} stopped with conflicts in ${conflicted.join(', ')}; it was aborted. ${detail}`
      )
    }
    throw new Error(detail)
  }
}
