import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readdir, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import {readYaml} from '#runner/util/yaml.js'

/*
 * The fakes-document filename. The runner writes a plain, non-secret `fakes` document
 * mapping each service's apiKeyEnv placement name -> generated fake token; the agent's
 * entrypoint reads it (read-only mounted at /slopbox-fakes) and materializes the fake into
 * `dsh`'s resolved credential store at boot. See
 * docs/ideas/agent-entrypoint-credential-placement.md.
 */
export const FAKES_FILE = 'fakes'

/*
 * Agent-side credential generation + manifest: producing the generated fake credential
 * value the agent holds in place of a real key, the plain fakes document the entrypoint
 * places into the container, and the `agent.config.yml` manifest that ties each fake to its
 * host-side retrieval spec.
 *
 * This is the "agent" half of the credential-deployment design
 * (docs/ideas/agent-config-credentials.md). The host half (real-key retrieval + guard
 * sealing) lives in lib/secrets.js, driven by the resolvers in resolvers/guard.js; this
 * module writes nothing secret-side and only the *fake*, generated material the agent
 * holds in place of a real key.
 *
 * Placement of the fake is the ENTRYPOINT's job (inside the container, where the manifest's
 * container-resolved `agent.path` is unambiguous); this module only generates the fake, writes
 * the plain fakes document, and emits the `agent.config.yml` manifest the entrypoint reads to
 * know where each fake goes — see docs/ideas/agent-entrypoint-credential-placement.md.
 */

// The generated manifest name within the box state dir: <box>/.slopbox/agent.config.yml.
export const AGENT_CONFIG_FILE = 'agent.config.yml'

// The container-resolved default for the manifest `agent.path` (per-service `secrets.<name>.agent` slot): where `dsh` resolves `apiKeyEnv` by name. Written as the container-relative `~/.dsh/...` form; the entrypoint expands it against the container process home (`/root/.dsh` for root, matching `$DSH_HOME`). A human may override per service.
const DEFAULT_AGENT_CREDENTIAL_PATH = '~/.dsh/.credentials.yaml'

// The generated manifest path: <box>/.slopbox/agent.config.yml.
export function agentConfigPath(box) {
  return join(box.configDir, AGENT_CONFIG_FILE)
}

// The generated fakes-document path: <box>/.slopbox/fakes (mounted read-only at /slopbox-fakes).
export function agentFakesPath(box) {
  return join(box.configDir, FAKES_FILE)
}

// The shared master dsh home the profile tree copies from (same source seedDshHome uses).
function masterHome() {
  return process.env.DSH_HOME_MASTER || join(homedir(), '.dsh')
}

/*
 * Produces a fresh agent-side fake for one credential name: a new random 32-byte
 * base64url token on every `up`. The fake is ephemeral by design — it exists only for the
 * guard to swap `proxy_secret` -> real key in the same run, so there is no persistence and
 * no reuse: a re-`up` rotates the fake and the guard binds the matching freshly generated
 * token in the same pass via SECRETS_ENCRYPTED.
 */
