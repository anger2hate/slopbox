# `workdir/` + `mounts:` (primary-mount rename, config schema, dir-mode gate)

The workdir and mounts** (number provisional; renumber if taken).

This is a design/spec document, not the implementation. It defines the target
naming, config schema, store layout, and the dir-mode declaration gate, so the
work can proceed against a single agreed contract. It supersedes the `clone`
vocabulary everywhere and removes the `workspace` concept.

## Motivation

Four problems converge here:

1. **`clone/` is the wrong name.** It is literally inaccurate in dir mode (the
   "clone" is a plain synced copy with no `.git`), so the README must keep
   qualifying it ("repo mode: git clone; dir mode: read-only one-way synced
   copy"). The directory names a *mechanism* when it should name a *role*: the
   thing mounted at the agent's workdir.
2. **Single-mount is too narrow.** Real uses need more than one exposed path:
   a repo plus a data directory, several microservice repos side by side, a
   folder of PDFs plus a scratch output. Today that is inexpressible.
3. **`workspace/` is a special case** — a writable, persistent, store-resident
   directory with no source. In a mounts world it is a degenerate mount. Keeping
   it as a blessed concept means two mechanisms for one idea, and an auto-created
   directory users never asked for.
4. **Dir mode crosses the trust boundary too quietly.** `git clone` is an
   accidental allowlist (only committed bytes reach the agent); the dir sync is
   an implicit allow-everything — [workdir.js:26](../runner/lib/workdir.js#L26)
   skips only `.slopbox`, so untracked `.env` files, keys, and the full working
   trees of nested repos all cross. A directory of repos pointed at `~/projects`
   silently copies everything those repos never committed.

## Design principles (settled)

1. **One name, every layer.** The primary mount is the **workdir** — in the
   config (`workdir:`), the store (`workdir/`), the code (`box.agent.workdir`),
   the CLI (`clear workdir`), and the docs. No synonyms.
2. **Endpoints, not mechanisms.** Mount fields name the two machines, not a copy
   direction: `host:` (path on the dev's machine) ↔ `agent:` (path inside the
   agent container). `source`/`target` is rejected: our binds are store-mediated,
   so the real bind source is never the user's path — those names would describe
   the wrong hop. This matches the path-ownership rule and the `box.host` /
   `box.agent` namespaces from SLO-18.
3. **Store mediation invariant.** The compose file may only bind paths under the
   store root (`~/.slopbox`). Every mount is materialized into the store; nothing
   else is ever shared. This is what keeps the colima/Docker-Desktop file-share
   shrinkable to exactly `~/.slopbox`, regardless of how many mounts exist. A
   test asserts every generated volume source starts with `storeRoot()`.
4. **What you declare is what exists.** Nothing is auto-created. The `workspace`
   concept is removed entirely — zero-config dir mode is simply read-only. If a
   user wants scratch output, they declare a source-less mount (see scratch
   mounts below). Config files must not advertise unimplemented features —
   `ignore` is dropped from the schema until it actually filters copies.
5. **`read_only` and persistence are one knob.** `read_only: true` = fresh
   snapshot, regenerated on each `up`; `read_only: false` = persists, agent
   edits survive. Coupling these deletes the footgun state (writable +
   regenerated = silently eaten edits) by construction. The default follows the
   mode: `repo` → writable/persistent; `dir` → read-only/fresh. This reproduces
   today's behavior exactly, and makes review-only repo access (`read_only: true`
   on a repo) available for free.
6. **The workdir is a fixed point.** Its `host` is the box path (the box's
   identity — "one path → one agent" is untouched) and its `agent` path is
   derived (`/<basename>`). It can never be omitted, repositioned, or re-sourced;
   the config key carries *policy only*. Mounts are the variable part.
7. **Auto-detection can only produce `repo`.** Presence of `.git` directly inside
   a path is evidence of code; absence is ambiguity. Dir mode must be declared
   explicitly — see the gate below.
8. **Fail before provision.** The gate walks, prints, and exits before any store
   dir, store bytes, or docker resources are created.

## Naming map

| layer | primary mount | extra mounts |
|---|---|---|
| config key | `workdir:` | `mounts:` |
| store dir (`~/.slopbox/projects/<name>/`) | `workdir/` | `mounts/<name>/` |
| `box` facts | `host.workdir_path`, `agent.workdir` | `mounts[]` records |
| CLI / docs | "the workdir" | "mount `/data`" |

The config keys *are* the store directory names. Nothing to translate.

## Config schema (authoritative)

```yaml
# slopbox.yaml

# The workdir — the box path you ran `slopbox up` against. Policy only:
# no `host` (it IS the box path) and no `agent` (derived: /<basename>).
workdir:
  mode: dir | repo        # optional — default: auto-detect (.git directly inside)
  read_only: boolean      # optional — default follows mode (repo: false, dir: true)

# Additional mounts. Presence of this key means you own the whole extras list.
mounts:
  - host: ~/path          # host path (~ expanded); required unless scratch
    agent: /path          # container path — default /<basename(host)>
    mode: dir | repo      # optional — auto-detected per host path
    read_only: boolean    # optional — default follows mode

  - agent: /notes         # scratch mount: no `host` = empty, writable, persistent
```

**Scratch mounts.** A mount with no `host` materializes as an empty writable
directory in the store that persists across `up`. `agent` is required, and
`read_only`/`mode` do not apply (validation error if set). This is the general
form of what `workspace` used to be — explicit now, never automatic.

**Interactions with the rest of the file:** `runtime`, `network`, `secrets`,
`guard` are unchanged. Top-level **`mode:` is removed** (clean break,
pre-release): the validator rejects it with the specific error
`top-level "mode" moved to "workdir.mode"`. Top-level **`mount:` is removed**;
its (never-implemented) `ignore` field goes with it.

### Validation rules (fail-closed, per existing schema behavior)

- `agent` must be an absolute path; extra-mount `agent` values must be unique
  and must not collide with the workdir's derived `agent` path or with
  `/<basename>` of the store layout — the **`agent` value is the mount's name**:
  store dirs are `mounts/<basename(agent)>/`, so unique targets give unique,
  human-meaningful store paths with no separate `name` field.
- `host` must exist and be a directory.
- `mode`, if present, is `dir` | `repo` (same enum as today).
- A scratch mount sets `agent` only.

### Defaults

| field | default |
|---|---|
| `workdir.mode` | auto-detect: `.git` directly inside the box path → `repo` |
| `workdir.read_only` | `repo` → `false`; `dir` → `true` |
| `mounts` | absent → no extra mounts (no auto-anything) |
| per-mount `mode` | auto-detect against that mount's `host` |
| per-mount `agent` | `/<basename(host)>` |
| per-mount `read_only` | follows that mount's mode |

No config file at all reproduces today's behavior *minus* workspace: a repo box
gets a writable persistent clone under `workdir/`; a dir box hits the gate (next
section) and then gets a read-only fresh sync under `workdir/`.

## Store layout

```
~/.slopbox/
  projects/
    <projectName>/          # unchanged derivation (slug-digest)
      workdir/              # primary mount: git clone (repo) or synced copy (dir)
      mounts/               # only when extra mounts are declared
        <name>/             # per mount, <name> = basename(agent path)
      config/local.yaml
      ca/  logs/  .dsh/  secrets/         # secrets dir: secrets/secrets.key (0700 dir; 0600 key), mounted rw; reaped by the runner after up
      docker/compose.volumes.yaml          # generated override (accumulates all binds)
      agent/manifest.json                  # generated agent runtime contract
      debug/resolved-box.json              # generated, redacted diagnostic snapshot
```

The `<box>/.slopbox` symlink view is unchanged.

## Materialization semantics

| mount | what lands in the store | on each `up` |
|---|---|---|
| workdir, repo, writable (default) | `git clone` (committed bytes only) | resume existing clone |
| workdir, repo, read_only | `git clone` | regenerate (delete + re-clone) |
| workdir, dir, read_only (default) | plain copy of the directory | regenerate (delete + re-copy) |
| workdir, dir, writable | plain copy | persist (one-way divergent copy; user pulls results back manually) |
| extra mount (any mode) | same per-mode rules, under `mounts/<name>/` | same per-`read_only` rules |
| scratch mount | empty directory | persist |

Mechanism follows mode; freshness follows `read_only`. Nothing else varies.

The "plain copy" carries regular files and directories plus relative symlinks whose
fully-resolved target stays inside the copied root (internal links — pnpm workspaces,
`node_modules/.bin` shims — keep working); absolute links (the target string is a host
path — it would leak into the container and dangle there), links escaping the root, and
dangling links are dropped. Nothing is ever chased.

## The dir-mode declaration gate

**Rule:** auto-detection may only produce `repo`. If the path has no `.git`
directly inside (and, later, for any declared mount whose `host` has none), dir
mode must be *declared* — via `--mode=dir` or `mode: dir` in the config. An
undeclared dir-mode `up` is an error, and the error is the onboarding:

```
$ slopbox up --path /data

slopbox: /data is not a git repository — dir mode must be declared explicitly.

  Unlike repo mode (which copies only committed files), dir mode copies the
  ENTIRE directory — including untracked files, .env files, keys, and other
  secrets — into ~/.slopbox/projects/<name>/workdir, where the agent can read
  it. The copy is read-only to the agent and re-synced on each up.

  what would be copied ....... 3,412 files, 214 MB
  nested git repositories .... 2 (their untracked files are included too)

  to proceed:
    slopbox up --mode=dir        # for this invocation only
    # or durably: workdir.mode: dir in slopbox.yaml
```

**Mechanics:**

- **New CLI flag:** `--mode=dir|repo` on `up` (and accepted by verbs that take
  `--path`, for symmetry of first contact). This deliberately retires the
  README's "you never pass a `--mode` flag" promise; its replacement is "repos
  are automatic; a directory tells you exactly why it isn't".
- **One walk, three facts.** The gate walks the tree and reports file count,
  total size, and nested `.git` count (the `~/projects` footgun caught in the
  act). Enumeration is **capped** (advisory: ~50k files / ~10 GB); past the cap
  it reports lower bounds and notes enumeration stopped. Fast and true, never
  exact-at-all-costs.
- **Declared once, remembered.** A `--mode=dir` declaration is recorded in a
  runner-managed record under the store dir (exact file an implementation
  detail), so repeat ups are flag-free. `workdir.mode: dir` in config is the
  durable/committed path. `clear` resets the declaration; the next `up` re-gates.
- **Ordering:** resolve path → detect no `.git` → check declaration (flag, then
  config, then record) → undeclared: walk, print, exit non-zero. Nothing is
  created. It is an error, not a prompt — scripts fail with instructions; no
  `-y`, no TTY behavior.
- **Per-mount, later:** the same gate applies to extra mounts when the mount
  pipeline lands (a mount `host` without `.git` needs `mode: dir` on that mount).

## Code shape (target)

- [`runner/resolvers/host.js`](../runner/resolvers/host.js): `CLONE_DIR` →
  `WORKDIR_DIR = 'workdir'`; add `MOUNTS_DIR = 'mounts'`; `clonePath()` →
  `workdirPath()`; `workspacePath()`/`WORKSPACE_DIR` **deleted**; `mountPath()`
  (and `box.host.mount`) **removed** — `workdir_path` is the single source for the
  workdir bind; new `mountStorePath(agentTarget)` builder. `box.host.clone_path` →
  `box.host.workdir_path`; `workspace_path` deleted.
- [`runner/lib/workdir.js`](../runner/lib/workdir.js) (formerly `runner/lib/clone.js`):
  unchanged mechanism (clone vs copy), renamed and generalized per mount;
  `ensureClone` → `ensureWorkdir` + `ensureMount`.
- [`runner/types/config.js`](../runner/types/config.js): top-level `mode` and
  `mount` removed; `workdir` and `mounts` added per the schema above, with the
  specific migration error for top-level `mode`.
- [`runner/resolvers/config.js`](../runner/resolvers/config.js): mode resolution
  becomes `workdir.mode ?? detect(path)` (per mount for extras).
- [`runner/lib/gate.js`](../runner/lib/gate.js) (new): capped enumeration +
  declaration check + the error message. Read-only; called from
  [`runner/actions/up.js`](../runner/actions/up.js) before any provisioning.
- [`runner/lib/compose.js`](../runner/lib/compose.js): workspace volume deleted;
  per-mount binds appended (`<store-path>:<agent>[:ro]`); all sources asserted
  under `storeRoot()`.
- [`runner/actions/clear.js`](../runner/actions/clear.js),
  [`bin/slopbox.js`](../bin/slopbox.js): scope `clone` → `workdir`
  (`mounts` scope arrives with the mount pipeline).
- [`runner/lib/store.js`](../runner/lib/store.js): `ensureWorkspace` deleted;
  gains the declared-mode record.

## Files touched (checklist)

| file | change |
|---|---|
| `runner/resolvers/host.js` | constants/builders renamed; workspace deleted; mounts builders added |
| `runner/resolvers/agent.js` | unchanged (`containerWorkdir` already is the primary `agent` path) |
| `runner/resolvers/config.js` | `workdir.mode ?? detect`; gate-relevant facts surfaced |
| `runner/resolvers/status.js` | declared-mode fact added |
| `runner/types/config.js` | schema rewritten (workdir/mounts; mode/mount removed; migration error) |
| `runner/lib/clone.js` | renamed `workdir.js`; generalized per mount |
| `runner/lib/gate.js` | new |
| `runner/lib/compose.js` | workspace volume out; per-mount binds; store-root assertion |
| `runner/lib/store.js` | workspace provisioning out; declared-mode record |
| `runner/actions/{up,status,clear}.js` | output strings; gate call; scope rename; `status` lists mounts |
| `bin/slopbox.js` | `--mode` on `up`; `clear` scope help text |
| `README.md` | rewritten: workdir vocabulary, mounts, gate, no workspace, mode-flag promise retired |
| `test/suites/{mode,clear,compose,resolve-box}.js` | renamed expectations + new gate/schema/mount coverage |

## Test impact

- Existing suites are the safety net for the rename: expectations move
  `clone` → `workdir`, `clone_path` → `workdir_path`; workspace assertions are
  deleted, not ported.
- New coverage: schema validation for `workdir`/`mounts` (defaults, collisions,
  scratch mounts, the `mode` migration error); the gate (undeclared → exit with
  message + nothing created; declared via flag/config/record → proceeds; capped
  enumeration lower bounds; nested-repo count); store-root invariant on
  generated volumes.

## Decisions (settled in discussion)

1. **`clone/` → `workdir/`** — the name describes the role, not the mechanism;
   correct for both modes.
2. **Host-side names stay generic**, never `<box.name>`: the basename would
   collide with the user's real tree in prompts/editors/git. (The agent side
   keeps the box basename — one referent per namespace.)
