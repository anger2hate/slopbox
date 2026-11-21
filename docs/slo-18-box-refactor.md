# SLO-18 — Refactor the `box` object (and segment `runner/resolvers/`)

Linear issue: **SLO-18 — Refactor `box` object** (High).

This is a design/spec document, not the implementation. It defines the target
shape of the resolved `box` facts object and the corresponding segmentation of the
`runner/resolvers/` folder, so the refactor can proceed against a single agreed
contract.

## Motivation

The box facts object is currently a **flat** bag of ~30 fields resolved in a single
`resolveBox()` in [`runner/resolvers/box.js`](../runner/resolvers/box.js). The fields
span several distinct concerns — host paths, the clone/mount, the network topology,
the UI relay, and derived state — but nothing in the object's shape signals which
concern a field belongs to. Consumers reach into `box.<flat-name>` everywhere, which
makes it hard to reason about ownership and hard to extend.

The goal is threefold:

1. **Segment `box` into namespaced sub-objects** so each concern has a home.
2. **Mirror that segmentation in `runner/resolvers/`** so each sub-object is resolved
   by a same-named resolver (`box.host` → `resolvers/host.js`, `box.network` →
   `resolvers/network.js`, …).
3. Use this as the **groundwork for refactoring `runner/resolvers/`** generally (and,
   downstream, for the `slopbox.yaml` JSON schema — see SLO-15, which should be
   written over these finalized names, not the current flat ones).

## Design principles

- **`box` remains the single read-only facts object** shared by every verb
  (`up`/`down`/`status`/`clear`). Resolvers *report* facts; they never write, clone,
  or mutate docker. Mutation stays in the actions and `runner/lib/*`.
- **Namespacing is by concern, not by implementation.** The segmentation below is a
  *shape* decision; grouping follows "what is this fact about" (host / network /
  state / …), so it lines up with the resolver filenames.
- **Backward-compatible consumer update is mechanical.** Every consumer that reads
  `box.<flat-name>` moves to `box.<group>.<name>`. There are no semantic changes to
  the facts themselves in this issue — only their names/grouping. (Any *behavior*
  changes are out of scope and belong in their own issues.)
- **`Object.freeze` stays** at each level (top and each sub-object) to keep the
  object read-only.
- **snake_case keys** for all namespaced fields (`config_dir`, `ui_relay`, `host_ip`),
  matching the issue's table, the `config.yaml` convention (`api_proxy`, `read_only`),
  and SLO-15's schema direction.
- **`host` is the machine**, not a network address. `host` is reserved as the
  *namespace* for machine/path-derived facts. The published UI address is *not* a
  host fact — see `ui_relay` below.
- **Path ownership rule** (settled): a filesystem path is grouped by *whose*
  filesystem it names —
  - a path on the **host machine** → `box.host.<prop>`
  - a path **inside the agent container** → `box.agent.<prop>`
  - a path **inside the guard container** → `box.guard.<prop>`
  This is the single rule for placing every path-valued field.

## Target `box` shape

The mapping below is the authoritative rename table from the current flat field to
its new namespaced home. Grouping follows the resolver names.

### `box.host` — resolved by `resolvers/host.js`

The actual **machine** — path-derived facts and the box's identity.

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `path` | `host.path` | Absolute, directory-guarded box path. |
| `name` | `host.name` | Basename of the box path. |
| `project` | `host.project` | Compose project name. |
| `configPath` | `host.config_path` | Host path to the config file. |
| `configDir` | `host.config_dir` | Host path to the config/state dir. |
| `stateDir` | `host.state_dir` | Canonical host state dir. |
| `clonePath` | `host.clone_path` | Host path to the clone/synced input. |
| `mount` | `host.mount` | Host path mounted at `agent.workdir` (a host path; == `clone_path` in dir/repo mode). |
| `workspacePath` | `host.workspace_path` | Host path to the writable workspace. |
| `composeFile` | `host.compose_file` | Host path to the base compose file. |
| `composeVolumesFile` | `host.compose_volumes_file` | Host path to the generated volumes override. |

