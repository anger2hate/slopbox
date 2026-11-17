# Fakes identity: keying the fakes document by `secrets.<name>`

Status: implemented (code done; this doc records the contract and rationale).

## The problem

The fakes document (`<box>/.slopbox/fakes`, mounted read-only at `/slopbox-fakes`) is
currently keyed by the **`apiKeyEnv`** of each credential — the *last* dotted segment of
`agent.name` (`DEEPINFRA_API_KEY`, `SLACK_API_KEY`, …). That key disagrees with the identity
every other layer already uses: `secrets.<name>` (the `secrets:` object key, e.g. `slack`,
`deepinfra`, `azure`).

Concretely, in a real `agent.config.yml`:

```yaml
secrets:
  slack:
    host:   {type: yaml, path: ./.env.yaml,               name: SLACK_API_KEY}
    agent:  {type: yaml, path: ./.env.yaml,               name: SLACK_API_KEY}
  deepinfra:
    host:   {type: yaml, path: ~/.dsh/.credentials.yaml,  name: refs.DEEPINFRA_API_KEY}
    agent:  {type: yaml, path: ~/.dsh/.credentials.yaml,  name: refs.DEEPINFRA_API_KEY}
  azure:
    host:   {type: yaml, path: ~/.dsh/.credentials.yaml,  name: refs.AZURE_API_KEY}
    agent:  {type: yaml, path: ~/.dsh/.credentials.yaml,  name: refs.AZURE_API_KEY}
```

The identity here is `slack` / `deepinfra` / `azure`. `name` is **not** an identity — it is a
*pointer*: "write/read this slot inside that file". Reaching into `agent.name` and using its
tail (`apiKeyEnv`) as the fakes key invents an identity where one already exists, and it is
fragile precisely because it is derived from a field whose meaning is "where", not "who".

## The mismatch that motivates the change

Three layers each pick a key, and they disagree:

| Layer | File | Key used |
|-------|------|----------|
| Fakes **document** (what the agent reads) | `runner/agent/credentials.js` `generateAgentFakes` / `writeAgentFakes` | `agent.name.split('.').pop()` → `apiKeyEnv` |
| Agent writer lookup | `docker/agent/place-credentials.js` | `agent.name.split('.').pop()` → `apiKeyEnv` |
| Guard swap binding | `runner/actions/up.js` `sealBoxSecrets` + `placeAgentFakes` | `service.name` → `secrets.<name>` |

The guard is **already** service-name-keyed: `sealBoxSecrets` does `fakes.get(s.name)` and
`placeAgentFakes` builds the map as `fakes.set(service.name, …)`. The fakes *document* is the
odd one out, keyed by `apiKeyEnv`, bridged back to service names only by
`placeAgentFakes`'s in-memory `apiKeyEnv -> service.name` translation
(`runner/agent/credentials.js`):

```js
// placeAgentFakes — the bridge that paper-s over the key disagreement
for (const service of services) {
  const last = service?.agent?.name?.split('.').pop()   // apiKeyEnv
  if (typeof last === 'string' && byName.has(last)) fakes.set(service.name, byName.get(last))
}
```

This works today only because every service's `apiKeyEnv` is distinct and stays 1:1 with its
service name. It silently desyncs the moment two `secrets` entries share an `apiKeyEnv`, or a
service name diverges from its `apiKeyEnv` (e.g. `slack` vs `SLACK_API_KEY`).

## The fix: key the fakes document by `secrets.<name>`

Make `secrets.<name>` (the service key) the **single identity** across all three layers, so the
fakes document matches what the guard already keys on, and the bridge disappears.

### 1. `runner/agent/credentials.js` — generate + write fakes by service name

`generateAgentFakes(services)` currently keys by `agent.name.split('.').pop()`. Change it to key
by `service.name`:

```js
export function generateAgentFakes(services) {
  const byName = new Map()
  for (const service of services) {
    if (typeof service?.name !== 'string') continue
    byName.set(service.name, fakeFor())
  }
  return byName
}
```

`writeAgentFakes(box, byName)` is unchanged — it serializes `byName`'s keys verbatim, so once
the keys are service names, the document is too.

`placeAgentFakes(box, byName, services)` collapses: the `apiKeyEnv -> service.name` mapping is
removed because the keys are already service names.

### 2. `docker/agent/place-credentials.js` — look up by the `secrets` key

`main()` iterates `Object.values(manifest.secrets)` and derives the fake-lookup key by
`agent.name.split('.').pop()`. Change it to iterate `Object.entries` and use the **outer key**
as identity (authoritative, not a re-read of `service.name`):

```js
for (const [serviceName, spec] of Object.entries(manifest?.secrets || {})) {
  const agent = spec && typeof spec === 'object' ? spec.agent : undefined
  if (!agent || typeof agent.name !== 'string') continue
  const fake = fakes[serviceName]          // was fakes[agent.name.split('.').pop()]
  if (typeof fake !== 'string' || !fake) continue
  const file = resolveAgentPath(agent.path)
  if (!file) continue
  if (!byFile.has(file)) byFile.set(file, [])
  byFile.get(file).push({name: agent.name, fake})
}
```

**The write target is unchanged**: `setPath(store, agent.name, fake)` still uses `agent.name`
as the *slot* (`refs.DEEPINFRA_API_KEY`, `SLACK_API_KEY`). Only the *lookup key* for the fake
value changes — `name` keeps meaning "where", and `secrets.<name>` is the only "who".

### 3. Nothing else changes

- `runner/actions/up.js#L117` `fakes.get(s.name)` already matches.
- `docker/guard/services/tls-interceptor.js` keys on `name`/`hostname`, not `apiKeyEnv`, already.
- `resolveService` in `runner/resolvers/guard.js` already returns `name` = service key.

## Out of scope (explicitly deferred)

Two `secrets` entries sharing one `apiKeyEnv`/slot (e.g. two services both writing
`refs.DEEPINFRA_API_KEY`) is **out of scope for now**. Under service-name keying that case would
generate two distinct fakes for one slot and last-writer-wins; we accept that risk until a real
need for credential sharing appears, at which point the sharing is introduced deliberately
(keyed by slot, not by service) rather than emerging accidentally from `apiKeyEnv` keying.

## Why this is the right direction

- **One identity, everywhere.** `secrets.<name>` is already what `guard.api_proxy` matches on and
  what the guard swap binds on. The fakes document should not speak a second language.
- **`name` is demoted to a pure pointer.** It should never be parsed for identity
  (`split('.').pop()` goes away as an identity operation in both the runner and the agent).
- **The bridge goes away.** `placeAgentFakes`'s `apiKeyEnv -> service.name` translation is the
  code smell that this doc removes.
