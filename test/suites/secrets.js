import {createDecipheriv} from 'node:crypto'
import {describe, expect, it} from 'vitest'

import {sealSecrets} from '#runner/lib/secrets.js'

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
