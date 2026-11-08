# Dev — `runner/resolver.js` + `config.schema.json`

Refactoring season, part two.

## Problem

Every action that targets a box (`up`, `down`, `clear`, `status`) repeats the
same setup dance:

```js
const box = resolvePath(path)
if (!isDirectory(box)) throw new Error(`slopbox: no directory at ${box}`)
const mode = await resolveMode(box)
const mount = mode === 'repo' ? await ensureRepoClone(box) : mountSource(box, mode)
const workdir = containerWorkdir(box)
```

The resolution logic is split across `config.js` (layout + `config.yml` surface),
`mode.js` (detection/persistence), `services.js` (allowlist normalization), and
`lib/box.js` (pure path → project/workdir/mount helpers). What the actions get is
a bare **string path**, then each one re-derives the same derived fields.

## Goal

One function answers "what is this box, and what is its effective runtime
config?":

```js
const box = resolve(path)
box.path     // absolute path (string)
box.name     // basename
box.workdir  // container WORKDIR
box.getMode()      // => Promise<'dir' | 'repo'>  (lazily resolved + cached)
box.getConfig()    // => Promise<object>             (validated config.yml)
box.getServices()  // => Promise<array>              (normalized allowlist)
```

The box object carries the cheap, path-derived data eagerly and exposes the
stateful, config-derived data through lazy accessors. This keeps `resolve()` **synchronous**
(no hidden write to `config.yml`) while still letting callers say
`await box.getMode()` exactly where they need the answer.

## Design

### 1. `runner/resolver.js` — the single entry point

`resolve(path)` returns a frozen-ish box object. It **does not** read or write
`config.yml` itself; it wires the accessors to the existing modules:

- `getMode()` → `resolveMode(box.path)` (mode.js), cached on first call.
- `getConfig()` → `readConfig` + **schema validation**, cached.
- `getServices()` → `resolveServices(box.path)`, cached.

`lib/box.js` keeps its pure helpers (`projectName`, `containerWorkdir`,
`mountSource`, `COMPOSE_FILE`, etc.) — they're already shared and well-factored.
The resolver *composes* them rather than replacing them.

The `resolvePath` + `isDirectory` guard moves into `resolve()` so the four actions
drop their duplicated validation.

### 2. `runner/config.schema.json` — the box config spec

A JSON Schema describing `.slopbox/config.yml`. This is the chokepoint between
"initial setup" (parse `config.yml`, or assemble defaults, and CLI flags) and
"what the actions do".

Today validation is ad-hoc and scattered:

- `mode.js` hand-checks `mode` against `MODES`.
- `services.js` defensively coerces every field (`typeof raw?.endpoint === 'string'`, …)
  because nothing upstream guarantees shape.
- Planned fields (`runtime`, `mount.read_only`, `network.subnet`) have no surface.

The schema makes all of that one obvious place, and it is what future CLI flags
layer on top of: **file config and flag config merge into the same object, then go
through the same `validate` — one door.**

Schema shape (top level):

- `mode` — `enum: ["dir","repo"]`.
- `runtime` — string (image/runtime hint).
- `mount` — object: `read_only` (boolean), `ignore` (array of strings).
- `network` — object: `subnet` (string).
- `services` — map of service name → `{ endpoint, auth, credentials, proxy_secret }`.

Unknown keys: rejected (fail-closed), so we surface typos instead of silently
dropping config.

### 3. `runner/lib/config-schema.js` — the validator

Thin wrapper over **ajv** (added as a dependency). Exposes:

- `validateConfig(data)` → `{valid, errors, config}` where `config` is the
  defaults-filled, type-coerced object.
- `configErrors(errors)` → printable lines for the CLI.

This replaces `mode.js`'s inline `MODES.includes()` check and lets `services.js`
drop its per-field coercion in a follow-up.

## Dependencies

Add `ajv` (v8, `^8.20.0`). Chosen per decision: battle-tested JSON Schema
validation beats a hand-rolled ~60-line validator, at the cost of one dep.

## Migration path (phased, so nothing breaks)

1. **Scaffold** — add `ajv`, `resolver.js`, `config.schema.json`,
   `config-schema.js`; nothing imports the resolver yet. Tests still green.
2. **Thread `resolve()` through actions** — `up`/`down`/`clear`/`status` take the
   box object instead of re-deriving `mode`/`mount`/`workdir`.
3. **Wire validation into `getConfig()`** and simplify `services.js` +
   `mode.js` to trust the schema.

Each step is independently committable and green.

## Open questions

- Freeze the box object, or leave it mutable? (Lean: freeze — it's a resolved
  value, not a scratchpad.)
- Does `getConfig()` persist defaults back to `config.yml` when absent (as
  `resolveMode` does today), or stay read-only? (Lean: stay read-only here;
  keep the persist-on-first-run side effect in the existing `mode.js` path.)

Vamos!
