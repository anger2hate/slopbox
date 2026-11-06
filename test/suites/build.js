import {createDecipheriv} from 'node:crypto'
import {describe, expect, it} from 'vitest'

import {
  GUARD_BASE_URL,
  PROXY_CREDENTIAL_REF,
  buildProxyCredentials,
  generateProxyToken,
  guardProviderUrl,
  sealSecrets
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

describe('sealSecrets', () => {
  function unseal({blob, key}) {
    const [ivHex, tagHex, ciphertext] = blob.split('.')
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), Buffer.from(ivHex, 'hex'))
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'))
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final()
    ]).toString('utf8')
  }

  it('round-trips a credentials JSON string through an AES-256-GCM envelope', () => {
    const credentials = JSON.stringify({version: 1, refs: {DEEPINFRA_API_KEY: 'secret'}})
    const sealed = sealSecrets(credentials)

    // Key is a 64-hex-char AES-256 key; the blob carries IV + auth tag + ciphertext.
    expect(sealed.key).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.parse(unseal(sealed))).toEqual(JSON.parse(credentials))
  })

  it('produces a fresh key and IV per call (no two envelopes agree)', () => {
    const a = sealSecrets('{"a":1}')
    const b = sealSecrets('{"a":1}')
    expect(a.blob).not.toBe(b.blob)
    expect(a.key).not.toBe(b.key)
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
