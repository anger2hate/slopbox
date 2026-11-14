# Colima mount isolation: move all host state under `~/.slopbox`

> Status: proposal / design doc. Not yet implemented.

## The problem this solves

When slopbox runs on top of colima (or Docker Desktop), the **entire `$HOME`
is mounted into the Linux VM** by the desktop runtime itself — not by slopbox.
Colima shares `~` so that bind-mount sources under the home directory resolve
inside the VM; `/tmp` fails precisely because it is *not* part of that share.

Today every durable bytes slopbox writes live at `<project>/.slopbox/`, and
`<project>` is under `~/Code/...`, which is under the colima-shared `$HOME`.
Consequence: a compromise of the Linux VM can reach *everything* in `$HOME` —
`~/.ssh`, `~/.aws`, shell history, every other project — not just the one box's
sandbox.

The fix is not to stop slopbox from mounting; it is to **relocate every byte
slopbox puts on disk into a single new directory, `~/.slopbox`, and then shrink
the colima file-share to exactly that directory.** `~/.slopbox` contains only
cloned worktrees and non-secret runtime state (the guard keeps real credentials
in memory; see below), so a VM escape reaches nothing that isn't already
hostile-by-design.

### Why this is enough (the secrets argument)

The only slopbox state that touches real credentials is transient:

- `secrets.key` — an AES key, written once, mounted read-only, and **deleted on
  first use** by the guard (`runner/lib/secrets.js`, `docker/compose.yml`).
- `SECRETS_ENCRYPTED` — the AES-encrypted master credentials + resolved
  `api_proxy` table, passed as an environment blob, never landed as plaintext.
- The box CA (`ca.key`/`ca.crt`) is *deliberately* unencrypted because it has no
  intrinsic value (see `runner/lib/ca.js`).

Everything durable under `~/.slopbox` is therefore **non-secret**: clones,
`config.yml`, the agent's `.dsh` home, CA material, and logs.

### Nice property: scorched earth

With all state rooted at `~/.slopbox`, the entire blast radius of "everything
slopbox ever touched on this machine" is one directory:

```sh
rm -rf ~/.slopbox
```

No state scatters into `~/Code/<project>/.slopbox/` anymore.

---

## The layout

### Canonical store (the real bytes)

```
~/.slopbox/
  projects/
    <projectName>/              # projectName(path) — the basename-slug + 8-hex-hash from name.js
      clone/                    # repo mode: git clone; dir mode: one-way synced copy (mounted read-only, resets each up)
      workspace/                # dir mode only: writable agent output (persists across up)
      config.yml                # box config (moved)
      ca/                       # box-local CA (moved)
      logs/                     # guard logs (moved)
      .dsh/                     # agent dsh home (moved)
      secrets.key               # one-time AES key, owner-only (moved)
```

There is **no `mounts/` subdirectory.** `clone/` sits directly under
`<projectName>/`, the agent's work area is the box root itself.

`<projectName>` is the **existing** `projectName(path)` from
`runner/resolvers/name.js` — the lowercased basename slug plus the 8-hex
`sha256` digest. This reuses the deterministic, collision-resistant identity the
compose project already keys on, so:

- same path → same box → resume "just works",
- two same-named projects in different parents stay distinct.

### Project-local symlink (the human-facing view)

```
~/Code/<project>/.slopbox  ->  ~/.slopbox/projects/<projectName>/
```

A symlink so the box's files **appear** "next to the project" exactly where the
README documents them today (`.slopbox/config.yml`, `.slopbox/clone`, …). The
*bytes* live under `~/.slopbox`.

### Direction matters — gotcha

The symlink **must** point project → store (`~/Code/<project>/.slopbox →
~/.slopbox/projects/<name>`), **never** store → project. If the real bytes
stayed in `<project>/.slopbox/` and `~/.slopbox/projects/...` were a symlink
pointing back in, nothing would move off the colima-shared `$HOME` and the whole
exercise would be decorative.

