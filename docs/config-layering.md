# Configuration layering: root `slopbox.yaml`, human-only config files, consent-by-existence

> **Path note:** this spec predates [store-artifact-layout.md](store-artifact-layout.md),
> which relocates the store layer from `.slopbox/config.yaml` to
> `.slopbox/config/local.yaml`. Schema and precedence are unchanged; only the filename and
> directory moved. Historical references to `config.yaml` below describe the pre-relocation
> layout.

This is a design/spec document, not the implementation. It defines four connected
changes to how a box's configuration is found, merged, persisted, and gated, so the
work can proceed against a single agreed contract.

1. **`<box>/slopbox.yaml` becomes the canonical config file**, with the hidden
   `.slopbox/config/local.yaml` layered over it (local wins).
2. **The runner never writes config.** Both yaml files are human-authored inputs; the
   only machine-written mode record (`declared-mode`) and the auto-seeded hidden
   `config.yaml` are deleted.
3. **The dir-mode gate consents by existence.** A box that has been up'd before (its
   `.slopbox` store symlink exists) needs no re-declaration on repeat `up`s.
4. **`up` keeps the store symlink uncommittable.** Repos get `.slopbox` appended to an
   existing `.gitignore` (exact pattern, idempotent); a missing file earns a printed
   note instead of a created file.

## Motivation

Three problems converge here:

