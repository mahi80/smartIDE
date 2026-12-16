export interface GithubCreateRepoPayload {
  name: string
  private: boolean
  auto_init: boolean
}

export interface GitlabCreateProjectPayload {
  name: string
  path: string
  visibility: 'private' | 'public'
  initialize_with_readme: boolean
}

export function normalizeNewRepoName(raw: string): string {
  const name = String(raw ?? '').trim().replace(/\s+/g, '-')
  if (!name) throw new Error('Enter a name for the new repository.')
  if (name.length > 100) throw new Error('Repository names are limited to 100 characters.')
  if (name === '.' || name === '..' || !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error(
      'Use only letters, numbers, hyphens, underscores and periods in the repository name.'
    )
  }
  return name
}

export function githubCreateRepoPayload(
  rawName: string,
  isPrivate: boolean,
  autoInit = true
): GithubCreateRepoPayload {
  return {
    name: normalizeNewRepoName(rawName),
    private: Boolean(isPrivate),
    auto_init: Boolean(autoInit)
  }
}

export function gitlabCreateProjectPayload(
  rawName: string,
  isPrivate: boolean,
  initReadme = false
): GitlabCreateProjectPayload {
  const name = normalizeNewRepoName(rawName)
  return {
    name,
    path: name,
    visibility: isPrivate ? 'private' : 'public',
    initialize_with_readme: Boolean(initReadme)
  }
}
