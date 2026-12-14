# `slopbox setup` implementation specification

**Status:** implemented.

This document specifies the engineering behavior of `slopbox setup`.
The [credential security guide](../credential-security.md) explains the
tradeoffs for users.

## 1. Command and boundaries

`slopbox setup` starts a short-lived, trusted dsh Web setup container. It mounts
the **entire host dsh home** read-write, publishes an authenticated UI only on
host loopback, and preserves that host home when the container stops.

```text
slopbox setup
  → prepare ~/.dsh if needed
  → build the agent image containing the pinned dsh version
  → start dsh Web directly, without the agent entrypoint
  → print the setup URL and wait
  → Ctrl-C stops and removes the setup container

slopbox up
  → read the resulting host profiles and credentials through the existing path
```

The initial command must:

- take no box/project arguments and resolve no workdir;
- mount no repository, project, host Docker socket, agent manifest, or CA;
- start no guard or Docker-in-Docker daemon and use no privileged mode;
- create missing host directories automatically;
- let dsh own all provider configuration and credential writes;
- use the same dsh version as normal boxes; and
- leave Colima and Docker Desktop configuration entirely to the user.

V1 does not implement live credential refresh, automatic box restarts, a slim
setup image, a reduced auth-only dsh profile, host-native Windows support, or a
new slopbox-owned credential format. It also does not prompt for or print raw
provider keys.

## 2. Configuration and credential contracts

### Master home

Resolve the host master home exactly as the current code does:

```text
DSH_HOME_MASTER, when set; otherwise ~/.dsh
```

Auth, provider discovery, profile seeding, and secret sealing must share one
resolver for this rule. `DSH_HOME` configures dsh inside a container; it does not
replace slopbox's host-side `DSH_HOME_MASTER` override.

### Why the whole home is mounted

Dsh's setup output includes both:

- `.credentials.yaml`: the real dsh-managed credential document; and
- `profiles/**`: provider blocks, `apiKeyEnv` references, endpoints, and other
  configuration consumed by [`readAgentCredentialRefs`](../../runner/agent/credentials.js)
  and [`seedDshHome`](../../runner/agent/dsh.js).

A credentials-file-only mount would miss required profile writes and interact
poorly with dsh's atomic file replacement. Slopbox must not generate or merge
these files itself.

### Existing runtime secret behavior

Auth does not alter the box runtime pipeline. On `up`,
[`sealBoxSecrets`](../../runner/lib/secrets.js) currently seals the **whole parsed
master credential document** plus the resolved `api_proxy` table. The guard
decrypts that payload in memory, although the shipped guard currently consumes
only `api_proxy` when making requests.

This is intentional v1 compatibility, not a claim that whole-document sealing
is ideal. Minimizing the sealed payload is a separate security follow-up with
its own tests; it is not part of implementing auth.

## 3. Public CLI and user experience

```sh
slopbox setup
```

Register `setup` as a global command in general help, alongside rather than
under the box-scoped verbs. A successful run has this shape:

```text
$ slopbox setup

provisioning
  ✓ master home /home/alice/.dsh
starting
  ✓ setup web url http://127.0.0.1:52184/?token=abc123
  ✓ setup UI ready (4.12s)

Open Settings → Models to configure a provider and API key.
Use this instance for setup only, not for agent tasks.
Press Ctrl-C when finished.

^C
  ✓ setup container stopped and removed
  ✓ dsh configuration remains at /home/alice/.dsh

  next: cd ~/repo && slopbox up
  note: rerun `slopbox up` in each existing box after changing credentials
```

The token belongs to dsh's temporary UI, not an upstream provider. Print the
Docker-assigned host port, never the container-internal address as a host URL.

An intentional Ctrl-C is successful completion. A duplicate auth instance,
startup timeout, unexpected container exit, or Docker failure exits nonzero.
Closing the browser tab does not stop the container.

## 4. Lifecycle

### 4.1 Prepare the host

Before invoking Docker:

1. Resolve the master home and create it recursively with mode `0700` if absent.
2. Verify it is an accessible directory without recursively chmodding or
   changing ownership of an existing home.
3. Do not rely on Docker to create missing bind sources.
4. Do not pre-create `.credentials.yaml`.

The existing store path is likewise created recursively by `slopbox up`; user
documentation must not instruct people to pre-create either root.

### 4.2 Build the image

Build directly from [`docker/agent/Dockerfile`](../../docker/agent/Dockerfile) using
its existing `docker/agent/` context and pinned `DSH_VERSION`. Use a stable local
setup tag and run the build every time, relying on Docker's cache to make repeat
runs inexpensive. Do not invoke the normal Compose stack or require a Compose
project name.

**V1 deliberately reuses the heavyweight agent image.** It contains DinD
packages and root/DinD-oriented image defaults even though auth uses none of
them. This trades a larger image for identical dsh bits, one version source, and
layer reuse with the subsequent `slopbox up`. A purpose-built or multi-stage
setup image is a later optimization, not part of v1.

