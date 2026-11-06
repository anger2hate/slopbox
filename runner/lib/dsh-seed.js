import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'

import {
  PROXY_CREDENTIAL_REF,
  buildProxyCredentials,
  generateProxyToken,
  guardProviderUrl,
  sealSecrets
} from '#runner/lib/build.js'
import {readYaml, writeYaml} from '#runner/util/yaml.js'
import {CONFIG_DIR} from '#runner/lib/mode.js'
import {ensureBoxCa} from '#runner/lib/ca.js'

// The llm-pi-ai patch entry the provider list is sourced from; matched by id or name for robustness.
const LLM_ENTRY_ID = 'llm-pi-ai'
const LLM_ENTRY_NAME = '@deepseek-ai/dsh-llm-pi-ai'

// Recursively copies a directory tree (Node ships no cross-version `cp` here).
async function copyTree(src, dest) {
  const s = await stat(src)
  if (s.isDirectory()) {
    await mkdir(dest, {recursive: true})
    const entries = await readdir(src)
    for (const entry of entries) {
      await copyTree(join(src, entry), join(dest, entry))
    }
  } else {
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, await readFile(src), {mode: s.mode & 0o777})
  }
}

// The box's agent dsh home lives at <box>/.slopbox/.dsh (mounted at /root/.dsh).
export function boxDshHome(box) {
  return join(box, CONFIG_DIR, '.dsh')
}

// Copies the master profile directory into the box's dsh home when it exists.
async function seedProfiles(box, master) {
  const src = join(master, 'profiles')
  if (!existsSync(src)) return
  await copyTree(src, join(boxDshHome(box), 'profiles'))
}

// Reuses the box's existing proxy token so the agent and guard keep agreeing across restarts; returns it or null.
async function existingProxyToken(box) {
  const file = join(boxDshHome(box), '.credentials.yaml')
  if (!existsSync(file)) return null
  try {
    const data = await readYaml(file)
    const key = data?.refs?.[PROXY_CREDENTIAL_REF]
    return typeof key === 'string' && key.length > 0 ? key : null
  } catch {
    return null
  }
}

// Writes a fake credentials file: the agent sees only a proxy token, never the real upstream keys.
async function seedFakeCredentials(box) {
  const token = (await existingProxyToken(box)) || generateProxyToken()
  const file = join(boxDshHome(box), '.credentials.yaml')
  await mkdir(boxDshHome(box), {recursive: true, mode: 0o700})
  await writeYaml(file, buildProxyCredentials(token))
  // `writeYaml` creates the file 644; DSH's credentials provider refuses to load a key readable by others, so chmod after writing.
  await chmod(file, 0o600)
  return token
}

