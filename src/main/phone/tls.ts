import forge from 'node-forge'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { certAddresses } from './interfaces'

/**
 * Local CA and IP-SAN leaf certificate.
 *
 * The phone browser only allows secure-context features (clipboard, wake lock)
 * on HTTPS, and Chrome refuses a WebSocket to an origin it cannot trust. Two
 * details are easy to get wrong and fail silently:
 *  - The address must be an iPAddress SAN entry (type 7), not a dNSName.
 *    Chrome ignores CN entirely and matches only SAN.
 *  - RSA-2048, not EC. Android's user-store installer is not reliably verified
 *    with EC CAs; RSA is accepted everywhere.
 *
 * Pure JavaScript on purpose: no OpenSSL or compiler on the target machine.
 */

const KEY_BITS = 2048
const LEAF_DAYS = 397
const CA_DAYS = 3650

export interface CertBundle {
  caPem: string
  certPem: string
  keyPem: string
  addresses: string[]
}

function serial(): string {
  // Leading 00 keeps the integer positive; a set high bit reads as negative.
  return '00' + forge.util.bytesToHex(forge.random.getBytesSync(16))
}

function validity(days: number): { notBefore: Date; notAfter: Date } {
  // Backdate an hour: a phone with a slightly fast clock otherwise rejects a
  // certificate minted seconds ago as not-yet-valid.
  const notBefore = new Date(Date.now() - 3_600_000)
  const notAfter = new Date(notBefore.getTime() + days * 86_400_000)
  return { notBefore, notAfter }
}

function createCA(): { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } {
  const keys = forge.pki.rsa.generateKeyPair(KEY_BITS)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = serial()
  Object.assign(cert.validity, validity(CA_DAYS))

  const attrs = [
    { name: 'commonName', value: 'SmartIDE Local CA' },
    { name: 'organizationName', value: 'SmartIDE' }
  ]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' }
  ])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  return { cert, key: keys.privateKey }
}

function createLeaf(
  ca: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey },
  ips: string[]
): { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } {
  const keys = forge.pki.rsa.generateKeyPair(KEY_BITS)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = serial()
  Object.assign(cert.validity, validity(LEAF_DAYS))

  cert.setSubject([
    { name: 'commonName', value: ips.find((ip) => ip !== '127.0.0.1') ?? 'localhost' }
  ])
  cert.setIssuer(ca.cert.subject.attributes)
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      // type 7 = iPAddress. Using type 2 (dNSName) silently fails to match.
      altNames: [...ips.map((ip) => ({ type: 7, ip })), { type: 2, value: 'localhost' }]
    },
    { name: 'subjectKeyIdentifier' }
  ])
  cert.sign(ca.key, forge.md.sha256.create())
  return { cert, key: keys.privateKey }
}

/**
 * The CA is cached so the phone installs it once. The leaf is regenerated
 * whenever the machine's address set changes, which happens on every network
 * switch and would otherwise leave a cert that no longer matches the QR URL.
 */
export function ensureCerts(certDir: string): CertBundle {
  mkdirSync(certDir, { recursive: true })
  const path = (file: string): string => join(certDir, file)
  const ips = certAddresses()

  let ca: { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey }
  if (existsSync(path('ca.crt')) && existsSync(path('ca.key'))) {
    ca = {
      cert: forge.pki.certificateFromPem(readFileSync(path('ca.crt'), 'utf8')),
      key: forge.pki.privateKeyFromPem(readFileSync(path('ca.key'), 'utf8')) as forge.pki.rsa.PrivateKey
    }
  } else {
    ca = createCA()
    writeFileSync(path('ca.crt'), forge.pki.certificateToPem(ca.cert), { mode: 0o600 })
    writeFileSync(path('ca.key'), forge.pki.privateKeyToPem(ca.key), { mode: 0o600 })
  }

  const stamp = ips.join(',')
  const stale =
    !existsSync(path('server.crt')) ||
    !existsSync(path('.ips')) ||
    readFileSync(path('.ips'), 'utf8') !== stamp

  if (stale) {
    const leaf = createLeaf(ca, ips)
    writeFileSync(path('server.crt'), forge.pki.certificateToPem(leaf.cert))
    writeFileSync(path('server.key'), forge.pki.privateKeyToPem(leaf.key), { mode: 0o600 })
    writeFileSync(path('.ips'), stamp)
  }

  return {
    caPem: readFileSync(path('ca.crt'), 'utf8'),
    certPem: readFileSync(path('server.crt'), 'utf8'),
    keyPem: readFileSync(path('server.key'), 'utf8'),
    addresses: ips
  }
}
