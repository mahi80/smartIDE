import http from 'node:http'
import https from 'node:https'
import type { Duplex } from 'node:stream'
import { randomBytes } from 'node:crypto'
import type { PhoneHub } from './hub'
import { SESSION_COOKIE, type PairingStore } from './pairing'
import { ensureCerts } from './tls'
import { lanAddresses, primaryAddress } from './interfaces'
import { phonePage } from './page'

/**
 * The LAN server.
 *
 * Binds to explicit addresses, never 0.0.0.0. On a laptop with WSL, Docker and
 * a VPN adapter, 0.0.0.0 exposes the app on interfaces you never intended and
 * gives no way to know which ones. Listing them explicitly means the set of
 * things reachable from outside is exactly the set shown in Settings.
 */

/** 18443 first: everything below 18000 collides with WSL/Docker relays. */
const PORT_LADDER = [18443, 18444, 28443, 38443, 41443]
/** Plain HTTP, CA download only. Needed BEFORE the phone can trust HTTPS. */
export const CA_PORT = 18080

const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "connect-src 'self' wss:; img-src data:; base-uri 'none'; form-action 'none'"

export interface ServerHandle {
  port: number
  addresses: string[]
  caPort: number | null
  close(): Promise<void>
}

export interface ServerOptions {
  certDir: string
  pairing: PairingStore
  hub: PhoneHub
  onLog?(line: string): void
}

function listen(server: http.Server | https.Server, port: number, address: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => reject(error)
    server.once('error', onError)
    server.listen(port, address, () => {
      server.off('error', onError)
      resolve()
    })
  })
}

export async function startServer(options: ServerOptions): Promise<ServerHandle> {
  const { certDir, pairing, hub, onLog } = options
  const certs = ensureCerts(certDir)
  const log = (line: string): void => onLog?.(line)

  const bindAddresses = ['127.0.0.1', ...lanAddresses()].filter(
    (address, index, all) => all.indexOf(address) === index
  )
  const originsFor = (port: number): string[] =>
    bindAddresses.map((address) => `https://${address}:${port}`)

  const handler =
    (port: number) =>
    async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
      res.setHeader('x-content-type-options', 'nosniff')
      res.setHeader('x-frame-options', 'DENY')
      res.setHeader('referrer-policy', 'no-referrer')
      res.setHeader('cache-control', 'no-store')

      let pathname = '/'
      let url: URL
      try {
        url = new URL(req.url ?? '/', `https://${req.headers.host ?? 'localhost'}`)
        pathname = url.pathname
      } catch {
        res.writeHead(400).end('bad request')
        return
      }

      if (pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, port }))
        return
      }

      if (pathname === '/ca.crt') {
        res.writeHead(200, {
          'content-type': 'application/x-x509-ca-cert',
          'content-disposition': 'attachment; filename="smartide-ca.crt"'
        })
        res.end(certs.caPem)
        return
      }

      if (pathname === '/session') {
        const session = pairing.validate(cookieValue(req.headers.cookie, SESSION_COOKIE))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ paired: Boolean(session) }))
        return
      }

      if (pathname === '/pair' && req.method === 'POST') {
        const origin = req.headers.origin
        if (origin && !originsFor(port).includes(origin)) {
          res.writeHead(403, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, reason: 'origin' }))
          return
        }

        const body = await readBody(req)
        let token = ''
        try {
          token = String(JSON.parse(body).token ?? '')
        } catch {
          // fall through to the empty-token rejection
        }
        const address = req.socket.remoteAddress ?? 'unknown'
        const result = pairing.redeem(token.slice(0, 256), address)
        if (!result.ok) {
          log(`pair rejected from ${address}: ${result.reason}`)
          res.writeHead(result.reason === 'rate_limited' ? 429 : 401, {
            'content-type': 'application/json'
          })
          res.end(JSON.stringify({ ok: false, reason: result.reason }))
          return
        }
        log(`phone paired from ${address}`)
        res.writeHead(200, {
          'content-type': 'application/json',
          // __Host- forces Secure + Path=/ + no Domain, so a sibling host
          // cannot plant the cookie. HttpOnly hides it from scripts;
          // SameSite=Strict blocks cross-site sends.
          'set-cookie': `${SESSION_COOKIE}=${result.sid}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200`
        })
        res.end(JSON.stringify({ ok: true }))
        return
      }

      if (pathname === '/' || pathname === '/index.html') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405).end('method not allowed')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PAGE_CSP })
        res.end(req.method === 'HEAD' ? undefined : phonePage())
        return
      }

      if (pathname === '/pair') {
        res.writeHead(405, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, reason: 'method' }))
        return
      }

      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    }

  let port = 0
  let servers: https.Server[] = []
  let lastError: unknown = null

  for (const candidate of PORT_LADDER) {
    servers = []
    try {
      for (const address of bindAddresses) {
        const server = https.createServer(
          { cert: certs.certPem, key: certs.keyPem },
          handler(candidate)
        )
        server.on('upgrade', (req, socket, head) => {
          hub.handleUpgrade(req, socket as Duplex, head, originsFor(candidate))
        })
        await listen(server, candidate, address)
        servers.push(server)
      }
      port = candidate
      break
    } catch (error) {
      lastError = error
      await Promise.all(
        servers.map(
          (server) => new Promise<void>((resolve) => server.close(() => resolve()))
        )
      )
    }
  }

  if (!port) {
    throw new Error(
      `could not bind any port in ${PORT_LADDER.join(', ')}: ${String(lastError)}`
    )
  }

  // Plain-HTTP CA download. Serves one file and an install note, nothing else:
  // it exists solely so the phone can obtain trust before HTTPS can work.
  const caServer = http.createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('cache-control', 'no-store')
    if ((req.url ?? '').startsWith('/ca.crt')) {
      res.writeHead(200, {
        'content-type': 'application/x-x509-ca-cert',
        'content-disposition': 'attachment; filename="smartide-ca.crt"'
      })
      res.end(certs.caPem)
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(caInstallPage(primaryAddress() ?? '127.0.0.1', port))
  })

  const primary = primaryAddress()
  let caPort: number | null = null
  if (primary) {
    try {
      await listen(caServer, CA_PORT, primary)
      caPort = CA_PORT
    } catch {
      log(`CA download port ${CA_PORT} unavailable; the HTTPS page still serves /ca.crt`)
    }
  }

  log(
    `phone bridge on ${bindAddresses.map((address) => `https://${address}:${port}`).join('  ')}`
  )

  let closed = false
  return {
    port,
    addresses: bindAddresses,
    caPort,
    close: async () => {
      if (closed) return
      closed = true
      await Promise.all([
        ...servers.map(
          (server) => new Promise<void>((resolve) => server.close(() => resolve()))
        ),
        new Promise<void>((resolve) => {
          if (!caPort) return resolve()
          caServer.close(() => resolve())
        })
      ])
    }
  }
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    if (part.slice(0, index).trim() !== name) continue
    const value = part.slice(index + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return undefined
}

