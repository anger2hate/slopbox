import {randomBytes} from 'node:crypto'

// The agent reaches the guard by its compose network name; the guard swaps in the real upstream key.
export const GUARD_BASE_URL = 'http://guard:3000'

// The credential ref name the box's fake proxy token hides under, matching the route's `apiKeyEnv`.
export const GUARD_CREDENTIAL_REF = 'DEEPINFRA_API_KEY'

// Generates a URL-safe, base64-encoded random proxy token.
export function generateProxyToken() {
  return randomBytes(24).toString('base64url')
}

// Builds the fake credentials the box is seeded with: a single proxy token standing in for every real key.
export function buildFakeCredentials(token, ref = GUARD_CREDENTIAL_REF) {
  return {version: 1, refs: {[ref]: token}}
}
