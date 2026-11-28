# Store artifact layout: human config, generated contracts, and diagnostics

This is a design/spec document, not an implementation. It defines the target layout,
naming vocabulary, and serialization policy for files under a box's `.slopbox` store.
It complements [config-layering.md](config-layering.md): configuration schemas, merge
precedence, and the canonical store/symlink security model do not change.

## Motivation

The flat store mixes four different kinds of file:

- human-authored configuration;
- generated input for an external tool;
- generated machine-to-machine runtime contracts;
- generated diagnostic output.

Several are also called `config`, regardless of whether a human is expected to edit
them. The current `agent.config.yaml` makes the ambiguity concrete: its writer emits
JSON, while its suffix advertises YAML. JSON being a subset of YAML explains how this
works; it does not make the name honest or provide a general format policy.

A directory named `config/` containing another `config.yaml` would only move the
ambiguity down one level. The layout must instead distinguish **human intent** from
**generated artifacts**, and filenames must describe each artifact's role.

## Design principles (settled)

1. **Reserve `config` for human-authored intent.** The shared root file and the
   machine-local overlay are configuration. Generated overrides, manifests, and
   snapshots are not, even when a runtime interprets their contents as settings.
   Existing names such as `box.config` remain valid because they hold resolved human
   configuration.
2. **Classify by producer, consumer, and role.** Each generated file lives near the
   name of its consumer (`docker/`, `agent/`, or `debug/`), and its filename names the
   artifact rather than repeating a generic `config` label.
3. **The local layer is `local`, not `private`.** `slopbox.yaml` is the shared base;
   `.slopbox/config/local.yaml` is the optional machine-local overlay. `local`
   describes both scope and precedence. `private` merely repeats the hidden/gitignored
   storage property and can falsely imply that the file is an approved secret store.
4. **Serialization and suffix must agree.** A writer emitting JSON uses `.json`; a
   writer emitting YAML uses `.yaml`. Do not use JSON's validity as YAML to excuse a
   misleading suffix.
5. **Audience chooses the default; native consumer format wins.** Human-authored
   configuration defaults to YAML. Internal generated contracts and diagnostics
   default to JSON. A generated document for an external tool uses that tool's native
   format, which is why the Compose override remains YAML.
6. **Generated artifacts are not a second config layer.** They are neither merged into
   human configuration nor read through its layering machinery. Editing them cannot
   be a supported way to declare box intent.
7. **Do not over-classify runtime state.** `workdir/`, `mounts/`, `.dsh/`, `ca/`,
   `logs/`, and `secrets/` already have distinct roles and lifecycles. They are not all
   disposable generated output and do not need a new `generated/` parent.

## Authoritative target layout

The canonical bytes remain under `~/.slopbox/projects/<projectName>/`. The
`<box>/.slopbox` entry remains a symlink to that directory, not a second physical
store. Paths below use the symlink view because that is the human-facing view.

```text
<box>/
  slopbox.yaml                    # human-authored shared base; committed

  .slopbox/
    config/
      local.yaml                  # human-authored machine-local overlay; local wins

    docker/
      compose.volumes.yaml        # generated Docker Compose override

    agent/
      manifest.json               # generated agent-facing runtime contract

    debug/
      resolved-box.json           # generated, redacted diagnostic snapshot

    workdir/                      # materialized primary mount; unchanged
    mounts/                       # materialized extra mounts; unchanged
    .dsh/                         # agent runtime home; unchanged
    ca/                           # box certificate-authority material; unchanged
    logs/                         # operational logs; unchanged
    secrets/                      # ephemeral secret handoff material; unchanged
```

Directories such as `mounts/` and `secrets/` retain their existing conditional or
ephemeral existence rules. Showing them above does not make them mandatory.

## Path and vocabulary map

In this table, `.slopbox/...` denotes both the symlink view and the corresponding path
beneath the canonical store. There is only one physical file.

| Current path | Target path | Producer and role | Target format |
|---|---|---|---|
| `<box>/slopbox.yaml` | unchanged | Human-authored shared base | YAML |
| `.slopbox/config.yaml` | `.slopbox/config/local.yaml` | Human-authored local overlay | YAML |
| `.slopbox/compose.volumes.yaml` | `.slopbox/docker/compose.volumes.yaml` | Generated native Compose input | YAML |
| `.slopbox/agent.config.yaml` | `.slopbox/agent/manifest.json` | Generated agent runtime contract | JSON |
| `.slopbox/box.json` | `.slopbox/debug/resolved-box.json` | Generated redacted diagnostic snapshot | JSON |

The content schemas and generation responsibilities are unchanged. This spec moves
and accurately names the artifacts; it does not redesign their fields.

### Human configuration names

- **Base:** `<box>/slopbox.yaml`.
- **Overlay:** `<box>/.slopbox/config/local.yaml`.
- **Effective configuration:** the local overlay deep-merged over the shared base,
  with the existing local-wins, scalar/list replacement, explicit-`null`, validation,
  provenance, and conflict-reporting behavior.

The local file may be the only human layer. Its name does not require the root file to
exist. Both files remain optional, and the runner never writes either one. Existing
human-config discovery behavior, including supported `.yml` fallback, is preserved
unless a separate spec changes it; this document only relocates the store layer.

Status output, mode-origin labels, validation errors, hints, comments, and user docs
must use `.slopbox/config/local.yaml`. Documentation may still call this the “private
layer” descriptively, but the canonical filename and technical vocabulary are “local
layer” or “local overlay.”

## Format policy

