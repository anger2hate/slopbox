# Credential security and Docker VM sharing

This guide explains the security choices behind the proposed `slopbox auth`
setup flow. It is intended to accompany that command when it ships; it is not a
claim that the command is already implemented. Engineering behavior and failure
handling live in the separate [`slopbox auth` specification](slopbox-auth-spec.md).

## The short version

For most users, we recommend this setup:

```text
Give the Docker VM access to:
  ~/.slopbox   slopbox stores and workdirs
  ~/.dsh       dsh configuration and credentials

Then run:
  slopbox auth   # configure providers; rerun to make changes
  slopbox up     # normal development in a guarded box
```

Slopbox creates these host directories when it needs them. You do not need to
create them manually. If your Docker provider already shares your home
directory, there is usually no extra VM configuration to perform.

The tradeoff is that `~/.dsh` becomes available inside the Docker VM while that
share is enabled. Normal agent boxes do **not** mount it. Nevertheless, a serious
container escape followed by VM compromise could expose the master credentials
and other dsh state stored there. If that is unacceptable for your environment,
the alternatives below let you avoid a persistent master-home VM share.

Slopbox only uses Docker. It does not change Colima settings, change Docker
Desktop settings, or restart either provider for you.

## What lives in `~/.dsh`

The master dsh home may contain:

```text
~/.dsh/
  .credentials.yaml          API keys and dsh-managed credential records
  profiles/                  provider settings, apiKeyEnv references, bundles
  ...                        other dsh state created by the profiles you use
```

Two details matter:

1. The credential filename is **`.credentials.yaml`**, including the leading
   dot.
2. Provider setup needs more than that file. Dsh also writes provider
   configuration under `profiles/`, which is why `slopbox auth` mounts the whole
   home rather than just one credential file.

Although provider API keys may be the most obvious secrets, `.credentials.yaml`
can also hold account grants and plugin-managed records. The rest of the dsh
home can contain additional configuration and usage state. Consider everything
in this directory private, not merely your inference keys.

Dsh gives the local credential file owner-only permissions. Your normal host
user must also own the directory and file so that future setup and key rotation
continue to work.

## What `slopbox auth` does

`slopbox auth` starts a temporary dsh setup container whose purpose is to let
dsh manage its own configuration safely:

- The entire host `~/.dsh` is mounted read-write into that setup container.
- No project, workdir, host Docker socket, or normal box is mounted.
- The setup container does not run privileged or start Docker-in-Docker.
- Its Web UI is authenticated and published only on your machine's loopback
  interface.
- You configure providers through **Settings → Models**.
- Pressing Ctrl-C stops and removes the setup container. The host dsh home
  remains.

This setup process is **trusted**. It can read and write the real contents of
your dsh home, and it has outbound network access for normal dsh setup and
provider behavior. Do not give it prompts, repositories, or agent tasks. Open
the settings UI, save your provider configuration, and close it.

The version of dsh used for setup is the same pinned version slopbox installs in
normal agent boxes. Consequently, updating slopbox does not create a separate
host-dsh installation or require you to recreate your credentials.

## What normal boxes receive

The master-home mount used during setup is not reused by normal boxes.

When you run `slopbox up`, the host runner reads the provider profiles and
resolves the real keys needed by the box. The existing secret pipeline then:

1. generates a fresh, non-secret fake for each agent credential;
2. writes only those fakes into the agent's box-local dsh home;
3. encrypts the parsed master credential document and resolved service table for
   the guard;
4. decrypts that payload in the guard and deletes the encryption-key file; and
5. replaces each fake with its resolved real key only on the guard's allowlisted
   upstream request path.

The normal agent does not receive the master credential file or its real values
in its box-local filesystem. The guard deliberately receives a sealed payload
that currently contains the whole parsed master document plus resolved service
keys because it is the trusted component that authenticates requests on the
agent's behalf.

See the [guard security guide](guard-services/README.md) for the request-broker
and sealed-secret details.

## Persistent master-home sharing: the actual risk

On native Linux Docker there is no Docker Desktop/Colima VM boundary. This
section applies when Docker runs inside a VM.

Making `~/.dsh` available to that VM does **not** automatically make it visible
inside each container. It allows Docker bind mounts, such as the one used by the
setup container, to access the directory. Normal agent and guard definitions do
not include this master-home bind.

The risk arises at a different layer:

```text
normal agent compromise
  → still no direct master-home mount

agent container escape + Docker VM compromise
  → shared ~/.dsh may be readable from the compromised VM
  → its dsh-managed credentials and other state may be exposed
```

This is the cost of the easiest setup path. We recommend it because it is
simple, durable, and limited to a dedicated dsh directory rather than requiring
the entire home directory. Whether it is acceptable depends on the credentials
and the rest of your environment; do not assume every key in the store is
low-value.

### Important: master-store privacy is not runtime-key isolation

Avoiding the persistent `~/.dsh` VM share keeps the **master file and unrelated
dsh home state** off the VM while no setup or box runtime needs them. It does
**not** mean authenticated boxes can operate without real keys entering the VM.

A running guard must hold real keys in memory to make authenticated upstream
requests. Moreover, the current sealed runtime payload includes the whole parsed
master credential document, not only the selected service keys, and the guard
decrypts that payload into memory. An attacker who fully compromises the running
VM may therefore be able to attack the guard and its decrypted credentials even
when no master-home bind is present.