export function fakeFor() {
  return randomBytes(32).toString('base64url')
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
 * Materializes the plain "fakes" document (docs design: <box>/.slopbox/fakes): a map of
 * service name (`secrets.<name>`) -> generated fake token. This key is the single credential
 * identity shared with the guard swap table and the entrypoint's placement lookup; the
 * `agent.name` slot the fake is written into stays a pure pointer, not an identity (see
 * docs/ideas/fakes-identity.md). This is the placement-indirect seam: the runner only
 * *generates* the fake (host `fakeFor`) and writes this document; the agent's entrypoint
 * (container side) reads it over the read-only /slopbox-fakes mount and writes each value into
 * the resolved credential store.
 *
 * The document is written as JSON (a strict subset of YAML), `cat`-inspectable and parseable
 * by both dsh's YAML loader and the entrypoint's `yaml` parser. Fakes are re-generated fresh
 * on every `up` and always written here wholesale; the entrypoint likewise always rewrites each
 * `agent.name` slot with the current fake. See
 * docs/ideas/agent-entrypoint-credential-placement.md.
 */
export async function writeAgentFakes(box, byName) {
  const doc = {}
  for (const [name, value] of byName) doc[name] = value
  await mkdir(box.configDir, {recursive: true, mode: 0o700})
  await writeFile(agentFakesPath(box), JSON.stringify(doc, null, 2) + '\n', {mode: 0o644})
}

/*
 * Generates a fresh agent-side fake for each credential on every `up`, keyed by the service
 * name (`secrets.<name>` — e.g. `deepinfra`, `slack`), which is the single credential identity
 * shared by the guard swap binding and the agent's placement lookup. Returns a Map of service
 * name -> fake value. This is GENERATION ONLY: the fake is recorded into the plain fakes
 * document by the caller, and the entrypoint owns placement into the container's resolved
 * credential store. The host runner no longer resolves or writes any container-internal path.
 */
export function generateAgentFakes(services) {
  const byName = new Map()
  for (const service of services) {
    if (typeof service?.name !== 'string') continue
    byName.set(service.name, fakeFor())
  }
  return byName
}

/*
 * Writes the service-keyed fakes document AND returns that same service-keyed `fakes` Map
 * consumed by sealBoxSecrets' proxy_secret binding (service name -> fake). The fakes document
 * and the guard swap table now share one key (`secrets.<name>`), so there is no apiKeyEnv ->
 * service-name translation to bridge (see docs/ideas/fakes-identity.md).
 */
export async function placeAgentFakes(box, byName, services) {
  await writeAgentFakes(box, byName)
  const fakes = new Map()
  for (const service of services) {
    if (typeof service?.name !== 'string') continue
    if (byName.has(service.name)) fakes.set(service.name, byName.get(service.name))
  }
  return fakes
}

/*
 * Emits the canonical (fully-verbose two-sided) `agent.config.yml` manifest to
 * <box>/.slopbox/agent.config.yml. Always regenerated wholesale (D2); it is derived
 * state, never merge-edit. Agent-only entries (no host real-key source) still emit with
 * an empty `host:` so the manifest shape stays uniform.
 *
 * The manifest is the agent-side source of truth the ENTRYPOINT reads: for each service's
 * `agent` half it carries the `{type, path, name}` slot the fake must be written into. The
 * `path` defaults to the container-resolved `~/.dsh/.credentials.yaml` (the file dsh resolves
 * `apiKeyEnv` against in-container); a human may override it per service. It is written as
 * JSON (a strict subset of YAML) so the dependency-free entrypoint can `JSON.parse` it with
 * node's stdlib. Returns the object written so callers/tests can inspect it.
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
        // The `agent` half is the placement slot: `path` names the container file the fake is written into, `name` the slot inside it. Defaults to the container dsh credential store; a human override flows through verbatim (the entrypoint resolves it).
        type: service.agent.type ?? service.host?.type ?? 'yaml',
        path: service.agent.path ?? service.host?.path ?? DEFAULT_AGENT_CREDENTIAL_PATH,
        name: agentName
      }
    }

    // The allowlist/swap table the guard intercepts on. Derived from each provider's baseURL origin (SNI hostname), so interception is set up without the human declaring guard.api_proxy. An entry with no endpoint (no baseURL, no config endpoint) is skipped — there is nothing to intercept.
    if (typeof service.endpoint === 'string' && service.endpoint) {
      apiProxy[service.name] = {endpoint: service.endpoint}
    }
  }
  const manifest = {secrets, ...(Object.keys(apiProxy).length ? {guard: {api_proxy: apiProxy}} : {})}
  await mkdir(box.configDir, {recursive: true, mode: 0o700})
  await writeFile(agentConfigPath(box), JSON.stringify(manifest, null, 2) + '\n', {mode: 0o644})
  return manifest
}

/*
 * One orchestrated pass: read the master patch refs, reconcile with the box's resolved
 * api_proxy, generate the agent fakes, write the plain fakes document, and emit the manifest.
 * Returns {manifest, fakes, services} where fakes maps service name -> fake value and services
 * is the reconciled list (config entries plus auto-derived patch entries). The manifest and the
 * fakes document are ALWAYS written, even on a fresh install with no config.yml (agent-only
 * entries derived from cordis.patch.yml).
 *
 * Placement is deliberately NOT here: the runner only generates + writes the fakes document;
 * the entrypoint materializes each fake into `dsh`'s resolved `$DSH_HOME/.credentials.yaml`.
 */
export async function seedAgentConfig(box) {
  const refs = await readAgentCredentialRefs()
  const services = reconcileServices(box.apiProxy ?? [], refs)
  const byName = generateAgentFakes(services)
  const fakes = await placeAgentFakes(box, byName, services)
  const manifest = await writeAgentConfig(box, services)
  return {manifest, fakes, services}
}
