export interface GithubCreateRepoPayload {
  name: string
  private: boolean
  auto_init: true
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
  isPrivate: boolean
): GithubCreateRepoPayload {
  return {
    name: normalizeNewRepoName(rawName),
    private: Boolean(isPrivate),
    auto_init: true
  }
}
