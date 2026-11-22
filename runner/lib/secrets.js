import {createCipheriv, randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, rm, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import {readYaml} from '#runner/util/yaml.js'
import {getPath} from '#runner/util/credentials.js'

/*
 * Runner-side secret handling.
 *
 * The runner AES-256-GCM-encrypts the master credentials + resolved api_proxy table
 * (whose per-service key fields are real upstream credentials) with a fresh 256-bit key
 * and IV; the guard receives the ciphertext + IV + tag as a single `SECRETS_ENCRYPTED`
 * env blob and the raw key via a mounted file it deletes after first use (see
 * docs/guard-proxy.md). The box CA is deliberately NOT encrypted — it has no intrinsic
 * value and reaches the guard as plaintext via a read-only mount (see compose.yaml).
 * Everything the runner needs to read, seal, and persist those secrets lives here.
 *
 * The AES key is written to a dedicated `<box>/.slopbox/secrets/secrets.key` subdir
 * (0700) rather than the store-dir root and that *directory* is what the guard mounts
 * (rw), so its delete-on-use is an ordinary `unlink` on a directory entry and actually
 * removes the key from the host. A file bind mount would make the container path a
 * mount point and `unlink` it with `EBUSY`, silently keeping the raw key on disk (see
 * docs/guard-services/secret-key-mount.md). The guard mounts only this subdir, never
 * the whole store dir, so it gains no writable handle on ca/ logs/ or .dsh/.
 *
 * The guard-side delete is the PRIMARY scrub: it is synchronous with key consumption
 * (decryptSecrets runs before any guard listener binds), so the raw key's on-disk
 * window is just container start -> module evaluation. `reapSecretsKey` below is the
 * runner-side BACKSTOP, called at the end of `up` once the agent has booted: it
 * removes the whole secrets/ dir host-side (a plain unlink away from container
 * mount-point semantics), harvesting the empty dir on the normal path and — the
 * important case — deleting a leftover key + warning when the guard never consumed
 * it (a leftover key at that point means the box is running without credentials).
 */

// Seal as one env-safe blob, `<iv hex>.<tag hex>.<ct base64url>`; the AES key travels apart.
export function sealSecrets(json) {
  const key = randomBytes(32) // AES-256
  const iv = randomBytes(12)  // GCM recommended IV length
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const blob = `${iv.toString('hex')}.${tag.toString('hex')}.${ciphertext.toString('base64url')}`
  return {blob, key: key.toString('hex')}
}

// Read the whole master credentials object (the seal source); returns {} when absent.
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

// Write the delete-on-use AES key to <store>/secrets/ (dir 0700, key 0600; dir-mounted, not file).
export async function writeSecretsKey(box, key) {
  const dir = join(box.host.store_path, 'secrets')
  const file = join(dir, 'secrets.key')
  await mkdir(dir, {recursive: true, mode: 0o700})
  await writeFile(file, `${key}\n`, {mode: 0o600})
}

// Remove <store>/secrets/ host-side post-boot; returns true when a never-consumed key was deleted.
export async function reapSecretsKey(box) {
  const dir = join(box.host.store_path, 'secrets')
  const leftover = existsSync(join(dir, 'secrets.key'))
  await rm(dir, {recursive: true, force: true})
  return leftover
}

// Seal master creds + resolved api_proxy table for the guard; returns the SLOPBOX_SECRETS_* env.
export async function sealBoxSecrets(box, seeded) {
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  const masterCreds = await readMasterCredentials(master)

  const fakes = seeded?.fakes
  const services = seeded?.services ?? box.api_proxy ?? []

  // Bind each proxy_secret to its fake; unresolvable keys ship null (warn-not-fail, no swap).
  const apiProxy = services.map((s) => {
    const fake = fakes?.get(s.name)
    const proxySecret = typeof fake === 'string' ? fake : (typeof s.proxy_secret === 'string' ? s.proxy_secret : null)
    let key = s.key
    if (typeof key !== 'string' && typeof s.host?.name === 'string') {
      const resolved = getPath(masterCreds, s.host.name)
      if (typeof resolved === 'string' && resolved.length > 0) key = resolved
    }
    return {name: s.name, endpoint: s.endpoint, hostname: s.hostname, auth: s.auth, api_key_env: s.api_key_env, proxy_secret: proxySecret, key: typeof key === 'string' ? key : null}
  })

  const {blob, key: aesKey} = sealSecrets(JSON.stringify({credentials: masterCreds, api_proxy: apiProxy}))
  await writeSecretsKey(box, aesKey)
  return {secretsBlob: blob, secretsKey: aesKey}
}
