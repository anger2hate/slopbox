import {describe, expect, it} from 'vitest'

import {GUARD_BASE_URL, GUARD_CREDENTIAL_REF, generateProxyToken, buildFakeCredentials} from '#runner/lib/build.js'

describe('generateProxyToken', () => {
  it('returns a URL-safe token and a fresh value each call', () => {
    const a = generateProxyToken()
    const b = generateProxyToken()

    expect(a).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(b).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(a).not.toBe(b)
  })
})

describe('buildFakeCredentials', () => {
  it('buries the proxy token under the default credential ref', () => {
    const token = generateProxyToken()
    expect(buildFakeCredentials(token)).toEqual({
      version: 1,
      refs: {[GUARD_CREDENTIAL_REF]: token}
    })
  })

  it('honours an explicit ref name', () => {
    const token = generateProxyToken()
    expect(buildFakeCredentials(token, 'OPENAI_API_KEY')).toEqual({
      version: 1,
      refs: {OPENAI_API_KEY: token}
    })
  })
})

describe('GUARD_BASE_URL', () => {
  it('points at the guard service in the compose network', () => {
    expect(GUARD_BASE_URL).toBe('http://guard:3000')
  })
})
