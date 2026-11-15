# `agent.config.yml` — generated credential deployment for the dsh agent

Status: **design proposal (not yet implemented).** This captures the target
config format, the generation flow, and the open decisions. No code moves here.

## Problem

Today the two halves of "give the agent an API key without giving it the real
key" are bound together by hand, and only one of them is even automated:

1. **Host → guard (automated).** The runner reads `.slopbox/config.yml`
   `guard.api_proxy:` and resolves each entry's real upstream key from its
   `credentials` (`type`/`path`/`name`) in
   [`runner/resolvers/guard.js`](../../runner/resolvers/guard.js), then seals
   `{credentials, api_proxy}` for the guard
   ([`runner/lib/secrets.js`](../../runner/lib/secrets.js)). The guard swaps
   `proxy_secret` → real key for allowlisted hosts.
2. **Agent (manual).** The agent's provider block lives in `cordis.patch.yml`
   under the master dsh home, and
   [`runner/agent/dsh.js#seedProfiles`](../../runner/agent/dsh.js) copies it
   **verbatim** into the box's dsh home. Nothing connects the `api_proxy` table
   to the `apiKeyEnv`/`baseURL` names the agent's profile actually uses — the human
   must keep them in agreement by eye, and
   [`test/suites/dsh.js`](../../test/suites/dsh.js) currently asserts the runner
   *must not* touch those fields.

The result: `guard.api_proxy` knows how to fetch a real key and swap a fake, but
nothing *deploys* the matching fake credential onto the agent, and nothing ties
the fake the agent holds to a specific `cordis.patch.yml` provider block. The
agent-side half is entirely assumed, never produced.

## Goal

Automatically produce the agent-side fake credential so that inference "works out
of the box" — without the runner ever editing the human's `cordis.patch.yml`, and
without replacing the human's `config.yml` / `guard.api_proxy` table.

## The existing paradigm this builds on

The codebase already separates *where a credential is used* from *what its value
is*, and `agent.config.yml` reuses exactly that shape rather than inventing a new
one:

| File | Role | Carries |
|------|------|---------|
| `cordis.patch.yml` | **consumer** side | provider blocks that name a slot via `apiKeyEnv: DEEPINFRA_API_KEY` and a `baseURL` — never a value. |
| `.credentials` (e.g. `~/.dsh/.credentials` yaml) | **credential** side | the `refs:` store mapping a name to a value (`refs.DEEPINFRA_API_KEY: <value>`). |

At runtime dsh resolves a provider's `apiKeyEnv` by *name* against the
credentials store. Because resolution is by name, **a single credential can be
referenced by any number of provider blocks and each resolves to the same value**
— an edge case that falls out for free and needs no per-provider duplication.

`agent.config.yml` is the runner-**generated** credential store for the agent: it
maps the *same* `apiKeyEnv` names to *fake* values, keyed by name, so whatever
the patch declares simply resolves. It is the agent-side sibling of
`guard.api_proxy`'s host-side retrieval — the two share one credential-resolution
subsystem but live in different files for different consumers.

## Direction of information flow

```
human writes  cordis.patch.yml          (agent provider blocks: baseURL, apiKeyEnv, models)
                     │  (runner READS, never writes)
                     ▼
runner generates  agent.config.yml      (agent-side credential store: name -> fake)
                     │                    + host-side retrieval spec (name -> real key source)
        ┌────────────┴────────────┐
        ▼                         ▼
   host side                    agent side
   (real key, from              (fake value, keyed by
    type/path/name)              the patch's apiKeyEnv)
        │                            │
        ▼                            ▼
   guard (sealed, via           agent's apiKeyEnv slot
   guard.api_proxy)
```

- **`cordis.patch.yml`** — the human's, read-only to the runner. Source of truth
  for *what* the agent talks to (`baseURL`, `apiKeyEnv`, `models`).
- **`.slopbox/config.yml`** — the human's, including `guard.api_proxy:` for
  whatever APIs they need. **Not replaced.** The runner reads it for host-side
  allowlist + retrieval exactly as today.
- **`agent.config.yml`** — runner-generated at `<box>/.slopbox/agent.config.yml`.
  The agent-side credential store (fake values) plus the per-credential retrieval
  spec, sharing the same syntax as `config.yml` so both files drive one retrieval
  and seeding subsystem.

