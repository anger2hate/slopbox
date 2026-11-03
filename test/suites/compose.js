import {describe, expect, it} from 'vitest'

import {extractToken, waitForToken, proxySubnet, guardIp, agentIp} from '#runner/lib/compose.js'

describe('proxySubnet', () => {
  it('is deterministic for the same box path', () => {
    expect(proxySubnet('/data')).toBe(proxySubnet('/data'))
  })

  it('derives distinct subnets for distinct box paths', () => {
    expect(proxySubnet('/data')).not.toBe(proxySubnet('/other'))
  })

  it('spreads subnets across 10.0.0.0/8 and stays in RFC1918 space', () => {
    for (const box of ['/data', '/home/u/repo', '/var/lib/box', '/tmp/x', '/srv/www']) {
      const subnet = proxySubnet(box)
      expect(subnet).toMatch(/^10\.\d{1,3}\.\d{1,3}\.0\/24$/)
      const [a, b, c] = subnet.split('.').map(Number)
      expect(a).toBe(10)
      expect(b).toBeGreaterThanOrEqual(0)
      expect(b).toBeLessThanOrEqual(255)
      expect(c).toBeGreaterThanOrEqual(0)
      expect(c).toBeLessThanOrEqual(255)
      // Never 10.0.0.0/24 (reserved near Docker's own swarm allocations).
      expect(subnet).not.toBe('10.0.0.0/24')
    }
  })

  it('collisions stay rare for a modest box population', () => {
    // Over 65,536 /24s, 50 distinct paths collide with only ~1.9% probability; this locks the intended sparsity (best-effort, not a hard guarantee).
    const seen = new Set()
    for (let i = 0; i < 50; i++) {
      seen.add(proxySubnet(`/box-${i}`))
    }
    expect(seen.size).toBe(50)
  })
})

describe('guardIp', () => {
  it('is the .10 host of the derived subnet', () => {
    expect(guardIp('/data')).toBe(proxySubnet('/data').replace(/\.0\/24$/, '.10'))
  })
})

describe('agentIp', () => {
  it('is the .2 host of the derived subnet (guard is .10)', () => {
    expect(agentIp('/data')).toBe(proxySubnet('/data').replace(/\.0\/24$/, '.2'))
  })

  it('stays distinct from the guard IP on the same subnet', () => {
    for (const box of ['/data', '/home/u/repo', '/srv/www']) {
      expect(agentIp(box)).not.toBe(guardIp(box))
    }
  })
})

describe('extractToken', () => {
  it('pulls the token out of a dsh web: URL line', () => {
    const logs = [
      'dsh web: fake log call',
      'dsh web: http://127.0.0.1:3080/?token=abc_123-XYZ',
      'some other log line'
    ].join('\n')

    expect(extractToken(logs)).toBe('abc_123-XYZ')
  })

  it('uses the most recent dsh web: line', () => {
    const logs = [
      'dsh web: http://127.0.0.1:3080/?token=old_token',
      'dsh web: http://127.0.0.1:3080/?token=new_token'
    ].join('\n')

    expect(extractToken(logs)).toBe('new_token')
  })

  it('ignores tokens on lines that are not dsh web: lines', () => {
    expect(extractToken('token=not_dsh')).toBeNull()
  })

  it('returns null when no URL line has been printed', () => {
    expect(extractToken('dsh-entrypoint: more logs')).toBeNull()
    expect(extractToken(null)).toBeNull()
    expect(extractToken(undefined)).toBeNull()
  })
})

describe('waitForToken', () => {
  it('returns the token as soon as it appears in the logs', async () => {
    let calls = 0
    const fakeLogs = async () => {
      calls += 1
      return calls >= 2 ? 'dsh web: http://127.0.0.1:3080/?token=tok123' : 'booting...'
    }

    await expect(waitForToken({logs: fakeLogs, intervalMs: 1})).resolves.toBe('tok123')
    expect(calls).toBe(2)
  })

  it('returns null when the token never appears', async () => {
    const fakeLogs = async () => 'booting...'

    await expect(waitForToken({logs: fakeLogs, timeoutMs: 10, intervalMs: 2})).resolves.toBeNull()
  })

  it('keeps polling while the logs are unavailable', async () => {
    let calls = 0
    const fakeLogs = async () => {
      calls += 1
      if (calls === 1) throw new Error('no logs yet')
      return 'dsh web: http://127.0.0.1:3080/?token=tok123'
    }

    await expect(waitForToken({logs: fakeLogs, intervalMs: 1})).resolves.toBe('tok123')
  })
})
