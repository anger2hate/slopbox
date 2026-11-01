import {describe, expect, it} from 'vitest'

import {extractToken, waitForToken, proxySubnet, guardIp} from '#runner/lib/compose.js'

describe('proxySubnet', () => {
  it('is deterministic for the same box path', () => {
    expect(proxySubnet('/data')).toBe(proxySubnet('/data'))
  })

  it('derives distinct subnets for distinct box paths', () => {
    expect(proxySubnet('/data')).not.toBe(proxySubnet('/other'))
  })

  it('stays within the 172.16/12 private range as a /24', () => {
    for (const box of ['/data', '/home/u/repo', '/var/lib/box']) {
      const subnet = proxySubnet(box)
      const octet = Number(subnet.split('.')[1])
      expect(subnet).toMatch(/^172\.\d+\.0\.0\/24$/)
      expect(octet).toBeGreaterThanOrEqual(16)
      expect(octet).toBeLessThanOrEqual(31)
    }
  })
})

describe('guardIp', () => {
  it('is the .10 host of the derived subnet', () => {
    expect(guardIp('/data')).toBe(proxySubnet('/data').replace(/\.0\/24$/, '.10'))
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
