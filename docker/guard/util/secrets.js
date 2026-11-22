/*
 * Guard-side secret decryption: AES-256-GCM-decrypts SECRETS_ENCRYPTED (ciphertext +
 * IV + tag) with the key from the mounted SECRETS_KEY_FILE, then unlinks the key file so
 * it leaves disk. Plaintext lives only in this process's memory. Delete-on-use is FAIL
 * CLOSED: if the key cannot be deleted the guard refuses to run with credentials rather
 * than keep a raw key on disk while claiming it was scrubbed. The key arrives via a
 * rw DIRECTORY mount (not a file bind mount), so the unlink is an ordinary directory-entry
 * unlink and succeeds in the container + removes the key from the host (see
 * docs/guard-services/secret-key-mount.md). This delete is the PRIMARY scrub; the runner
 * additionally reaps the secrets/ dir host-side at the end of `up` as a backstop (it warns
 * when it finds a leftover key — meaning this module never consumed it). The sealed payload
 * carries only real secret material: the master credentials (`credentials`) and the
 * resolved api_proxy table (`api_proxy`, whose per-service `key` fields are real
 * upstream API keys). The box CA is NOT secret — the guard reads it from a plaintext
 * read-only mount (see compose.yaml). See docs/guard-services/README.md.
 */

import {createDecipheriv} from 'node:crypto'
import {readFileSync, existsSync, unlinkSync} from 'node:fs'
import {emit} from './logger.js'

const KEY_RE = /^[0-9a-f]{64}$/

// Logs a fatal secrets problem and returns the neutral "no credentials" shape so the guard still starts (and fails upstream) rather than crashing.
function fail(message) {
  try {
    emit('secrets', {error: message})
  } catch {
    console.warn(JSON.stringify({event: 'secrets', error: message}))
  }
  return {credentials: {refs: {}}, api_proxy: []}
}

// Reads + deletes the key file, then returns a decryptor over SECRETS_ENCRYPTED. Returns {} when either input is absent so the guard starts but fails upstream.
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
  // Delete-on-use, FAIL CLOSED: if the unlink throws (EROFS on a read-only mount, EBUSY on a file bind mount, EACCES) the raw key is still on disk so "plaintext only in memory" is not enforceable — log an error and return the neutral no-credentials shape instead of carrying on with plaintext (a previous swallow-as-warning version silently left the raw key on the host).
  try {
    unlinkSync(keyFile)
  } catch (err) {
    return fail(`failed to delete the mounted AES key file (${err.code ?? err.message}): ${keyFile}`)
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
    // Normalize to {credentials, api_proxy}, tolerating the older {version, refs} shape.
    if (parsed && parsed.credentials) {
      return {
        credentials: parsed.credentials,
        api_proxy: Array.isArray(parsed.api_proxy) ? parsed.api_proxy : []
      }
    }
    return {credentials: parsed ?? {refs: {}}, api_proxy: []}
  } catch {
    return fail('failed to decrypt SECRETS_ENCRYPTED')
  }
}
