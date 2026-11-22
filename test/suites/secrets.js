import {createDecipheriv} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, expect, it} from 'vitest'

import {sealSecrets, reapSecretsKey} from '#runner/lib/secrets.js'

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

describe('reapSecretsKey (runner-side backstop after up)', () => {
  const mkBox = (statePath) => ({host: {store_path: statePath}})

  it('deletes a leftover key + dir and reports it (guard never consumed the key)', async () => {
    const store = await mkdtemp(join(tmpdir(), 'slopbox-reap-'))
    try {
      const dir = join(store, 'secrets')
      await mkdir(dir, {recursive: true, mode: 0o700})
      await writeFile(join(dir, 'secrets.key'), `${'a'.repeat(64)}\n`, {mode: 0o600})

      expect(await reapSecretsKey(mkBox(store))).toBe(true)
      expect(existsSync(join(dir, 'secrets.key'))).toBe(false)
      expect(existsSync(dir)).toBe(false)
    } finally {
      await rm(store, {recursive: true, force: true})
    }
  })

  it('harvests the already-empty dir (guard consumed the key) and reports no leftover', async () => {
    const store = await mkdtemp(join(tmpdir(), 'slopbox-reap-'))
    try {
      const dir = join(store, 'secrets')
      await mkdir(dir, {recursive: true, mode: 0o700})

      expect(await reapSecretsKey(mkBox(store))).toBe(false)
      expect(existsSync(dir)).toBe(false)
    } finally {
      await rm(store, {recursive: true, force: true})
    }
  })

  it('is a silent no-op when the secrets dir does not exist', async () => {
    const store = await mkdtemp(join(tmpdir(), 'slopbox-reap-'))
    try {
      expect(await reapSecretsKey(mkBox(store))).toBe(false)
    } finally {
      await rm(store, {recursive: true, force: true})
    }
  })
})
