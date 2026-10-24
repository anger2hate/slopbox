# Next Steps: Dev Plan

Two upcoming work streams. Both build on the same trust boundary the guard
already enforces — the agent holds only a fake proxy key, the guard swaps in
the real key at the network edge — and both need design decisions made before
code is written. This document records the analysis and options so the next
commits have a clear direction.

---

## Background: where the seams are today

The guard (`docker/guard/server.js`) is a single-purpose OpenAI-completions
HTTP proxy. It:

1. authenticates the agent with a per-box `PROXY_API_KEY` (`Bearer` header), and
2. swaps that for a single real `UPSTREAM_API_KEY`, forwarding to one fixed
   `UPSTREAM_TARGET`.

The seeding scheme (`runner/lib/dsh-seed.js` + `runner/lib/build.js`) is built
entirely around that one-key-fits-all shape:

- `buildFakeCredentials()` writes a single ref — `refs.DEEPINFRA_API_KEY` (the
  `GUARD_CREDENTIAL_REF` constant) — whose value is the proxy token.
- The compose file hardcodes a single `UPSTREAM_API_KEY` and a single
  `UPSTREAM_TARGET` (DeepInfra).
- The `relay.patch.yml` lists one storage-style base URL (`baseURL: http://guard:3000`)
  shared by every model under the provider.

Both work streams are about generalizing this single-provider, key-swap-only
guard into something multi-tenant and multi-capability, *without* letting any
real key or secret cross the boundary into the agent.

---

## Work stream 1 — a layered MCP server in front of the guard

**Goal:** give the agent access to more *capabilities* (arbitrary tools,
databases, APIs, filesystem actions) without ever handing it the real secrets
behind them.

### What "layer into the guard" means, concretely

The guard is already the one trusted place that holds real secrets and sees
every agent request. The natural evolution is to stop treating it as a dumb
byte-forwarder and start treating it as a **capability broker**: the agent asks
the guard for a thing, the guard decides whether to allow it and attaches the
secret, then performs the call on the agent's behalf or passes it through with
the secret injected.

The Model Context Protocol (MCP) is the right seam for this because it is:

- **tool-shaped** — the agent already speaks tool calls natively; MCP exposes a
  `tools/list` + `tools/call` surface that maps directly to it.
- **standard** — the agent runtime (dsh) can consume MCP servers as first-class
  resources, so adding one is configuration, not a new protocol to invent.
- **policy-friendly** — each tool call flows through a single `tools/call`
  handler, which is exactly where an allow-list belongs.

### Proposed shape

A new `guard` endpoint/resource that runs an MCP server (or is *the* MCP server)
alongside the existing HTTP proxy:

- **`tools/list`** — returns only the tools the box's config allows, with the
  real backend addresses *never* disclosed. The agent sees generic handles like
  `db.query`, `api.post`, `fs.read_workdir`.
- **`tools/call`** — the guard validates the requested tool against the box's
  allow-list, injects the real credential for that backend from its own
  environment (never written into the box), performs the call, and returns the
  result. Errors are scrubbed of any secret-bearing context.
- **Scope isolation** — the agent only ever holds the proxy token. Every real
  credential (DB password, third-party API key, etc.) stays in the guard's
  environment, symmetric to how `UPSTREAM_API_KEY` works today.

### Open design questions to settle first

1. **Same process or sidecar?** Options:
   - *(a)* Run the MCP server as a new route inside the existing Express guard
     process (simplest, one container, shares config).
   - *(b)* A separate MCP sidecar service in `compose.yml` that the guard routes
     to (cleaner separation, independently scalable, more moving parts).
   Recommend *(a)* first — the guard is tiny and the trust boundary is the same —
   and split later only if isolation of capabilities demands it.

2. **Where does the allow-list live?** The README already sketches a
   `.slopbox/config.yml` `proxy.allow` block. That is the right home: the user
   declares which tools a box may call, and the guard refuses anything not
   listed.

3. **Secret injection mechanism.** Reuse the `SLOPBOX_*` env vars the runner
   already threads into compose, extended to a per-backend map (see work stream
   2), rather than inventing a new secret store.

---

## Work stream 2 — robust multi-provider seeding

**Goal:** stop assuming a single upstream provider/key and let a box fan out
across providers, each with its own base URL and credential.

### Where the current scheme breaks

The entire chain assumes "one provider, one key, one base URL":

- `GUARD_CREDENTIAL_REF = 'DEEPINFRA_API_KEY'` is baked into `build.js`.
- `seedFakeCredentials()` writes exactly one ref with the proxy token.
- `readUpstreamKey()` reads exactly one ref from the master credentials to hand
  the guard.
- `compose.yml` hardcodes one `UPSTREAM_API_KEY` + one `UPSTREAM_TARGET`.
- The guard swaps in one key and forwards to one target.

