import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  CloudProvider,
  ProjectCreateRequest,
  ProjectCreateResult
} from '../shared/types'
import { tokenFor } from './cloud'
import { cloudLabel, isCloudProvider } from '../shared/cloudHostCore'
import { gitCreateRepoFromFolder, gitInitProject } from './git'
import { logError } from './log'
import { scanProject } from './project'
import { normalizeNewProjectName, projectReadme } from './projectCore'

function providerLabel(provider: CloudProvider): string {
  return cloudLabel(provider)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function createProjectOnDisk(
  request: ProjectCreateRequest
): Promise<ProjectCreateResult> {
  const name = normalizeNewProjectName(request?.name)
  const parentDir = String(request?.parentDir ?? '').trim()
  if (!parentDir) throw new Error('Choose a folder for the new project.')
  if (!isAbsolute(parentDir)) throw new Error('Choose a valid folder for the new project.')

  const publish = request?.publish
  if (publish) {
    if (!isCloudProvider(publish.provider)) {
      throw new Error('Unknown repository host.')
    }
    if (!tokenFor(publish.provider)) {
      throw new Error(
        `Add a ${providerLabel(publish.provider)} token in Settings to create a repository.`
      )
    }
  }

  const root = join(resolve(parentDir), name)
  if (existsSync(root)) {
    throw new Error(`${name} already exists in that folder.`)
  }
  await mkdir(resolve(parentDir), { recursive: true })
  try {
    await mkdir(root)
  } catch (error) {
    if ((error as { code?: string }).code === 'EEXIST') {
      throw new Error(`${name} already exists in that folder.`)
    }
    throw error
  }
  await writeFile(join(root, 'README.md'), `# ${name}\n`, 'utf8')

  let message = `Created ${name} at ${root}.`
  let warning: string | undefined
  if (publish) {
    const repoName = String(publish.repoName ?? '').trim() || name
    try {
      const result = await gitCreateRepoFromFolder(
        root,
        publish.provider,
        repoName,
        Boolean(publish.isPrivate)
      )
      message = `Created ${name} and copied it to ${providerLabel(publish.provider)} (${result.repo.fullName}).`
    } catch (error) {
      warning = errorMessage(error)
      logError('project', error)
      message = `Created ${name} at ${root}, but copying it to ${providerLabel(publish.provider)} failed: ${warning}`
    }
  } else if (request?.initGit) {
    try {
      await gitInitProject(root)
      message = `Created ${name} at ${root} with a new Git repository.`
    } catch (error) {
      warning = errorMessage(error)
      logError('project', error)
      message = `Created ${name} at ${root}, but Git setup failed: ${warning}`
    }
  }

  return {
    path: root,
    tree: await scanProject(root),
    message,
    ...(warning ? { warning } : {})
  }
}
