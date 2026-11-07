import {describe, expect, it} from 'vitest'

import {buildHostLookup, rewriteHead} from '#guard/tls-interceptor.js'

describe('tls-interceptor swap', () => {
  it('maps a service hostname to its swap target', () => {
    const lookup = buildHostLookup([
      {name: 'deepinfra', hostname: 'api.deepinfra.com', key: 'real-key', proxySecret: 'this-is-fake'}
    ])
    expect(lookup.get('api.deepinfra.com')).toEqual({
      name: 'deepinfra',
      key: 'real-key',
      proxySecret: 'this-is-fake'
    })
  })

  it('lowercases hostnames and skips entries without a key', () => {
    const lookup = buildHostLookup([
      {name: 'a', hostname: 'UPPER.EXAMPLE', key: 'k', proxySecret: 'f'},
      {name: 'b', hostname: 'no-key.example', key: null, proxySecret: 'f'}
    ])
    expect(lookup.has('upper.example')).toBe(true)
    expect(lookup.has('no-key.example')).toBe(false)
  })

  it('replaces the fake proxy_secret with the real key in the head', () => {
    const head = 'POST /v1/chat HTTP/1.1\r\nHost: api.deepinfra.com\r\nAuthorization: Bearer this-is-fake\r\n\r\n'
    const service = {key: 'real-key', proxySecret: 'this-is-fake'}
    const {text, replaced} = rewriteHead(head, service)
    expect(replaced).toBe(true)
    expect(text).toContain('Authorization: Bearer real-key')
    expect(text).not.toContain('this-is-fake')
  })

  it('reports replaced:false when the proxy_secret never appears', () => {
    const head = 'POST /v1/chat HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer something-else\r\n\r\n'
    const {text, replaced} = rewriteHead(head, {key: 'real-key', proxySecret: 'this-is-fake'})
    expect(replaced).toBe(false)
    expect(text).toBe(head)
  })

  it('leaves the head untouched when there is no proxy_secret', () => {
    const head = 'GET / HTTP/1.1\r\nHost: x\r\n\r\n'
    const {text, replaced} = rewriteHead(head, {key: 'k', proxySecret: null})
    expect(replaced).toBe(false)
    expect(text).toBe(head)
  })
})
