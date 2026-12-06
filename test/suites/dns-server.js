import {describe, expect, it} from 'vitest'

import {isAllowedDomain, isAllowedNetworkDomain} from '#guard/services/dns-server.js'

describe('dns-server allowlist', () => {
  const allowlist = ['api.deepinfra.com', 'api.example.com']

  it('allows an exact allowlisted hostname', () => {
    expect(isAllowedDomain('api.deepinfra.com', allowlist)).toBe(true)
  })

  it('matches case-insensitively and ignores a trailing root dot', () => {
    expect(isAllowedDomain('API.DEEPINFRA.COM', allowlist)).toBe(true)
    expect(isAllowedDomain('api.deepinfra.com.', allowlist)).toBe(true)
  })

  it('allows subdomains of an allowlisted host', () => {
    expect(isAllowedDomain('sub.api.deepinfra.com', allowlist)).toBe(true)
  })

  it('refuses a non-allowlisted domain', () => {
    expect(isAllowedDomain('github.com', allowlist)).toBe(false)
    expect(isAllowedDomain('example.com', allowlist)).toBe(false)
  })

  it('refuses a lookalike suffix that is not a true subdomain', () => {
    // "notapi.deepinfra.com" ends with ".deepinfra.com" but the allowlisted host is "api.deepinfra.com"
    expect(isAllowedDomain('notapi.deepinfra.com', allowlist)).toBe(false)
  })

  it('refuses everything when the allowlist is empty', () => {
    expect(isAllowedDomain('api.deepinfra.com', [])).toBe(false)
  })
})

describe('dns-server network allowlist union', () => {
  const entries = [{host: 'Registry.EXAMPLE', ports: [443]}]

  it('admits an exact network hostname case-insensitively and ignores a root dot', () => {
    expect(isAllowedNetworkDomain('registry.example', entries)).toBe(true)
    expect(isAllowedNetworkDomain('REGISTRY.EXAMPLE.', entries)).toBe(true)
  })

  it('does not inherit api_proxy subdomain matching', () => {
    expect(isAllowedNetworkDomain('sub.registry.example', entries)).toBe(false)
    expect(isAllowedNetworkDomain('notregistry.example', entries)).toBe(false)
  })

  it('leaves literal IPv4 entries out of DNS admission', () => {
    expect(isAllowedNetworkDomain('172.17.0.1', [{host: '172.17.0.1', ports: [8000]}])).toBe(false)
  })
})
