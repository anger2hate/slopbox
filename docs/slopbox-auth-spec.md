# `slopbox auth` implementation specification

**Status:** proposed; not implemented.

This is the engineering contract for `slopbox auth`. It describes the command's
behavior, trust boundaries, Docker lifecycle, failure handling, and acceptance
criteria. The separate [credential security guide](slopbox-auth-security.md) is
user-facing and explains the tradeoffs without prescribing an implementation.

## 1. Decision

`slopbox auth` is a global, short-lived administrative command that starts a
trusted, disposable dsh Web instance for provider setup. It mounts the **entire
master dsh home** read-write, publishes the UI only on host loopback, and leaves
all durable bytes on the host when the container stops.

```text
slopbox auth
    │
    ├─ create the host master dsh home if absent
    ├─ build the same pinned dsh image used by normal boxes
    ├─ run a minimal setup container with that whole home mounted
    ├─ print an authenticated loopback URL
    └─ stop and remove the container when the user presses Ctrl-C

                 host master dsh home
                 (~/.dsh by default)
                           │
                           │ the next slopbox up reads it
                           ▼
             provider profiles + fakes + sealed real keys
```

The command does not create or resolve a box, does not mount a project, and does
not run the guard, DinD, credential placement, or any workdir lifecycle step.

The recommended VM-backed Docker setup makes both `~/.slopbox` and `~/.dsh`
available to the Docker VM. Slopbox creates those host directories automatically
when needed. It never configures, restarts, or otherwise manages Colima or Docker
Desktop.

## 2. Why a whole-home mount

The setup output is not only `~/.dsh/.credentials.yaml`. Slopbox also depends on
the provider configuration under `~/.dsh/profiles/`.

- [`readAgentCredentialRefs`](../runner/agent/credentials.js) discovers provider
  blocks, `apiKeyEnv` references, and `baseURL` values from the master profiles.
- [`seedDshHome`](../runner/agent/dsh.js) copies the master profiles into a box.
- [`sealBoxSecrets`](../runner/lib/secrets.js) parses the master credential
  document, resolves referenced service keys, and seals both for the guard.

The auth container must therefore let dsh persist profiles and credentials as
one coherent home. A single-file credential mount would omit required profile
writes and would interact poorly with dsh's atomic credential-file replacement.

Slopbox does not parse model settings forms, generate dsh YAML, or ask users for
raw provider keys in its terminal UI. Dsh remains the owner of its own schemas
and atomic writes.

## 3. Goals

1. Make the normal onboarding path `slopbox auth`, followed by `slopbox up`.
2. Use the exact dsh version shipped in normal agent boxes.
3. Persist both credentials and provider profiles on the host.
4. Require no pre-created host directories and no global dsh installation.
5. Expose the setup UI only through an authenticated host-loopback URL.
6. Keep project files, the Docker socket, DinD, and box runtime mounts out of the
   setup container.
7. Preserve host-user ownership and dsh's owner-only credential permissions.
8. Remove the disposable container reliably and recover safely from stale ones.
9. Leave provider/VM configuration to the user and document residual risk.

## 4. Non-goals for the initial implementation

- No `--path` option, box resolution, workdir gate, or per-project auth state.
- No changes to Colima or Docker Desktop settings and no VM restarts.
- No copying credentials through a staging directory or Docker volume.
- No bind of the master home into normal agent or guard containers.
- No live credential refresh for already-running guards.
- No automatic restart or re-`up` of existing boxes after auth.
- No prompt, echo, or terminal display of real provider keys.
- No independent slopbox-owned credential-file format or migration layer.
- No account/OAuth or provider-connectivity validation beyond what dsh itself
  performs; slopbox's auto-derived proxy path is currently based on `apiKeyEnv`.
- No special auth-only dsh composition in v1. The initial implementation reuses
  the Web profile for its settings UI and documents that it is for setup only.
- No native Windows host support beyond the platforms already supported by the
  rest of the project.

## 5. Terminology and trust boundaries

- **Master home:** the host dsh home resolved from `DSH_HOME_MASTER`, falling
  back to `~/.dsh`.
- **Setup container:** the disposable, trusted administrative container started
  by `slopbox auth`. It can read and write everything inside the master home and
  has ordinary outbound network access.
- **Box agent:** the normal, potentially hostile workload container. It never
  receives the master-home bind and receives only generated fake credentials.
