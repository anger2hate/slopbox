# Agent mount writability — the gap between "container-writable" and "host-seeded"

Status: **design note (not a change).** This documents a real constraint the
credential-seeding design must honor, and which is easy to gloss over: the agent's
*writable* location from the runner's point of view is not the same as the agent's
*writable* location from its own point of view. The two are separated by the bind
mounts, and only a tiny set of container paths are durable, host-reachable write
targets.

## The problem in one sentence

The runner provisions credential files by writing to a **host path before the
container starts**; a write only becomes visible *inside* the agent if that host
path is one of the agent's bind-mounted sources. "The agent can write anywhere"
(which is true — it runs privileged/root) does not mean "the runner can seed
anywhere."

## The agent's mounts, exactly

[`agentVolumes`](../../runner/lib/compose.js#L18-L26) assembles the agent's four
bind mounts:

```js
[
  `${box.stateDir}/.dsh:/root/.dsh`,        // rw
  `${box.stateDir}/ca/ca.crt:/slopbox-ca.crt:ro`,  // ro
  `${box.mount}:${box.workdir}${ro}`,       // rw in repo mode, :ro in dir mode
  `${box.workspacePath}:/workspace`         // rw
]
```

`ro` is `':ro'` only when `mode === 'dir'` ([`compose.js#L19`](../../runner/lib/compose.js#L19)).

| Container path | Host source | Writable by the agent | Runnable seed target (host write) |
|---|---|---|---|
| `/root/.dsh` | `~/.slopbox/projects/<name>/.dsh` | yes | **yes** |
| `/slopbox-ca.crt` | `ca.crt` | no (`:ro`) | no |
| `/<workdir>` (e.g. `/slopbox`) | `box.mount` (clone / dir-sync) | repo: yes · dir: **no** (`:ro`) | repo: yes · dir: **no** |
| `/workspace` | `workspacePath` | yes | **yes** |

This is the whole writable-at-rest surface. Every other container path is either a
read-only mount or ephemeral image space the runner can neither pre-populate nor
read back after the container exits.

(`box.mount`, `box.workdir`, and `box.workspacePath` are defined in
[`layout.js`](../../runner/resolvers/layout.js): `workdir` is `/<basename>` per
[`containerWorkdir`](../../runner/resolvers/name.js#L28), `mount` is the clone or
dir-sync at `clonePath`, and workspace is `workspacePath`.)

## The two meanings of "the agent can write there"

They are distinct and must not be conflated in designs:

1. **Process-writability.** The agent runs `privileged: true`
   ([`compose.yml`](../../docker/compose.yml#L36)) and as root, so *any* path in the
   container — including `/`, `/etc`, or an unmounted dir — is writable *by the agent
   process at runtime*. This is about what the agent can do to its own filesystem.

2. **Seed-reachability.** A credential file the runner must place *before* the agent
   boots can only be placed at a host path that is a bind-mount **source**. This is
   about what the runner can pre-write and have the agent actually see. Only
   `/root/.dsh` and `/workspace` satisfy this unconditionally; `/<workdir>` does so
   only in repo mode.

Any design that says "seed the fake at `agent.path`" is silently asserting (2) for
whatever `agent.path` names. That assertion is false for most container paths.

## Consequences for the `.env` credential design

The `.env`-support proposal's "agent side seeds the fake into the same `.env` by
default" is correct only under narrow conditions, and wrong by default because of
this gap:

1. **`agent.path: ./.env` → `/<workdir>/.env` is `:ro` in dir mode.** The "seed in
   place" default cannot work for dir-mode boxes; the write would be refused or
   land nowhere durable. (See [`up.js#L148`](../../runner/actions/up.js#L148):
   "dir mode — read-only synced copy … writable output at `/workspace`".)

2. **It is a copy, not "the same file".** Host `./.env` resolves on the **host** to
   the live project file; agent `./.env` resolves in the **container** to the
   *mounted* clone/sync at `/<workdir>/<path>` — different bytes, and read-only in
   dir mode. The "same file both sides" framing overstates the symmetry.

3. **The agent can't see an unmounted host `.env`.** If the human's `.env` lives
   somewhere other than the project dir (it doesn't get mounted), the agent-side
   `.env` doesn't exist in the container, regardless of what the host half reads.
   The host half is fine (the runner reads any host path); the agent half is the one
   bounded by mounts.

4. **Only two guarantees exist.** A fake the runner must seed is safe **only** in
   `/root/.dsh` (always rw, and already the agent's `DSH_HOME`) or `/workspace`
   (always rw). Any rule that lets `agent.path` name the workdir mount must be
   conditioned on `mode === 'repo'`.

## The invariant a correct design must state

> The agent-side credential slot must resolve to a **bind-mount source** the runner
> writes on the host, in the mode the box is running. In dir mode that is
> `/root/.dsh` or `/workspace`; the `/<workdir>` project mount is off-limits for
> seeding.

`/root/.dsh` is the strongest default, because it is already the agent's resolved
`DSH_HOME` ([`agent/Dockerfile`](../../docker/agent/Dockerfile) `ENV
DSH_HOME=/root/.dsh`) and is what
[`seedAgentCredentials`](../../runner/agent/credentials.js#L230) already targets for
the structured `{version, refs}` store — the current code effectively already obeys
this invariant by ignoring `agent.path` and writing only there.

## What this does not change

- The **host** half is unconstrained by mounts: the runner reads the real key from
  any host path, mounted or not. The guard receives it already resolved and sealed
  (`SECRETS_ENCRYPTED`), so no host-side `.env` need be mounted for the swap itself.
- The **swap** path is unaffected: the guard swaps `proxy_secret` → real key in
  memory; the agent never reads the real key, so the agent never needs the host's
  real `.env` mounted.
- The **`/workspace`** mount and the `/<workdir>` mount stay as-is; nothing here
  proposes new mounts.

## Open questions worth deciding before implementation

1. In **repo mode**, is seeding into `/<workdir>/.env` acceptable (the project is a
   writable clone), or should seeding be restricted to `/root/.dsh`/`/workspace`
   unconditionally for uniformity?
2. If a dotenv must live at `/<workdir>` to be visible to the workdir, does that
   justify an rw re-mount of the project in dir mode, or is `/root/.dsh` (already
   the credential home) the only supported agent-side dotenv location?
3. If `agent.path` resolves to a non-mounted path, should the runner **fail loud**
   (rather than warn-and-degrade) specifically because the file would be invisible
   to the agent — unlike today's "no credential" which is indistinguishable from a
   genuinely missing key?