// Reads the whole master credentials object; the guard's encrypted SECRETS_ENCRYPTED is built from this. Returns {} when absent.
async function readMasterCredentials(master) {
  const src = join(master, '.credentials.yaml')
  if (!existsSync(src)) return {}
  try {
    const data = await readYaml(src)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

// Finds the llm-pi-ai entry in a cordis patch array, by id or name.
export function findLlmEntry(patch) {
  if (!Array.isArray(patch)) return null
  return patch.find((entry) => entry?.id === LLM_ENTRY_ID || entry?.name === LLM_ENTRY_NAME) ?? null
}

/*
 * Splits an llm provider map into the guard's routing table and the agent's rewritten providers.
 * Providers lacking either apiKeyEnv or baseURL are skipped: they cannot be proxied.
 */
export function remapProviders(providers) {
  const guardProviders = {}
  const agentProviders = {}
  for (const [name, provider] of Object.entries(providers ?? {})) {
    if (!provider || typeof provider !== 'object') continue
    if (typeof provider.baseURL !== 'string' || provider.baseURL.length === 0) continue
    if (typeof provider.apiKeyEnv !== 'string' || provider.apiKeyEnv.length === 0) continue

    // The guard keeps the untouched upstream row (real baseURL + the ref it reads the real key from).
    guardProviders[name] = {...provider}

    // The agent points at the guard and presents the single proxy token.
    agentProviders[name] = {
      ...provider,
      baseURL: guardProviderUrl(name),
      apiKeyEnv: PROXY_CREDENTIAL_REF
    }
  }
  return {guardProviders, agentProviders}
}

/*
 * Writes the guard's providers.json (per-box routing table) and rewrites the box's cordis.patch.yml
 * so every llm provider is routed through the guard. Sourced from the master profile's patch.
 */
async function seedProviderRewrite(box, master) {
  const src = join(master, 'profiles', 'web', 'cordis.patch.yml')
  if (!existsSync(src)) return

  const patch = await readYaml(src)
  const llm = findLlmEntry(patch)
  if (!llm) return

  const {guardProviders, agentProviders} = remapProviders(llm.config?.providers)

  // The routing table the guard is mounted read-only. Holds real baseURLs and apiKeyEnv refs, never the keys.
  const providersJson = JSON.stringify({providers: guardProviders}, null, 2) + '\n'
  await writeFile(join(boxDshHome(box), 'providers.json'), providersJson, 'utf8')

  // Rewrite the llm entry in the box's own profile patch and persist the whole array.
  llm.config = {...llm.config, providers: agentProviders}
  await writeYaml(join(boxDshHome(box), 'profiles', 'web', 'cordis.patch.yml'), patch)
}

// Builds the durable workspace.json registering `workdir` as the default workspace.
function seedWorkspaceJson(workdir) {
  const now = new Date().toISOString()
  const id = randomUUID()
  return {
    unit: {name: 'workspace', version: 2},
    global: {
      initialized: true,
      defaultWorkspaceId: id,
      workspaceIds: [id],
      archivedSessionIds: [],
      pinnedSessionIds: []
    },
    tables: {
      workspaces: {
        [id]: {
          path: workdir,
          title: basename(workdir) || 'slopbox',
          sessionIds: [],
          createdAt: now,
          updatedAt: now
        }
      }
    }
  }
}

// Writes a seeded workspace.json if the box does not already have one.
async function seedWorkspace(box, workdir) {
  const dir = join(boxDshHome(box), 'storages')
  const file = join(dir, 'workspace.json')
  if (existsSync(file)) return
  await mkdir(dir, {recursive: true, mode: 0o700})
  const json = JSON.stringify(seedWorkspaceJson(workdir), null, 2) + '\n'
  await writeFile(file, json, {mode: 0o600})
}

/*
 * Seeds the box's dsh home, returning {proxyKey, secretsBlob, secretsKey} for the compose env.
 * proxyKey is the box's fake proxy token; secretsBlob is the AES-256-GCM ciphertext the guard
 * decrypts (SECRETS_ENCRYPTED) and secretsKey is the raw key, written to the box's key file and
 * mounted into the guard, which deletes it after first use (see docs/guard-proxy.md).
 *
 * The sealed payload now carries both the credentials and the box's internal CA key + cert, so
 * the guard can mint per-SNI leaf certs. The CA's public cert is also persisted at
 * <box>/.slopbox/ca/ca.crt for the (untrusted) agent to mount and trust.
 */
export async function seedDshHome(box, workdir, master) {
  await seedProfiles(box, master)
  const proxyKey = await seedFakeCredentials(box)
  const credentials = await readMasterCredentials(master)
  const ca = await ensureBoxCa(box)
  const {blob, key} = sealSecrets(JSON.stringify({credentials, ca}))
  await seedProviderRewrite(box, master)
  await seedWorkspace(box, workdir)
  await writeSecretsKey(box, key)
  return {proxyKey, secretsBlob: blob, secretsKey: key, refs: credentials?.refs ?? {}}
}

// Writes the AES key the guard mounts and deletes-on-use (owner-only; never in .dsh).
async function writeSecretsKey(box, key) {
  const file = join(box, CONFIG_DIR, 'secrets.key')
  await mkdir(join(box, CONFIG_DIR), {recursive: true})
  await writeFile(file, `${key}\n`, {mode: 0o600})
}