### The one compose-level consequence

The bind-mount sources in `docker/compose.yml` currently interpolate
`${SLOPBOX_PATH}/.slopbox/...`. Those must be rewritten to the **canonical**
`~/.slopbox/projects/<name>/...` path, *not* to the project-local symlink path —
because after shrinking the colima share, the `~/Code/...` symlink is no longer
shared into the VM at all. The symlink exists purely for the human on the host;
nothing inside the VM should resolve through it.

---

## The `.slopbox/agent-repo` → `.slopbox/clone` rename

Alongside the relocation, rename the clone directory from `agent-repo` to
`clone`. In dir mode there was no clone, so `agent-repo` only ever made sense
for repo mode; once **both** modes clone (below), `clone` is the honest name.

- `runner/resolvers/box.js`: `CLONE_DIR = 'agent-repo'` → `'clone'`.
- `runner/resolvers/paths.js`: `repoClonePath` → `clonePath` (and re-point it at
  the store, see "code map").
- `runner/actions/clear.js`: scope `'agent-repo'` → `'clone'`.
- README + `.gitignore` wording: `agent-repo` → `clone`.

---

## Dir mode becomes a one-way sync (the unification)

With `dir` and `repo` both landing under `~/.slopbox/projects/<name>/clone`,
the `box.mount` decision in `runner/resolvers/box.js` line 60 collapses:

```js
// before
mount: mode === 'repo' ? repoPath : base.path,
// after
mount: clonePath   // always the thing we provision, for both modes
```

The remaining **semantic** difference between modes is the *source* and the
*contract* of what lands in `clone/`:

- **repo mode** — `git clone` of the repository, as today. Agent edits in place,
  you review and pull changes back.
- **dir mode** — a **plain recursive copy** of the directory into `clone/`,
  synced **one-way on `up`**, mounted **read-only**. **No `git` whatsoever.**

### Dir mode has a different contract than repo mode

Dir mode is for "here's a pile of files, go read/search/summarize them" — a
folder of documents, not a codebase under development. The agent never authors
back into your originals; it *reasons over* them and reports out. So dir mode is:

- **One-way.** `up` copies `project → clone/`. You add files, re-run `up`, the
  agent sees the fresh set. There is **no** copy-back; nothing to reconcile.
- **Read-only input.** The synced copy is mounted read-only, so the agent can't
  mutate the source of truth for the box's input.
- **Full copy each `up`** for now (delete + recopy). No incremental/diff logic —
  correctness and simplicity first; if a large doc tree makes this slow, that's a
  later concern.

> **Terminology / honesty note.** "Clone" is the umbrella name for "the thing in
> `clone/` the agent sees," but in dir mode `clone/` is really a *synced copy*,
> not a git clone, and "sync one-way" describes the semantics more accurately.
> `git` is used in repo mode only.

