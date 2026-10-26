import {randomBytes} from 'node:crypto'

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

/*
 * Serializes a credentials object to the base64url JSON string the guard receives as DSH_CREDENTIALS.
 * This is the guard's only source of the real upstream credentials; it is never written to disk.
 */
export function encodeCredentials(credentials) {
  return Buffer.from(JSON.stringify(credentials ?? {}), 'utf8').toString('base64url')
}

// Generates a URL-safe, base64-encoded random proxy token.
export function generateProxyToken() {
  return randomBytes(24).toString('base64url')
}

// Builds the fake credentials the box is seeded with: a single proxy token standing in for every real key.
export function buildProxyCredentials(token, ref = PROXY_CREDENTIAL_REF) {
  return {version: 1, refs: {[ref]: token}}
}