function readBody(req: http.IncomingMessage): Promise<string> {  return new Promise((resolve) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
      // A pairing request is a few dozen bytes. Anything larger is an attack
      // or a bug, and either way must not be buffered.
      if (body.length > 4096) req.destroy()
    })
    req.on('end', () => resolve(body))
    req.on('error', () => resolve(''))
  })
}

function caInstallPage(ip: string, httpsPort: number): string {
  // A random marker keeps the page from being cached by an old browser.
  const nonce = randomBytes(4).toString('hex')
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SmartIDE certificate</title>
<style>
body{font:16px/1.6 system-ui,sans-serif;padding:1.5rem;max-width:34rem;margin:auto;color-scheme:light dark}
a.b{display:block;padding:1rem;background:#2563eb;color:#fff;text-decoration:none;border-radius:.6rem;text-align:center;font-weight:600;margin:1.25rem 0}
ol{padding-left:1.2rem}code{background:#8883;padding:.1rem .3rem;border-radius:.25rem}
</style></head><body>
<h2>Install the SmartIDE certificate</h2>
<p>Your phone must trust this laptop's local certificate before the mirror page can connect.</p>
<a class="b" href="/ca.crt?${nonce}">Download certificate</a>
<h3>Android</h3>
<ol>
<li>Open <b>Settings → Security &amp; privacy → More security settings → Encryption &amp; credentials → Install a certificate → CA certificate</b></li>
<li>Choose the downloaded file and accept the warning</li>
</ol>
<p>Android requires a screen lock to be set, or it refuses the install.</p>
<h3>iPhone / iPad</h3>
<ol>
<li>Allow the download, then open <b>Settings → Profile Downloaded</b> and install it</li>
<li>Open <b>Settings → General → About → Certificate Trust Settings</b> and enable full trust for <b>SmartIDE Local CA</b></li>
</ol>
<h3>Then</h3>
<p>Open <code>https://${ip}:${httpsPort}/</code> and scan the pairing code from SmartIDE Settings. If you already scanned a code, show a fresh one — each code is single-use.</p>
</body></html>`
}
