# Naming: `box` vs `slopbox`

**Status:** proposed.

One word does the ergonomic work and the other does the identity work. This
document fixes which is which, and why they never trade places.

## The split, in one sentence

- **`box`** is the thing you *make* and the thing you *type* — the sandboxed
  agent, the resolved facts object, and the command-line verb.
- **`slopbox`** is the thing you *keep* and the *brand* — the durable state on
  disk, the config files, and the project itself.

"Box" is fast and already means exactly the concept; "slopbox" is unique and
collision-safe, so it belongs where persistence and discoverability live.

## What is `box`

`box` is the **command** and the **concept**. The user types it:

```text
box up
box down
box status
box clear
box list
box auth
box git <args...>          # git, run inside the box's workdir (see slopbox-git-spec.md)
```

`box git status` is why the command is short: it is invoked reflexively, like a
git alias, and a many-syllable prefix would defeat the speed the introspection
command exists to provide.

`box` is also the **noun**: "a box" is one sandboxed agent keyed by a host path,
with its own CA, subnet, guard, and workdir. The code already speaks this way —
the resolved facts object is `box`, and every surface hangs off it
(`box.host`, `box.config`, `resolveBox`, `ensureBoxCa`, `outBoxDetails`).

## What is `slopbox`

`slopbox` is the **identity and durability** surface. It appears where bytes
persist and where the project needs an unambiguous, grep-able, collision-free
name:

| Surface | Form | Why it stays `slopbox` |
|---|---|---|
| Host store root | `~/.slopbox/` | load-bearing state location |
| Box store view | `<box>/.slopbox` symlink | provisioning invariant |
| Canonical config | `<box>/slopbox.yaml` | committed, shared config |
| Local config | `<box>/.slopbox/config/local.yaml` | machine-local overlay |
| Compose project | `slopbox_<name>-<hash8>` | `slopbox list` matches it |
| Environment | `SLOPBOX_*` | collision-free env namespace |
| Error/log prefix | `slopbox: ...` | identifies the tool in output |

None of these are typed by hand in the hot path, so their length costs nothing;
their uniqueness is worth a lot (searchability, no `$PATH` ambiguity, a stable
store layout).

## Why the codebase is already "`box`"

The source has long maintained exactly this split without naming it. Identifier
usage in `runner/` is overwhelmingly `box` (`box.host.workdir_path`,
`resolveBox`, `gateWorkdir(box)`, `agentVolumes(box)`); `slopbox` appears almost
exclusively in *user-visible strings* and the *identity constants* listed above.
The CLI executable name (`.name('slopbox')` in `bin/slopbox.js`) and the prose
command tokens are the only surfaces that still put the long identity word where
the ergonomic noun belongs.

Adopting `box` as the command is therefore not a new word — it aligns the typed
surface with the vocabulary the code already holds.

## Constraints

- The command **and** its documentation use `box`. Do not write `slopbox up`,
  `slopbox git`, etc. in user-facing prose.
- The identity surfaces in the table above **never** change to `box`. Renaming
  `~/.slopbox`, `.slopbox`, `slopbox.yaml`, the `slopbox_` project prefix, or the
  `SLOPBOX_*` environment is out of scope; those are load-bearing for existing
  boxes.
- The `slopbox` executable entry point remains as a **conflict fallback**: `box`
  is a common token on `$PATH` (Box CLI, assorted utilities), so installation
  notes document that a `box` collision falls back to the `slopbox` binary
  without changing any of the durable surface.
