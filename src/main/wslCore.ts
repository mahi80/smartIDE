export function toWslPath(winPath: string): string | null {
  const normalized = winPath.trim().replace(/\\/g, '/')
  if (!normalized) return null

  const unc = /^\/\/wsl\$\/([^/]+)(\/.*)?$/i.exec(normalized)
  if (unc) {
    const rest = (unc[2] ?? '/').replace(/\/+/g, '/')
    return rest.startsWith('/') ? rest : `/${rest}`
  }

  const drive = /^([A-Za-z]):(\/.*)?$/.exec(normalized)
  if (!drive) return null
  const rest = (drive[2] ?? '/').replace(/\/+/g, '/')
  const posix = `/mnt/${drive[1].toLowerCase()}${rest}`
  return posix.length > 1 ? posix.replace(/\/+$/, '') : posix
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function decodeWslOutput(output: string | Buffer): string {
  if (typeof output === 'string') return output.replace(/\uFEFF/g, '')
  const text = output.includes(0) ? output.toString('utf16le') : output.toString('utf8')
  return text.replace(/\uFEFF/g, '')
}

export function parseWslDistroList(output: string | Buffer): string[] {
  return decodeWslOutput(output)
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, '').trim())
    .filter((line) => line.length > 0)
}

export function pickDistro(distros: string[], requested: string): string | null {
  if (distros.includes(requested)) return requested
  return distros.find((name) => /ubuntu/i.test(name)) ?? distros[0] ?? null
}
