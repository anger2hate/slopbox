import {createCipheriv, randomBytes} from 'node:crypto'

// The agent reaches the guard by its compose network name; the guard swaps in the real upstream key.
export const GUARD_BASE_URL = 'http://guard:3000'

/*
 * The single credential ref the box's fake proxy token hides under, unified for the agent's model
 * routes and for the guard's auth check. Every rewritten provider's apiKeyEnv points at this.
 */
export const PROXY_CREDENTIAL_REF = 'SLOPBOX_PROXY_KEY'

// The agent-side proxy URL each provider's baseURL is rewritten to; the guard routes by provider name.
export function guardProviderUrl(name) {
  return `${GUARD_BASE_URL}/api/providers/${name}`
}

// Generates a URL-safe, base64-encoded random proxy token.
export function generateProxyToken() {
  return randomBytes(24).toString('base64url')
}

// Builds the fake credentials the box is seeded with: a single proxy token standing in for every real key.
export function buildProxyCredentials(token, ref = PROXY_CREDENTIAL_REF) {
  return {version: 1, refs: {[ref]: token}}
}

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