Directly booting dsh Web with the non-root overrides below is unproven until the
first Docker smoke test passes. Avoiding DinD startup is required; assuming the
rest works without testing is not.

### 4.3 Run the setup container

Start a detached container directly with `docker run`:

```sh
docker run --rm --detach --init \
  --name <deterministic-per-master-name> \
  --label <slopbox-auth-labels> \
  --entrypoint /usr/local/bin/setup-entrypoint.sh \
  --user <host-uid>:<host-gid> \
  --workdir /tmp \
  --env DSH_HOME=/dsh-home \
  --env HOME=/tmp \
  --volume <absolute-master-home>:/dsh-home \
  --publish 127.0.0.1::3080 \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  <setup-image>
```

The normative requirements are:

| Concern | Requirement |
|---|---|
| Process | Run the setup entrypoint (`/usr/local/bin/setup-entrypoint.sh`), a minimal variant of the agent entrypoint that skips guard/DinD/CA/credentials but still binds dsh to a concrete reachable address before `exec dsh --profile web --patch … --no-open`. Never run the DinD/agent entrypoint. |
| Home | Mount the whole master home read-write at `/dsh-home`; set `DSH_HOME=/dsh-home` and a writable non-project `HOME`. |
| Ownership | Use host UID/GID mapping on POSIX hosts so subsequent non-root auth and `up` runs can manage the files. |
| Exposure | Publish port 3080 to an ephemeral `127.0.0.1` port only. Never publish on all host interfaces. |
| Access | No workdir mounts, host Docker socket, privileged mode, extra capabilities, or DinD process. Drop capabilities and use `no-new-privileges`. |
| Inputs | Pass no provider-key environment variables, sealed payload, AES key, manifest, or CA. Real dsh credentials enter only through the explicit master-home bind. |
| Network | Permit ordinary outbound setup traffic for dsh/provider behavior; no guard participates. |
| Lifecycle | Use `--init`, `--rm`, a deterministic per-master name, and identifying labels. |