1. **The canonical config is invisible.** The README calls `config.yaml` "the
   declarative, repo-committed way to configure a box," but that is false: `<box>/.slopbox`
   is a symlink into `~/.slopbox/projects/<name>/` ([store.js:16](../runner/lib/store.js#L16)),
   users are told to gitignore it, and the store path is keyed to the box's absolute
   path — copy the project and the config silently doesn't follow. It cannot be
   committed, shared with a team, seen by CI, or discovered on the GitHub repo page.
   Every comparable tool (`Dockerfile`, `compose.yaml`, `devcontainer.json`,
   `.editorconfig`) puts its config at the root, committed, where it advertises the
   tool and travels with the project.
2. **The runner writes config it has no business writing — and the copy bugs.** `up`
   auto-seeds `{workdir: {mode: …}}` into the hidden `config/local.yaml` when none exists
   ([up.js:63](../runner/actions/up.js#L63)). That write is redundant with detection
   (repo mode) and with the `declared-mode` record (dir mode) — a third copy of one
   fact. Worse, declaration precedence is flag → config → record
   ([mode.js:44](../runner/resolvers/mode.js#L44)), and the seeded config is written
   once and never refreshed, so it *outranks your latest flag*:

   ```
   slopbox up --mode=dir    # writes record=dir AND config {mode: dir}
   slopbox up --mode=repo   # overwrites record=repo; config untouched
   slopbox up               # no flag → config says dir → dir mode. Silently.
   ```

   Machine litter outranking human intent is the whole "why isn't my config doing
   anything" class of bug, and we generate the litter ourselves.
3. **The `declared-mode` record is a fourth copy of the same fact.** An entire file
   plus read/write/status machinery ([util/mode.js:18](../runner/util/mode.js#L18),
   [status.js:19](../runner/resolvers/status.js#L19)) exists to remember that a prior
   `up` was gated — which the box store's existence already proves. If `.slopbox/`
   exists and is symlinked to the canonical store, the box was provisioned; that
   *is* the memory.

## Design principles (settled)

1. **Canonical is visible.** `<box>/slopbox.yaml` is the primary config file:
   committed, reviewable, CI-visible, and carried with the project. The hidden
   `.slopbox/config/local.yaml` remains as the *optional* private layer for things you don't
   want in the repo (personal mounts, private endpoint tables, credential paths).
   Both files are optional; zero-config behavior is unchanged.
2. **Deep merge, local wins.** The effective config is
   `.slopbox/config/local.yaml` deep-merged over `slopbox.yaml`: tables merge key-by-key;
   scalars and lists **replace wholesale** (`mounts:` from one file replaces, never
   concatenates — concatenation would collide on duplicate `agent` paths); on any
   conflict the local (hidden) file wins. An explicit `null` in the hidden file clears a
   root-layer key. Both the committed file and arbitrary hidden litter (present from
   the era when the runner wrote config — moot pre-release) resolve in the hidden
   file's favor.
3. **Humans write config; the runner never does.** `ensureConfig`/`writeConfig` and
   the `declared-mode` record machinery are deleted; resolution becomes strictly
   read-only, and `up` stops persisting anything into either yaml. Every config file
   that exists is then evidence of a human decision, which is what makes principle 5
   cheap, and makes `status.config_exists` honest again (today it flips true after
   any `up`, so it reports "a box ran once," not "someone configured this").
4. **Flags are per-invocation; existence is the memory.** Mode truth lives in exactly
   two places: human files (durable intent) and detection (the default). A `--mode`
   flag applies to that invocation only and is never persisted. Repeat `up`s re-derive
   mode from file + detection; the gate's consent is proven by the store symlink, not
   by a record file. `clear` (bare) removes the store *and* the symlink
   ([clear.js:29](../runner/actions/clear.js#L29)) — so `clear` is the consent reset,
   and the next `up` re-gates.
5. **Conflicts are loud; provenance is inspectable.** When both layers set the same
   key path to different values, `up` prints a warning listing the diverging keys and
   the winning (root) values. `slopbox status` reports the effective mode *and its
   origin* (`--mode` flag / `slopbox.yaml` / `.slopbox/config/local.yaml` / auto-detected
   from `.git`), plus which layers exist. Discoverability-by-inspection replaces the
   lost "stub file" discoverability of the deleted `ensureConfig` seed.
6. **The runner's only in-tree artifact must be uncommittable.** `up` writes exactly
   one thing into the project tree — the `.slopbox` symlink — and it points at
   host-private store. `up` therefore ensures repo boxes can't accidentally commit it
   (see below). This is the runner finishing its own write, not touching user config;
   principle 3 remains about config files exclusively.
7. **Config holds no real secrets — committed file included.** The root file is
   synced/cloned into the agent's workdir like any user content (only `.slopbox/` is
   gated out — [gate.js:37](../runner/lib/gate.js#L37)). That is safe by design —
   `fake` values are *meant* for the agent; `credentials:` reference host paths
   and names, never inline keys — and it is a feature: the agent gets a
   Dockerfile-style view of its own box. The docs keep the discipline explicit.

## The layers

| layer | file | status | purpose |
|---|---|---|---|
| root (base) | `<box>/slopbox.yaml` (`.yml` legacy sibling accepted) | committed | shared, canonical intent |
| hidden (wins) | `<box>/.slopbox/config/local.yaml` → store `config/local.yaml` | gitignored | private/machine-local keys + overrides |

Effective value for any key: `--mode`-style invocation flag (mode only) →
`.slopbox/config/local.yaml` → `slopbox.yaml` → built-in default. Mode's full order:
flag → hidden file → root file → `.git` detection.

The root layer contributes only keys the hidden file doesn't set. Anything set in
both must be deliberate (principle 3), and is surfaced (principle 5).

## The gate: consent by existence

Today the workdir gate requires a *declaration* — flag, `workdir.mode`, or the
remembered record — because dir mode's one-way sync is an implicit allow-everything
(untracked files, `.env`, keys; [gate.js:7](../runner/lib/gate.js#L7)) while repo
mode is an accidental allowlist. That reasoning holds for the **first** `up`. A box
that already provisioned was consent given; re-demanding declaration on every repeat
is ceremony, and the record invented to skip that ceremony is the smell.

Box resolution exposes the physical repository fact as `box.host.is_repo` and explicit
mode consent as `box.config.mode_declared`. `gate.enforceUp` consumes those facts and all
resolved mount records; a rejection raises an expected user error, which the CLI prints
without a stack trace before setting a non-zero exit status.

New rule for `gateWorkdir` ([gate.js:126](../runner/lib/gate.js#L126)):

- Repo detection passes, as today.
- Any declaration passes, as today (flag, or `workdir.mode` in either layer).
- Otherwise: if `<box>/.slopbox` **is a symlink** to the canonical store dir — the
  modern provisioned layout — pass. The box ran before; consent exists.
- A **real** `.slopbox` directory does not count: pre-migration or pre-staged store
  material is not consent, matching how `ensureSymlink` already treats real dirs
  ([store.js:33](../runner/lib/store.js#L33)).
- The gate still runs **before** any store setup ([up.js:17](../runner/actions/up.js#L17)),
  so a gated first `up` never grandfathers itself.

`clear` (bare) deletes the store and the symlink → next `up` is a first `up` again.
`clear workdir` keeps consent.

The **per-mount** gate ([gate.js:147](../runner/lib/gate.js#L147)) is unchanged:
mounts arrive via config, so they can always declare `mode: dir` inline, and a
later-edited config must not be grandfathered by old consent.

## `up` keeps the store symlink uncommittable (git-ignore hygiene)

The `.slopbox` symlink is the one artifact the runner *does* write into the project
tree, and it must never be committed: it points into host-specific `~/.slopbox`
store, so the committed blob leaks an absolute path and clones to nothing usable
elsewhere. Rules, applied on every `up`, **only for repo boxes** (`.git` directly in
the box path — the detectMode rule; never walking up):

- `.gitignore` exists and lacks the entry → append the exact line `.slopbox` and log
  it: `added '.slopbox' to .gitignore`. Start a new line if the existing file lacks a
  trailing newline. Idempotent; a no-op when the bare entry is already present.
- `.gitignore` absent → do **not** create files in the user's tree; print a note
  naming the line to add (and pointing at `.git/info/exclude` and a global
  `core.excludesFile` as equally valid homes).
- An `!.slopbox` negation → user intent; leave it alone, silently.
- The pattern is exactly `.slopbox`, **no trailing slash**: a slash-suffixed pattern
  matches directories only, the modern `.slopbox` is a symlink, and git ignores are
  not followed — so the README's current advice (`add .slopbox/ to .gitignore`) does
  not actually ignore it. Matching is deliberately dumb (an exact `.slopbox` line,
  comments ignored). An existing `.slopbox/` line is preserved but does not satisfy
  the check: the bare entry is appended too, covering both the symlink and legacy
  real directories. Users with fancier setups keep them.

`slopbox.yaml`, by contrast, is never ignored — it is the committed config.

## Devil's advocate

- **Forging consent** requires creating a `.slopbox` symlink inside the project dir —
  but the gate protects the human from *accidentally* exposing that same tree to the
  agent. A writer inside your project already has everything the dir sync would
  expose.
- **A failed first `up`** (compose error after the symlink is created) grandfathers
  the box. Acceptable: reaching store setup required declaration, so consent still
  preceded existence. The symlink is created only after the gate passes.
- **Mode flipping** becomes boring: no record lingers, so the last flag is not a
  latent config value. The motivation-2 trace is impossible after this change.
- **Local-wins, not root-wins.** Ecosystem convention prefers the machine-local layer
  last (compose overrides, git config): the shared committed file is the base, and the
  private machine-local layer overlays it. The hidden layer is "the stuff you wanted out
  of sight *and* your personal overrides," and principle 5's warning removes the
  silent-lossage failure that makes either direction dangerous. This is a one-line
  merge-order change if practice disagrees.
- **Why append to `.gitignore` instead of warn-only?** House precedent (the dir gate)
  favors educate-instead-of-act, but there the human makes a trust decision; here
  there is no decision — committing a host-path symlink is useful to no one — and
  humans demonstrably get the pattern wrong (our own README recommends the
  ineffective `.slopbox/`). Appending the correct line to an existing ignore file is
  mechanical repair, visible and revertible in the user's own diff.
- **Why not create `.gitignore` when it's absent?** Appending is repair; creating is
  authorship — a brand-new committed file in the user's tree crosses the
  runner-writes-nothing line. The printed note costs one paste.

## Concretely (files touched)

Read path:

- `runner/resolvers/host.js`: add `ROOT_CONFIG_FILE = 'slopbox.yaml'`,
  `rootConfigPath(box)` (accepts raw path or box), and `box.host.root_config_path`.
- `runner/lib/config.js`: add `readConfigLayers(storeFile, rootFile)` →
  `{store, root}` (each `null` when absent/unreadable), `mergeConfigs(base, overlay)`
  (deep merge per principle 2), `readMergedConfig(...)`; delete `writeConfig` and
  `ensureConfig`. The `.yml` legacy sibling fallback gains parity on the root path
  (`slopbox.yml`).
- `runner/resolvers/config.js`: read both layers; validate each present layer
  individually (schema + `mode`/`mount`/`guard` migration rejections) with
  **file-attributed messages** (`invalid slopbox.yaml` / `invalid .slopbox/config/local.yaml`),
  then re-check the merged result; `configExists` = either layer exists.
- `runner/resolvers/mode.js`: declaration = merged `workdir.mode` (drop the record
  branch); fix the mangled invalid-mode warn template (prints `[object Object]`
  today — [mode.js:35](../runner/resolvers/mode.js#L35)) and attribute the file.
- `runner/resolvers/guard.js` (`resolveApiProxy`) reads the merged config; network
  egress already rides the validated object.

Write-path deletion:

- `runner/actions/up.js`: drop the `writeFlagMode` and `ensureConfig` calls; point the
  no-`api_proxy` hint at `slopbox.yaml` (and drop the stale `guard.api_proxy:` wording).
- `runner/util/mode.js`: delete `FLAG_MODE_FILE` / `flagModePath` / `readFlagMode` /
  `writeFlagMode`; keep `MODES` / `isMode`.
- `runner/resolvers/status.js`: replace `flag_mode` with `provisioned` (the store
  symlink exists) plus mode-origin, per principle 5.
- `runner/resolvers/config.js`: emit the principle-5 conflict warning (diverging key
  paths, winning side) for `up` to print.

Gate:

- `runner/actions/up.js`: compute the symlink-existence consent signal and pass it to
  `gateWorkdir`; `gateMount` unchanged.
- `runner/lib/gate.js`: consent-by-existence branch + docs comment rewrite; the
  onboarding error message mentions `slopbox.yaml` `workdir.mode: dir` as an
  alternative to the flag.

Git-ignore hygiene:

- new `runner/lib/gitignore.js`: `ensureStoreIgnored(boxPath)` — repo boxes only
  (`.git` directly in the path); appends the exact `.slopbox` line to an existing
  `.gitignore` and logs it; prints the note (with `.git/info/exclude` /
  `core.excludesFile` alternatives) when no `.gitignore` exists; respects a
  `!.slopbox` negation; never walks up, never creates the file.
- `runner/actions/up.js`: call it during host setup, after the gate.
- `runner/lib/store.js` comment: the symlink's uncommittability is guaranteed by this
  step; note the pointer.

Docs & tests:

- README §1 retitled to `slopbox.yaml` as canonical; layering rules; gitignore guidance
  flips (`slopbox.yaml` committed, `.slopbox/` stays ignored) **and the pattern
  corrected to bare `.slopbox`** (slash-suffixed patterns don't match the symlink);
  `defaults are safe and zero-config` paragraph updated.
- `docs/workdir-mounts.md`, `docs/guard-services/README.md`: example banners
  `# .slopbox/config.yaml` → `# slopbox.yaml`.
- New layering tests (root-only, merge precedence, list replace, message attribution,
  `slopbox.yml` fallback); mode/gate suites drop record tests, gain
  consent-by-existence tests (symlink passes bare re-`up`; a real dir does not;
  `clear` re-gates); status suite asserts `provisioned` + mode origin; the existing
  "no config.yaml materializes" read-only assertions now cover `up` too;
  git-ignore tests (append-once idempotent, no-op when present, negation respected,
  note-not-create when absent, dir boxes untouched).
