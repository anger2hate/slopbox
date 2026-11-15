# `.env` (dotenv) credential files for `secrets:`

Status: **design proposal (deferred — not yet implemented).** This captures a
concrete feature request — let a `secrets:` entry point at a flat `KEY=value` dotenv
file instead of a structured YAML/JSON document — together with the settled
decisions. **Implementation is deliberately deferred** until after the credential
placement change in
[`agent-entrypoint-credential-placement.md`](agent-entrypoint-credential-placement.md)
lands: that change moves agent-side fake placement into the agent entrypoint, and
the agent-side decisions here (per-half `./` roots, where `agent.path` resolves, the
mount/seedability constraint) are all downstream of it. No code moves here.

## Problem

The credential reader behind `secrets:` only understands **structured** files.
[`readCredentialFile`](../../runner/util/credentials.js#L40) resolves a `path` to
one of its `.yaml`/`.yml`/`.json` siblings/suffixes, parses it into an object, and
[`resolveCredential`](../../runner/util/credentials.js#L55) addresses the key by a
dotted `name`. That is correct for the `refs.DEEPINFRA_API_KEY`-shaped store, but
it cannot read the overwhelmingly common **flat dotenv** layout:

```env
# ~/.config/slack/.env  (or ./.env in a repo)
SLACK_API_KEY=xoxb-...
```

A human who points a `secrets:` entry at such a file gets nothing: the file is not
YAML/JSON (or its `.env` extension is not recognized as a credential format), the
dotted `name` finds no nested path, and
[`resolveCredential`](../../runner/util/credentials.js#L58-L64) returns `null` —
which the resolver treats as "no credential", degrading **silently** (warn-not-fail).
The result is exactly the failure mode already observed: a swap that never happens
and no clear signal why.

This is compounded by the `type` enum
([`secrets.*.type`](../../runner/types/config.js#L60-L64)) being
`yaml | yml | json` — there is no `env`/`dotenv` variant, so even a file that *is*
dotenv cannot be declared unambiguously.

## Goal

Accept a flat `KEY=value` file as a first-class credential source for the **host**
half, and let the **agent** half inherit that same source shape so the generated
fake is seeded into the *same key and format* at the agent's own location — with
relative `./` paths resolving per half (`host` → project folder, `agent` → agent
workdir) so the fake never overwrites the human's real file. No change to how
`guard.api_proxy` pairs with `secrets:` by key.

## The two halves answer different questions

`host:` and `agent:` reuse one `path`/`type`/`name` shape, but they are **not** a
conversion pipeline — they are the two endpoints of the swap:

| Half | Question it answers | `type` means | Carries | `./` resolves against |
|------|---------------------|--------------|---------|------------------------|
| `host` | *where do I read the REAL key from?* | the format of the human's **source** file | the real value | the **host project dir** (`box.path`) |
| `agent` | *where do I seed the generated FAKE, by default?* | the format of the file the agent will read | a fake value | the **agent workdir** (`box.workdir`, e.g. `/slopbox`) |

Both halves name the **same key in the same format by default** (the human's `.env`),
because the agent-visible credential should live *next to* the human's real one, in
the same format the human already uses. The `type` is identical on both sides
precisely because they share one format — the `.env` the human chose. The `./` path
is also inherited verbatim, but because each half resolves it against a different
root, the two halves read/write *distinct files* without any separate mirror step.

## Inheritance default: `agent` falls back to `host`

The merge already works this way today at the *spec* level: the compact top-level
`type`/`path`/`name` flows into **both** halves
([`mergedHalf`](../../runner/resolvers/guard.js#L15-L22)), and the emitted manifest
re-produces that fallback
([`writeAgentConfig`](../../runner/agent/credentials.js#L286-L288)):

- `agent.type` ← `agent.type ?? host.type`
- `agent.path` ← `agent.path ?? host.path`
- `agent.name` ← `agent.name ?? host.name`

Because `agent.path` inherits the *same `./` spelling* as `host.path` but is resolved
against a **different root** (the agent workdir), the inherited `./.env` naturally
denotes the project's inside-container copy — so the "same file" default is already
safe (see "Path resolution"). The canonical verbose form of a dotenv host is:

```yaml
secrets:
  slack:
    secret_transform: default
    host:
      type: env
      path: ./.env           # resolves against the host project dir
      name: SLACK_API_KEY
    agent:
      type: env              # inherited from host
      path: ./.env           # inherited spelling; resolves against the agent workdir
      name: SLACK_API_KEY    # inherited from host — same key
guard:
  api_proxy:
    slack:
      endpoint: https://slack.com
```

The compact form is thus the norm, not a special case:

```yaml
secrets:
  slack:
    type: env
    path: ./.env             # host side: project dir; agent side: workdir
    name: SLACK_API_KEY
guard:
  api_proxy:
    slack:
      endpoint: https://slack.com
```

An explicit absolute or `~` path on either half overrides the `./` behavior and
means exactly what it names on that half's filesystem.

## The write must never overwrite the human's source file

When `agent.path` resolves to the **same file the `host` reads** (the default
inheritance), writing the fake in place would overwrite the real key and defeat the
swap. So the runner must never write the fake into the file `host.path` names. The
two halves only *look* symmetric; they name the **same key in the same format**, but
at **different roots** (see "Path resolution" below), which keeps the agent's copy
distinct from the human's source without a separate mirror concept.

Where the agent-side fake lands therefore follows one rule: it is written to the
location `agent.path` resolves to **from the agent's root**, never to the host-side
location `host.path` resolves to from the host root. Because the two roots differ
(host project dir vs. container workdir), a `./`-relative `agent.path` already
denotes the project's *inside-the-container* copy — which is not the human's live
file on the host.

## Path resolution: `./` is two-sided, with two different roots

The `./<path>` shorthand means something different on each half, because each half
is read/written on a different machine:

| Half | Who resolves it | `./` resolves against | Example |
|------|-----------------|------------------------|---------|
| `host` | the runner, on the **host** | the **host project folder** (`box.path`) | `./.env` → `/Users/…/Code/slopbox/.env` |
| `agent` | the agent, in the **container** | the agent's **workdir** (`box.workdir`, e.g. `/slopbox`) | `./.env` → `/slopbox/.env` |

The agent's workdir is fixed by [`containerWorkdir`](../../runner/resolvers/name.js#L28)
as `/<basename-of-box>` (e.g. `/slopbox`) and baked into the image `WORKDIR` via
`build.args.WORKDIR` ([`docker/compose.yml`](../../docker/compose.yml#L18)); the
host project is mounted there. So a `./` path on the `agent` side is the project's
*inside-the-container* location — which is a distinct file from the host's live
source, exactly the separation the "never overwrite the source" rule needs, with no
separate mirror indirection.

This **replaces** the earlier `homedir()`-join behavior, which is the second
independent cause of the original silent failure:
[`resolveCredential`](../../runner/util/credentials.js#L55-L64) currently joins a
relative `path` against **`homedir()`**, not the box root, so `./.env` resolves to
`~/.env` and misses. The fix is to give each half its own base:

1. `host` relative `path` → resolve against the **host project root** (`box.path`);
2. `agent` relative `path` → resolve against the **agent workdir** (`box.workdir`).

`~`-expansion stays as-is (home-relative) on both sides, and an absolute `path`
means exactly what it names on that half's filesystem. A `homedir()` fallback
remains only when no box is in scope (e.g. schema/default contexts).

### What this simplifies

The "box-local mirror" framing from earlier is subsumed: the agent's `./` copy *is*
the separated location, reached by the normal mount, and the runner has no extra
mirror path to invent — it just writes to whatever `agent.path` resolves to **in the
container**, which the mount hands back to the host as that project's mounted clone.

## The divergence this corrects (current code)

Three places in the code do **not** yet honor the above, and this proposal makes
each an explicit decision rather than leaving them implicit:

1. **Seeder ignores `agent.path`.** [`seedAgentCredentials`](../../runner/agent/credentials.js#L230-L255)
   always writes the fake into the box's `~/.dsh/.credentials.yaml` (the structured
   `{version, refs}` store) and its comment says `agent.path` is "not a directive to
   write an arbitrary host location." Under this design the seeder instead writes
   into the location `agent.path` resolves to from the agent root, in the
   `agent.type` format (`env` included).

2. **`writeAgentConfig` passes `agent.path` through verbatim.** [`writeAgentConfig`](../../runner/agent/credentials.js#L286-L288)
   writes `host.path` into the emitted `agent.path` unchanged, so the generated
   `agent.config.yml` would name the human's real host `.env` on the agent side.
   Under this design the *emitted* `agent.path` is the agent-root-resolved path (the
   project's inside-container copy), while `host.path` stays the host source.
   Inheritance is preserved at the **spec** level — `agent` inherits `type` and
   `name` (and the `./` *spelling*) — but the resolved **root** differs per side.

3. **`resolveCredential` has only one base (`homedir()`).** It cannot today
   distinguish host-root from agent-root resolution; it must grow a `base` argument
   so each half resolves its relative path against the correct root.

Net effect: `agent` inherits the **format, key name, and `./` spelling** from `host`
by default (a dotenv entry stays dotenv on both ends), while each half's relative
path resolves against its own root — the host project dir for `host`, the agent
workdir for `agent` — which is what keeps the fake and the real key in distinct
files without any extra mirror machinery.

## Direction of information flow

```
host:  path ./.env  ->  host project dir   /Users/…/Code/slopbox/.env  (REAL key)
   │  readCredentialFile (extended: parse dotenv -> flat object)
   ▼
name: SLACK_API_KEY -> getPath(obj, "SLACK_API_KEY") -> "xoxb-real-..."
   │
   ▼
guard.api_proxy.slack (paired by key) -> sealed real key -> swap proxy_secret

agent: path ./.env  ->  agent workdir      /slopbox/.env  (the project's mounted copy)
   ▼
write fake -> SLACK_API_KEY=<generated fake>   (same key, same format, different root)
```

The `name` stays a dotted path. For a flat dotenv object every key is top-level, so
`name: SLACK_API_KEY` resolves directly; a dotted `name` like `FOO.BAR` simply
finds no nested `BAR` and yields `null`, matching today's "missing credits degrade"
behavior.

## Scope

The change is confined to:

1. **Schema** — add `env` (and a `dotenv` synonym) to the `type` enum in
   [`runner/types/config.js`](../../runner/types/config.js#L60-L64), for the compact
   field and **both** halves (`host` and `agent` — the agent half must be able to
   name a dotenv file at its own root).
2. **Reader** — teach
   [`readCredentialFile`](../../runner/util/credentials.js#L40) to parse dotenv
   (see "Reader") and return the resulting flat object, so the existing
   [`getPath`](../../runner/util/credentials.js#L21) dotted lookup works unchanged
   against it.
3. **Sibling/suffix resolution** — extend the candidate list so `.env` is a
   recognized extension alongside `.yaml`/`.yml`/`.json`.
4. **Seeder** — resolve `agent.path` against the agent workdir and write the fake
   there in the `agent.type` format (`env` included), instead of hardcoding the
   `{version, refs}` store.
5. **Manifest emission** — `writeAgentConfig` emits the workdir-resolved path (not
   the host source) for `agent.path`.

Nothing else moves: `resolveCredential`, `resolveApiProxy`, and the guard's swap
path already treat the value as an opaque string by the time they see it.

## Reader

Two forms of dotenv parsing, ordered by effort. The dotenv package is **already a
dependency of the guard** (`docker/guard/package.json` → `dotenv@^16`), but **not**
of the runner (the resolver lives in `runner/`, which imports `dotenv` nowhere and
has no `dotenv` dep). So:

| Option | Effort | Notes |
|--------|--------|-------|
| **A. Add `dotenv` as a runner dependency** and call `dotenv.parse(text)` (also `dotenv.stringify` for the mirror write) | Easy | Reuses a battle-tested parser and writer (quotes, `export `, comments; expansion off by default in `parse`). Adds a dep to the runner layer. |
| **B. Minimal in-tree parser + writer** for the subset `KEY=VALUE` / `KEY="VALUE"` / `# comment` / `export KEY=...` | Easy–medium | No new dependency; must decide which dotenv niceties (variable expansion, multiline) are deliberately unsupported. |

Recommendation: **A** (`dotenv.parse` / `dotenv.stringify`), because the guard
already pins the package, `parse` returns exactly a plain flat object that `getPath`
consumes unchanged, and `stringify` writes the mirror back in valid dotenv. Note
`dotenv.parse` does **not** expand `${VAR}` references (expansion is part of
`config()`, not `parse`), which is the right conservative behavior here.

## Sibling/suffix resolution

[`readCredentialFile`](../../runner/util/credentials.js#L40) currently falls back
to `path.yaml`/`path.yml`/`path.json` when `path` has no extension. Extend the
candidate list with `.env`, and recognize a literal `.env` extension in the same
way `.json` is recognized, so both `path: ~/.../credentials` (sibling lookup) and
`path: ~/.../.env` (explicit) resolve:

```js
if (/\.env$/i.test(candidate)) return parseDotenv(text)
```

Format detection stays keyed on extension/`type`, not content sniffing — a `.env`
name is parsed as dotenv, a `.yaml`/`.yml`/`.json` name as today.

## Non-goals / explicitly rejected

- **No overwriting the human's source file.** The `agent` half inherits the source's
  `type`/`name`/`./`-spelling but resolves `./` against the agent workdir (a distinct
  file from the host's source); the real `.env` is never written.
- **No dotenv only on `host`.** Both halves accept `type: env`; the agent half needs
  it to name the dotenv file the agent reads at its workdir.
- **No environment-variable *inheritance*.** A `secrets:` `host.path` pointing at a
  `.env` does **not** import the running process's environment; it reads the named
  file only. (`dotenv.parse` on the file contents is exactly that.)
- **No dotenv *emission* beyond the agent's own file.** The agent-side dotenv is the
  one dotenv the runner writes (at the workdir-resolved path); the structured
  `{version, refs}` store, where still used, stays YAML.
- **No change to warn-not-fail.** An unreadable/malformed dotenv still resolves
  `null`, matching the existing per-credential degradation — though the warning
  should name the file so a silent miss becomes diagnosable (a small healing step
  worth folding into this change).

## Also fix while here: relative `path` resolution

See "Path resolution" above — this is the same fix, stated once. The relative-`path`
base is no longer a single `homedir()` join but a per-half root: `host` against the
host project dir, `agent` against the agent workdir. `resolveCredential` must grow a
`base` parameter so each half resolves against the correct root; `~`-expansion and
absolute paths are unchanged.

## Resolution chain (runner side)

1. **`runner/types/config.js`** — add `env` (alias `dotenv`) to the `type` enum for
   the compact field and both `host` and `agent` halves.
2. **`runner/util/credentials.js`**
   - `readCredentialFile`: add `.env` to the extension-less sibling fallbacks and to
     the extension dispatch, parsing via `dotenv.parse` (Option A).
   - `resolveCredential`: grow a `base` argument; `host` resolves its relative
     `path` against the host project root, `agent` against the agent workdir
     (per "Path resolution"). `~` and absolute paths unchanged.
   - (Optional) surface a distinct warning when the chosen `type`/extension is
     unrecognized, so a `.env` given before this lands is not a silent no-op.
3. **`runner/resolvers/guard.js`** — no functional change to pairing; `resolved`
   already flows through `mergedHalf` and `resolveCredential`. Pass the two roots
   into the `host`/`agent` halves' resolution.
4. **`runner/agent/credentials.js`**
   - `seedAgentCredentials`: resolve `agent.path` against the agent workdir and
     write the fake there in `agent.type` format (`env` included), instead of
     hardcoding the structured store.
   - `writeAgentConfig`: emit the agent-root-resolved path (not the host source
     `host.path`) as the resolved `agent.path`, while still inheriting
     `agent.type`/`agent.name` (and the `./` spelling) from `host` by default.
5. **`runner/lib/secrets.js`** — **unchanged**; sealing already consumes the
   resolved opaque string and the `agent` path.

## Testing

Extend the resolver tests (see
[`test/suites/dsh.js`](../../test/suites/dsh.js) around `resolves api_proxy
paired with the secrets: block`) and the services suite
([`test/suites/services.js`](../../test/suites/services.js)):

- a `.env` (flat `KEY=value`, with a comment and an `export ` line) resolves the
  named key to its value;
- a `host` `path: ./.env` resolves against the host project root, not `homedir()`;
- an omitted `agent:` half inherits `type`/`name`/`./`-spelling from `host`, and its
  `./` path resolves against the agent workdir (e.g. `/slopbox`) — a distinct file
  from the host source;
- the seeded agent-side file contains `SLACK_API_KEY=<fake>` in valid dotenv, at the
  workdir-resolved location;
- the human's host-side source `.env` is never modified after seeding;
- `type: env` on a YAML file is rejected/degrades (format mismatch → `null`, warn);
- an extension-less `path` resolves the `.env` sibling;
- a dotenv file with no matching `name` resolves `null` (warn-not-fail);
- an absolute or `~` `path` on either half means exactly what it names on that
  half's filesystem (no per-root relocation).

## Difficulty

| Piece | Effort | Notes |
|-------|--------|-------|
| Schema: add `env`/`dotenv` to `type` enum | Easy | Two enums in `runner/types/config.js`. |
| Reader: parse dotenv in `readCredentialFile` | Easy | `dotenv.parse(text)` (Option A) → flat object, `getPath` unchanged. |
| Sibling/suffix resolution | Easy | Add `.env` candidates + extension branch. |
| Inherited `agent` default + per-half root resolution | Easy–medium | Resolve `host` against project dir, `agent` against workdir; emit the workdir-resolved path. |
| Seeder write in `agent.type` format | Easy | `dotenv.stringify` for `env`; existing `writeYaml` for others. |
| Per-half `path` root (relative `./`) | Easy | Grow a `base` arg in `resolveCredential`; two call sites. |
| Warning on unrecognized format | Easy | Improves diagnosability of the exact silent miss this fixes. |
| Dependency: `dotenv` in runner | Easy | Already pinned by the guard; promote to the runner's manifest. |