Add a second provider and every one of those assumptions breaks: two providers
would need two base URLs, two real keys, and a way to route the agent's request
to the right upstream — none of which the current single-key design expresses.

### The core decision: route by provider vs. route by token

Two plausible directions, with different implications:

**Option A — one proxy key, infer provider from the request (recommended).**
The agent still holds a single proxy token, but the request itself carries
enough signal for the guard to pick the upstream. Roughly:

- The guard inspects the **requested model id** (e.g. `deepseek-ai/...`,
  `anthropic/claude-...`, `google/gemini-...`) and, via a model→provider map,
  selects the matching base URL and credential.
- The `relay.patch.yml` already lists every model under named providers, so the
  model id is a stable routing key that already exists in the request path.

Pros: one token stays sufficient; no per-provider keys leak to the agent; the
agent's credential story is unchanged. Cons: the guard needs a model→provider
map it must stay in sync with.

**Option B — one proxy token per provider.**
Give each provider its own ref under a distinct name (`refs.PROVIDER_A`,
`refs.PROVIDER_B`) and its own proxy token; the guard authenticates the token
and maps it to the provider.

Pros: explicit, unambiguous routing. Cons: the agent now holds N tokens (one per
provider), which is a larger secret surface and reopens the "agent must know
which key to use" problem the single-key design solved.

Recommend **Option A** — it preserves the strongest property of the current
design (the agent holds exactly one secret total) and pushes all routing up to
the guard, where the secrets already live.

### Also worth separating: base URL vs. key

"Different base URL per provider" and "different key per provider" are two
orthogonal facts bundled in the current `UPSTREAM_TARGET`/`UPSTREAM_API_KEY`
pair. The robust model treats them separately:

- a **route table** mapping provider (or model) → base URL, and
- a **credential table** mapping provider → secret ref (in the guard's env).

That way a provider that shares a base URL across models but differs in key, or
vice versa, can be expressed without reworking everything.

### Concrete changes implied

1. **`build.js`** — `buildFakeCredentials()` writes one ref with the single proxy
   token (unchanged if Option A); drop the hardcoded `DEEPINFRA_API_KEY` name in
   favor of a neutral `GUARD_CREDENTIAL_REF` the user can override (the env var
   `SLOPBOX_UPSTREAM_KEY_REF` already partially does this — make it first-class).
2. **`dsh-seed.js`** — `readUpstreamKey()` generalizes to read a **map** of
   provider→key from the master credentials, returning everything the guard
   needs instead of one scalar.
3. **`compose.yml`** — replace the single `UPSTREAM_API_KEY`/`UPSTREAM_TARGET`
   with a provider map (compose `environment` supports a `MAP=key=val,...` shape,
   or pass a structured value + parse in the guard).
4. **`guard/server.js`** — replace the single-key swap with a route resolver:
   inspect the model id → consult the route/credential tables → forward to the
   right target with the right key. This is the same seam the MCP work (stream
   1) will also extend, so the two streams converge here.
5. **`relay.patch.yml`** — keep the single `baseURL: http://guard:3000` for all
   providers (the guard becomes the router), and make sure each provider lists
   its models so the guard's map stays derivable from one source of truth.

---

## How the two streams fit together

They land on the same place: the guard grows from a single-key HTTP proxy into a
**capability + credential broker** that (a) routes model traffic to the right
provider, and (b) mediates arbitrary tool calls. Both are driven from the box's
declarative config (`.slopbox/config.yml`) and both keep the invariant that the
agent's only credential is the short-lived proxy token.

Suggested order:

1. **Stream 2 first** (routing by model id) — it is the smaller, higher-leverage
   change and unblocks everything else; a multi-provider guard is also a
   prerequisite for the MCP layer to route tool calls per-backend.
2. **Then stream 1** (MCP capability surface) — once the guard can resolve "which
   upstream/credential for this request," adding an allow-listed tools/call path
   is mostly additive.

---

## Definition of done (for both)

- [ ] If Option A: agent still holds exactly one secret (the proxy token) across
      any number of providers.
- [ ] Real keys never appear in the box's seeded `.credentials.yaml` or env.
- [ ] Adding a provider is a config change, not a code change.
- [ ] `npm test` and `npm run lint` pass from the project root.
- [ ] `docs/security.md` updated to record the new surface (a broker that holds
      N real secrets is a bigger target than one that holds 1).

---

## Not decided yet (bring to the user before coding)

- MCP in-process vs. sidecar (stream 1, Q1).
- Route by model id (Option A) vs. per-provider proxy token (Option B) — this
  document recommends A.
- Whether the credential map should live in the master `.credentials.yaml`
  (seeded, like today) or move to a guard-only secret source (env/secret file
  never mounted into the box).
