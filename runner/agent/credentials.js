import {randomBytes} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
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
 * companion to getPath in resolvers/guard.js.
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
 * state, never merge-edit. Returns the object written so callers/tests can inspect it.
 */
export async function writeAgentConfig(box, services) {
  const secrets = {}
  for (const service of services) {
    if (!service?.host?.name) continue
    secrets[service.name] = {
      secret_transform: service.secretTransform ?? 'default',
      host: {
        type: service.host.type ?? 'yaml',
        path: service.host.path,
        name: service.host.name
      },
      agent: {
        type: service.agent.type ?? service.host.type ?? 'yaml',
        path: service.agent.path ?? service.host.path,
        name: service.agent.name ?? service.host.name
      }
    }
  }
  const manifest = {secrets}
  await writeYaml(agentConfigPath(box), manifest)
  return manifest
}
