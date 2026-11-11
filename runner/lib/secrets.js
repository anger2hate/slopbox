import {createCipheriv, randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {readYaml} from '#runner/util/yaml.js'

/*
 * Runner-side secret handling.
 *
 * The runner AES-256-GCM-encrypts the master credentials + resolved services allowlist
 * (whose per-service key fields are real upstream credentials) with a fresh 256-bit key
 * and IV; the guard receives the ciphertext + IV + tag as a single `SECRETS_ENCRYPTED`
 * env blob and the raw key via a mounted file it deletes after first use (see
 * docs/guard-proxy.md). The box CA is deliberately NOT encrypted — it has no intrinsic
 * value and reaches the guard as plaintext via a read-only mount (see compose.yml).
 * Everything the runner needs to read, seal, and persist those secrets lives here.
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

// Reads the whole master credentials object; the guard's encrypted SECRETS_ENCRYPTED is built from this. Returns {} when absent.
export async function readMasterCredentials(master) {
  const src = join(master, '.credentials.yaml')
  if (!existsSync(src)) return {}
  try {
    const data = await readYaml(src)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

// Writes the AES key the guard mounts and deletes-on-use (owner-only; never in .dsh). `box` is the resolved box-facts object; the config dir is read off `box.configDir`.
export async function writeSecretsKey(box, key) {
  const dir = box.configDir
  const file = join(dir, 'secrets.key')
  await mkdir(dir, {recursive: true})
  await writeFile(file, `${key}\n`, {mode: 0o600})
}
