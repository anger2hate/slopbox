/*
 * DNS forwarder/logger: the agent is pointed here (compose `dns:`) so the guard observes
 * every domain it resolves. It returns real answers (it's a forwarder, not a hijacker).
 */

import dns2 from 'dns2'
import {Resolver} from 'node:dns/promises'
import {isIPv4} from 'node:net'

import {emit} from '../util/logger.js'

// Forward upstream to Docker embedded DNS (127.0.0.11) so compose-service names keep resolving.
const UPSTREAM = process.env.DNS_UPSTREAM || '127.0.0.11'
const PORT = Number(process.env.DNS_PORT || 53)

const resolver = new Resolver()
resolver.setServers([UPSTREAM])

function log(fields) {
  emit('dns', fields)
}

// TYPE is name->number (e.g. A: 1); build the reverse map for readable qtypes in logs.
const TYPE_BY_VALUE = Object.entries(dns2.Packet.TYPE).reduce((acc, [name, value]) => {
  acc[value] = name
  return acc
}, {})

async function resolve(domain, type) {
  const lowered = String(domain).toLowerCase()
  try {
    switch (type) {
      case dns2.Packet.TYPE.A:
        return await resolver.resolve4(lowered, {ttl: true})
      case dns2.Packet.TYPE.AAAA:
        return await resolver.resolve6(lowered, {ttl: true})
      case dns2.Packet.TYPE.CNAME:
        return await resolver.resolveCname(lowered)
      case dns2.Packet.TYPE.MX:
        return await resolver.resolveMx(lowered)
      case dns2.Packet.TYPE.TXT:
        return await resolver.resolveTxt(lowered)
      case dns2.Packet.TYPE.NS:
        return await resolver.resolveNs(lowered)
      case dns2.Packet.TYPE.SRV:
        return await resolver.resolveSrv(lowered)
      default:
        return []
    }
  } catch {
    // NXDOMAIN / no records: return empty so the client gets a clean negative answer.
    return []
  }
}

function toAnswers(domain, type, records) {
  if (type === dns2.Packet.TYPE.TXT) {
    return records.map((chunks) => ({
      name: domain,
      type,
      class: dns2.Packet.CLASS.IN,
      ttl: 60,
      data: Array.isArray(chunks) ? chunks.map(String).join('') : String(chunks)
    }))
  }
  if (type === dns2.Packet.TYPE.MX) {
    return records.map((r) => ({
      name: domain,
      type,
      class: dns2.Packet.CLASS.IN,
      ttl: r.ttl ?? 60,
      exchange: r.exchange,
      priority: r.priority
    }))
  }
  if (type === dns2.Packet.TYPE.SRV) {
    return records.map((r) => ({
      name: domain,
      type,
      class: dns2.Packet.CLASS.IN,
      ttl: 60,
      target: r.name,
      port: r.port,
      priority: r.priority,
      weight: r.weight
    }))
  }
  if (type === dns2.Packet.TYPE.NS) {
    return records.map((r) => ({
      name: domain,
      type,
      class: dns2.Packet.CLASS.IN,
      ttl: 60,
      ns: r
    }))
  }
  if (type === dns2.Packet.TYPE.CNAME) {
    return records.map((r) => ({
      name: domain,
      type,
      class: dns2.Packet.CLASS.IN,
      ttl: 60,
      domain: r
    }))
  }
  // A / AAAA
  return records.map((r) => ({
    name: domain,
    type,
    class: dns2.Packet.CLASS.IN,
    ttl: r.ttl ?? 60,
    address: typeof r === 'string' ? r : r.address
  }))
}

/* Pure allowlist predicate (exported for tests): given the resolved api_proxy hostnames and a
   queried domain, decide whether the domain may be resolved. In 'off' mode only allowlisted
   origins (exact hostname or a subdomain) are permitted, so DNS cannot be used to resolve (or
   exfiltrate to) arbitrary public domains. 'on' mode permits everything. */
export function isAllowedDomain(domain, allowlist = []) {
  const lowered = String(domain).toLowerCase().replace(/\.$/, '')
  for (const host of allowlist) {
    const allow = String(host).toLowerCase().replace(/\.$/, '')
    if (lowered === allow || lowered.endsWith(`.${allow}`)) return true
  }
  return false
}

// Exact-only companion for network.allowlist; api_proxy's subdomain matching stays separate.
export function isAllowedNetworkDomain(domain, entries = []) {
  const lowered = String(domain).toLowerCase().replace(/\.$/, '')
  return entries.some((entry) => {
    const host = String(entry.host).toLowerCase().replace(/\.$/, '')
    return !isIPv4(host) && lowered === host
  })
}

/* Start the DNS forwarder. `allowlist` is the api_proxy hostname set; `networkAllowlist`
   contributes exact network hostnames. In 'off' mode lookups for non-allowed domains are
   REFUSED, closing the DNS exfiltration channel. */
export function startDnsServer({allowlist = [], networkAllowlist = [], egressMode = 'off'} = {}) {
  const server = dns2.createServer({
    udp: true,
    tcp: true,
    handle: async (request, send, rinfo) => {
      const [question] = request.questions
      if (!question) {
        const empty = dns2.Packet.createResponseFromRequest(request)
        empty.header.rcode = dns2.Packet.RCODE.FORMERR
        return send(empty)
      }

      const domain = question.name
      const qtype = question.type
      const qtypeName = TYPE_BY_VALUE[qtype] || String(qtype)

      const response = dns2.Packet.createResponseFromRequest(request)
      response.header.qr = 1
      response.header.ra = 1

      const allowed = isAllowedDomain(domain, allowlist) ||
        isAllowedNetworkDomain(domain, networkAllowlist)
      if (egressMode === 'off' && !allowed) {
        // Egress off + not allowlisted: REFUSE — closes the DNS channel for resolution/exfil.
        response.header.rcode = dns2.Packet.RCODE.REFUSED
        log({event: 'dns-refused', domain, qtype: qtypeName, client: rinfo.address, reason: 'egress off, not allowlisted'})
        return send(response)
      }

      response.header.rcode = dns2.Packet.RCODE.NOERROR

      const records = await resolve(domain, qtype)
      response.answers = toAnswers(domain, qtype, records)

      log({
        event: 'dns',
        domain,
        qtype: qtypeName,
        client: rinfo.address,
        answers: response.answers.map((a) => a.address ?? a.domain ?? a.exchange ?? a.target ?? a.ns ?? a.data ?? null)
      })

      send(response)
    }
  })

  server.on('listening', () => {
    log({event: 'dns-listen', upstream: UPSTREAM, port: PORT, egressMode})
  })

  server.on('error', (err) => {
    // Non-fatal: e.g. EADDRINUSE if the host resolver already owns 53.
    console.error(JSON.stringify({event: 'dns-error', message: err.message}))
  })

  server.listen({
    udp: {port: PORT, address: '0.0.0.0'},
    tcp: {port: PORT, address: '0.0.0.0'}
  })

  return server
}
