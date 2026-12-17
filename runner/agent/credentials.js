import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {readYaml} from '#runner/util/yaml.js'
import {AGENT_MANIFEST_REL} from '#runner/util/agent-paths.js'
import {masterHome} from '#runner/util/master-home.js'

/*
 * Agent-side credential generation + manifest: producing the generated fake credential
 * value the agent holds in place of a real key and the `agent/manifest.json` runtime contract
 * that ties each fake to its host-side retrieval spec and placement slot.
 *
 * This is the "agent" half of the credential-deployment design
 * (docs/ideas/agent-config-credentials.md). The host half (real-key retrieval + guard
 * sealing) lives in lib/secrets.js, driven by the resolvers in resolvers/guard.js; this
 * module writes nothing secret-side and only the *fake*, generated material the agent
 * holds in place of a real key.
 *
 * Placement of the fake is the ENTRYPOINT's job (inside the container, where the manifest's
 * container-resolved `agent.path` is unambiguous); this module only generates the fake and
 * emits the `agent/manifest.json` runtime contract (fake folded into each `secrets.<name>`
 * entry) the entrypoint reads to place each fake — see
 * docs/ideas/agent-entrypoint-credential-placement.md.
 */

/* The generated manifest host path: <box>/.slopbox/agent/manifest.json. The relative segment
   is the single source in util/agent-paths.js (also the container target). */
export function agentManifestPath(box) {
  return join(box.host.store_path, AGENT_MANIFEST_REL)
}

// Default manifest agent.path: the container dsh credential store (~ expanded in-container).
const DEFAULT_AGENT_CREDENTIAL_PATH = '~/.slopbox/dsh/default/.credentials.yaml'

/*
 * Produces a fresh agent-side fake for one credential name: a new random 32-byte
 * base64url token on every `up`. The fake is ephemeral by design — it exists only for the
 * guard to swap `fake` -> real key in the same run, so there is no persistence and
 * no reuse: a re-`up` rotates the fake and the guard binds the matching freshly generated
 * token in the same pass via SECRETS_ENCRYPTED.
 *
 * The 256-bit-random value is what makes the guard's naive `split(fake).join(realKey)` swap
 * safe: a full-byte, 32-byte token can never collide with the real key or ordinary header
 * content, so a global substring replace is a no-op except at the intended spot. This safety
 * rides entirely on the value being RANDOM — the human `fake` override (see
 * types/config.js) trades that guarantee away and must be validated separately.
 */
export function fakeFor() {
  return `fake-${randomBytes(32).toString('base64url')}`
}

/*
 * Walks the master dsh home's `profiles/**` for every `cordis.patch.yml` and extracts the
 * provider blocks it declares: `{key, apiKeyEnv, baseURL}`. This is the agent-side source
 * of truth for *which* credential names the agent references — independent of `local.yaml`,
 * so a fresh install with no `secrets:` still yields an agent/manifest.json. Returns a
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

// Return the default host spec: the master dsh credential store, keyed by refs.<apiKeyEnv>.
function defaultHostSpec(apiKeyEnv) {
  return {
    type: 'yaml',
    path: '~/.slopbox/dsh/default/.credentials.yaml',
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

// Return the baseURL's origin (= the guard's endpoint; SNI matters, the path does not).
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
 * guard can allowlist/swap them without the human declaring `api_proxy`.
 *
 * Returns the reconciled service list (name, endpoint, hostname, key, host, agent, etc.).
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
      api_key_env: ref.apiKeyEnv,
      fake: null,
      key: null,
      host: defaultHostSpec(ref.apiKeyEnv),
      agent: {type: 'yaml', name: `refs.${ref.apiKeyEnv}`},
      secret_transform: 'default'
    })
  }

  return services
}

/*
 * Generates a fresh agent-side fake for each credential on every `up`, keyed by the service
 * name (`secrets.<name>` — e.g. `deepinfra`, `slack`), which is the single credential identity
 * shared by the guard swap binding and the agent's placement lookup. Returns a Map of service
 * name -> fake value. GENERATION ONLY: the fake is folded into the manifest by
 * `writeAgentManifest` and consumed as `fake` by `sealBoxSecrets`; the entrypoint owns
 * placement into the container's resolved credential store.
 */
