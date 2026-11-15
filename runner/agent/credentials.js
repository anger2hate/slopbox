import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import {stringify} from 'yaml'

import {readYaml, writeYaml} from '#runner/util/yaml.js'

/*
 * Agent-side credential seeding: producing the generated fake credential store the
 * agent's `apiKeyEnv` slots resolve against, and the `agent.config.yml` manifest that
 * ties each fake to its host-side retrieval spec.
 *
 * This is the "agent" half of the credential-deployment design
 * (docs/ideas/agent-config-credentials.md). The host half (real-key retrieval + guard
 * sealing) lives in lib/secrets.js, driven by the resolvers in resolvers/guard.js; this
 * module writes nothing secret-side and only the *fake*, generated material the agent
 * holds in place of a real key.
 */

// The generated manifest name within the box state dir: <box>/.slopbox/agent.config.yml.
export const AGENT_CONFIG_FILE = 'agent.config.yml'

// The agent-side credential store the generated fakes land in: the box dsh home's `.credentials.yaml` (the agent resolves `apiKeyEnv` against `$DSH_HOME/.credentials.yaml`). It MUST be document-shaped {version, refs} and owner-only (0600), or the agent refuses to boot (assertOwnerOnly / parseCredentialsDocument).
function dshHome(box) {
  return join(box.configDir, '.dsh')
}

export function agentCredentialsPath(box) {
  return join(dshHome(box), '.credentials.yaml')
}

// The generated manifest path: <box>/.slopbox/agent.config.yml.
export function agentConfigPath(box) {
  return join(box.configDir, AGENT_CONFIG_FILE)
}

// The persisted fake for a credential name, held in the box state dir (D3: mirrors the box CA — durable across `up`s so a re-up does not strand anything the agent kept).
function fakePath(box, name) {
  return join(box.configDir, 'secrets', `${name}.fake`)
}

// The shared master dsh home the profile tree copies from (same source seedDshHome uses).
function masterHome() {
  return process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
}

/*
 * Produces (or reuses, per D3) the agent-side fake for one credential name. A fresh
 * random 32-byte base64url token is generated on first use and persisted in the box state
 * dir so a re-`up` reuses rather than rotates it. Persistence is an agent-durability
 * choice, not a swap-correctness requirement: the guard gets the matching token in the
 * same run via SECRETS_ENCRYPTED.
 */
export async function fakeFor(box, name) {
  const file = fakePath(box, name)
  if (existsSync(file)) {
    const existing = await readFile(file, 'utf8')
    if (existing.trim()) return existing.trim()
  }
  const token = randomBytes(32).toString('base64url')
  await mkdir(join(box.configDir, 'secrets'), {recursive: true, mode: 0o700})
  await writeFile(file, token, {mode: 0o600})
  return token
}

/*
 * Writes a value into a dotted path of an in-memory object (refs.DEEPINFRA_API_KEY ->
 * obj.refs.DEEPINFRA_API_KEY), creating intermediate objects as needed. The write
 * companion to getPath in util/credentials.js.
 */
function setPath(obj, name, value) {
  const parts = name.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]
    if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {}
    cur = cur[part]
  }
  cur[parts[parts.length - 1]] = value
  return obj
}

// Reads any existing agent `.credentials.yaml`, defaulting to an empty versioned doc.
async function readExistingStore(path) {
  if (!existsSync(path)) return {version: 1, refs: {}}
  try {
    const data = await readYaml(path)
    return data && typeof data === 'object' ? data : {version: 1, refs: {}}
  } catch {
    return {version: 1, refs: {}}
  }
}

// Serializes the agent store to the exact versioned `refs:` layout dsh-credentials-local requires (version: 1 + refs:{...}), so an unknown top-level key never sneaks in.
function serializeStore(doc) {
  return stringify({version: doc.version ?? 1, refs: doc.refs ?? {}})
}

