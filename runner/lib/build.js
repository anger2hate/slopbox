import {createCipheriv, randomBytes} from 'node:crypto'

/*
 * AES-256-GCM envelope for the guard's real credentials. The runner encrypts the
 * serialized credentials JSON with a fresh 256-bit key and IV; the guard receives
 * the ciphertext + IV + tag as a single `SECRETS_ENCRYPTED` env blob and the raw
 * key via a mounted file it deletes after first use (see docs/guard-proxy.md).
 */

// One combined, env-safe payload the guard reads as SECRETS_ENCRYPTED: `<iv hex>.<tag hex>.<ciphertext base64url>`; the AES key travels separately.
export function sealSecrets(json) {
  const key = randomBytes(32) // AES-256
  const iv = randomBytes(12)  // GCM recommended IV length
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const blob = `${iv.toString('hex')}.${tag.toString('hex')}.${ciphertext.toString('base64url')}`
  return {blob, key: key.toString('hex')}
}