The Web patch binds a concrete address inside the container (the setup entrypoint
rewrites the baked loopback default to the container's own primary IPv4), because
Docker's port publish DNATs host traffic to that interface; the loopback-only host
publish remains the external boundary.

After launch, query `docker port` for the actual host address. Any failure after
container creation enters the cleanup path.

### 4.4 Discover the token without changing `up`

Reuse `extractToken` from [`runner/agent/dsh.js`](../../runner/agent/dsh.js).
Introduce a generic poller backed by injected log-reading and optional lifecycle
callbacks:

```js
pollDshToken(...) =>
  {kind: 'token', token}
  | {kind: 'timeout'}
  | {kind: 'stopped'}
```

Its contract is:

- poll the latest logs at the existing 500 ms default interval;
- return immediately when a token is found;
- optionally ask whether the resource has exited and return `stopped`;
- retry transient log failures while waiting;
- return `timeout` at the default 90-second deadline; and
- preserve the last polling error as diagnostic context without printing secrets
  or dumping the Docker environment.

**Compatibility requirement:** the existing Compose-facing `waitForToken` must
retain its current behavior for `up`. It adapts the generic result to the old
contract:

- `{kind: 'token', token}` → `token`;
- `{kind: 'timeout'}` or `{kind: 'stopped'}` → `null`;
- log failures remain swallowed and retried; and
- no new Compose exit detection is required.

Auth alone supplies the Docker container-exit callback and distinguishes
`stopped` from `timeout`. Polling exists once; lifecycle probes are adapters,
not separate polling loops. The generic poller belongs in a shared helper rather
than changing the token-or-null function consumed by current callers directly.

When auth finds a token, print the loopback URL and wait for Ctrl-C. On early
exit or timeout, report an actionable error and remove the setup container.

### 4.5 Stop and postflight

Keep the foreground CLI alive while setup is in use. Use SIGINT/SIGTERM handlers
and structured `try/finally` cleanup from container creation onward.

On intentional Ctrl-C:

1. stop only the known setup container with a bounded graceful timeout;
2. let `--rm` remove it;
3. restore signal handlers;
4. preserve the entire host master home; and
5. perform the postflight checks and print next steps.

Startup failures, URL timeout, and unexpected exits attempt the same cleanup.
Cleanup failure must not hide the original error. If the CLI dies uncatchably,
the deterministic container name lets the next invocation identify the orphan
and print a precise recovery command.

Postflight does not read credential values or claim provider connectivity. It:

- checks that `profiles/` is a directory;
- checks that `.credentials.yaml` exists, is readable, is owner-only where the
  host exposes modes, and is manageable by the invoking user;
- warns that setup may be incomplete if no credential file exists; and
- tells users to rerun `slopbox up` for each existing box after changes.

## 5. Concurrency and `slopbox up`

Allow only one auth container per canonical master-home path:

- derive its deterministic name and non-secret label hash from that path;
- inspect existing matching resources before starting; and
- rely on Docker's unique-name enforcement to close the check/start race.

A concurrent invocation fails with the existing setup container's name and safe
recovery instructions. Never kill containers through broad name patterns or
delete master-home data to recover.

V1 documents that users finish auth before `up`; it does not make profile reads
and credential resolution a transactional snapshot. Normal `up` behavior remains
unchanged:

1. discover master provider references;
2. generate fresh agent fakes and seal the current runtime secret payload;
3. copy master profiles into the box; and
4. recreate/start the agent and guard.

Boxes do not hot-reload auth changes. Adding or rotating a credential requires
another `slopbox up` in every affected box. Boxes never write back to the master
home.

## 6. VM sharing and security framing

On native Linux, a normal host bind is sufficient. On Colima or Docker Desktop,
the host path must be available to the Docker VM. The recommended setup is:

```text
~/.slopbox
~/.dsh
```

These are provider-sharing recommendations, not manual directory-creation
instructions. Users with a whole-home share need no additional setup. If the
master path is unavailable, auth fails with a concise explanation and links to
the security guide.

Slopbox must not invoke `colima`, edit Docker Desktop settings, restart a VM,
copy secrets to a staging share, or bind the master home into a normal agent as
an implicit workaround. Normal agent/guard volume rules remain unchanged.

The security explanation must preserve two distinct facts:

1. A persistent `~/.dsh` share exposes that host directory **at rest** to a
   compromised Docker VM and can include more than the credential file.
2. A running guard already decrypts the current whole-document payload **in
   memory**. Removing the persistent share does not eliminate runtime guard
   exposure to a VM compromise.

The setup container itself is a trusted administrative surface with real-home
read/write access and outbound networking, not a sandbox for untrusted agent
tasks. The v1 Web profile is used for its settings UI only.

## 7. Code surface

| Area | Responsibility |
|---|---|
| `bin/slopbox.js`, `runner/actions/index.js` | Register and export the global command. |
| `runner/actions/setup.js` | Thin lifecycle orchestration and cleanup. |
| `runner/actions/reports/setup.js` | URL, instructions, warnings, and user-safe errors. |
| `runner/agent/home.js` | Shared master-home resolution and preparation. |
| `runner/agent/dsh.js` | Token extraction plus generic polling and compatibility wrapper. |
| `runner/wrappers/docker.js` | Thin build/run/log/port/inspect/stop/remove helpers, with policy kept outside. |

Reuse `UserError`, existing reporting conventions, and current dsh seed/seal
behavior. Unit tests should inspect Docker arguments without executing Docker.

## 8. Acceptance tests

### Unit tests

- Resolve and prepare the shared master home without pre-creating credentials or
  chmodding an existing tree.
- Assert exactly one host bind and all required non-root, loopback, capability,
  entrypoint, and environment overrides.
- Assert no project, socket, manifest, CA, sealed secrets, or provider-key inputs.
- Cover token, timeout, transient log failure, injected early stop, and the old
  `waitForToken` token-or-null adapter contract.
- Exercise cleanup after launch failure, timeout, SIGINT, and early exit.
- Detect duplicate setup containers and produce safe recovery instructions.
- Warn on missing credentials without reading or printing values.
- Preserve all existing dsh seed/seal tests through the shared resolver.

### Docker and platform tests

1. An empty host home boots dsh Web with the documented non-root overrides and
   serves an authenticated UI on loopback only.
2. Container inspection confirms no privileged mode, DinD process, project bind,
   Docker socket, or extra capabilities.
3. A dsh UI save persists profiles and credentials after container removal.
4. On Linux, the files belong to the invoking UID/GID, remain owner-only where
   applicable, and can be updated by a second auth run and read by normal `up`.
5. Ctrl-C, startup failure, and forced orphaned-container recovery preserve the
   host home while cleaning up only the intended setup resource.
6. Validate the platform matrix before making auth the default onboarding:
   native Linux, macOS Docker Desktop, and Colima with the two recommended shares.
7. Save one real provider through Settings → Models, then prove a normal
   `slopbox up` request flows through the guard without real keys reaching the
   agent filesystem.

A missing VM share must produce documentation, never provider modification.

## 9. Delivery order and follow-ups

Implement in separable slices:

1. shared home resolver and generic token poller with compatibility tests;
2. happy-path build/run/URL/Ctrl-C flow;
3. failure cleanup during startup and operation, duplicate detection, and postflight;
4. Docker ownership checks and the Linux/Desktop/Colima acceptance matrix; and
5. concise user quick start plus the linked security guide.

Important follow-ups outside v1:

- minimize the guard's sealed payload to the material it actually consumes;
- preflight missing referenced keys during `up` and direct users to auth;
- coordinate active auth and `up` reads transactionally;
- provide a slim setup image if heavyweight reuse becomes a measured problem;
- provide a reduced dsh setup profile without chat or execution tools;
- optionally open the browser host-side; and
- add automatic provider checks or native Windows support.