## The manifest: name → credential, resolved by the shared subsystem

`agent.config.yml` and `config.yml` use the **same** credential syntax, so both
flow through the same retrieval + seeding code.

Importrant! Currently the credentials format is nested inside `guard.api_proxy`. This will have to be decoupled 
and moved to `credentials` as appropriate. So for example you might have:

```yaml
guard:
  api_proxy:
    deepinfra:
      credentials: deeprinfra # this refers to whatever key is used in `credentials` not necssary if the ky in api_proxy matches the key in credentials
      endpoint: https://api.deepinfra.com

```

### The verbose form is canonical

The generated `agent.config.yml` **always** writes the fully-explicit two-sided
form — `host:` and `agent:` are both present:

```yaml
credentials:
  deepinfra:
    secret_transform: default   # how the agent-side fake is produced
    host:                       # how the runner retrieves the REAL key (→ guard)
      type: yaml                # explicit when the filename is ambiguous
      path: ~/.dsh/.credentials
      name: refs.DEEPINFRA_API_KEY
    agent:                      # WHERE to write the generated fake (a slot, not a value)
      type: yaml
      path: ~/.dsh/.credentials
      name: refs.DEEPINFRA_API_KEY
```

### `agent:` is a write target, not a read

The two halves answer different questions, and `secret_transform` binds them:

| Half | `name` means | What the runner does with it |
|------|--------------|------------------------------|
| `host` | dotted path to the slot holding the **real** key | **reads** it → the value the guard swaps *to*. |
| `agent` | dotted path to the slot the agent's `apiKeyEnv` resolves against | **writes** the generated fake into that slot, under the transform. |

`secret_transform: default` is therefore a **directive to the runner**: generate a
random 32-byte base64url token, then write it into the field named by the `agent`
side's `path`/`type`/`name`. The agent itself never sees or interprets
`agent.config.yml` or `secret_transform` — it keeps resolving `apiKeyEnv` by name
against the file at `agent.path` exactly as it already does. The runner merely
**pre-populates the slot the agent already reads**; the generated file is the
runner's *input spec*, not something the agent parses.

### The compact form is a merge convenience, not a distinct shape

When the credential lives in the **same place** for both the host-side retrieval
and the agent-side seed — the overwhelmingly common case — repeating `type` /
`path` / `name` under both halves is noise. So those fields may be written once,
at the top level, and they are treated as **merge defaults applied to whichever
side does not override them**:

```yaml
credentials:
  deepinfra:
    secret_transform: default
    type: yaml              # shared: applied to BOTH host and agent
    path: ~/.dsh/.credentials
    name: refs.DEEPINFRA_API_KEY
```

is normalized to exactly the verbose form above. The compact form is **only** a
convenience for the "same on both sides" case; `agent.config.yml` itself is never
written compact — it is always emitted verbose.

### When the two sides differ

You write the differing fields explicitly under the side that diverges, and leave
the rest shared. A side that supplies its own `path`/`name`/`type` **overrides**
the top-level value for that side only:

```yaml
credentials:
  deepinfra:
    secret_transform: default
    type: yaml              # shared (also the agent side's value)
    path: ~/.dsh/.credentials
    name: refs.DEEPINFRA_API_KEY
    host:                   # real key lives somewhere different from the agent's fake:
      path: ~/.dsh/.credentials        # (explicit here only for illustration)
      name: refs.DEEPINFRA_API_KEY
    agent:                  # differs — the fake is *not* read from the same file
      path: ./slopbox/agent.config.yml
      name: agent.DEEPINFRA_API_KEY
```

The flexibility to diverge is the point of carrying `host:` and `agent:` as
separate halves at all; the compact form just lets you skip spelling out the
identical parts twice.

### The two sides have different trust domains

| Half | Consumer | Trust | Contents |
|------|----------|-------|----------|
| `host` | runner → guard | trusted | how to read the **real** key (`type`/`path`/`name`). Ends up sealed for the guard via `guard.api_proxy`. |
| `agent` | runner → box dsh home | untrusted | the **fake** value the agent's `apiKeyEnv` will resolve to, and how the `secret_transform` derives it. |

The `host` half *reads* the real secret; the `agent` half names the slot the
runner *writes* the generated fake into, and `secret_transform` says how that
fake is produced. They default to the same `~/.dsh/.credentials` path but remain
independently overridable because they answer different questions — read vs.
write.

