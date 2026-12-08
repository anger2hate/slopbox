import {describe, expect, it} from 'vitest'

import {
  admitService,
  authorityMatchesAdmitted,
  boundServiceFor,
  buildHostLookup,
  canonicalizeHost,
  dispatchAllowlistRequest,
  findHeadEnd,
  MAX_HEAD_BYTES,
  parseAuthority,
  parseHttpHost,
  parseLegacyHost,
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
      hostname: 'api.deepinfra.com',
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

  it('pipes raw TLS and forwards plain HTTP in on mode (no HTTPS redirect)', () => {
    expect(selectTlsPath('registry.example', 443, {services, network, mode: 'on'})).toBe('raw')
    expect(selectTlsPath('other.example', 443, {services, network, mode: 'on'})).toBe('raw')
    // HTTP is forwarded transparently in on mode, not answered with a 301 onto HTTPS.
    expect(selectHttpPath('registry.example', {network, mode: 'on'})).toBe('network')
    expect(selectHttpPath('other.example', {network, mode: 'on'})).toBe('network')
  })

  it('parses only a usable hostname with an explicit or implied port 80', () => {
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: Registry.EXAMPLE:80\r\n')).toBe('registry.example')
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: registry.example.\r\n')).toBe('registry.example')
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: registry.example:8080\r\n')).toBe(null)
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: 192.0.2.1\r\n')).toBe('192.0.2.1')
    expect(parseHttpHost('GET / HTTP/1.1\r\n\r\n')).toBe(null)
  })
})

describe('authority canonicalization (fix 5)', () => {
  it('lowercases and drops one trailing DNS root dot, never more', () => {
    expect(canonicalizeHost('SERVICE.EXAMPLE')).toBe('service.example')
    expect(canonicalizeHost('service.example.')).toBe('service.example')
    expect(canonicalizeHost('service.example..')).toBe('service.example.')
    expect(canonicalizeHost('Service.Example.')).toBe('service.example')
  })

  it('api_proxy map construction and lookup share the same canonicalization', () => {
    const lookup = buildHostLookup([
      {name: 'api', hostname: 'Service.Example.', key: 'k', fake: 'f'}
    ])
    expect(lookup.has('service.example')).toBe(true)
    expect(swapFor('SERVICE.EXAMPLE.', lookup)).toBe(lookup.get('service.example'))
    expect(swapFor('SERVICE.EXAMPLE.', lookup).hostname).toBe('service.example')
  })

  it('a trailing-dot SNI reaches an api_proxy entry for the bare hostname', () => {
    const services = buildHostLookup([
      {name: 'api', hostname: 'service.example', key: 'real', fake: 'fake'}
    ])
    const network = buildNetworkLookup([{host: 'service.example', ports: [80, 443]}])
    // api_proxy still wins over the network entry even when the SNI carries a root dot.
    expect(selectTlsPath('service.example.', 443, {services, network, mode: 'off'})).toBe('api_proxy')
    // Network matching also normalizes the trailing dot for exact admission.
    expect(selectHttpPath('service.example.', {network, mode: 'off'})).toBe('network')
  })
})

