import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { hostname, homedir } from 'node:os'
import { join } from 'node:path'
import { machineHash } from './licenseCore.ts'

let machineHexCache: string | null = null

function readText(path: string): string {
  try {
    if (!existsSync(path)) return ''
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

export function readRawMachineId(): string {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'reg',
        ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', windowsHide: true, timeout: 4000 }
      )
      const match = out.match(/MachineGuid\s+REG_SZ\s+([\w-]+)/i)
      if (match) return match[1]
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 4000
      })
      const uuid = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
      if (uuid) return uuid[1]
      const serial = out.match(/"IOPlatformSerialNumber"\s*=\s*"([^"]+)"/)
      if (serial) return serial[1]
    } else {
      for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        const value = readText(path)
        if (value) return value
      }
      const productUuid = readText('/sys/class/dmi/id/product_uuid')
      if (productUuid) return productUuid.toLowerCase()
    }
  } catch {
    // fall through to the hostname fingerprint
  }
  return `${hostname()}:${process.platform}:${process.arch}`
}

export function machineHex(): string {
  if (!machineHexCache) machineHexCache = machineHash(readRawMachineId())
  return machineHexCache
}

// Plaintext state anchors the desktop app writes; the cloud daemon cannot
// open the DPAPI-encrypted copy in the app's userData folder.
export function daemonAnchorPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const explicit = env.SMARTIDE_LICENSE_FILE?.trim()
  if (explicit) return [explicit]
  const home = homedir()
  const paths = [join(home, '.smartide-license.json')]
  if (process.platform === 'win32') {
    const appData = env.APPDATA?.trim()
    if (appData) paths.push(join(appData, '.smartide-license.json'))
  } else if (process.platform === 'darwin') {
    paths.push(join(home, 'Library', 'Application Support', '.smartide-license.json'))
  } else {
    const config = env.XDG_CONFIG_HOME?.trim() || join(home, '.config')
    paths.push(join(config, '.smartide-license.json'))
  }
  return paths
}
