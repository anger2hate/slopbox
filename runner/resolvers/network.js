import {createHash} from 'node:crypto'
import {isIPv4} from 'node:net'

export function proxySubnet(box) {
  const digest = createHash('sha256').update(box).digest('hex')
  const int = BigInt(`0x${digest}`)
  const byte2 = parseInt((int % 255n) + 1n) // Add 1 to exclude the 10.0.0.0/16 block
  const byte3 = parseInt((int / 255n) % 256n) // Next digit is fully weighted
  const byte4 = parseInt(8n * ((int / 255n / 256n) % 32n)) // Each subnet has 8 addresses.
  return `10.${byte2}.${byte3}.${byte4}/29`
}

/* The Linux ephemeral port range Docker picks from for unassigned host ports
 * (see /proc/sys/net/ipv4/ip_local_port_range, 32768..60999 by default). We derive
 * the box's loopback UI port deterministically from the box path so each session lands
 * on a *stable* port, fixing the stale-cookie buildup a fresh random port caused
 * (browsers key cookies by host, not port, so a new high port each session replayed
 * old 127.0.0.1 cookies until the header overflowed into 403s). */
const EPHEMERAL_MIN = 32768
const EPHEMERAL_MAX = 60999
const EPHEMERAL_SPAN = EPHEMERAL_MAX - EPHEMERAL_MIN + 1 // 28232

export function uiHostPort(box) {
  // Domain-separated so the port is independent of the subnet (same box, different salting).
  const digest = createHash('sha256').update(`ui-port:${box}`).digest('hex')
  const int = BigInt(`0x${digest}`)
  return EPHEMERAL_MIN + parseInt(int % BigInt(EPHEMERAL_SPAN))
}

const regex = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,3})/

export function guardIp(box) {
  const subnet = proxySubnet(box)
  const match = subnet.match(regex)
  const [, prefix, lastByte] = match
  return `${prefix}.${parseInt(lastByte) + 2}`
}

export function agentIp(box) {
  const subnet = proxySubnet(box)
  const match = subnet.match(regex)
  const [, prefix, lastByte] = match
  return `${prefix}.${parseInt(lastByte) + 3}`
}

/*
 * Resolves the box's `local.yaml` `network.egress:` switch into a normalized
 * 'on' | 'off' value. This is a *network* policy (not a guard credential table),
 * so it rides a plain env var to the guard rather than the sealed secret payload.
 * See docs/network-egress.md.
 *
 * - 'off' (default, including when the key is absent) -> the agent may reach
 *   only the guard and `api_proxy` hosts.
 * - 'on'  -> unrestricted egress (today's opt-in legacy behavior).
 *
 * Fail closed: only an explicit 'on' opens the boundary; absent or any other
 * value is 'off'.
 */
export function resolveEgress(config) {
  return config?.network?.egress === 'on' ? 'on' : 'off'
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

// Normalize one DNS hostname or reject syntax that v1 deliberately does not support.
export function normalizeAllowlistHost(value, index = 0) {
  const label = `network.allowlist[${index}].host`
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${label} must be a DNS hostname or one IPv4 address`)
  }
  if (value.includes(':')) throw new TypeError(`${label} does not support IPv6 or port shorthand`)
  if (value.includes('/')) throw new TypeError(`${label} does not support CIDRs, schemes, or paths`)

  const host = value.toLowerCase().replace(/\.$/, '')
  if (isIPv4(host)) return host
  if (/^[\d.]+$/.test(host)) throw new TypeError(`${label} must be one complete, valid IPv4 address`)
  if (host.length > 253 || !host.split('.').every((part) => DNS_LABEL.test(part))) {
    throw new TypeError(`${label} must be a valid DNS hostname without wildcards`)
  }
  return host
}

// Validate and deeply freeze the host/integer-port contract carried to the guard.
export function resolveAllowlist(config) {
  const raw = config?.network?.allowlist
  if (raw === undefined) return Object.freeze([])
  if (!Array.isArray(raw)) throw new TypeError('network.allowlist must be an array')

  const records = raw.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TypeError(`network.allowlist[${index}] must be an object`)
    }
    const host = normalizeAllowlistHost(entry.host, index)
    const label = `network.allowlist[${index}].ports`
    if (!Array.isArray(entry.ports) || entry.ports.length === 0) {
      throw new TypeError(`${label} must be a non-empty array`)
    }
    if (new Set(entry.ports).size !== entry.ports.length) {
      throw new TypeError(`${label} must contain unique ports`)
    }
    for (const port of entry.ports) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new TypeError(`${label} must contain integer TCP ports between 1 and 65535`)
      }
      if (port === 53) throw new TypeError(`${label} forbids port 53; DNS remains guard-only`)
      if (isIPv4(host) && (port === 80 || port === 443)) {
        throw new TypeError(`network.allowlist[${index}] requires a hostname for ports 80 and 443`)
      }
    }
    const ports = Object.freeze([...entry.ports].sort((a, b) => a - b))
    return Object.freeze({host, ports})
  })
  return Object.freeze(records)
}

/*
 * Assembles `box.network` — sandbox network facts: the derived `/29` subnet, the
 * guard/agent static IPs, and the `egress` network policy (consolidated here from
 * the former `egress.js`, now merged into `network.js`).
 */
export function resolveNetwork(host, config) {
  return Object.freeze({
    subnet: proxySubnet(host.path),
    guard_ip: guardIp(host.path),
    agent_ip: agentIp(host.path),
    egress: resolveEgress(config),
    allowlist: resolveAllowlist(config)
  })
}