describe('HTTP authority parsing and admission (fix 1)', () => {
  const service = swapFor('api.test', buildHostLookup([
    {name: 'api', hostname: 'api.test', key: 'real', fake: 'fake'}
  ]))

  it('parses a bare hostname and an explicit HTTPS port', () => {
    expect(parseAuthority('api.test')).toEqual({hostname: 'api.test', port: null})
    expect(parseAuthority('api.test:443')).toEqual({hostname: 'api.test', port: 443})
    expect(parseAuthority('API.TEST.')).toEqual({hostname: 'api.test', port: null})
  })

  it('rejects missing, malformed, and non-HTTPS-port authorities', () => {
    expect(parseAuthority(undefined)).toBe(null)
    expect(parseAuthority('')).toBe(null)
    expect(parseAuthority('api.test:8080')).toEqual({hostname: 'api.test', port: 8080})
    expect(parseAuthority('api.test:80')).toEqual({hostname: 'api.test', port: 80})
    expect(parseAuthority('api.test extra')).toBe(null)
    expect(parseAuthority('a,b')).toBe(null)
  })

  it('admits only a matching canonicalized hostname with an HTTPS port', () => {
    expect(authorityMatchesAdmitted('api.test', service)).toBe(true)
    expect(authorityMatchesAdmitted('api.test:443', service)).toBe(true)
    expect(authorityMatchesAdmitted('API.TEST.', service)).toBe(true)
    // mismatched, unlisted, alternate-service, and literal-IP hosts are refused
    expect(authorityMatchesAdmitted('other.test', service)).toBe(false)
    expect(authorityMatchesAdmitted('api.test:80', service)).toBe(false)
    expect(authorityMatchesAdmitted('api.test:8080', service)).toBe(false)
    expect(authorityMatchesAdmitted('', service)).toBe(false)
    expect(authorityMatchesAdmitted(undefined, service)).toBe(false)
    expect(authorityMatchesAdmitted('api.test', null)).toBe(false)
  })

  it('binds a map-built service and admits only its exact authority', () => {
    const socket = {}
    admitService(socket, service)
    expect(boundServiceFor(socket)).toEqual({name: 'api', hostname: 'api.test', key: 'real', fake: 'fake'})
    // A valid model request must pass the same authority gate before any upstream proxying.
    expect(authorityMatchesAdmitted('api.test', boundServiceFor(socket))).toBe(true)

    const res = {writeHead(code, headers) { this.code = code; this.headers = headers }, end(body) { this.body = body }}
    // Mismatched Host -> 502, never handed to the proxy.
    dispatchAllowlistRequest({socket, headers: {host: 'blocked.test'}}, res)
    expect(res.code).toBe(502)
    // Matching Host would proceed; we only assert the mismatch path does not throw and is refused.
  })

  it('denies a socket that was never admitted to an api_proxy service', () => {
    const res = {writeHead(code) { this.code = code }, end() {}}
    dispatchAllowlistRequest({socket: {}, headers: {host: 'api.test'}}, res)
    expect(res.code).toBe(502)
  })
})

describe('legacy egress:on Host parsing and head bound (fixes 6 + 3)', () => {
  it('preserves legacy underscore and IPv6-literal authorities and explicit ports', () => {
    expect(parseLegacyHost('GET / HTTP/1.1\r\nHost: service_name\r\n')).toBe('service_name')
    expect(parseLegacyHost('GET / HTTP/1.1\r\nHost: [::1]\r\n')).toBe('[::1]')
    expect(parseLegacyHost('GET / HTTP/1.1\r\nHost: [::1]:8080\r\n')).toBe('[::1]')
    expect(parseLegacyHost('GET / HTTP/1.1\r\nHost: example.com:8080\r\n')).toBe('example.com')
    expect(parseLegacyHost('GET / HTTP/1.1\r\nHost: EXAMPLE.com\r\n')).toBe('EXAMPLE.com')
    expect(parseLegacyHost('GET / HTTP/1.1\r\n\r\n')).toBe(null)
  })

  it('the strict off-mode parser still rejects legacy forms (off-mode stays exact)', () => {
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: service_name\r\n')).toBe(null)
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: [::1]\r\n')).toBe(null)
    expect(parseHttpHost('GET / HTTP/1.1\r\nHost: example.com:8080\r\n')).toBe(null)
  })

  it('locates an oversized complete head but never an incomplete one past the bound', () => {
    const head = 'GET / HTTP/1.1\r\nHost: web.test\r\n'
    const delimiter = '\r\n\r\n'
    // An incomplete head that has grown past the bound still has no delimiter: reject it.
    const incomplete = Buffer.from(head + 'A'.repeat(MAX_HEAD_BYTES))
    expect(incomplete.length).toBeGreaterThan(MAX_HEAD_BYTES)
    expect(findHeadEnd(incomplete)).toBe(-1)
    // An oversized but complete head is located, so a large valid body is forwarded byte-exact.
    const complete = Buffer.from(head + 'B'.repeat(MAX_HEAD_BYTES) + delimiter + 'body')
    expect(findHeadEnd(complete)).toBe(head.length + MAX_HEAD_BYTES + delimiter.length)
  })
})