/*
 * Walks the master dsh home's `profiles/**` for every `cordis.patch.yml` and extracts the
 * provider blocks it declares: `{key, apiKeyEnv, baseURL}`. This is the agent-side source
 * of truth for *which* credential names the agent references — independent of `config.yml`,
 * so a fresh install with no `secrets:` still yields an agent.config.yml. Returns a
 * key-deduped list (first wins).
 */
export async function readAgentCredentialRefs(master = masterHome()) {
  const profilesDir = join(master, 'profiles')
  if (!existsSync(profilesDir)) return []

  const refs = new Map() // key -> {key, apiKeyEnv, baseURL}

  async function walk(dir) {
    for (const entry of await readdir(dir, {withFileTypes: true})) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.name === 'cordis.patch.yml') {
        let patch
        try {
          patch = await readYaml(full)
        } catch {
          continue // unreadable patch: skip, don't fail the whole seed
        }
        const blocks = Array.isArray(patch) ? patch : []
        for (const block of blocks) {
          const providers = block?.config?.providers
          if (!providers || typeof providers !== 'object') continue
          for (const [key, provider] of Object.entries(providers)) {
            const apiKeyEnv = typeof provider?.apiKeyEnv === 'string' ? provider.apiKeyEnv : null
            if (!apiKeyEnv) continue
            if (!refs.has(key)) {
              refs.set(key, {
                key,
                apiKeyEnv,
                baseURL: typeof provider?.baseURL === 'string' ? provider.baseURL : null
              })
            }
          }
        }
      }
    }
  }

  await walk(profilesDir)
  return [...refs.values()]
}

// The default host-side retrieval spec: the master dsh home's credential store, keyed by the same `refs.<apiKeyEnv>` slot. This is the "where to retrieve the real key" default the design specifies — populated even when the human has not declared a `secrets:` entry.
function defaultHostSpec(apiKeyEnv) {
  return {
    type: 'yaml',
    path: '~/.dsh/.credentials.yaml',
    name: `refs.${apiKeyEnv}`
  }
}

// Parses a provider `baseURL` into its hostname the same way guard.js parses `endpoint`.
function hostnameFor(baseURL) {
  if (typeof baseURL !== 'string') return null
  try {
    return new URL(baseURL).hostname.toLowerCase()
  } catch {
    return null
  }
}

// The origin of a `baseURL` (scheme://host), which is the guard's `endpoint` semantic — the guard swaps on hostname/SNI, so the path (`/openai/v1`) is irrelevant to interception.
function originFor(baseURL) {
  if (typeof baseURL !== 'string') return null
  try {
    return new URL(baseURL).origin
  } catch {
    return null
  }
}

/*
 * Reconciles the config-derived api_proxy services (host-side real-key source of truth)
 * with the patch-derived agent credential refs (which `apiKeyEnv`s/`baseURL`s the agent
 * references). The result is the union: config entries keep their host/agent spec; patch
 * refs with no matching config entry become auto-derived entries whose `host` defaults to
 * the master store and whose `endpoint`/`hostname` come from the patch's `baseURL` — so the
 * guard can allowlist/swap them without the human declaring `guard.api_proxy`.
 *
 * Returns a list of {name, endpoint, hostname, auth, apiKeyEnv, proxySecret, key, host, agent, secretTransform}.
 */
export function reconcileServices(apiProxy, refs) {
  const services = []
  const seen = new Set()

  for (const service of apiProxy ?? []) {
    seen.add(service.name)
    services.push(service)
  }

  for (const ref of refs ?? []) {
    if (seen.has(ref.key)) continue
    seen.add(ref.key)
    services.push({
      name: ref.key,
      endpoint: originFor(ref.baseURL),
      hostname: hostnameFor(ref.baseURL),
      auth: 'header',
      apiKeyEnv: ref.apiKeyEnv,
      proxySecret: null,
      key: null,
      host: defaultHostSpec(ref.apiKeyEnv),
      agent: {type: 'yaml', name: `refs.${ref.apiKeyEnv}`},
      secretTransform: 'default'
    })
  }

  return services
}

