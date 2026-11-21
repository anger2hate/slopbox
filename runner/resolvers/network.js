import {createHash} from 'node:crypto'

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
 * Resolves the box's `config.yaml` `network.egress:` switch into a normalized
 * 'on' | 'off' value. This is a *network* policy (not a guard credential table),
 * so it rides a plain env var to the guard rather than the sealed secret payload.
 * See docs/network-egress.md.
 *
 * - 'off' -> the agent may reach only the guard and `guard.api_proxy` hosts.
 * - 'on'  (default, including when the key is absent) -> today's behavior.
 *
 * Pure: takes the already-validated config object, returns 'on' | 'off'; 'off' is the only value that tightens the boundary, everything else is 'on'.
 */
export function resolveEgress(config) {
  return config?.network?.egress === 'off' ? 'off' : 'on'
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
    egress: resolveEgress(config)
  })
}
