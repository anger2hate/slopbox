# Guard Proxy (authenticated access without revealing secrets)

How the guard gives authenticated access to the agent without revealing secrets.

> **Status / scope.** This document describes the *secret architecture*: where
> real upstream credentials live, how they reach the guard, and how the guard
> substitutes them for whatever the agent holds:
>
> - the **transparent interceptor** ([`tls-interceptor.js`](../docker/guard/tls-interceptor.js),
>   designed in [`tls-interceptor.md`](tls-interceptor.md)), which terminates the
>   agent's TLS and swaps credentials without a `baseUrl` rewrite (SNI/host keyed).
>
> The interceptor consumes the decrypted secret store described below. Its per-SNI
> cert minting is enabled by the per-box CA described in
> [The internal CA](#the-internal-ca-cert-material).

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
> intended configuration surface and is **not yet read**. The transparent
> interceptor's allowlist is meant to be sourced from it; until that wiring lands
> the interceptor starts with an empty allowlist. General non-LLM hooks
> (slack/linear/jira/aws above) and the `proxy_secret` placeholder are still design.
> See [Implemented flow](#implemented-flow) for what runs now.

The default `auth` mode: `header`

If the endpoint matches one of the endpoints in `services`, then in the HTTP header
do a blind find and replace of all instances of `proxy_secret` with the actual API
key.

Need to confirm that unlike HTTP body. Risk of blind swap in HTTP header should be
fine.

> **Architectural note to flag:** the implemented substitution is **header-only**
> and **`Authorization: Bearer <key>` specifically** — the interceptor rewrites the
> outbound `Authorization` header to the real key (keyed on SNI/host). A provider
> whose credential must travel *in the body* (or in `Proxy-Authorization`, or a
> different header scheme, e.g. `sigv4`) is not yet supported: the interceptor
> rewrites only the standard `Authorization` line and otherwise forwards bytes
> untouched.

## How the guard learns and holds secrets

The invariant is the one stated at the top: the guard authenticates to the real
origin with the **real** key; the real key never reaches the agent.

### Implemented flow (today)

The real credentials take this route on every `slopbox up`:

1. The runner reads the master credentials object (`~/.dsh/.credentials.yaml`) and
   **AES-256-GCM-encrypts** the serialized JSON with a fresh 256-bit key + IV
   ([`sealSecrets`](../runner/lib/build.js)). The ciphertext + IV + auth tag become
   a single `SECRETS_ENCRYPTED` env blob (`<iv hex>.<tag hex>.<ciphertext base64url>`).
2. The raw AES key is written owner-only to `<box>/.slopbox/secrets.key`
   ([`dsh-seed.js`](../runner/lib/dsh-seed.js)) and **bind-mounted** into the guard
   at `/usr/local/guard/secrets/key` (see [`compose.yml`](../docker/compose.yml)).
3. On startup [`server.js`](../docker/guard/server.js) calls
   [`decryptSecrets`](../docker/guard/secrets.js), which reads the key file,
   decrypts `SECRETS_ENCRYPTED`, and **deletes the key file** — the AES key leaves
   disk, and the plaintext credentials live only in the guard's memory.
4. The interceptor resolves the real key for an allowlisted host from the decrypted
   object and rewrites the outbound `Authorization` header directly (keyed on
   SNI/host).
5. The real keys never reach the agent or any shared filesystem: they are encrypted
   at rest on the host, decrypted once in the guard's memory, and unrecoverable once
   the guard container stops.

### The internal CA (cert material)

The interceptor MITMs the agent's TLS, so the agent must trust a CA the guard
controls. That CA is generated **per box** on first `slopbox up` and reused across
restarts (so the agent's trust stays valid):

- [`ensureBoxCa`](../runner/lib/ca.js) generates a self-signed CA via `openssl`,
  persisting `ca.key` + `ca.crt` under `<box>/.slopbox/ca/`.
- The **CA key + cert** ride the *same* encrypted channel as the credentials: the
  sealed payload is `{credentials, ca}` (see
  [`dsh-seed.js`](../runner/lib/dsh-seed.js)), so only the guard can decrypt the CA
  key. The guard mints a per-SNI leaf cert on demand
  ([`ca-signer.js`](../docker/guard/ca-signer.js), signing with `node-forge`) and
  presents it for the intercepted handshake.
- The **CA cert (public only)** is bind-mounted read-only into the agent and installed
  into its trust store + `NODE_EXTRA_CA_CERTS` at startup
  ([`entrypoint.sh`](../docker/agent/entrypoint.sh)). The agent never sees the CA key.
- Upstream trust (the guard's client half re-dialing the real origin) uses the system
  CA bundle — the real origin verifies normally.

### What is deferred / not yet wired

- **Reading `services:` from `config.yml`** — the interceptor's allowlist is not yet
  sourced from the `config.yml` `services:` table (the runner's per-box config); until
  it is, the interceptor starts with an empty allowlist and pipes all traffic raw.
- **Non-LLM services + richer auth** — the `services:` schema above (slack/linear/
  jira/aws, `sigv4`, custom middleware) is still design.

## Benefits of this approach

1. Credentials can be located wherever makes the most sense and don't have to be copied to any new disk locations.
2. Reading the env variables won't reveal the secrets because of AES-256-GCM encryption (the ciphertext is meaningless without the key). And once the key is deleted on startup, they cannot be recovered.
3. Once the guard stops, access to those keys is unrecoverable without a subsequent call to `slopbox up` (which re-seals a fresh key).
