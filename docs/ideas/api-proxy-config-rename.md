# `services:` → `guard.api_proxy:` config rename

Status: proposal (not yet implemented).

## Goal

Rename the `config.yml` `services:` table so that the guard's proxy config is
namespaced under the component that owns it, instead of living as a bare
top-level key whose meaning only becomes clear once you know the guard consumes
it.

Final shape is `guard.api_proxy.<name>`, e.g.:

```yaml
# .slopbox/config.yml
guard:
    api_proxy:
        deepinfra:
            endpoint: https://api.deepinfra.com
            auth: header
            credentials:
                type: yaml
                path: ~/.dsh/.credentials
                name: refs.DEEPINFRA_API_KEY
            proxy_secret: this-is-fake
```

## Reasoning

- `guard:` namespaces everything the guard owns, matching the `mount:` grouping
  style already used at the top level of `config.yml`.
- `api_proxy` names the guard's *mechanism* (transparent TLS interception +
  credential swap) rather than a floating `services` collection.
- `guard.api_proxy` leaves room for sibling guard features that do **not** belong
  inside `api_proxy` — specifically the domain/IP egress allowlist (see
  [`guard-egress-allowlist.md`](guard-egress-allowlist.md)), which would live
  under its own key rather than being confused with the credential-swap table.

## Semantic distinction being preserved

The current `services:` table is **not** an allowlist and must not be named like
one. Its entries answer "whose credentials do we swap in?" (hostname → real key),
not "what may the agent reach?". Non-listed hosts are piped through raw, never
blocked. Naming it `api_proxy` keeps that distinction explicit, and reserves the
"allow/block" vocabulary for the actual egress allowlist feature.

## Blast radius

The shape change (`services` → nested `guard.api_proxy`) touches more than a flat
rename because the `services` concept currently flows through the sealed-secrets
payload under the field name `services`. Locations to update:

| Concern | Files |
|---------|-------|
| Schema | `runner/types/config.js` (`services` property → nested `guard.api_proxy`) |
| Resolver | `runner/resolvers/services.js` (read `config.guard.api_proxy` instead of `config.services`) |
| Box facts | `runner/resolvers/box.js` (field `services` on the facts object) |
| Sealing | `runner/actions/up.js` (`box.services` join + warn messages), `runner/lib/secrets.js` (payload `services` field) |
| Guard read | `docker/guard/server.js` (`secrets.services`), `docker/guard/secrets.js` |
| Interceptor | `docker/guard/tls-interceptor.js` (comments / `services` param name) |
| Docs | `README.md` (example + prose), `docs/guard-services/README.md` (`services:` occurrences) |
| Tests | `test/suites/services.js`, `test/suites/tls-interceptor.js`, `test/suites/dsh.js` |

## Open question: payload field name

The JSON shipped inside `SECRETS_ENCRYPTED` (`{credentials, services}`) has an
internal field named `services`. That field name is private to the runner↔guard
channel and does not need to match the user-facing `guard.api_proxy` key. Two
options:

1. **Keep the internal field as `services`** — smallest diff; only the user-facing
   config surface and resolver change. The sealed payload field is an
   implementation detail.
2. **Rename it to `apiProxy` / `api_proxy`** — internal consistency, but it widens
   the diff into `docker/guard/*` with zero user-visible benefit.

Recommendation: **option 1** — decouple the user-facing config surface from the
internal wire field. Rename only what the user writes (`config.yml`), leave the
sealed payload's field name alone (or note it for a later cleanup).

## Migration / back-compat

- Read `guard.api_proxy` and, if absent, fall back to the legacy top-level
  `services` (emit a deprecation warning). Drop the fallback after a release.
- The runner's `services.js` resolver is the single choke point: all reads of the
  table are normalized there, so a fallback added there propagates everywhere.
