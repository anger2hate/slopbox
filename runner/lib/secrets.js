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
 * (0700) rather than the state-dir root and that *directory* is what the guard mounts
 * (rw), so its delete-on-use is an ordinary `unlink` on a directory entry and actually
 * removes the key from the host. A file bind mount would make the container path a
 * mount point and `unlink` it with `EBUSY`, silently keeping the raw key on disk (see
 * docs/guard-services/secret-key-mount.md). The guard mounts only this subdir, never
 * the whole state dir, so it gains no writable handle on ca/ logs/ or .dsh/.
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

// Writes the AES key the guard mounts and deletes-on-use (owner-only; never in .dsh) to a dedicated `<state>/secrets/` subdir whose *directory* is bound into the guard, so the guard's delete-on-use unlinks a plain directory entry and actually removes the key from the host (a file bind mount would leave it behind — see the module header); the dir is 0700 and the key stays 0600. `box` is the resolved box-facts object; the state dir is read off `box.host.state_path`.
export async function writeSecretsKey(box, key) {
  const dir = join(box.host.state_path, 'secrets')
  const file = join(dir, 'secrets.key')
  await mkdir(dir, {recursive: true, mode: 0o700})
  await writeFile(file, `${key}\n`, {mode: 0o600})
}

// Runner-side backstop to the guard's delete-on-use, called at the end of `up` (after the agent has booted, i.e. long after the guard's startup decrypt): removes the whole `<state>/secrets/` dir host-side. Normally the guard has already deleted the key and this just harvests the empty dir; a key still on disk here was never consumed by the guard — it is deleted and `true` is returned so the caller can warn that the box is running without credentials. Host-side unlink is immune to the container mount-point semantics (EBUSY/EROFS) that motivated the directory mount, and removing the dir under the guard's now-unused mount is safe: nothing re-reads it after decryptSecrets. `box` is the resolved box-facts object (state dir at `box.host.state_path`).
export async function reapSecretsKey(box) {
  const dir = join(box.host.state_path, 'secrets')
  const leftover = existsSync(join(dir, 'secrets.key'))
  await rm(dir, {recursive: true, force: true})
  return leftover
}

// Seals (encrypts) the box's secrets for the guard: the master credentials plus the resolved api_proxy table, then persists the guard's AES key and returns the compose `SLOPBOX_SECRETS_*` env vars. `seeded` is the agent-config seeding result (fakes + services) from `credentials.seedAgentConfig`.
export async function sealBoxSecrets(box, seeded) {
  const master = process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
  const masterCreds = await readMasterCredentials(master)

  const fakes = seeded?.fakes
  const services = seeded?.services ?? box.config.api_proxy ?? []

  // Bind each service's proxy_secret to its generated fake (or a manual literal), and resolve the real key for auto-derived entries from the master store (host half). A service whose key still does not resolve ships null and gets no swap (warn-not-fail).
  const apiProxy = services.map((s) => {
    const fake = fakes?.get(s.name)
    const proxySecret = typeof fake === 'string' ? fake : (typeof s.proxySecret === 'string' ? s.proxySecret : null)
    let key = s.key
    if (typeof key !== 'string' && typeof s.host?.name === 'string') {
      const resolved = getPath(masterCreds, s.host.name)
      if (typeof resolved === 'string' && resolved.length > 0) key = resolved
    }
    return {name: s.name, endpoint: s.endpoint, hostname: s.hostname, auth: s.auth, apiKeyEnv: s.apiKeyEnv, proxySecret, key: typeof key === 'string' ? key : null}
  })

  const {blob, key: aesKey} = sealSecrets(JSON.stringify({credentials: masterCreds, api_proxy: apiProxy}))
  await writeSecretsKey(box, aesKey)
  return {secretsBlob: blob, secretsKey: aesKey}
}
