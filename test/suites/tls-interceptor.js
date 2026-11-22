import {describe, expect, it} from 'vitest'

import {buildHostLookup, swapFor, swapSecret} from '#guard/services/tls-interceptor.js'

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