> **One caveat on the "read vs write" distinction.** For `secret_transform:
> default`, the `agent:` half is a **write target**. But a manual entry can name an
> `agent:` half that *reads* a literal fake (or `proxy_secret`) the human supplied
> in `config.yml`, for APIs that require a specific non-random value. So the
> `agent:` half is "write, under `default`" and "read a human-supplied literal,
> under a manual entry" — the transform determines the direction, not the field
> name.

## `secret_transform`

Controls how the agent-side fake is produced from the `name` (or, for manual
entries written into `config.yml`, supplied directly).

| Value | Meaning |
|-------|---------|
| `default` | Runner generates a random 32-byte base64url token and **writes it** into the `agent:` slot (`path`/`type`/`name`), shipping the same token to the guard as that host's `proxy_secret`. Persisting it in the box state dir (reuse across `up`s) is recommended for agent-side durability, not required for swap correctness. |
| (manual entry) | A user can write a full `agent:` block with an explicit fake (or a literal `proxy_secret`) in `config.yml` for APIs that need a specific, non-random value. |

> **Generation timing vs persistence — what actually matters.** The fake does
> **not** need to survive across `up`s to stay in sync with the guard: both halves
> are produced in the same run — the runner generates the fake *and* ships the
> matching `proxy_secret` to the guard in `SECRETS_ENCRYPTED` (held in memory). So
> a fresh random fake every `up` is functionally fine from the guard's side.
>
> The *only* reason to persist the fake is **agent-side durability**: if the fake
> rotates on each `up`, anything the agent itself retains between runs (a stored
> credential, a saved session, a cached provider config) would hold the previous
> run's fake and stop resolving on the next boot. Whether to "generate once,
> persist" or "regenerate each `up`" is therefore a choice about the agent's
> restart behavior, not a correctness requirement of the swap. Recommend persisting
> by default (mirrors the box CA) so a re-`up` doesn't strand anything the agent
> kept, and note that per-`up` regeneration is acceptable when the agent is
> stateless.

## Agent-side resolution, precedence, and shadowing

The agent already resolves `apiKeyEnv` **by name** against the file-backed
credentials store — the runner writes into a slot the agent already reads, so no
new agent loading path is introduced. But the file's *precedence* and the
file's *mode* are both hard constraints the runner must honor, or the fake
either silently loses or loudly refuses to load.

The agent (`@deepseek-ai/dsh@0.2.0-rc.2`) resolves a provider's `apiKeyEnv`
through `ctx.get("credentials")`, whose file-backed provider
(`dsh-credentials-local`) layers sources **highest first**:

```
inherited process environment      (read-only, WINS)
  > $DSH_HOME/.credentials.yaml    (the file the runner writes — writable)
  > <invocation cwd>/.env          (read-only fallback)
  > $DSH_HOME/.env                 (read-only fallback)
```

Two consequences follow, both load-bearing:

1. **The inherited environment shadows the generated file — silently.** If the
   `apiKeyEnv` name is exported in the agent container's environment, the agent
   resolves the **env value, not the generated fake**, and the runner's write
   back into the file fails loud (`"…is supplied read-only by the launching
   environment…"`). The runner must therefore **not** itself export these
   credential names into the agent service — doing so would defeat the entire
   write-back by construction. (The guard swaps on *hostname/SNI*, not on the
   key's value, so an inherited real key would still get swapped; the risk is
   the silent divergence, not the swap failing.)

2. **The file must be owner-only (`0600`), or the agent refuses to boot.**
   `dsh-credentials-local` runs `assertOwnerOnly()` on startup and on every
   reload: a `.credentials` file with any group/other permission bit aborts
   with a fail-loud error (it even prints `chmod 600 …`). A runner write with a
   lenient umask can produce `0644` and make the agent refuse to start — so the
   write must pin `mode: 0o600` and create the parent directory first.

The file's *shape* is also strict and already matches the existing
`guard.api_proxy` `credentials` spec:

```yaml
version: 1
refs:
  DEEPINFRA_API_KEY: <non-empty string>   # the slot `name: refs.DEEPINFRA_API_KEY` addresses
```

An unversioned document, an unknown top-level key, a non-string or empty
`refs` value each cause a hard parse failure — so the runner's `setPath`-style
write must produce exactly this versioned `refs:` layout.