> `clone_path`, `mount`, `workspace_path`, `state_dir`, `config_path`,
> `config_dir`, and the compose files are all **paths on the host machine**, so they
> belong here by the path ownership rule — even though the agent/guard *consume* them
> via mounts.

### `box.agent` — resolved by `resolvers/agent.js`

Agent-container facts, including **paths inside the agent** and the agent's identity.

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `service` | `agent.service` | Agent service name (`agent`). |
| `agentPort` | `agent.port` | Agent port (`3080`). |
| `workdir` | `agent.workdir` | Container workdir (a path *inside the agent*). |

### `box.network` — resolved by `resolvers/network.js`

Sandbox network facts.

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `subnet` | `network.subnet` | Derived `/29` subnet. |
| `guardIp` | `network.guard_ip` | Guard's static IP. |
| `agentIp` | `network.agent_ip` | Agent's static IP. |
| `egress` | `network.egress` | `on` / `off`. |

### `box.guard` — resolved by (part of) `resolvers/guard.js`

Guard-container facts, including paths/values **inside the guard**. This is a thin
namespace today — the only guard-owned facts are the resolved `api_proxy` table (which
stays under `config`) and any guard-container paths that surface later. It exists so
the path ownership rule has a third, symmetrical home.

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| *(none today)* | *(reserved)* | Placeholder for future guard-container paths/ports. |

### `box.ui_relay` — resolved by `resolvers/ui-relay.js`

UI relay / publish facts. The published UI address is `127.0.0.1:<port>` — loopback
is hardcoded in `docker/compose.yaml` and `up.js` (`127.0.0.1:${SLOPBOX_UI_PORT}`), so
we surface **only the port** as a derived fact and keep the IP as an explicit constant.

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `hostPort` | `ui_relay.host_port` | Deterministic loopback publish port. |
| *(hardcoded `127.0.0.1`)* | `ui_relay.host_ip` | Constant `127.0.0.1` (introduced for symmetry; not currently read from anywhere). |
| `uiPublishService` | `ui_relay.publish_service` | Service that publishes the port (currently `guard`). |

### `box.state` — resolved by `resolvers/state.js`

Derived durable-state facts (booleans — *not* the config data).

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `configExists` | `state.config_exists` | Whether config.yaml exists. |
| `repoExists` | `state.repo_exists` | Whether the clone has been materialized. |

### `box.config` — resolved by `resolvers/config.js`

The validated config object and facts derived *from* it (the config data, not path or
state facts).

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `config` | `config` (top-level, unchanged) | The validated config object (the input, not a "state" fact). |
| `mode` | `config.mode` | Effective `dir` / `repo` mode. |
| `apiProxy` | `config.api_proxy` | Resolved api_proxy table. |

### `box.runtime` — resolved by `resolvers/runtime.js`

Runtime-facts, forked from `isRunning` (queried from docker, not derived from path or
config).

| Current flat field | New field | Notes |
|--------------------|-----------|-------|
| `isRunning` | `runtime.running` | Whether the stack is up. |
| `host` | `runtime.host` | Published `127.0.0.1:port` when running (else `null`). The old flat `host` field is renamed here — `host` is now reserved for the machine namespace. |

> **Collision resolved (decision 1):** the flat `host` field (published UI address)
> collided with the `host` *namespace*. It is renamed to `runtime.host`; `host.*`
> is reserved for machine/path facts. (Nothing actually reads the runtime address as
> a fact — `status` prints it, and `up` recomputes the string from `ui_host_port`,
> so the field is essentially display-only today.)

## Target `runner/resolvers/` layout

The folder should mirror the box segmentation. `resolveBox` becomes a thin
orchestrator that calls the sub-resolvers and assembles the namespaced object.

