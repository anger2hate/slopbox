import {lookup as dnsLookup} from 'node:dns/promises'
import {isIPv4} from 'node:net'

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function normalizeHost(value, index) {
  const label = `network allowlist entry ${index} host`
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

// Validate a normalized record again at the security boundary instead of trusting env JSON.
function normalizeEntry(entry, index) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new TypeError(`network allowlist entry ${index} must be an object`)
  }
  if (Object.keys(entry).some((key) => key !== 'host' && key !== 'ports')) {
    throw new TypeError(`network allowlist entry ${index} has unsupported properties`)
  }
  const host = normalizeHost(entry.host, index)
  if (!Array.isArray(entry.ports) || entry.ports.length === 0) {
    throw new TypeError(`network allowlist entry ${index} ports must be non-empty`)
  }
  if (new Set(entry.ports).size !== entry.ports.length) {
    throw new TypeError(`network allowlist entry ${index} ports must be unique`)
  }
  for (const port of entry.ports) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError(`network allowlist entry ${index} has an invalid TCP port`)
    }
    if (port === 53) throw new TypeError(`network allowlist entry ${index} forbids port 53`)
    if (isIPv4(host) && (port === 80 || port === 443)) {
      throw new TypeError(`network allowlist entry ${index} requires a hostname for ports 80 and 443`)
    }
  }
  return Object.freeze({host, ports: Object.freeze([...entry.ports].sort((a, b) => a - b))})
}

// Parse the compact JSON from Compose, or validate an already-decoded policy in tests.
export function loadNetworkAllowlist(raw = process.env.SLOPBOX_ALLOWLIST) {
  if (raw === undefined) return Object.freeze([])
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch (err) {
      const wrapped = new TypeError(`SLOPBOX_ALLOWLIST is not valid JSON: ${err.message}`)
      wrapped.cause = err
      throw wrapped
    }
  }
  if (!Array.isArray(value)) throw new TypeError('SLOPBOX_ALLOWLIST must encode an array')
  return Object.freeze(value.map(normalizeEntry))
}

// Build a case-insensitive exact-host lookup with one port set per hostname.
export function buildNetworkLookup(entries) {
  const lookup = new Map()
  for (const entry of entries ?? []) {
    const host = String(entry.host).toLowerCase().replace(/\.$/, '')
    if (!lookup.has(host)) lookup.set(host, new Set())
    const ports = lookup.get(host)
    for (const port of entry.ports) ports.add(port)
  }
  return lookup
}

// Network entries never inherit api_proxy's subdomain behavior.
export function allowsHostPort(hostname, port, lookup) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '')
  return lookup?.get(host)?.has(Number(port)) ?? false
}

export function isBlockedIpv4(address) {
  if (!isIPv4(address)) return true
  const [a, b] = address.split('.').map(Number)
  return a === 0 || a === 127 || (a === 169 && b === 254)
}

async function defaultLookup4(host) {
  return await dnsLookup(host, {family: 4, all: true, verbatim: true})
}

// Resolve every A answer now. An empty answer is a startup/connection failure, never an allow-all.
export async function resolveHostIpv4(host, {lookup4 = defaultLookup4} = {}) {
  if (isIPv4(host)) return Object.freeze([host])
  let answers
  try {
    answers = await lookup4(host)
  } catch (err) {
    const wrapped = new Error(`network allowlist host "${host}" has no IPv4 answer: ${err.message}`)
    wrapped.cause = err
    throw wrapped
  }
  const addresses = [...new Set((answers ?? []).map((answer) => answer.address).filter(isIPv4))]
  if (addresses.length === 0) throw new Error(`network allowlist host "${host}" has no IPv4 answer`)
  return Object.freeze(addresses)
}

// Return one unblocked address for a fresh guard-originated Layer-7 connection.
export async function resolveDialAddress(host, dependencies) {
  const addresses = await resolveHostIpv4(host, dependencies)
  const address = addresses.find((candidate) => !isBlockedIpv4(candidate))
  if (!address) {
    throw new Error(`network allowlist host "${host}" resolves only to blocklisted IPv4 addresses`)
  }
  return address
}

/* Resolve all hostnames at guard startup (including 80/443-only entries), then expand custom
 * ports into every returned IPv4 destination. Those A answers remain fixed until restart. */
export async function resolveLayer3Destinations(entries, dependencies = {}) {
  const addresses = new Map()
  for (const entry of entries) {
    if (addresses.has(entry.host)) continue
    addresses.set(entry.host, await resolveHostIpv4(entry.host, dependencies))
  }

  const destinations = []
  for (const entry of entries) {
    for (const port of entry.ports) {
      if (port === 80 || port === 443) continue
      for (const address of addresses.get(entry.host)) {
        destinations.push(Object.freeze({host: entry.host, address, port}))
      }
    }
  }
  return Object.freeze(destinations)
}

/* Generate the complete off-mode tail. The caller installs it only after the existing
 * destination blocklist and DNS DROP rules, preserving their precedence over these ACCEPTs. */
export function layer3Rules(destinations, internalIf, egressIf) {
  if (!internalIf || !egressIf) throw new TypeError('both internal and egress interfaces are required')
  const rules = []
  const seen = new Set()
  for (const {address, port} of destinations) {
    const key = `${address}:${port}`
    if (seen.has(key)) continue
    seen.add(key)
    rules.push([
      '-A', 'FORWARD', '-i', internalIf, '-o', egressIf,
      '-p', 'tcp', '-d', address, '--dport', String(port), '-j', 'ACCEPT'
    ])
  }
  if (rules.length > 0) {
    rules.push([
      '-A', 'FORWARD', '-i', egressIf, '-o', internalIf,
      '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT'
    ])
  }
  rules.push(['-A', 'FORWARD', '-i', internalIf, '-j', 'REJECT'])
  return rules
}