export function generateAgentFakes(services) {
  const byName = new Map()
  for (const service of services) {
    if (typeof service?.name !== 'string') continue
    byName.set(service.name, fakeFor())
  }
  return byName
}

// Service-keyed `fakes` Map for sealBoxSecrets' fake binding (only generated fakes).
export function fakesForServices(byName, services) {
  const fakes = new Map()
  for (const service of services) {
    if (typeof service?.name !== 'string') continue
    if (byName.has(service.name)) fakes.set(service.name, byName.get(service.name))
  }
  return fakes
}

/*
 * Emits the canonical (fully-verbose two-sided) agent runtime contract to
 * <box>/.slopbox/agent/manifest.json. Always regenerated wholesale (D2); it is derived
 * data, never merge-edit. Agent-only entries (no host real-key source) still emit with
 * an empty `host:` so the manifest shape stays uniform.
 *
 * The manifest is the agent-side source of truth the ENTRYPOINT reads: for each service's
 * `agent` half it carries the `{type, path, name}` slot the fake must be written into, and
 * the generated `fake` value rides alongside it in the same entry — one file, one loop, no
 * separate fakes document to join on. The `path` defaults to the container-resolved
 * `~/.slopbox/dsh/default/.credentials.yaml` (the file dsh resolves `apiKeyEnv` against
 * in-container — the $DSH_HOME set in the agent image); a
 * human may override it per service. It is JSON — a machine-owned contract whose
 * serialization and `.json` suffix agree (docs/store-artifact-layout.md). Returns the
 * object written so callers/tests can inspect it.
 */
export async function writeAgentManifest(box, services, byName) {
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
      secret_transform: service.secret_transform ?? 'default',
      host,
      agent: {
        // agent half: the placement slot for the fake; a human override flows through verbatim.
        type: service.agent.type ?? service.host?.type ?? 'yaml',
        path: service.agent.path ?? service.host?.path ?? DEFAULT_AGENT_CREDENTIAL_PATH,
        name: agentName
      },
      // The generated fake for this service; the entrypoint writes it into `agent.name`.
      fake: byName.get(service.name) ?? null
    }

    // Guard allowlist/swap table; entries with no endpoint are skipped (nothing to intercept).
    if (typeof service.endpoint === 'string' && service.endpoint) {
      apiProxy[service.name] = {endpoint: service.endpoint}
    }
  }
  const manifest = {secrets, ...(Object.keys(apiProxy).length ? {api_proxy: apiProxy} : {})}
  const manifestPath = agentManifestPath(box)
  // Every writer creates its artifact's parent directory (store-artifact-layout §cutover 1).
  await mkdir(dirname(manifestPath), {recursive: true, mode: 0o700})
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', {mode: 0o644})
  return manifest
}

/*
 * One orchestrated pass: read the master patch refs, reconcile with the box's resolved
 * api_proxy, generate the agent fakes, fold them into the manifest, and emit it. Returns
 * {manifest, fakes, services} where fakes maps service name -> fake value (consumed by
 * sealBoxSecrets) and services is the reconciled list (config entries plus auto-derived patch
 * entries). The manifest is ALWAYS written, even on a fresh install with no local.yaml
 * (agent-only entries derived from cordis.patch.yml).
 *
 * Placement is deliberately NOT here: the runner only generates the fake and folds it into the
 * manifest; the entrypoint writes each fake into `dsh`'s resolved `$DSH_HOME/.credentials.yaml`
 * (which itself resolves to `~/.slopbox/dsh/default/.credentials.yaml` in the agent image).
 */
export async function seedAgentConfig(box) {
  const refs = await readAgentCredentialRefs()
  const services = reconcileServices(box.api_proxy ?? [], refs)
  const byName = generateAgentFakes(services)
  const fakes = fakesForServices(byName, services)
  const manifest = await writeAgentManifest(box, services, byName)
  return {manifest, fakes, services}
}
