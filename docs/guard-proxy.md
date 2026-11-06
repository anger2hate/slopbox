# Guard Proxy (authenticated access without revealing secrets)

How the guard gives authenticated access to the agent without revealing secrets.

> **Status / scope.** This document describes the *secret architecture*: where
> real upstream credentials live, how they reach the guard, and the two places
> the guard can substitute them for the fake key the agent holds. The
> **implemented** path today is the explicit broker
> ([`server.js`](../docker/guard/server.js), `http://guard:3000/api/providers/<name>`).
> The **transparent** path (terminate the agent's TLS, swap credentials without a
> `baseUrl` rewrite) is the interceptor in
> [`docker/guard/tls-interceptor.js`](../docker/guard/tls-interceptor.js), designed
> in [`tls-interceptor.md`](tls-interceptor.md); it is in the data path but does
> **not** yet swap credentials. Both consume the same secret store described below.

## Provider configuration

Providers are declared declaratively so the guard can route to the real origin
and attach the right credential. The schema intends to express, per service:

- the host endpoint (real upstream URL),
- the authorization method (`header` by default; `sigv4` and others later),
- where the credential lives on the host machine (`.env`, `.yaml`, `.json`, a
  custom generator, or a named cloud-credential path such as `~/.aws/credentials`).

```yaml
services:
  ## Example of a seeded LLM service from DSH home in `~/.dsh`.
  deepinfra:
    endpoint: https://api.deepinfra.com/api/providers/deepinfra
    auth: header # default
    credentials:
      type: yaml # explicit path when filename is ambiguous
      path: ~/.dsh/.credentials
      name: refs.DEEPINFRA_API_KEY
    proxy_secret: this-is-fake # default to AES encryption of the real key string with a randomly generated key

  # Examples of easy endpoint hookups. Users will have to do these manually via the config file.
  slack:
    endpoint: https://api.slack.com
    secret:
      name: SLACK_API_KEY
      path: ./.env

  linear:
    endpoint: https://api.linear.com
    credentials:
      name: LINEAR_API_KEY
      type: env

  jira:
    endpoint: https://api.jira.com
    credentials:
      name: jira.api_key
      type: ./config/guard.json

  # Future, but make sure that the architeckture accomodates for this later.
  aws:
    endpoint: https://amazonaws.com
    auth: 'sigv4'
    credentials:
      path: ~/.aws/credentials
      type: aws
```

> **Note (implemented surface differs today).** This `services:` table is the
> intended configuration surface and is **not yet read**. What is live today is
> the *LLM-provider* path only: the runner derives the guard's routing table from
> the master DSH profile's `cordis.patch.yml` llm entry
> ([`remapProviders`](../runner/lib/dsh-seed.js)) and writes it to the per-box
> `providers.json` (generated at `<box>/.slopbox/.dsh/providers.json`, mounted
> read-only into the guard). General
> non-LLM hooks (slack/linear/jira/aws above) and the `proxy_secret` placeholder
> are still design. See [Implemented flow](#implemented-flow) for what runs now.

The default `auth` mode: `header`

If the endpoint matches one of the endpoints in `services`, then in the HTTP header
do a blind find and replace of all instances of `proxy_secret` with the actual API
key.

Need to confirm that unlike HTTP body. Risk of blind swap in HTTP header should be
fine.

> **Architectural note to flag:** header-only substitution covers the common
> `Authorization: Bearer <key>` case, but the transparent interceptor is currently
> a byte-for-byte pipe (see
> [`tls-interceptor.md`](tls-interceptor.md)); if a provider's credential must ever
> be swapped *in the body* (or in `Proxy-Authorization`), that path must be grown
> from "pipe bytes" into "rewrite the outbound headers", keyed on the SNI/hostname
> the interceptor recovers rather than a literal `proxy_secret` find/replace.

## How the guard learns and holds secrets

The invariant is the one stated at the top: the agent authenticates with a
**fake** key; the guard authenticates to the real origin with the **real** key;
the real key never reaches the agent.

### Implemented flow (today)

For the live LLM-provider broker path, the real credentials take this route:

1. The runner reads the master credentials object (`~/.dsh/.credentials.yaml`)
   and serializes the whole parsed object to a **base64url JSON string**
   ([`encodeCredentials`](../runner/lib/build.js)).
2. That string is injected into the guard as the **`DSH_CREDENTIALS`** env
   variable (see [`compose.yml`](../docker/compose.yml)); it is never written to
   disk inside the box.
3. On startup, [`server.js`](../docker/guard/server.js) decodes `DSH_CREDENTIALS`
   and reads each provider's real key out of `refs[provider.apiKeyEnv]`, where
   `apiKeyEnv` comes from the mounted `providers.json`.
4. The agent presents the fake proxy token (`SLOPBOX_PROXY_KEY`); the guard's auth
   middleware validates it, then the proxy middleware swaps the real key into the
   upstream `Authorization` header.
5. The real keys therefore live only in the guard's process environment/memory,
   never on the agent or on a shared filesystem.

### Secret deployment (documented target)

The runner-side flow is intended to be strengthened so the credentials-at-rest
are encrypted, not merely base64-encoded. Where the implemented flow above uses
`DSH_CREDENTIALS` as plain base64url, the target is:

Before the runner starts the `guard` during `slopbox up`, the runner will:

1. Create a `secrets` object in javascript with the `services` name as the key and
   the value as either a `string` or `object` depending on the `type` of
   `credentials`. So in the base case, `auth: header`, it's simply a string.
2. The runner should create an AES key and encrypt the stringified version of the
   `secrets` object.
3. The runner should then put the AES in a mounted folder on the guard.
4. The runner should then start the guard with `SECRETS_ENCRYPTED` as an env
   variable.
5. On startup of the nodejs proxy service, the guard should decrypt the
   `SECRETS_ENCRYPTED` env variable using the key and then delete the key.
6. At this point the secrets are only avaiable in the guard's memory and when the
   guard container stops the secrets are unrecoverable from the guard.

> **Architectural note to flag:** the AES-key-in-a-mounted-folder + delete-on-start
> scheme above is a genuine hardening over the current base64url `DSH_CREDENTIALS`
> env var (which is *obscured*, not *encrypted*, and lingers in the container's env).
> The cert material the interceptor needs (`SERVER_CERT`/`SERVER_KEY`/`UPSTREAM_CA`,
> [`tls-material.js`](../docker/guard/tls-material.js)) should flow through the same
> encrypted channel when that milestone lands.

## Benefits of this approach

1. Credentials can be located wherever makes the most sense and don't have to be copied to any new disk locations.
2. Reading the env variables won't reveal the secrets because of encryption. And once the key is deleted on startup, they cannot be recovered.
3. Once the guard stops, access to those keys is unrecoverable without a subsequent call to `slopbox up`.