- **Guard:** the normal trusted request broker. Its existing sealed payload
  contains the parsed master credential document and resolved service keys; it
  decrypts that payload into memory while a box runs and uses the resolved
  service keys for upstream substitution.
- **Docker VM:** the Colima/Docker Desktop virtual machine where applicable.
  Native Linux Docker has no equivalent VM boundary.

Calling the setup container trusted is a deliberate boundary. It runs the full
dsh Web application against real dsh state. It is not a sandbox for processing
untrusted prompts or projects. Users configure providers and close it; they do
not use it as another agent workspace.

## 6. Public CLI contract

### Invocation

```sh
slopbox auth
```

The command takes no positional arguments and no project path. Existing
`slopbox help` output lists it separately from box-scoped commands:

```text
slopbox auth       # configure dsh providers and credentials on this machine
```

### Master-home selection

Use exactly the current resolution contract everywhere:

```text
DSH_HOME_MASTER, when set; otherwise ~/.dsh
```

The auth action, profile discovery, profile seeding, and secret sealing must use
one shared resolver rather than continuing to duplicate that rule. Resolving the
bind source to an absolute path for Docker must not silently introduce a second
configuration variable or change existing `DSH_HOME_MASTER` semantics.

`DSH_HOME` is an environment variable **inside** dsh processes. It does not
replace `DSH_HOME_MASTER` as slopbox's host-side override.

### User experience

A successful run has this shape; exact wording may change without changing the
contract:

```text
$ slopbox auth

preparing dsh configuration at /home/alice/.dsh
waiting for dsh to print its URL ...

  setup UI : http://127.0.0.1:52184/?token=abc123

Open Settings → Models to configure a provider and API key.
Use this instance for setup only, not for agent tasks.
Press Ctrl-C when finished.

^C
  setup container stopped and removed
  dsh configuration remains at /home/alice/.dsh

  next: cd ~/repo && slopbox up
  note: rerun `slopbox up` in each existing box after changing credentials
```

The token is dsh's short-lived setup-UI authentication token, not an upstream
API key. The command prints the Docker-assigned host-loopback port, not dsh's
container-internal address.

An intentional Ctrl-C ends setup successfully. Starting another auth process
for the same master home, a startup timeout, or an unexpected container exit is
an error and exits nonzero.

## 7. Detailed lifecycle

### 7.1 Prepare the host home

Before invoking Docker:

1. Resolve the master home.
2. Create it recursively with mode `0700` if it is absent.
3. Verify that the result is a directory and that the invoking user can access
   it.
4. Do not recursively chmod or take ownership of an existing dsh home.
5. Do not pre-create `.credentials.yaml`; dsh owns that file and its schema.

This explicitly avoids relying on Docker to create a missing bind source, which
can produce unsuitable host ownership. A missing or unwritable home produces a
local actionable error before any build or container starts.

`slopbox up` already creates `~/.slopbox/projects/<box>` recursively through
`ensureSymlink`; users need no manual pre-creation step for either root.

### 7.2 Build the setup image

Build directly from [`docker/agent/Dockerfile`](../docker/agent/Dockerfile) and
its existing `docker/agent/` context. Do not invoke the normal Compose `up`
pipeline, because doing so would require box facts, guard secrets, networks,
and workdirs.

Requirements:

- Preserve the Dockerfile's pinned `DSH_VERSION` and build arguments.
- Use a stable local auth/setup image tag for Docker layer reuse.
- Invoke the normal build on each command so an updated slopbox installation
  cannot silently reuse an incompatible older setup image; ordinary Docker
  caching should make subsequent builds inexpensive.
- Do not introduce a second dsh-version constant in the action or generated
  build arguments. The literal version in the host-native fallback documentation
  must be updated alongside `DSH_VERSION`.

The image build may share lower-level build code with normal agent provisioning,
but `slopbox auth` must not require a Compose project name.

### 7.3 Start the setup container

Start a detached container directly with `docker run`. The following is an
illustrative shape, not a requirement to expose these arguments to users:

```sh
docker run --rm --detach --init \
  --name <unique-per-master-name> \
  --label <slopbox-auth-labels> \
  --entrypoint dsh \
  --user <host-uid>:<host-gid> \
  --workdir /tmp \
  --env DSH_HOME=/dsh-home \
  --env HOME=/tmp \
  --volume <absolute-master-home>:/dsh-home \
  --publish 127.0.0.1::3080 \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  <setup-image> \
  --profile web \
  --patch /usr/local/etc/slopbox.patch.yaml \
  --no-open
```

