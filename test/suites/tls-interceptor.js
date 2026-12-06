import {describe, expect, it} from 'vitest'

import {
  buildHostLookup,
  parseHttpHost,
  selectHttpPath,
  selectTlsPath,
  swapFor,
  swapSecret
} from '#guard/services/tls-interceptor.js'
import {buildNetworkLookup} from '#guard/lib/network-policy.js'

describe('tls-interceptor swap', () => {
  it('maps a service hostname to its swap target', () => {
    const lookup = buildHostLookup([
      {name: 'deepinfra', hostname: 'api.deepinfra.com', key: 'real-key', fake: 'this-is-fake'}
    ])
    expect(lookup.get('api.deepinfra.com')).toEqual({
      name: 'deepinfra',
      key: 'real-key',
      fake: 'this-is-fake'
    })
  })

  it('lowercases hostnames and skips entries without a key', () => {
    const lookup = buildHostLookup([
      {name: 'a', hostname: 'UPPER.EXAMPLE', key: 'k', fake: 'f'},
      {name: 'b', hostname: 'no-key.example', key: null, fake: 'f'}
    ])
    expect(lookup.has('upper.example')).toBe(true)
    expect(lookup.has('no-key.example')).toBe(false)
  })

  it('replaces the fake with the real key in a header value', () => {
    const service = {key: 'real-key', fake: 'this-is-fake'}
    const {value, replaced} = swapSecret('Bearer this-is-fake', service)
    expect(replaced).toBe(true)
    expect(value).toBe('Bearer real-key')
    expect(value).not.toContain('this-is-fake')
  })

  it('reports replaced:false when the fake never appears', () => {
    const {value, replaced} = swapSecret('Bearer something-else', {key: 'real-key', fake: 'this-is-fake'})
    expect(replaced).toBe(false)
    expect(value).toBe('Bearer something-else')
  })

  it('leaves the value untouched when there is no fake', () => {
    const {value, replaced} = swapSecret('Bearer k', {key: 'k', fake: null})
    expect(replaced).toBe(false)
    expect(value).toBe('Bearer k')
  })

  it('swapFor resolves (case-insensitively) an allowlisted hostname', () => {
    const lookup = buildHostLookup([
      {name: 'deepinfra', hostname: 'api.deepinfra.com', key: 'k', fake: 'f'}
    ])
    expect(swapFor('api.deepinfra.com', lookup)).toBe(lookup.get('api.deepinfra.com'))
    expect(swapFor('API.DEEPINFRA.COM', lookup)).toBe(lookup.get('api.deepinfra.com'))
    expect(swapFor('other.example.com', lookup)).toBe(null)
  })
})

describe('interceptor network selection', () => {
  const services = buildHostLookup([
    {name: 'api', hostname: 'shared.example', key: 'real', fake: 'fake'}
  ])
  const network = buildNetworkLookup([
    {host: 'shared.example', ports: [80, 443]},
    {host: 'registry.example', ports: [80, 443]}
  ])

  it('gives api_proxy precedence over a duplicate network entry on 443', () => {
    expect(selectTlsPath('shared.example', 443, {services, network, mode: 'off'})).toBe('api_proxy')
  })

  it('selects no-rewrite network paths for exact 80/443 entries in off mode', () => {
    expect(selectTlsPath('REGISTRY.EXAMPLE', 443, {services, network, mode: 'off'})).toBe('network')
    expect(selectHttpPath('registry.example', {network, mode: 'off'})).toBe('network')
    expect(selectHttpPath('shared.example', {network, mode: 'off'})).toBe('network')
  })

  it('denies other hosts, subdomains, and ports only in off mode', () => {
    expect(selectTlsPath('sub.registry.example', 443, {services, network, mode: 'off'})).toBe('denied')
    expect(selectTlsPath('registry.example', 8443, {services, network, mode: 'off'})).toBe('denied')
    expect(selectHttpPath('other.example', {network, mode: 'off'})).toBe('denied')
  })

  it('preserves legacy raw TLS and HTTP redirect behavior in on mode', () => {
    expect(selectTlsPath('registry.example', 443, {services, network, mode: 'on'})).toBe('raw')
    expect(selectTlsPath('other.example', 443, {services, network, mode: 'on'})).toBe('raw')
    expect(selectHttpPath('registry.example', {network, mode: 'on'})).toBe('redirect')
    expect(selectHttpPath('other.example', {network, mode: 'on'})).toBe('redirect')
  })

  it('parses only a usable hostname with an explicit or implied port 80', () => {
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: Registry.EXAMPLE:80\r\n')).toBe('registry.example')
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: registry.example.\r\n')).toBe('registry.example')
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: registry.example:8080\r\n')).toBe(null)
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: 192.0.2.1\r\n')).toBe('192.0.2.1')
    expect(parseHttpHost('GET / HTTP/1.1\r\n\r\n')).toBe(null)
  })
})