> **Read-only ≠ confidentiality.** The read-only mount is an *integrity*
> boundary on the input (the agent can't scribble into the synced docs), not an
> exfiltration control — a prompt-injected agent can still read and exfiltrate
> whatever it can see. Egress is a separate concern (out of scope here).

### The dir-mode workspace (writable output)

Dir mode's input is read-only, so the agent gets a **separate writable
workspace** for its own artifacts (summaries, notes, reports). Host-side it is a
sibling of `clone/`:

```
~/.slopbox/projects/<projectName>/
  clone/       # read-only input — the one-way synced copy of your docs
  workspace/   # writable output — the agent's artifacts (dir mode only)
```

In the agent container, `workspace/` is mounted at `/workspace` (the synced
`clone/` remains at `<workdir>`). So a dir-mode agent reads docs from its
workdir and writes results to `/workspace`.

- **Dir mode only.** Repo mode doesn't need it — the agent works in the clone
  itself and you review/pull. `workspace/` exists solely because dir-mode input
  is read-only.
- **Persists across `up`.** Unlike `clone/`, which regenerates (full copy) each
  `up`, `workspace/` is left untouched so a prior session's report survives an
  added document. `clear` should remove it with the rest of the box.

> The security property does **not** depend on dir mode cloning: both modes'
> mounts will already be under `~/.slopbox`. Cloning dir mode is the
> *unification* cleanup, listed separately so it can land independently.

---

## What is explicitly out of scope

- **`privileged: true`.** Deliberately left as-is. The agent should have full
  power inside its own sandbox (notably so it can run its own docker daemon /
  DinD). Real credential isolation comes from the mount surface, not from
  dropping container capabilities. Rootless / cap-scoped DinD is a separate
  hardening track (see `docs/security.md`).
- **Agent-level hardening** (rootless users inside the agent, etc.).
- **Cross-machine / portable box ids.** `<projectName>` stays path-derived.
  Rotating to explicit human-readable ids is a possible follow-up, not this fix.

---

## Code map

| Concern | Today | Target |
|---|---|---|
| State root | `<project>/.slopbox/` | `~/.slopbox/projects/<projectName>/` |
| Clone dir | `.slopbox/agent-repo` | `clone/` (directly under the project dir) |
| Workspace | — | `workspace/` (dir mode only; → `/workspace` in agent) |
| Mode → mount | `repo` → clone, `dir` → `base.path` (`box.js:60`) | both → `clonePath` |
| Compose mount sources | `${SLOPBOX_PATH}/.slopbox/...` | canon. `~/.slopbox/projects/<name>/...` |
| Durable writers | `lib/config.js`, `lib/secrets.js`, `lib/ca.js`, `agent/dsh.js` | all read `box.configDir`, so they follow `configDir()` once it points at the store |
| `clear` scopes | `docker`, `agent-repo` | `docker`, `clone` |

Key insight: all durable writers (`ensureConfig`, `writeSecretsKey`, `ensureBoxCa`,
`seedDshHome`) already route through `box.configDir` / `box.clonePath`, and
`box.mount` / `compose.yml` are the only mount-site references. So the relocation
is mostly a change to `configDir()` / `clonePath()` (i.e. `resolvers/box.js` +
`resolvers/paths.js`) plus the `compose.yml` interpolation — not a rewrite of
every writer. `docs/dev-box-facts.md` should be updated in the same change.

---

## Existing boxes (manual fix)

No migration shim. Existing `~/Code/<project>/.slopbox/agent-repo` boxes stop
resuming after this lands. To recover one, by hand:

```sh
# from inside the project, with slopbox down
mkdir -p ~/.slopbox/projects/<projectName>
mv .slopbox/* ~/.slopbox/projects/<projectName>/   # config.yml, ca/, logs/, .dsh/, secrets.key
mv .slopbox/agent-repo ~/.slopbox/projects/<projectName>/clone
rmdir .slopbox
ln -s ~/.slopbox/projects/<projectName> .slopbox
```

(Or, honestly, `slopbox clear` then `slopbox up` to rebuild a fresh clone.)

---

## Open questions to resolve before implementation

1. **Colima reconfig.** Shrinking the share to `~/.slopbox` is a user-side step
   (colima/Docker Desktop config), not slopbox code. Document the exact setup in
   a `docs/colima.md` alongside this.
2. **`~/.slopbox` vs `~/Code` for `list`/`clear`.** Once state is canonical in
   the store, should `list` enumerate the store (walk `~/.slopbox/projects/`)
   rather than deriving from compose projects? Probably yes; that's the moment
   `clear`'s "one path → one box" story gets its authoritative registry.

Resolved: dir mode uses a plain one-way full copy (no `git`, no incremental sync
for now); read-only input mount; the `mounts/` subdirectory is dropped in favor
of `clone/` sitting directly under `<projectName>/`; dir mode adds a writable
`workspace/` (dir-only) that persists across `up` while `clone/` resets, mounted
at `/workspace` in the agent.
