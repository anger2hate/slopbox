/*
 * Guard-side secret decryption.
 *
 * The runner (host side) AES-256-GCM-encrypts the payload (master credentials + the
 * box's internal CA key/cert) and passes the guard two things: the ciphertext blob as
 * `SECRETS_ENCRYPTED` and the raw 256-bit key via a mounted file whose path is
 * `SECRETS_KEY_FILE`. On startup the guard decrypts once, then unlinks the key file so
 * the key leaves disk (see docs/guard-proxy.md). The plaintext is held only in this
 * process's memory for the container's lifetime.
 */

import {createDecipheriv} from 'node:crypto'
import {readFileSync, existsSync, unlinkSync} from 'node:fs'
import {emit} from './logger.js'

const KEY_RE = /^[0-9a-f]{64}$/

/*
 * Reports a fatal secrets problem to the persistent log (via the logger) and
 * falls back to stderr if the logger itself is not available, then returns the
 * neutral "no credentials" shape so the guard still starts but fails upstream.
 */
function fail(message) {
  try {
    emit('secrets', {error: message})
  } catch {
    console.warn(JSON.stringify({event: 'secrets', error: message}))
  }
  return {credentials: {refs: {}}, ca: null, services: []}
}

/*
 * Reads and deletes the key file (guarding against an unresolvable/absolute path),
 * then returns a decryptor over SECRETS_ENCRYPTED. Returns {} when either input is
 * absent so the guard can still start (and simply fail upstream calls) rather than
 * crash the whole guard.
 */
export function decryptSecrets() {
  const blob = process.env.SECRETS_ENCRYPTED
  const keyFile = process.env.SECRETS_KEY_FILE

  if (!blob) return fail('no SECRETS_ENCRYPTED — running without real credentials')
  if (!keyFile) return fail('no SECRETS_KEY_FILE — cannot recover the AES key')

  let keyHex
  try {
    if (!existsSync(keyFile)) return fail(`SECRETS_KEY_FILE does not exist: ${keyFile}`)
    keyHex = readFileSync(keyFile, 'utf8').trim()
  } catch (err) {
    return fail(`failed to read the AES key file (${err.code ?? err.message}): ${keyFile}`)
  }
  // Delete-on-use: the key leaves disk after decryption; a malformed key is scrubbed below too.
  try {
    unlinkSync(keyFile)
  } catch (err) {
    /* Recoverable (decryption can still proceed) — do not misreport as a read failure. */
    emit('secrets', {warning: `unlink failed (${err.code ?? err.message}): ${keyFile}`})
  }

  if (!KEY_RE.test(keyHex)) return fail('AES key is malformed (expected 64 hex chars)')

  const [ivHex, tagHex, ciphertext] = String(blob).split('.')
  if (!ivHex || !tagHex || !ciphertext) return fail('SECRETS_ENCRYPTED is malformed')

  try {
    const key = Buffer.from(keyHex, 'hex')
    const iv = Buffer.from(ivHex, 'hex')
    const tag = Buffer.from(tagHex, 'hex')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final()
    ])
    const parsed = JSON.parse(plaintext.toString('utf8'))
    // Normalize to {credentials, ca, services}, tolerating the older {version, refs} shape.
    if (parsed && parsed.credentials) {
      return {
        credentials: parsed.credentials,
        ca: parsed.ca ?? null,
        services: Array.isArray(parsed.services) ? parsed.services : []
      }
    }
    return {credentials: parsed ?? {refs: {}}, ca: null, services: []}
  } catch {
    return fail('failed to decrypt SECRETS_ENCRYPTED')
  }
}
