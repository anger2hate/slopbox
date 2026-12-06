import {describe, expect, it, vi} from 'vitest'

import {
  allowsHostPort,
  buildNetworkLookup,
  isBlockedIpv4,
  layer3Rules,
  loadNetworkAllowlist,
  resolveDialAddress,
  resolveHostIpv4,
  resolveLayer3Destinations
} from '#guard/lib/network-policy.js'

describe('shared network policy loader', () => {
  it('parses compact JSON and deeply freezes normalized records', () => {
    const entries = loadNetworkAllowlist('[{"host":"EXAMPLE.COM","ports":[9000,80]}]')
    expect(entries).toEqual([{host: 'example.com', ports: [80, 9000]}])
    expect(Object.isFrozen(entries)).toBe(true)
    expect(Object.isFrozen(entries[0])).toBe(true)
    expect(Object.isFrozen(entries[0].ports)).toBe(true)
  })

  it('defaults only an absent variable to empty and fails closed on malformed input', () => {
    expect(loadNetworkAllowlist(undefined)).toEqual([])
    for (const raw of ['', '{', '{}', 'null', '[{"host":"x","ports":[53]}]', '[{"host":"x","ports":[80],"scheme":"http"}]']) {
      expect(() => loadNetworkAllowlist(raw), raw).toThrow()
    }
  })

  it('matches exact hosts case-insensitively but never subdomains or undeclared ports', () => {
    const lookup = buildNetworkLookup([
      {host: 'Registry.EXAMPLE', ports: [443]},
      {host: 'registry.example', ports: [8443]}
    ])
    expect(allowsHostPort('REGISTRY.EXAMPLE.', 443, lookup)).toBe(true)
    expect(allowsHostPort('registry.example', '8443', lookup)).toBe(true)
    expect(allowsHostPort('sub.registry.example', 443, lookup)).toBe(false)
    expect(allowsHostPort('registry.example', 80, lookup)).toBe(false)
  })
})

describe('network address resolution', () => {
  it('deduplicates A answers and rejects errors or an empty answer set', async () => {
    const lookup4 = vi.fn(async () => [{address: '192.0.2.2'}, {address: '192.0.2.2'}])
    expect(await resolveHostIpv4('example.com', {lookup4})).toEqual(['192.0.2.2'])
    await expect(resolveHostIpv4('missing.example', {lookup4: async () => []})).rejects.toThrow(/no IPv4 answer/)
    await expect(resolveHostIpv4('missing.example', {
      lookup4: async () => { throw new Error('ENOTFOUND') }
    })).rejects.toThrow(/no IPv4 answer: ENOTFOUND/)
  })

  it('does not resolve a literal IPv4 address', async () => {
    const lookup4 = vi.fn()
    expect(await resolveHostIpv4('192.0.2.5', {lookup4})).toEqual(['192.0.2.5'])
    expect(lookup4).not.toHaveBeenCalled()
  })

  it('resolves every unique hostname at startup and expands non-80/443 destinations', async () => {
    const lookup4 = vi.fn(async (host) => [
      {address: host === 'one.example' ? '192.0.2.1' : '192.0.2.2'},
      {address: host === 'one.example' ? '192.0.2.3' : '192.0.2.4'}
    ])
    const destinations = await resolveLayer3Destinations([
      {host: 'one.example', ports: [80, 443, 8000]},
      {host: 'one.example', ports: [9000]},
      {host: 'two.example', ports: [443]}
    ], {lookup4})
    expect(destinations).toEqual([
      {host: 'one.example', address: '192.0.2.1', port: 8000},
      {host: 'one.example', address: '192.0.2.3', port: 8000},
      {host: 'one.example', address: '192.0.2.1', port: 9000},
      {host: 'one.example', address: '192.0.2.3', port: 9000}
    ])
    expect(lookup4.mock.calls.map(([host]) => host)).toEqual(['one.example', 'two.example'])
  })

  it('applies the destination blocklist to guard-originated dials', async () => {
    expect(isBlockedIpv4('0.1.2.3')).toBe(true)
    expect(isBlockedIpv4('127.0.0.1')).toBe(true)
    expect(isBlockedIpv4('169.254.169.254')).toBe(true)
    expect(isBlockedIpv4('172.17.0.1')).toBe(false)
    expect(isBlockedIpv4('::1')).toBe(true)

    const lookup4 = async () => [{address: '127.0.0.1'}, {address: '192.0.2.8'}]
    expect(await resolveDialAddress('example.com', {lookup4})).toBe('192.0.2.8')
    await expect(resolveDialAddress('metadata.example', {
      lookup4: async () => [{address: '169.254.169.254'}]
    })).rejects.toThrow(/blocklisted/)
  })
})

describe('Layer-3 generated rules', () => {
  it('deduplicates ACCEPTs and orders the return rule before terminal REJECT', () => {
    const destinations = [
      {address: '192.0.2.1', port: 8000},
      {address: '192.0.2.1', port: 8000},
      {address: '192.0.2.2', port: 8000}
    ]
    expect(layer3Rules(destinations, 'eth0', 'eth1')).toEqual([
      ['-A', 'FORWARD', '-i', 'eth0', '-o', 'eth1', '-p', 'tcp', '-d', '192.0.2.1', '--dport', '8000', '-j', 'ACCEPT'],
      ['-A', 'FORWARD', '-i', 'eth0', '-o', 'eth1', '-p', 'tcp', '-d', '192.0.2.2', '--dport', '8000', '-j', 'ACCEPT'],
      ['-A', 'FORWARD', '-i', 'eth1', '-o', 'eth0', '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT'],
      ['-A', 'FORWARD', '-i', 'eth0', '-j', 'REJECT']
    ])
  })

  it('keeps terminal REJECT but adds no unused return rule for an L7-only list', () => {
    expect(layer3Rules([], 'eth0', 'eth1')).toEqual([
      ['-A', 'FORWARD', '-i', 'eth0', '-j', 'REJECT']
    ])
  })
})
