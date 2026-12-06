import {describe, expect, it} from 'vitest'

import {
  proxySubnet,
  guardIp,
  agentIp,
  uiHostPort,
  resolveAllowlist,
  resolveNetwork
} from '#runner/resolvers/network.js'

// Splits "10.a.b.c/29" into its numeric octets and the prefix length.
function parse(subnet) {
  const [, a, b, c, d, prefix] = subnet.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/)
  return [a, b, c, d, prefix].map(Number)
}

describe('proxySubnet', () => {
  it('is deterministic for the same box path', () => {
    expect(proxySubnet('/data')).toBe(proxySubnet('/data'))
  })

  it('derives distinct subnets for distinct box paths', () => {
    expect(proxySubnet('/data')).not.toBe(proxySubnet('/other'))
  })

  it('spreads subnets across 10.0.0.0/8 as /29s and stays in RFC1918 space', () => {
    for (const box of ['/data', '/home/u/repo', '/var/lib/box', '/tmp/x', '/srv/www']) {
      const subnet = proxySubnet(box)
      expect(subnet).toMatch(/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}\/29$/)
      const [a, b, c, d, prefix] = parse(subnet)
      expect(a).toBe(10)
      // b starts at 1 so the 10.0.0.0/16 block is excluded.
      expect(b).toBeGreaterThanOrEqual(1)
      expect(b).toBeLessThanOrEqual(255)
      expect(c).toBeGreaterThanOrEqual(0)
      expect(c).toBeLessThanOrEqual(255)
      // Each /29 subnet starts on an 8-address boundary (0, 8, 16, …, 248).
      expect(d % 8).toBe(0)
      expect(d).toBeLessThanOrEqual(248)
      expect(prefix).toBe(29)
      // Never 10.0.0.0/29 (the 10.0.0.0/16 block is excluded by construction).
      expect(subnet).not.toBe('10.0.0.0/29')
    }
  })

  it('collisions stay rare for a modest box population', () => {
    // b spans 255 values, c 256 — 50 paths almost never collide; this locks the intended sparsity.
    const seen = new Set()
    for (let i = 0; i < 50; i++) {
      seen.add(proxySubnet(`/box-${i}`))
    }
    expect(seen.size).toBe(50)
  })
})

describe('uiHostPort', () => {
  it('is deterministic for the same box path', () => {
    expect(uiHostPort('/data')).toBe(uiHostPort('/data'))
  })

  it('derives ports inside the Linux ephemeral range', () => {
    for (const box of ['/data', '/home/u/repo', '/var/lib/box', '/tmp/x', '/srv/www']) {
      const port = uiHostPort(box)
      expect(Number.isInteger(port)).toBe(true)
      expect(port).toBeGreaterThanOrEqual(32768)
      expect(port).toBeLessThanOrEqual(60999)
    }
  })

  it('keeps the port independent of the subnet-derived values', () => {
    // uiHostPort is salted separately, so it does not leak the subnet's digest slices.
    expect(String(uiHostPort('/data'))).not.toBe(String(parse(proxySubnet('/data'))[1]))
  })
})

describe('guardIp', () => {
  it('is two hosts above the subnet base (network is .base, bridge gateway is .base+1)', () => {
    const [, b, c, base] = parse(proxySubnet('/data'))
    expect(guardIp('/data')).toBe(`10.${b}.${c}.${base + 2}`)
  })
})

describe('network allowlist resolution', () => {
  it('defaults to a frozen empty list', () => {
    expect(resolveAllowlist({})).toEqual([])
    expect(Object.isFrozen(resolveAllowlist({}))).toBe(true)
  })

  it('normalizes case/root dots and ports into deeply frozen records without mutating input', () => {
    const raw = {network: {allowlist: [{host: 'Registry.EXAMPLE.', ports: [8443, 443]}]}}
    const entries = resolveAllowlist(raw)
    expect(entries).toEqual([{host: 'registry.example', ports: [443, 8443]}])
    expect(Object.isFrozen(entries[0])).toBe(true)
    expect(Object.isFrozen(entries[0].ports)).toBe(true)
    expect(raw.network.allowlist[0]).toEqual({host: 'Registry.EXAMPLE.', ports: [8443, 443]})
  })

  it('accepts one IPv4 address and a hostname on custom ports', () => {
    expect(resolveAllowlist({network: {allowlist: [
      {host: '172.17.0.1', ports: [8000]},
      {host: 'registry.npmjs.org', ports: [443]}
    ]}})).toEqual([
      {host: '172.17.0.1', ports: [8000]},
      {host: 'registry.npmjs.org', ports: [443]}
    ])
  })

  it('rejects missing and malformed hosts', () => {
    for (const host of [undefined, '', '10.0.0.0/8', '::1', '2001:db8::1', 'https://example.com', '*.example.com', 'bad..host', '999.1.1.1', '127.1']) {
      const config = {network: {allowlist: [{host, ports: [8000]}]}}
      expect(() => resolveAllowlist(config), String(host)).toThrow()
    }
  })

  it('rejects missing, empty, duplicate, non-integer, out-of-range, and DNS ports', () => {
    for (const ports of [undefined, [], [80, 80], [8000.5], ['8000'], [0], [65536], [53]]) {
      const config = {network: {allowlist: [{host: 'example.com', ports}]}}
      expect(() => resolveAllowlist(config), JSON.stringify(ports)).toThrow()
    }
  })

  it('requires hostnames rather than literal IPv4 for ports 80 and 443', () => {
    for (const port of [80, 443]) {
      const config = {network: {allowlist: [{host: '192.0.2.1', ports: [port]}]}}
      expect(() => resolveAllowlist(config)).toThrow(/requires a hostname/)
    }
  })

  it('carries the frozen allowlist on resolved network facts in either egress mode', () => {
    const config = {network: {egress: 'on', allowlist: [{host: 'EXAMPLE.COM', ports: [8000]}]}}
    const network = resolveNetwork({path: '/data'}, config)
    expect(network.egress).toBe('on')
    expect(network.allowlist).toEqual([{host: 'example.com', ports: [8000]}])
    expect(Object.isFrozen(network)).toBe(true)
  })
})

describe('agentIp', () => {
  it('is three hosts above the subnet base', () => {
    const [, b, c, base] = parse(proxySubnet('/data'))
    expect(agentIp('/data')).toBe(`10.${b}.${c}.${base + 3}`)
  })

  it('stays distinct from the guard IP on the same subnet', () => {
    for (const box of ['/data', '/home/u/repo', '/srv/www']) {
      expect(agentIp(box)).not.toBe(guardIp(box))
    }
  })

  it('falls inside the /29 subnet alongside the guard', () => {
    for (const box of ['/data', '/home/u/repo', '/srv/www']) {
      const [, b, c, base] = parse(proxySubnet(box))
      expect(guardIp(box)).toBe(`10.${b}.${c}.${base + 2}`)
      expect(agentIp(box)).toBe(`10.${b}.${c}.${base + 3}`)
      // base + 3 ≤ base + 7, so both stay within the 8-address /29 block.
    }
  })
})
