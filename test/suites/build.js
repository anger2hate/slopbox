import {describe, expect, it} from 'vitest'

import {
  GUARD_BASE_URL,
  PROXY_CREDENTIAL_REF,
  buildProxyCredentials,
  encodeCredentials,
  generateProxyToken,
  guardProviderUrl
} from '#runner/lib/build.js'

describe('generateProxyToken', () => {
  it('returns a URL-safe token and a fresh value each call', () => {
    const a = generateProxyToken()
    const b = generateProxyToken()

    expect(a).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(b).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(a).not.toBe(b)
  })
})

describe('buildProxyCredentials', () => {
  it('buries the proxy token under the shared proxy ref', () => {
    const token = generateProxyToken()
    expect(buildProxyCredentials(token)).toEqual({
      version: 1,
      refs: {[PROXY_CREDENTIAL_REF]: token}
    })
  })

  it('honours an explicit ref name', () => {
    const token = generateProxyToken()
    expect(buildProxyCredentials(token, 'OTHER_KEY')).toEqual({
      version: 1,
      refs: {OTHER_KEY: token}
    })
  })
})

describe('encodeCredentials', () => {
  it('round-trips a credentials object through base64url JSON', () => {
    const credentials = {version: 1, refs: {DEEPINFRA_API_KEY: 'secret'}}
    const decoded = JSON.parse(Buffer.from(encodeCredentials(credentials), 'base64url').toString('utf8'))
    expect(decoded).toEqual(credentials)
  })

  it('encodes an empty object when given nothing', () => {
    expect(JSON.parse(Buffer.from(encodeCredentials(), 'base64url').toString('utf8'))).toEqual({})
  })
})

describe('GUARD_BASE_URL / guardProviderUrl', () => {
  it('points at the guard service in the compose network', () => {
    expect(GUARD_BASE_URL).toBe('http://guard:3000')
  })

  it('builds a per-provider proxy URL from the guard base', () => {
    expect(guardProviderUrl('deepinfra')).toBe('http://guard:3000/api/providers/deepinfra')
  })
})