```
runner/resolvers/
  base.js         (unchanged: path-derived core — feeds host + identity)
  name.js         (unchanged: projectName / containerWorkdir / slug helpers)
  layout.js       (unchanged: on-disk layout constants & path builders)
  host.js         # NEW: assembles box.host (machine paths + identity) from base + layout
  agent.js        # NEW: box.agent (service/port/mount/workdir)
  guard.js        (extended: box.guard namespace, plus its existing api_proxy resolution)
  network.js      (consolidates: subnet/ip derivation + egress (from egress.js))
  ui-relay.js     # NEW: box.ui_relay (publish service + host port/ip)
  state.js        # NEW: box.state (configExists/repoExists)
  config.js       (extended: box.config — mode/api_proxy + validated config object)
  runtime.js      # NEW: box.runtime (running/published host)
  topology.js     (unchanged: SERVICE/AGENT_PORT/COMPOSE_FILE constants)
  egress.js       -> merged into network.js
  mode.js         (unchanged: mode detection)
  boxes.js        (unchanged: enumerate box stacks)
  box.js          (rewritten: orchestration only)
```

### Split vs. new-file decisions

- **`host.js`** — new. Currently these facts are inline in `base.js`/`box.js`.
  `host.js` aggregates `base.js` output plus the `layout.js` path builders into the
  `box.host` sub-object. **Every path on the host machine lands here** (see the path
  ownership rule): `path`, `name`, `project`, `config_path`, `config_dir`,
  `state_dir`, `clone_path`, `workspace_path`, `compose_file`, `compose_volumes_file`.
- **`network.js`** — already exists and already owns `proxySubnet`/`guardIp`/
  `agentIp`. The `egress` fact (currently in a separate `egress.js`) **moves here**,
  since egress is a network policy; `egress.js` is deleted (its doc comment about the
  egress boundary moves into `network.js` or the egress doc).
- **`guard.js`** — currently resolves `api_proxy`. It gains the (currently empty)
  `box.guard` namespace so any future guard-container path/port has a home; its
  `api_proxy` output stays under `config`.
- **`agent.js`**, **`state.js`**, **`ui-relay.js`**, **`runtime.js`** — new files that
  each own one sub-object. They keep themselves acyclic leaves (import `base`/`layout`
  but never `box.js`), preserving the leaf discipline `layout.js` already documents.

## `resolveBox` after the refactor (sketch)

```js
export async function resolveBox({path = '.'} = {}) {
  const base = resolveBase({path})

  const host = resolveHost(base)
  const {mode, config, configExists} = await resolveConfig(base)   // config-file resolver + mode
  const agent = resolveAgent(host, mode)                            // service/port/workdir
  const network = resolveNetwork(host)                              // subnet/ips + egress(config)
  const uiRelay = resolveUiRelay(host)
  const state = resolveState(host, configExists)                    // configExists/repoExists
  const runtime = await resolveRuntime(host, uiRelay, agent)

  return Object.freeze({
    host,
    agent,
    guard,
    network,
    ui_relay,
    state,
    config,
    runtime
  })
}
```

Each sub-resolver remains a pure/read-only function taking already-derived inputs,
so the ordering respects the existing dependency graph (base → host → everything
else).

## Consumer update checklist

These are the files that read `box.<flat-name>` today and must be updated to the
namespaced shape. This is mechanical (rename only; no behavior change).