3. **`workspace` removed as a concept.** No auto-created writable directory;
   scratch mounts are the explicit general form.
4. **`host`/`agent` mount fields**, not `source`/`target` — endpoints, not
   copy direction; matches `box.host`/`box.agent` namespacing.
5. **`workdir:` config key for the primary**, not `mount:` — fixed point vs.
   variable parts; one name every layer; no singular/plural typo trap.
6. **`read_only` ↔ persistence coupled**; defaults follow mode.
7. **Clean break, pre-release:** top-level `mode` rejected with a specific
   migration message; no deprecation alias.
8. **`ignore` dropped from the schema** until implemented; a config file must
   not lie.
9. **Dir mode requires declaration** (flag, config, or remembered record);
   auto-detection yields `repo` only; undeclared dir mode errors with how-to +
   consequences + measured size/nested-repo count, before anything is created.
10. **Store mediation invariant:** compose binds only under `storeRoot()`,
    asserted by test.

## Out of scope (deliberately deferred)

- `ignore` patterns / built-in secret denylist / `.gitignore` filtering in dir
  copies (the gate's warning is the interim mitigation).
- Incremental/diff dir sync (full copy each `up` stands).
- Data-size *policy* (refusal thresholds); the gate reports sizes but does not
  enforce limits.
- Repo-mode committed-secret redaction.
- Deeper mount lifecycle verbs (`clear mounts`, per-mount re-sync).

## Implementation phases

1. **Rename:** `clone` → `workdir` across constants, builders, `box` facts,
   CLI scope, output strings, README, tests. No behavior change.
2. **Schema:** `workdir:` + `mounts:` in `types/config.js`; mode resolution via
   config; `mount`/`mode` removal with migration error; workspace deletion
   (resolver, lib, compose, README, tests).
3. **Gate:** `--mode` flag, `lib/gate.js`, declared-mode record, gate tests,
   README/dir-mode docs.
4. **Mount pipeline:** per-mount records, materialization under `mounts/<name>/`,
   per-mount binds + store-root assertion, `status` mount listing, multi-mount
   tests.

Phases 1–3 are independently shippable and preserve single-mount behavior;
phase 4 adds the new capability.