The alternatives below principally remove the persistent host-directory share
and reduce at-rest exposure while boxes are stopped. They do not guarantee
credential confidentiality against a fully compromised VM with a running guard.

## Choosing a setup approach

| Approach | Master `~/.dsh` persistently shared with the VM? | Main benefit | Main cost |
|---|---:|---|---|
| **Recommended: `slopbox auth` with a persistent share** | Yes | Simplest setup and rotation; automatic dsh-version matching | A VM compromise could expose the master dsh home |
| **Temporary VM share** | Only while configuring | Uses the same easy setup UI without leaving the master-home share enabled | Requires provider-specific changes and may require a VM restart |
| **One-off host-native dsh** | No VM share required | Dsh manages both files and profiles directly on the host | Requires host Node/npm and running a full dsh process outside the setup container |
| **Manual host-file editing** | No VM share required | No setup UI or additional dsh process is required | You must preserve dsh schemas, provider references, ownership, and permissions yourself |

All approaches still use the normal guarded request path when you run a box.

## Alternative 1: temporarily share `~/.dsh`

If you like the setup UI but do not want to leave the directory available to
the VM:

1. Use your Colima or Docker Desktop controls to make `~/.dsh` available.
2. Run `slopbox auth` and save your provider configuration.
3. Stop the setup command.
4. Use the same provider controls to remove or narrow the share.

Changing provider mounts can require stopping or restarting the Docker VM and
can interrupt running boxes. That process and its timing are entirely under
your control; slopbox does not automate it.

This removes the persistent master-home share after configuration. It does not
change the runtime guard behavior described above, and keys changed later still
require another setup pass plus another `slopbox up` for each existing box.

## Alternative 2: one-off host-native dsh setup

You can let dsh manage its files directly on the host rather than starting the
slopbox setup container. Run this from an empty scratch directory and use it
only for configuration:

```sh
npx --yes @deepseek-ai/dsh@0.2.0-rc.2 --profile web
```

Then:

1. Open dsh's authenticated URL.
2. Configure the provider under **Settings → Models**.
3. Press Ctrl-C when finished.
4. Run `slopbox up` normally.

The pinned version above matches slopbox's current agent image. If that image's
`DSH_VERSION` changes, use the new matching version when repeating this fallback.

Host-native dsh runs with your regular user permissions. It is not isolated by
slopbox, so do not use this temporary instance for agent tasks over your normal
projects. You also need host Node/npm; `npx` downloads the pinned package but
does not require a separate global dsh installation.

This avoids adding a master-home bind to the Docker setup while dsh still writes
both the credential file and profiles correctly on the host.

## Alternative 3: edit host files directly

Advanced users can create and maintain the host files themselves. At minimum,
the credential file must use dsh's versioned structure and owner-only mode. An
illustrative API-key-only document is:

```yaml
version: 1

refs:
  DEEPSEEK_API_KEY: replace-with-your-key
```

The analogous provider profile must name the same reference, for example:

```yaml
apiKeyEnv: DEEPSEEK_API_KEY
```

In practice, that provider entry belongs in the appropriate provider block of
the relevant `~/.dsh/profiles/<profile>/cordis.patch.yml`; an isolated file
containing only `apiKeyEnv` is not a complete provider configuration. Slopbox
also uses that provider block's `baseURL` to derive the guard endpoint.

When editing manually:

- create `~/.dsh` with mode `0700` and `.credentials.yaml` with mode `0600` if
  you choose this approach;
- keep every `apiKeyEnv` reference aligned with its credential and provider;
- do not put real keys in `cordis.patch.yml`, project configuration, examples,
  shell-history commands, or Git;
- do not assume the example above covers OAuth grants, plugin records, or every
  provider schema; and
- follow the dsh documentation for the provider being configured.

For most people choosing a host-only approach, the one-off dsh UI is safer than
hand-maintaining both configuration layers because it validates and writes the
formats itself.

## Adding or rotating credentials

The normal flow is:

```sh
slopbox auth
# Save the new or changed credential in Settings → Models.
# Press Ctrl-C.

cd ~/repo
slopbox up
```

Already-running guards keep the credentials loaded when their box started.
They do not watch the host master file. After changing a key, rerun `slopbox up`
in **each affected existing box** so its profiles are refreshed and its guard is
recreated with newly sealed secrets.

New boxes need no special migration after auth; their first `slopbox up` reads
the same master home.

## Operational checklist

- [ ] Share only the directories you intend Docker to access, not unrelated host
      paths.
- [ ] Treat everything in `~/.dsh` as private, including non-provider records.
- [ ] Keep the master home owned by your regular host user and keep credential
      permissions owner-only.
- [ ] Use the temporary auth dsh instance for configuration, not agent tasks.
- [ ] Do not copy `.credentials.yaml` into a repository, workdir, box store, bug
      report, terminal log, or diagnostic example.
- [ ] Finish setup before starting a box, then rerun `up` after rotating keys.
- [ ] If VM access is missing, configure your provider yourself; slopbox will
      not modify or restart Colima or Docker Desktop.
- [ ] Remember that removing the persistent master-home share does not remove
      the decrypted credential payload from a running guard's memory.

## Scope of slopbox's responsibility

Slopbox recommends and documents the mount arrangement, creates its host
folders automatically, configures its own containers, and provides guarded
request-time credential handling.

Colima and Docker Desktop remain user-managed prerequisites. Slopbox does not
install them, edit their configuration, broaden their shares, stop them,
restart them, or silently move credentials to a different share as a workaround.