The normative container contract is:

| Concern | Requirement |
|---|---|
| Entrypoint | Override the image entrypoint and invoke `dsh` directly. Do not run `entrypoint.sh`. |
| dsh profile | `--profile web`, with the existing web/listen patch and `--no-open`. |
| Master home | Mount the entire host master home read-write at `/dsh-home`; set `DSH_HOME=/dsh-home`. |
| User | Map to the invoking host UID/GID on POSIX hosts. Do not leave files root-owned. |
| Working directory | Use an uninteresting writable container directory such as `/tmp`, never the invoking project. |
| Project access | No workdir bind, project bind, extra mounts, or repository environment. |
| Docker access | No host Docker socket, no privileged mode, no DinD startup. |
| Capabilities | Drop all capabilities and set `no-new-privileges`; no other privilege additions. |
| UI exposure | Publish container port 3080 to an ephemeral host port on `127.0.0.1` only. |
| Network | Ordinary setup-network egress is permitted for provider catalogs and dsh validation; no guard is involved. |
| Secrets | Pass no provider-key environment variables and no sealed-secrets blob, AES key, agent manifest, or CA. Real dsh credentials enter only through the explicit whole-master-home bind. |
| Lifecycle | Use `--init`, `--rm`, a unique name, and identifying labels. |

Reusing the existing Web patch may bind dsh to the container's interfaces; the
loopback-only host publish is what limits access from other machines. No
`0.0.0.0` or unrestricted host publish is permitted.

The detached start returns a container ID. Immediately query `docker port` for
the selected host address. Fail cleanup-safe if Docker cannot provide it.

### 7.4 Discover and print the UI URL

Poll the raw setup-container logs through a new container-log wrapper. Reuse
`extractToken` from [`runner/agent/dsh.js`](../runner/agent/dsh.js); do not
create a second token grammar.

The existing `waitForToken` is Compose/box-shaped. Extract its generic polling
into a helper that accepts a log callback and timeout, then retain the existing
Compose-facing wrapper for `up` and use the generic form for `auth`.

The initial timeout is 90 seconds, matching current cold-start expectations.
Poll until one of these occurs:

1. A token is found: print the host-loopback URL and enter the wait phase.
2. The container exits: stop waiting and report startup failure.
3. The deadline expires: stop waiting, clean up the container, and report how to
   retry or inspect the setup failure.

Do not print the full Docker environment, `docker inspect` output, the master
credential file, or provider keys as part of diagnostics.

### 7.5 Wait while the user configures dsh

Keep the foreground CLI alive after printing the URL. It does not follow dsh
logs continuously and does not start agent sessions or inject prompts.

The user may configure more than one provider during the same run. Dsh persists
changes directly through the whole-home bind. Closing the browser tab does not
stop setup; Ctrl-C in the terminal is the explicit completion signal.

### 7.6 Stop and clean up

Install signal handling before starting long-running work and use structured
`try/finally` cleanup around every phase after container creation.

On intentional Ctrl-C:

1. Stop the container gracefully with a bounded timeout.
2. Allow `--rm` to remove it, explicitly removing only the same known container
   if necessary.
3. Remove signal handlers.
4. Perform the non-secret postflight check below.
5. Preserve the entire host master home.
6. Exit successfully.

Startup errors, URL timeout, and unexpected early container exit also attempt
cleanup. Cleanup errors are reported without replacing the original failure.
SIGTERM follows the same cleanup path and retains conventional signal exit
semantics.

If the CLI itself is killed uncatchably, a detached setup container can survive.
Its deterministic per-master name allows the next invocation to recognize the
conflict and print an exact, safe recovery command for that setup container.
Auth never stops a normal box container while recovering.

### 7.7 Postflight and next steps

After an intentional stop:

- Check that `profiles/` is a directory and that `.credentials.yaml` exists,
  is readable, has owner-only permissions where the host exposes them, and is
  manageable by the invoking user. Do not inspect or print credential values.
- If no credential file exists, warn that setup may be incomplete rather than
  reporting success unconditionally.
- Do not print credential values or infer that a provider request will succeed
  merely because a file exists.
- Explain that existing boxes need another `slopbox up` to copy profiles and
  reseal/recreate their guards.

