import {createCipheriv, randomBytes} from 'node:crypto'

/*
 * AES-256-GCM envelope for the guard's real credentials. Encrypts with a fresh key+IV; the
 * guard gets the blob as `SECRETS_ENCRYPTED` and the key via a mounted file it deletes on
 * first use (docs/guard-services/README.md).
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
