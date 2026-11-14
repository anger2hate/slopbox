import {describe, expect, it} from 'vitest'

import {proxySubnet, guardIp, agentIp, uiHostPort} from '#runner/resolvers/network.js'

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
    // b takes 255 values and c 256, so over 50 distinct paths a collision is vanishingly unlikely; this locks the intended sparsity (best-effort, not a hard guarantee).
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
