export function normalizeNewProjectName(raw: string): string {
  const name = String(raw ?? '').trim()
  if (!name) throw new Error('Enter a name for the new project.')
  if (name.length > 100) throw new Error('Project names are limited to 100 characters.')
  if (name === '.' || name === '..' || !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error(
      'Use only letters, numbers, hyphens, underscores and periods in the project name.'
    )
  }
  return name
}

export function projectReadme(name: string): string {
  return `# ${name}\n`
}
