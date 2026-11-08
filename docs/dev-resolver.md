# Dev — `resolvers/`, `actions/`, and the `box` schema

Refactoring season, part two (revised).

## The idea

An `actions/resolvers` split:

- **`runner/resolvers/`** — function wrappers that *translate* the loose inputs a
  verb receives (CLI options, `config.yml`, and general runtime facts like
  "does `.git` exist here" / "is this running") into **domain-specific,
  schema-validated** objects.
- **`runner/actions/`** — the bare domain actions, operating only on those
  resolved objects.
- **`bin/slopbox.js`** — keeps importing from `#runner/actions/...` unchanged:
  `actions/` exposes an index that pulls in the resolvers and wraps them, so the
  CLI's public surface does not move.

Two domain objects fall out:

| object | resolver | feeds |
|---|---|---|
| `box` | `resolveBox(path, cliOpts)` | `up`, `down`, `status`, `clear` |
| `boxes` | `resolveBoxes(cliOpts)` | `list` |

`box` is a single path → one resolved box. `boxes` is an enumeration over machine
state (Docker compose stacks), not a config read — a third input kind the
resolver layer exists to own.

## What the split buys

The current `actions/*.js` files are already *two things fused*: they run
`resolvePath` → `isDirectory` → `resolveMode` → `mountSource` / `ensureRepoClone`
and *then* do the real work. So this is not adding a layer, it's **splitting that
fusion apart** along the seam that already exists.

After the split:

- **Actions are dumb and domain-pure.** `up(box, options)` operates on a resolved
  `box` + validated options: no `resolvePath`, no `isDirectory` guard, no
  `resolveMode` boilerplate repeated in four files. Trivially testable with a
  hand-built box.
- **Resolvers are the composition point** for the three input kinds (CLI flags /
  `config.yml` / runtime facts), merging them into one validated object. "One
  door" applied per-verb instead of only to config.
- **The box is fully materialized.** The resolver eagerly resolves `mode`,
  `config`, and `services` into **plain values** on the object; the action never
  calls `await box.getMode()`. No lazy accessors leak into the domain layer, so
  actions stay side-effect-free and synchronous in shape.

```js
// a resolved box — all plain values, no methods
const box = {
  path,              // absolute string
  name,              // basename
  workdir,           // container WORKDIR
  project,           // compose project name
  mode,              // 'dir' | 'repo'  (already resolved)
  mount,             // host path mounted at workdir
  config,            // schema-validated config.yml object (defaults filled)
  services           // normalized services allowlist
}
```

## The seam, verb by verb

| verb | bare action (in `actions/`) | resolver (in `resolvers/`) |
|---|---|---|
| `up` | `up(box, options)` | resolve box + merge `--logs` → call `up` |
| `down` | `down(box)` | resolve box → call `down` |
| `status` | `status(box)` | resolve box → call `status` |
| `clear` | `clear(box, {scope})` | resolve box + validate `scope` → call `clear` |
| `list` | `list(boxes, {all, quiet})` | `resolveBoxes()` → call `list` |
| `help` | `showHelp(command, program)` — sync, no box | passthrough (no schema, no box) |

`help` is the odd one out: it has no box and no schema. It stays a bare action;
its resolver (if any) is a no-op passthrough. `list` is the other special case —
its resolver reads **Docker state**, not a path, which is exactly the "runtime
facts" input the layer is for.

### `ensureRepoClone` is not an action (done)

The old `actions/clone.js` held `ensureRepoClone` — the repo-mode clone side
effect. It now lives at `lib/clone.js`, alongside the other runtime-fact
resolvers (`mode.js`, `ca.js`, `services.js`). Actions are entrypoints from
`bin`, not helper functions. When `resolvers/` lands, `resolve-box.js` will call
it to materialize `box.mount`; it never comes back into `actions/`.

## Where the pieces live

```
runner/
  actions/            # bare domain actions + index.js (wraps resolvers)
    up.js             #   export function up(box, options)   — no path string, no CLI flags
    list.js           #   export function list(boxes, opts)
    index.js          #   imports resolvers, re-exports handler under the verb name
  resolvers/          # adapters: CLI/config/runtime → validated domain objects
    up.js             #   (cliOpts) => resolveBox + resolveOpts => up(box, opts)
    down.js
    status.js
    clear.js
    list.js
    resolve-box.js    #   shared: path + cli opts + config + runtime facts -> box
                      #   (calls lib/clone.js for the repo-mode mount)
    resolve-boxes.js  #   shared: enumerate stacks -> boxes[]
  config.schema.json  # the box config spec
  lib/
    clone.js          #   ensureRepoClone — runtime fact: does the agent clone exist
    config-schema.js  #   ajv wrapper: validateConfig -> {valid, config, errors}
    ...               #   mode / services / box helpers, consumed by resolvers
```

`bin/slopbox.js` stays:

```js
import {up, down, status, clear, list, showHelp} from '#runner/actions/index.js'
```

So the CLI reads from `actions/` exactly as it does today.

## The schema (unchanged from the prior round)

`config.schema.json` remains the chokepoint: parser output *and* CLI flags merge
into one object, then go through `validateConfig` before any action sees them.
Fail-closed (`additionalProperties: false`) so typos surface instead of silently
dropping config. This is what replaces the ad-hoc checks currently spread across
`mode.js` (`MODES.includes`) and `services.js` (per-field `typeof` coercion).

## Boundary model (eslint)

`eslint/boundaries.js` does not yet know about `resolvers/`. The split implies
one of:

1. **New `resolvers` element** — `resolvers → lib + config + util + actions`
   (resolvers are allowed to call bare actions), with `actions` becoming a
   near-leaf (agent + lib + util + wrappers + config, but *no* `resolvers` and,
   ideally, no more `resolveMode`/`resolvePath` reach-up). This is the clean
   outcome and worth the small config change.
2. **Fold resolvers under the existing `actions` element** — zero lint change, but
   then `actions → actions` (already allowed) quietly covers `resolvers → action`
   edges and the architectural intent is only in the doc, not enforced. Weaker.

Lean to option 1: it makes the seam a *real* boundary instead of a comment.

## Migration path (phased, green at each step)

1. **Scaffold** — `config.schema.json`, `lib/config-schema.js`, `resolvers/`
   `resolve-box.js` / `resolve-boxes.js`, `actions/index.js`, ajv dep. No verb
   rewired yet. (Ajv + schema already landed; the rest is additive.)
2. **Split one verb end-to-end (`up`)** — `actions/up.js` becomes the bare
   `up(box, options)`; `resolvers/up.js` does the resolution; `actions/index.js`
   re-exports it. `bin/slopbox.js` unchanged. Reference implementation for the
   rest.
3. **Repeat for `down`, `status`, `clear`, `list`, `help`.**
4. **Tighten boundaries** — add the `resolvers` element + policies (option 1), and
   let `services.js` / `mode.js` trust the schema instead of re-coercing.

Step 1 is committed already (resolver scaffold as `resolvers/`-equivalent).
Steps 2–4 are the actual refactor.

## Open questions

- **`clear` scope validation** — move the `SCOPES` enum check into the `clear`
  resolver (schema-validate `scope`) or keep it in the bare action? Lean:
  resolver, so `clear(box, {scope})` can assume a valid scope.
- **`actions/index.js` vs. per-verb re-export** — one index wrapping all resolvers
  (single import site for `bin`), or have each `actions/<verb>.js` import and
  re-export its resolver? Lean: bare actions stay per-file; a single `index.js`
  owns `bin`'s imports.

Vamos!