/*
 * Seeds the agent's `.credentials.yaml` with the generated (or reused) fake for each
 * credential name, keyed by the `agent` half's `name` slot. Returns a Map of last-segment
 * name -> fake value, for emitting the manifest and binding the guard's proxy_secret.
 * Write-if-absent: an existing non-empty value is preserved (never clobbers a credential
 * the human declared).
 *
 * The runner only owns the box's dsh home (mounted at /root/.dsh), so the target is
 * always `agentCredentialsPath(box)`; the `agent.path` from config is carried into the
 * manifest verbatim but is not a directive to write an arbitrary host location.
 */
export async function seedAgentCredentials(box, services) {
  const path = agentCredentialsPath(box)
  const doc = await readExistingStore(path)

  const byName = new Map()
  for (const service of services) {
    const agentName = service?.agent?.name
    if (typeof agentName !== 'string') continue

    const last = agentName.split('.').pop()

    // Write-if-absent: keep an existing value (human-declared wins).
    const existing = doc?.refs?.[last]
    if (typeof existing === 'string' && existing.length > 0) {
      byName.set(last, existing)
      continue
    }

    const fake = await fakeFor(box, service.name)
    setPath(doc, agentName, fake)
    byName.set(last, fake)
  }

  await mkdir(dshHome(box), {recursive: true, mode: 0o700})
  await writeFile(path, serializeStore(doc), {mode: 0o600})
  return byName
}

/*
 * Emits the canonical (fully-verbose two-sided) `agent.config.yml` manifest to
 * <box>/.slopbox/agent.config.yml. Always regenerated wholesale (D2); it is derived
 * state, never merge-edit. Agent-only entries (no host real-key source) still emit with
 * an empty `host:` so the manifest shape stays uniform. Returns the object written so
 * callers/tests can inspect it.
 */
export async function writeAgentConfig(box, services) {
  const secrets = {}
  const apiProxy = {}
  for (const service of services) {
    const agentName = service?.agent?.name ?? service?.host?.name
    if (typeof agentName !== 'string') continue

    // Omit the host half entirely when there is no real-key source (agent-only entry).
    const hasHost = typeof service?.host?.name === 'string'
    const host = hasHost
      ? {
        type: service.host.type ?? 'yaml',
        path: service.host.path,
        name: service.host.name
      }
      : {}

    secrets[service.name] = {
      secret_transform: service.secretTransform ?? 'default',
      host,
      agent: {
        type: service.agent.type ?? service.host?.type ?? 'yaml',
        path: service.agent.path ?? service.host?.path ?? agentCredentialsPath(box),
        name: agentName
      }
    }

    // The allowlist/swap table the guard intercepts on. Derived from each provider's baseURL origin (SNI hostname), so interception is set up without the human declaring guard.api_proxy. An entry with no endpoint (no baseURL, no config endpoint) is skipped — there is nothing to intercept.
    if (typeof service.endpoint === 'string' && service.endpoint) {
      apiProxy[service.name] = {endpoint: service.endpoint}
    }
  }
  const manifest = {secrets, ...(Object.keys(apiProxy).length ? {guard: {api_proxy: apiProxy}} : {})}
  await writeYaml(agentConfigPath(box), manifest)
  return manifest
}

/*
 * One orchestrated pass: read the master patch refs, reconcile with the box's resolved
 * api_proxy, seed the agent store, and emit the manifest. Returns {manifest, fakes,
 * services} where fakes maps service name -> fake value and services is the reconciled
 * list (config entries plus auto-derived patch entries). The manifest is ALWAYS written,
 * even on a fresh install with no config.yml (agent-only entries derived from cordis.patch.yml).
 */
export async function seedAgentConfig(box) {
  const refs = await readAgentCredentialRefs()
  const services = reconcileServices(box.apiProxy ?? [], refs)
  const byName = await seedAgentCredentials(box, services)
  const manifest = await writeAgentConfig(box, services)

  const fakes = new Map()
  for (const service of services) {
    const last = service?.agent?.name?.split('.').pop()
    if (typeof last === 'string' && byName.has(last)) fakes.set(service.name, byName.get(last))
  }
  return {manifest, fakes, services}
}