Provider network validation remains dsh's domain; it is not a slopbox postflight
requirement in v1.

## 8. Interaction with normal `slopbox up`

Auth writes no box manifest, fake credential, CA, Compose override, or sealed
payload. The existing `up` sequence remains the sole owner of those artifacts:

1. `seedAgentConfig` reads master provider references and generates fresh fakes.
2. `sealBoxSecrets` resolves real service keys and seals the parsed master
   credential document plus the resolved service table for the guard.
3. `seedDshHome` copies master profiles and seeds the box workspace.
4. Docker starts/recreates the box; the agent entrypoint places fakes and the
   guard performs real-key substitution.

Consequences:

- New boxes use the master home at their first `up`.
- Existing boxes do not hot-reload master auth changes.
- Adding or rotating a key requires `slopbox auth`, then another `slopbox up`
  in each affected box.
- Multiple boxes may reuse the same master home; no box writes back to it.
- Users should finish auth before running `up`, so profile copying and real-key
  resolution observe a completed configuration.

The initial implementation need not block all concurrent `auth`/`up` processes,
but this ordering must be documented. Master-home reads during active profile
editing are not guaranteed to be a transactional snapshot.

## 9. Concurrency and stale containers

Concurrent dsh writers to one master home are unsupported and can produce
conflicting writes. Enforce one setup container per canonical master-home path:

- Derive a deterministic container name from a hash of the canonical absolute
  master-home path.
- Also apply labels identifying the resource as slopbox auth and carrying the
  same non-secret home hash.
- Before starting, inspect existing matching resources.
- Rely on Docker's unique container-name enforcement to close the check/start
  race rather than implementing a second lock file in the dsh home.

If a matching setup container is already running, fail with its name and a
safe recovery instruction. Do not adopt a second dsh process into the same
home, kill an unknown container by a broad name pattern, or delete any
master-home files or lock state.

## 10. Host and Docker-provider behavior

### Native Linux

A normal host bind is sufficient. UID/GID mapping and restrictive ownership are
tested directly. Rootless Docker must be included in smoke testing where
supported.

### Colima and Docker Desktop

The master-home bind requires the path to be available to the Docker VM. The
recommended general-purpose configuration makes these paths available:

```text
~/.slopbox
~/.dsh
```

These are provider settings, not manual directory-creation instructions. The
runner creates host directories when needed. Users with an unrestrictive
whole-home share need no additional setup.

If a path is unavailable, the auth action fails with a concise explanation and
a link to [the security guide](slopbox-auth-security.md). It must not:

- invoke `colima` or edit its configuration;
- modify Docker Desktop settings;
- stop or restart a provider/VM;
- temporarily copy secrets to another share as an implicit workaround;
- mount the master home into a normal agent as a workaround.

Restricting a VM share is optional user hardening. The security guide documents
persistent sharing, temporary sharing, host-native dsh setup, and manual editing
without making the hardened alternatives the main onboarding path.

## 11. Security requirements

1. The master-home bind exists only on the setup container.
2. Normal agent and guard volume assembly remains unchanged; the existing
   store-mediation assertion is not widened for auth.
3. The setup UI is authenticated and host-loopback-only.
4. The setup container has no project content or host Docker control.
5. Auth does not run with the agent's privileged/DinD posture.
6. Auth runs full dsh directly against real credentials; it is documented as a
   trusted setup surface, not an agent sandbox.
7. Container environment includes only explicit setup values and image defaults;
   host provider variables are not blindly forwarded.
8. The real master credential file is never copied to a box, printed, or added
   to diagnostics.
9. Host ownership and modes are verified: newly created home `0700`,
   dsh-created credential file `0600`, both manageable by the invoking user.
10. Cleanup never deletes or resets the master home.
11. The security guide states that avoiding a persistent master-home VM share
    does not keep real credentials out of a running guard's memory. The current
    sealed payload includes the whole parsed master credential document as well
    as the resolved service keys needed for upstream requests.

## 12. Proposed code organization

The names below are design guidance, not a requirement to create abstractions
before they are needed.