| File | Fields referenced (flat → new) |
|------|-------------------------------|
| `runner/actions/up.js` | `path→host.path`, `configPath→host.config_path`, `stateDir→host.state_dir`, `mode→config.mode`, `workdir→agent.workdir`, `subnet/guardIp/agentIp→network.*`, `uiHostPort→ui_relay.host_port`, `egress→network.egress`, `composeFile/composeVolumesFile→host.*`, `project→host.project`, `service→agent.service`, `apiProxy→config.api_proxy`, `mount→host.mount` |
| `runner/actions/down.js` | `composeFile/composeVolumesFile→host.*`, `project→host.project`, `isRunning→runtime.running`, `path→host.path` |
| `runner/actions/status.js` | `isRunning→runtime.running`, `host→runtime.host`, `path→host.path`, `configExists→state.config_exists`, `mode→config.mode`, `mount→host.mount`, `configPath→host.config_path` |
| `runner/actions/clear.js` | `composeFile/composeVolumesFile→host.*`, `project→host.project`, `isRunning→runtime.running`, `stateDir→host.state_dir`, `path→host.path`, `clonePath→host.clone_path`, `host→runtime.host` |
| `runner/lib/compose.js` | `mode→config.mode`, `stateDir→host.state_dir`, `mount→host.mount`, `workdir→agent.workdir`, `workspacePath→host.workspace_path`, `composeVolumesFile→host.compose_volumes_file` |
| `runner/lib/clone.js` | `mode→config.mode`, `path→host.path`, `clonePath→host.clone_path` |
| `runner/lib/state.js` | `path→host.path`, `stateDir→host.state_dir`, `workspacePath→host.workspace_path` |
| `runner/lib/config.js` | `configPath→host.config_path` |
| `runner/lib/ca.js` | `configDir→host.config_dir` |
| `runner/lib/secrets.js` | `configDir→host.config_dir`, `apiProxy→config.api_proxy` |
| `runner/agent/credentials.js` | `configDir→host.config_dir`, `apiProxy→config.api_proxy` |
| `runner/agent/dsh.js` | `configDir→host.config_dir` |

## Test impact

[`test/suites/resolve-box.js`](../test/suites/resolve-box.js) asserts on the flat
shape directly (`box.path`, `box.mode`, `box.mount`, `box.configExists`,
`box.config`, `box.repoExists`, `box.egress`, `box.apiProxy`). These assertions move
to their namespaced equivalents (`host.path`, `config.mode`, `host.mount`,
`state.config_exists`, `config`/`config.mode`, `state.repo_exists`, `network.egress`,
`config.api_proxy`). **The tests are the safety net** for confirming the rename is
behavior-preserving; they should be updated in the same change and should still pass
untouched *except* for the renamed field paths.

## Decisions (settled)

1. **`host` = the actual machine.** `host` is the namespace for machine/path facts.
   The published UI address is *not* a host fact: loopback (`127.0.0.1`) is hardcoded
   in `docker/compose.yaml` and `up.js` (`127.0.0.1:${SLOPBOX_UI_PORT}`), so only the
   port is a derived fact. It lives at `ui_relay.host_port`, with `ui_relay.host_ip`
   (= `127.0.0.1`) as an explicit constant. If we later need a real host address, it
   stays in `ui_relay` (e.g. `ui_relay.host_ip`), never in a top-level `host`.
2. **snake_case** for all namespaced keys.
3. **Path ownership rule:** host filesystem paths → `box.host.*`; agent-container
   paths → `box.agent.*`; guard-container paths → `box.guard.*`. Applied without
   exception to every path-valued field. A path is grouped by **whose filesystem it
   names**, regardless of who consumes it: `path`, `clone_path`, `mount`,
   `workspace_path`, `state_dir`, `config_path`, `config_dir`, and the compose files
   are all host paths → `host.*`; `workdir` is an agent-container path → `agent.workdir`.

## Remaining minor items (default: decide inline while implementing)

- **`ui_relay.host_ip`** is currently a constant that nothing reads. Retaining it is
  optional; if we drop it, `ui_relay.host_port` alone suffices (and callers that need
  the loopback address hardcode `127.0.0.1` as they do today).
- **`box.guard`** is an empty namespace today. Keep it as documentation of intent, or
  omit it until a real guard-container path/port appears — either is fine; it is
  reserved either way so the path ownership rule stays symmetrical.

## Implementation phases (suggested)

1. **Write this contract into the tests first** — add assertions for the namespaced
   shape so the rename is pinned.
2. **Introduce the new resolver files** (`host.js`, `agent.js`, `state.js`,
   `ui-relay.js`, `runtime.js`), each as a pure leaf, with thin functions.
3. **Rewrite `box.js`** to orchestrate them and return the segmented `Object.freeze`
   object; consolidate `egress.js` into `network.js`.
4. **Update all consumers** (checklist above) to the namespaced fields.
5. **Delete/rename dead flat exports** and run the full test suite + lint.
6. **Follow-on:** write SLO-15's `slopbox.yaml` JSON schema over the finalized names
   (separate issue).
