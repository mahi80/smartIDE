import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A stand-in for cloudflared: prints a quick-tunnel URL like the real binary
 * and writes the local port it was asked to expose, so the guest can connect
 * straight to the host over loopback.
 */
export function fakeCloudflared(): { binary: string; portFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'smartide-e2e-cf-'))
  const portFile = join(dir, 'port')
  if (process.platform === 'win32') {
    const script = join(dir, 'fake-cloudflared.mjs')
    writeFileSync(
      script,
      [
        "import { writeFileSync } from 'node:fs'",
        "import { argv } from 'node:process'",
        'const portFile = argv[2]',
        'for (const arg of argv.slice(3)) {',
        '  const match = /^http:\\/\\/127\\.0\\.0\\.1:(\\d+)$/.exec(arg)',
        '  if (match) writeFileSync(portFile, match[1])',
        '}',
        "process.stderr.write('INF |  https://e2e-tunnel.trycloudflare.com  |\\n')",
        "process.stdout.on('error', () => process.exit(0))",
        "process.stderr.on('error', () => process.exit(0))",
        "setInterval(() => { try { process.stderr.write(' ') } catch { process.exit(0) } }, 500)",
        ''
      ].join('\n')
    )
    const binary = join(dir, 'cloudflared.cmd')
    writeFileSync(binary, ['@echo off', `node "${script}" "${portFile}" %*`, ''].join('\r\n'))
    return { binary, portFile }
  }
  const binary = join(dir, 'cloudflared')
  writeFileSync(
    binary,
    [
      '#!/bin/bash',
      'for arg in "$@"; do case "$arg" in http://127.0.0.1:*) echo "${arg##*:}" > ' + JSON.stringify(portFile) + ';; esac; done',
      'echo "INF |  https://e2e-tunnel.trycloudflare.com  |" >&2',
      'exec sleep 3600',
      ''
    ].join('\n')
  )
  chmodSync(binary, 0o755)
  return { binary, portFile }
}