| Area | Responsibility |
|---|---|
| `bin/slopbox.js` | Register the global `auth` command and description. |
| `runner/actions/index.js` | Export the auth action. |
| `runner/actions/auth.js` | Thin orchestration: prepare, build, run, discover URL, wait, stop, postflight. |
| `runner/actions/reports/auth.js` | User-facing URL, instructions, warnings, and errors; no lifecycle decisions. |
| `runner/agent/home.js` | Shared master-home resolution and preparation used by auth, profile seed/discovery, and secret sealing. |
| `runner/agent/dsh.js` | Export generic token polling while preserving the current Compose wrapper and `extractToken`. |
| `runner/wrappers/docker.js` | Thin raw-container build/run/log/port/stop/remove helpers; slopbox lifecycle decisions remain outside this wrapper. |
| `docs/slopbox-auth-security.md` | User-facing security and VM-sharing choices. |

The existing `runner/agent/credentials.js`, `runner/agent/dsh.js`, and
`runner/lib/secrets.js` each contain master-home resolution today. Moving that
rule to the shared resolver prevents `auth` from writing one location while
`up` reads another.

Use `UserError` for expected actionable failures (missing access, conflicting
setup container, timeout) and the existing logger/reporting conventions.

## 13. Tests and acceptance criteria

### Unit tests

- Master-home resolution uses `DSH_HOME_MASTER` first and `~/.dsh` otherwise.
- Preparation creates a missing home but does not pre-create the credential file
  or chmod an existing tree.
- Raw Docker arguments contain exactly one host bind: the whole master home.
- Arguments include UID/GID mapping, loopback-only publication, dropped
  capabilities, `no-new-privileges`, no privileged mode, and the direct dsh
  entrypoint.
- No project path, secrets blob, API-key environment, CA, or manifest reaches
  the setup arguments.
- Generic token polling reuses the existing parser and terminates on token,
  deadline, and early container exit.
- Cleanup runs after start failures, timeout, intentional SIGINT, and unexpected
  container exit; it targets only the known setup container.
- Duplicate-master detection produces an actionable error.
- A missing credential file after intentional shutdown warns without exposing
  file contents.
- Existing dsh seed/seal tests continue to pass through the shared home resolver.

### Docker smoke/integration tests

Run where CI provides Docker; keep platform-specific coverage optional and
explicitly named.

1. Empty host home → auth creates it, boots dsh, and exposes only a loopback
   host binding with a working authenticated UI.
2. The setup container has no project mount, Docker socket, privileged mode, or
   extra capabilities.
3. Configuration written through dsh persists after container removal.
4. Files on a Linux host belong to the invoking UID/GID; the credential file is
   owner-only and can be rewritten by a second non-root auth run.
5. Ctrl-C and startup failure both remove the setup container without removing
   the host home.
6. A forced stale setup container yields a precise conflict/recovery message.
7. Config produced by auth is consumed by existing profile discovery and secret
   sealing tests; real keys never appear in the agent's box home or manifest.
8. Missing VM path sharing produces the documented error rather than an attempt
   to manage the provider.

### Manual platform acceptance

Before presenting auth as the default cross-platform path:

- Native Linux Docker, including a non-root second-run/rotation test.
- macOS Docker Desktop with default home sharing.
- Colima with restricted explicit `~/.slopbox` + `~/.dsh` sharing.
- One provider save through Settings → Models followed by an actual `slopbox up`
  model request through the guard.

## 14. Suggested implementation slices

1. **Foundation:** shared master-home resolver/preparation and generic token
   polling, with existing tests preserved.
2. **Happy path:** CLI registration, image build, minimal detached container,
   URL printing, intentional Ctrl-C cleanup, and postflight instructions.
3. **Reliability:** timeout/early-exit handling, duplicate detection, stale
   recovery diagnostics, and complete cleanup tests.
4. **Platform hardening:** UID/GID verification and native Linux/Docker
   Desktop/Colima smoke tests.
5. **Documentation:** concise quick start plus the linked security guide.

A functional Linux happy path is deliberately separable from the platform and
failure-matrix work. The latter is what makes the command safe to present as
the default onboarding flow.

## 15. Explicit follow-ups, not hidden v1 requirements

- Preflight `slopbox up` for missing referenced keys and direct users to auth.
- A minimal dsh auth-only profile with chat, sessions, and execution tools
  removed.
- Optional host-side browser opening.
- Transactional coordination between active auth and `up` profile/secret reads.
- Automatic provider-connectivity checks or a separate `auth --check` command.
- Automatic re-`up` of existing boxes after rotation.
- Native Windows ownership/lifecycle support.
