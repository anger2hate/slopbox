# Credential placement at agent boot — move `agent.path` resolution into `entrypoint.sh`

Status: **implemented.** This is the architectural change to move the *placement* of the
agent-side fake credential from the runner (host, pre-boot) into the agent's entrypoint
(container, pre-`dsh`), so the fake is written by the actor that ownership-resolves
container paths. Generation and swap-binding stay on the host. The `.env` credential format
work is **deferred until after this lands** — see
[Relationship to the `.env` proposal](#relationship-to-the-env-proposal).

## Why this exists

[`agent-mount-writability.md`](../agent-mount-writability.md) documents the gap this
design closes: the runner pre-writes credential files to a **host path** and relies
on that path being one of the agent's bind-mount sources. That resolution depends on
mounts, `mode`, and read-only-ness — none of which the runner should model. The
current code sidesteps it by hardcoding `/root/.dsh`
([`seedAgentCredentials`](../../runner/agent/credentials.js#L230-L256)) and ignoring
`agent.path`, which works but is the wrong actor deciding container-internal layout.

This proposal inverts the resolution: **the agent's own entrypoint materializes the
fake inside the container, where every path is process-writable (root) and where
`./`, absolute paths, and `$DSH_HOME` mean exactly what the running `dsh` process
will see.**

## The split: generation vs. placement

The one value that must exist on *both* the guard and the agent is the **fake**
(the `proxy_secret` the guard swaps *to*). That imposes an ordering the entrypoint
cannot own, so the two concerns are deliberately split:

| Concern | Owner | When | Why |
|---|---|---|---|
| **generate** the fake | runner (host) | during `up`, before sealing | guard must bind fake↔real in the sealed payload |
| **bind** fake ≡ `proxy_secret` | runner (host) | seal step | [`sealBoxSecrets`](../../runner/actions/up.js#L108-L130) |
| **place** the fake into the agent's final file/path | agent `entrypoint.sh` | after boot, before `exec dsh` | only it resolves container paths without mount guesswork |

The guard decrypts the sealed payload on startup
([`decryptSecrets`](../../docker/guard/util/secrets.js#L28-L77)) and performs the
`proxy_secret → real key` swap
([`swapFor`/`swapSecret`](../../docker/guard/services/tls-interceptor.js#L296)). That
seal happens **before** the container boots, so the fake is generated and bound on
the host first; the entrypoint only *places* the already-generated fake.

## Delivery: a new read-only mount

The fake has **no secrecy value** — it is not the real key, and the guard swaps it
out before any request leaves. So it need not be encrypted; the only concern is
**observability** ("what exactly is being fed into the agent"). A plain read-only
bind mount satisfies that: the file is inspectable on the host before the container
starts, and immutable inside the agent.

This follows the existing non-secret read-only precedent — the CA cert is already
mounted read-only into the agent and installed at boot
([`entrypoint.sh`](../../docker/agent/entrypoint.sh#L26-L30),
[`agentVolumes`](../../runner/lib/compose.js#L18-L26)):

```
${box.stateDir}/fakes:/slopbox-fakes:ro
```

The new host-side file the runner writes per `up` (analogous to `ca.crt` and
`slopbox.patch.yml`) is a plain, non-secret document mapping each service's
**apiKeyEnv placement name** → fake (the key is the `last` segment of the service's
`agent.name`, e.g. `DEEPINFRA_API_KEY` — exactly the `refs.<name>` slot the entrypoint
writes into):

```yaml
# <box>/.slopbox/fakes  (mounted read-only at /slopbox-fakes)
# Written as JSON (a strict subset of YAML) so the entrypoint reads it with node's
# stdlib — the agent image has no standalone `yaml` module.
{"DEEPINFRA_API_KEY": "<generated-fake-1>", "MODAL_API_KEY": "<generated-fake-2>"}
```

The `agentVolumes` list gains two read-only entries; the source dir is provisioned by
the runner the same way `ca/` and the workspace are:

```
${box.stateDir}/fakes:/slopbox-fakes:ro
${box.stateDir}/agent.config.yml:/slopbox-agent-config.yml:ro
```

## The entrypoint step

[`entrypoint.sh`](../../docker/agent/entrypoint.sh) already materializes
container-local state right before `exec dsh` (CA cert, `NODE_EXTRA_CA_CERTS`). The
placement step slots in immediately before that `exec` and is **driven by the
generated `agent.config.yml` manifest** (read-only mounted at
`/slopbox-agent-config.yml`) — the same `secrets:` syntax `config.yml` uses, so the
agent-side seeding is uniform between the two files:

1. read `/slopbox-agent-config.yml` (the generated manifest) and `/slopbox-fakes`
   (the read-only-mounted fake values);
2. for each `secrets.<service>.agent` slot, look up the fake by its placement name
   (`agent.name`'s last segment) and write it into the **file at `agent.path`**
   under the dotted slot `agent.name` — `agent.path` is a *container-resolved* path
   (defaulting to `~/.dsh/.credentials.yaml`, the file `dsh`'s `apiKeyEnv` resolver
   reads), expanded by the entrypoint inside the container where it is unambiguous;
3. then `exec dsh …`.

Crucially, `agent.path` here is **authoritative and overridable per service**, not a
hint: the entrypoint writes exactly where the manifest says, resolving `~`/relative
paths in-container. This is what makes the mechanism uniform with `config.yml` — a
credential declared in `config.yml` and one auto-generated in `agent.config.yml`
behave identically because both drive the same path/name placement.

## What this buys

1. **Kills the mount-writability gamble.** No host-side resolution of container
   paths at all. `/root/.dsh` is always rw in the container, and `dsh` reads it, so
   the write target is invariant across `mode`.
2. **Dir-mode stops being a special case.** The `:ro` project mount is irrelevant —
   placement happens at `$DSH_HOME`, which is always writable inside the container.
3. **Matches the CA-cert precedent.** Non-secret, agent-visible material is already
   delivered read-only and installed at boot; the fakes mount is the same shape.
4. **The runner's job is generation + spec, not placement.** The runner generates
   and records each fake and emits `agent.config.yml`; the entrypoint places. The
   runner never resolves a container target path, so `mode`/mount/read-only-ness
   cannot leak into it.
5. **Observability.** Because the fakes are a plain read-only file on the host, "what
   the agent got fed" is inspectable with a single `cat` before the box boots — the
   debugging surface the non-secret choice buys.

## Costs / decisions to keep explicit

1. **New mounts + host files.** Two more read-only entries in `agentVolumes`
   (`fakes` and `agent.config.yml`), two more `<box>/.slopbox/` artifacts, and the
   `read-only` semantics to preserve. Low cost, but real: they must be cleaned by
   `clear` and excluded from any secret-domain scan (both non-secret by
   construction).
2. **Ordering invariant.** Placement (entrypoint) is strictly downstream of
   generation + seal (runner). This is already true; the proposal makes it explicit
   so a future change cannot invert it.
3. **`agent.config.yml`'s per-service `agent.path` is the contract.** The entrypoint
   writes to exactly the file `agent.path` names (defaulting to the container
   `~/.dsh/.credentials.yaml` that `dsh`'s `apiKeyEnv` resolution reads). "Any dotenv
   anywhere" is **not** what this buys; it buys placement at the path the manifest
   declares, resolved in-container, not arbitrary runner-chosen paths.
4. **Fakes are non-secret by design.** This only holds because a fake has no value
   without the guard's in-memory real key. If a future auth method made the
   agent-held token meaningful on its own, the read-only plain mount would need to
   be revisited.

## Open questions — resolved

1. ~~Should the fakes document carry only the fake (name → fake), or also the
   `agent`-side `type`/`name` hints~~ — **Resolved:** it carries only the fake, keyed by the
   apiKeyEnv placement name (the `last` segment of `agent.name`, e.g. `DEEPINFRA_API_KEY`).
   The entrypoint writes that name under `refs.<name>`; the `type`/`name` hints are not
   needed until the `.env` proposal lands and can be added then.
2. ~~Does `agent.path` need to be dropped from the manifest entirely~~ — **Resolved:**
   it is **authoritative**, the entrypoint's placement source of truth. The runner
   emits it verbatim per service (defaulting to the container `~/.dsh/.credentials.yaml`)
   and the entrypoint resolves + writes that exact path in-container; a per-service
   override flows through, which is what makes placement uniform with `config.yml`.
3. ~~Should the entrypoint preserve a human-declared value (write-if-absent)~~ — **Resolved:**
   no. Fakes are freshly generated on every `up` and the entrypoint always overwrites the
   `agent.name` slot with the current fake. A pre-existing value is irrelevant — the fake
   must land exactly where the guard expects to swap it, so any stale/foreign value in the
   store is replaced.

## Relationship to the `.env` proposal

The dotenv/`.env` support in
[`env-credential-files.md`](env-credential-files.md) is **deferred until after this
change is implemented**, and this doc is the dependency it waits on. The reason is
structural: the `.env` proposal's agent-side decisions — per-half `./` path roots,
where `agent.path` resolves, and the mount/seedability constraint it runs into — are
all **downstream of how placement works**. Implementing `.env` first would harden
the host-side name-writing seam this doc removes, forcing an immediate rewrite.

The correct order is:

1. **This change** — establish that the agent's fake is *placed by the entrypoint*
   into each service's `agent.path` as declared in `agent.config.yml` (defaulting to
   the container `~/.dsh/.credentials.yaml` `dsh` actually resolves), with
   generation/sealing staying on the host and the fake delivered read-only.
2. **Then `.env`** — lay the `env` file-format support on top of the now-correct
   placement seam, at which point the open question of whether the agent half ever
   needs a dotenv *mirror* (vs. the structured store) can be answered against a
   stable, real placement path instead of against today's host-side guesses.

Until this lands, the `.env` doc's scope/section on seeding the agent half should be
read as provisional — its final shape depends on the outcome of open questions
[#1](#open-questions) and [#2](#open-questions) here.

## Non-goals / explicitly rejected

- **No entrypoint key *generation*.** The entrypoint never generates; it only
  places a value the runner already produced and sealed, overwriting whatever was
  there (fresh fake every `up`).
- **No encrypted delivery of fakes.** They are non-secret; a plain read-only mount
  is more inspectable and just as safe.
- **No change to the swap path.** Generation, sealing, and the guard's
  `proxy_secret → real-key` substitution are untouched.