| Artifact class | Rule | Reason |
|---|---|---|
| Human-authored shared/local configuration | YAML | Human editing, review, comments, and one shared schema matter |
| Generated external-tool input | Native consumer format | Avoid translating or obfuscating another tool's document model |
| Generated internal machine contract | JSON by default | Strict, dependency-light parsing and deterministic machine serialization |
| Generated diagnostic snapshot | JSON by default | Structured inspection without implying an editable input |

These are defaults, not a claim that every generated file must be JSON. In particular,
`docker/compose.volumes.yaml` is YAML because it is a Compose document, while
`agent/manifest.json` and `debug/resolved-box.json` are JSON because they are internal
machine artifacts.

An artifact's format is a property of its actual serialization and consumer contract,
not of whichever parser happens to accept it. A parser capable of reading both JSON
and YAML does not make the suffix optional or interchangeable.

## Artifact contracts

### `config/local.yaml`

This is the only human-authored configuration file inside the store. It uses the same
schema as `slopbox.yaml` and retains its existing overlay semantics. It may contain
machine-local paths, personal mounts, private endpoint names, and overrides; its name
and location do not make inline real secrets safe or change the no-real-secrets config
rule.

### `docker/compose.volumes.yaml`

The runner generates the agent's concrete bind list because Compose interpolation
cannot expand one scalar environment variable into a volume sequence. The filename
continues to identify both its document type (`compose`) and its specific role
(`volumes`), while the parent directory identifies its consumer.

All Compose operations must derive the override from the same resolved host path so
`up`, `down`, `status`, `clear`, and printed recovery commands agree.

### `agent/manifest.json`

This is a generated, wholesale-replaced runtime contract, not user-editable box
configuration. Its JSON content remains JSON; the file is not converted to YAML merely
to match the old suffix.

The current implementation already deliberately serializes this manifest with
`JSON.stringify`. Its comment cites dependency-free standard-library `JSON.parse` as
the reason, but the current agent-side reader now uses the YAML package and therefore
accepts JSON through that parser. That historical rationale must not be presented as a
current technical constraint. JSON remains the chosen format because this is a
machine-owned contract and because honest serialization/suffix pairing is the policy.

The read-only container mount is renamed in lockstep with the host artifact:

```text
host:      <store>/agent/manifest.json
container: /root/.slopbox/agent/manifest.json
```

Internal names such as `AGENT_CONFIG`, `AGENT_CONFIG_FILE`, `agentConfigPath`, and
`SLOPBOX_AGENT_CONFIG` should become their `MANIFEST`/`agentManifest...` equivalents
when their owning code is changed. A rename limited to the host filename would leave
the same conceptual problem embedded in the implementation.

### `debug/resolved-box.json`

This is a redacted snapshot of the resolved box produced for inspection, not a runtime
input or a source of truth. Existing redaction remains mandatory. `resolved-box`
describes the payload more accurately than the generic `box` name, and `debug/`
prevents diagnostics from being mistaken for required runtime state.

The path must be derived from `box.host.store_path`, never from process cwd. The
current `./.slopbox/box.json` write can otherwise target the wrong project or fail
when `up --path` is invoked from another directory. Moving the file must fix that
anchor rather than preserve the cwd dependency.

Producing this snapshot must not read it back, participate in config resolution, or
become necessary for a successful subsequent resolution. Host resolution exposes its live
path as `box.host.resolved_box_path`; `runner/lib/diagnostics.js` owns redaction and writing,
keeping those artifact mechanics out of the `up` controller.

## Filesystem and cutover requirements

1. **Every writer creates its artifact's parent directory.** Moving files below
   `docker/`, `agent/`, or `debug/` cannot rely on the store root alone existing. This
   applies to the YAML writer as well as the JSON writers; no nested write may depend
   on an incidental earlier mkdir.
2. **Path ownership stays centralized.** Store-relative path builders belong with the
   existing host-path facts. Container mount targets have one path source of truth.
   Consumers must not reconstruct the new layout with scattered string literals.
3. **Each artifact has exactly one live path.** Do not dual-write old and new names or
   leave a mixture of old-path reads and new-path writes. A broken bind source,
   entrypoint check, status label, or Compose command is a failed cutover, not a
   compatibility mode.
4. **This is a clean pre-release path cutover.** No compatibility symlinks or permanent
   legacy fallback locations are introduced for generated files. They are regenerated
   by `up`. The migration note must tell anyone with an existing human local layer to
   move `config.yaml` to `config/local.yaml`; the runner must not silently merge both.
5. **Existing behavior outside these paths is out of scope.** Store mediation, path
   identity, symlink security, configuration schemas and precedence, workdir/mount
   semantics, credential handling, and cleanup scopes do not change.

## Acceptance criteria

- Resolving a box yields exactly the target host paths in the path map.
- Reading `slopbox.yaml` plus `config/local.yaml` preserves local-wins behavior,
  per-file validation attribution, conflict reporting, and status/mode-origin labels.
- No action reads or writes any of the four old store paths as a live artifact path.
- `up` creates all required parent directories and successfully starts from a fresh
  store as well as an existing one.
- The Compose override is emitted as YAML at its target path, and every Compose
  consumer uses that same resolved path.
- The agent manifest parses specifically as JSON at its target path; its host bind,
  container target, entrypoint check, environment variable, and consumer agree.
- The resolved-box dump parses as JSON, preserves redaction, and lands beneath the
  intended box store even when process cwd differs from the box path.
- Tests cover fresh-store directory creation, all renamed paths, and the
  different-cwd debug case. Existing config layering, Compose, credential-placement,
  `up`/`down`/`status`/`clear`, and redaction tests continue to pass with updated names.
- [README](../README.md), existing design docs, inline comments, messages, and test
  fixtures use the target vocabulary. Old paths appear only where a migration note or this spec's
  current-to-target map intentionally names them.