## Where each half lands

| Piece | Produces | Lands at |
|-------|----------|----------|
| `host` (real key) | resolved real key | sealed `{credentials, api_proxy}` → guard (unchanged sealing path), driven by `guard.api_proxy`. |
| `agent` (fake) | the generated token, **written** into the `agent:` slot | the file at `agent.path` (the box's dsh home credential store), so the copied `cordis.patch.yml` `apiKeyEnv` slots resolve to the fake. |

The agent still gets `cordis.patch.yml` **verbatim** (the "runner must not edit
the patch" contract is preserved). What changes is that the runner now *also*
seeds a generated agent-side credential store whose names match the patch's
`apiKeyEnv` slots, tied to the generated `agent.config.yml`.

## `baseURL` is the SNI endpoint

The patch's `baseURL` is the SNI endpoint: the host the agent actually dials, and
therefore the host the guard must allowlist and swap. The hostname is parsed out
of `baseURL` the same way `resolveService` already parses `endpoint`
(`new URL(...).hostname`). No reconciliation gap remains because the agent-side
source (`baseURL`) and the guard-side allowlist are now the same hostname by
construction.

## Resolution chain (runner side)

Mirror the existing `resolveApiProxy` pattern, and share one credential
resolver between `config.yml` and the generated `agent.config.yml`:

1. **`runner/types/config.js`** — add a schema for both the compact and the
   verbose two-sided `credentials:` shape, normalizing top-level
   `type`/`path`/`name` into per-side merge defaults at resolve time (compact is
   accepted input, verbose is the canonical output). The **same schema governs
   both files**.
2. **`runner/resolvers/`** — one credential resolver (extend `guard.js`) that:
   - reads the human's `cordis.patch.yml` provider blocks (`baseURL`, `apiKeyEnv`,
     `models`) to learn *which* credential names the agent references;
   - for each referenced name, reads the credential spec from `config.yml`
     `guard.api_proxy:` (host-side source of truth);
   - resolves the `host` real key independently, and produces the `agent` fake
     independently (generate, optionally persisted);
   - **writes/refreshes** `<box>/.slopbox/agent.config.yml` from those results.
3. **`runner/actions/up.js`** — after `seedDshHome`, write the agent-side fake
   values into each `agent:` slot (generate per `secret_transform: default`,
   write into the field named by `path`/`type`/`name`) so `apiKeyEnv` resolves
   by name to the fake.
4. **`runner/lib/secrets.js`** — unchanged sealing of `{credentials, api_proxy}`;
   `api_proxy` continues to be fed from `guard.api_proxy` (now resolved through
   the shared credential resolver).

## Manual APIs, and override order

- The human continues to author `.slopbox/config.yml` (including
  `guard.api_proxy:`), for *any* APIs they need, exactly as today.
- `agent.config.yml` is runner-generated and **overrides** the agent side for the
  `apiKeyEnv` names it covers — it is the automatic "inference works out of the
  box" layer on top of the human's config.
- Both files share one syntax and one credential retrieval + seeding subsystem,
  so a credential declared in `config.yml` and one auto-generated in
  `agent.config.yml` behave identically.

## What this fixes

- **Inference works out of the box** — the runner now seeds the fake credential
  the `cordis.patch.yml` `apiKeyEnv` slots reference, instead of leaving the
  agent-side half assumed and hand-maintained.
- **No reconciliation gap** — `baseURL` is the SNI endpoint, so the agent dials
  and the guard swaps on the same hostname by construction.
- **Per-credential isolation** — one bad credential path warns and degrades
  rather than failing the whole table; reading the same file repeatedly is the
  deliberate cost of that isolation.
- **Preserves both human files untouched** — `cordis.patch.yml` is still copied
  verbatim, and `config.yml` / `guard.api_proxy` is untouched; the runner's new
  output is a *separate* generated file.

## Open questions

1. **Agent-side fake delivery mechanism.** How does the generated fake reach the
   agent so its `apiKeyEnv` resolves by name? Two candidates:
   - **Generate an agent-side `.credentials` file** under
     `<box>/.slopbox/.dsh/` (the same `refs:` shape as the master
     `~/.dsh/.credentials`, but fake values only). This mirrors the existing
     resolution-by-name exactly and keeps secrets out of the compose env.
     *(Recommended.)*
   - **Inject as container env vars** (e.g. `SLOPBOX_PROXY_DEEPINFRA_API_KEY`)
     and point `apiKeyEnv` at the env slot. Simpler at seed time but couples the
     credential to the compose environment and drifts from the file-based
     resolution the patch already assumes.
2. **Regeneration semantics.** Does the runner regenerate `agent.config.yml`
   wholesale on every `up`, or merge-into an existing file (preserving any manual
   `agent:` overrides)? Recommend: regenerate wholesale, but only write when it
   changes, and never clobber a credential the human declared in `config.yml`.
3. **Fake lifetime if we do persist.** If we choose "persist by default," where
   does the persisted fake live (box state dir vs the generated `.credentials`
   file itself), so a re-`up` reuses rather than rotates it purely for the
   agent's restart durability.

## Difficulty

| Piece | Effort | Notes |
|-------|--------|-------|
| Config schema (compact + verbose, merge defaults) | Easy | One schema, shared by `config.yml` and `agent.config.yml`. |
| Credential resolver (per-entry, independent) | Easy–medium | Generalize `resolveKey` in `guard.js` into a shared, warn-not-fail resolver. |
| Fake generation (+ optional persistence) | Easy | `randomBytes(32).toString('base64url')`; persistence is an agent-durability choice, not a swap requirement. |
| Agent-side fake seeding | Easy | Write into the `agent:` slot (`path`/`type`/`name`) via a `setPath` companion to `getPath`; agent resolves `apiKeyEnv` by name as before — no new agent loading path. |
| `agent.config.yml` generation | Easy | Walk the patch for `apiKeyEnv` names, resolve via `guard.api_proxy`, emit/write the manifest. |

## Appendix: verified agent-side resolution

The claims in "Agent-side resolution, precedence, and shadowing" were traced
through the installed `@deepseek-ai/dsh@0.2.0-rc.2` (DSH_HOME per the agent
Dockerfile is `/root/.dsh`). The relevant seams, in resolution order:

| Claim | Where it lives | What it establishes |
|-------|----------------|---------------------|
| The agent DNS-wrapper pins `DSH_HOME=/root/.dsh` | [`docker/agent/Dockerfile`](../../docker/agent/Dockerfile) (`ENV DSH_HOME=/root/.dsh`) | The credentials home the runner must write into on the agent. |
| `resolveDshHome()` precedence: `configured` > `$DSH_HOME` > `~/.dsh` | `@deepseek-ai/dsh-home-paths` — `resolveDshHome()` | `$DSH_HOME` (`/root/.dsh`) is where `.credentials.yaml` resolves. |
| The store is `$DSH_HOME/.credentials.yaml` (an explicit `path` may override) | `@deepseek-ai/dsh-credentials-local` — `resolveSpec()` | The file the `agent:` `path` names by default. |
| Resolution order: env > file > cwd `.env` > home `.env` | `@deepseek-ai/dsh-credentials-local` — `LocalCredentialProvider.resolve()` | Caveat A: inherited env shadows the generated file, read-only. |
| `assertOwnerOnly()` rejects non-`0600` files, fail-loud | `@deepseek-ai/dsh-credentials-local` — `assertOwnerOnly()` | Caveat B: the runner's write must be owner-only. |
| Document shape: `version: 1` + `refs:` + non-empty string values | `@deepseek-ai/dsh-credentials-local` — `parseCredentialsDocument()` / `parseRefs()` | The exact layout `name: refs.DEEPINFRA_API_KEY` addresses. |
| The agent resolves `apiKeyEnv` → `credentials.resolve(ref)` → `?.value` | `@deepseek-ai/dsh-llm-pi-ai` — `resolveApiKey` (`lib/index.js`) | Resolution **by name**; "no credential … store `${ref}`" otherwise. |
| `$DSH_HOME` is also where the deepseek-official provider resolves via `dsh-llm-deepseek-api-key` | `@deepseek-ai/dsh-llm-deepseek-api-key` — `resolveApiKey` (`lib/index.js`) | Same `credentials.resolve(ref)` seam for the official route. |

All paths above are on the **host** dsh checkout
(`/usr/local/lib/node_modules/@deepseek-ai/dsh/…`); the agent copies its own
matching slice at image-build time (same `@deepseek-ai/dsh@0.2.0-rc.2`).
