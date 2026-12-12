import os from 'node:os'

/**
 * Which IPv4 addresses a phone could plausibly reach this machine on.
 *
 * A laptop is multi-homed in ways that all look identical to
 * `os.networkInterfaces()`: WSL's vEthernet, a stopped VPN's TAP adapter,
 * Docker's bridge, a second disconnected Wi-Fi radio. Handing the phone the
 * wrong one produces a connection that hangs with no error.
 */

export interface NetCandidate {
  name: string
  address: string
  /** Lower sorts first. */
  rank: number
  reason: string
}

const VIRTUAL_NAME =
  /^(vEthernet|WSL|Loopback|Bluetooth|VirtualBox|VMware|Hyper-V|TAP-Windows|OpenVPN|Npcap|ZeroTier|Tailscale|Docker|Radmin|Hamachi)/i

/** Docker and WSL live in 172.16/12. Real LANs there exist but are rare. */
function isContainerRange(ip: string): boolean {
  const match = /^172\.(\d+)\./.exec(ip)
  if (!match) return false
  const second = Number(match[1])
  return second >= 16 && second <= 31
}

export function enumerateCandidates(): NetCandidate[] {
  const out: NetCandidate[] = []
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue

      // APIPA: the adapter has no DHCP lease. Never routable.
      if (address.address.startsWith('169.254.')) continue

      if (VIRTUAL_NAME.test(name)) continue

      if (isContainerRange(address.address)) {
        out.push({ name, address: address.address, rank: 3, reason: 'container/VM range' })
      } else if (address.address.startsWith('192.168.')) {
        out.push({ name, address: address.address, rank: 0, reason: 'home LAN' })
      } else if (address.address.startsWith('10.')) {
        out.push({ name, address: address.address, rank: 1, reason: 'private LAN' })
      } else {
        out.push({ name, address: address.address, rank: 2, reason: 'other' })
      }
    }
  }
  out.sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address))
  return out
}

/** Best guess at the address the phone should open. */
export function primaryAddress(): string | null {
  return enumerateCandidates()[0]?.address ?? null
}

export function lanAddresses(): string[] {
  return enumerateCandidates().map((candidate) => candidate.address)
}

/** Every address the certificate must cover. Loopback is for a wired USB path. */
export function certAddresses(): string[] {
  return ['127.0.0.1', ...lanAddresses()]
}
