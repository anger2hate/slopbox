import {createCipheriv, randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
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

// Writes the AES key the guard mounts and deletes-on-use (owner-only; never in .dsh). `box` is the resolved box-facts object; the config dir is read off `box.host.config_dir`.
export async function writeSecretsKey(box, key) {
  const dir = box.host.config_dir
  const file = join(dir, 'secrets.key')
  await mkdir(dir, {recursive: true})
  await writeFile(file, `${key}\n`, {mode: 0o600})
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
