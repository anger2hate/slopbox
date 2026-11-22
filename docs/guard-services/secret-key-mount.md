# Guard secret key: fix the mount so delete-on-use actually deletes

## Problem

The guard is documented to delete the AES key file after decrypting
`SECRETS_ENCRYPTED` ("deleted on first use" — see
[guard-services/README.md](README.md) § Secret handling,
[README.md](../../README.md) § Secret handling). It never does.

The guard container receives the key as a **single-file bind mount**
([compose.yaml](../../docker/compose.yaml)):

```yaml
- ${SLOPBOX_STATE_DIR}/secrets.key:/usr/local/guard/secrets/key
```

A file bind mount makes the container path a mount point, and `unlink(2)` on a
mount point fails with `EBUSY` — a mount point cannot be removed from
underneath itself. So the guard's delete-on-use
([docker/guard/util/secrets.js](../../docker/guard/util/secrets.js))
can never succeed. Worse, the failure is swallowed as a warning and the guard
carries on, so the raw AES key stays on the host at
`<box>/.slopbox/secrets.key` (mode 0600) for the entire life of the box while
every doc claims it was deleted. The test suite does not catch this: the
existing tests only assert the runner *writes* the key
([test/suites/dsh.js](../../test/suites/dsh.js) `sealBoxSecrets`); nothing
exercises the guard-side delete end to end.

## Fix

Mount a **directory**, not the file. Deleting a file inside a bind-mounted
directory is an ordinary `unlink` on a directory entry — it succeeds in the
container and removes the file from the host (both see the same directory).

1. **Runner** writes the key to a dedicated subdir instead of the state dir
   root: `<box>/.slopbox/secrets/secrets.key`
   ([runner/lib/secrets.js](../../runner/lib/secrets.js) `writeSecretsKey`).
   Create the dir with mode 0700; the key file stays 0600.
2. **Compose** mounts that subdir (read-write) at the guard's existing secrets
   dir:

   ```yaml
   volumes:
     - ${SLOPBOX_STATE_DIR}/secrets:/usr/local/guard/secrets
   ```

   and updates the path env var:

   ```yaml
   SECRETS_KEY_FILE: /usr/local/guard/secrets/secrets.key
   ```

3. **Guard** makes the delete **fail closed**: if `unlinkSync` throws, treat it
   like a missing key — log an `error` (not a `warning`) and return the
   neutral no-credentials shape, so the guard starts but fails upstream rather
   than run with plaintext credentials while a raw key persists on disk. The
   "plaintext only in memory" guarantee must be enforceable, not best-effort.

### Constraints

- The secrets mount must stay **rw**. Do **not** add `:ro` — the failure mode
  becomes `EROFS` and we're back to a silent non-delete. (The CA mount stays
  `:ro` precisely because it is never deleted; the key mount is the opposite
  case.)
- Use a **dedicated** `<box>/.slopbox/secrets/` subdir rather than mounting the
  whole state dir: the guard must not gain a second, writable handle on `ca/`,
  `logs/`, or `.dsh/` (the CA and logs already have their own mounts).
- The per-up refresh flow is unchanged: each `slopbox up` writes a fresh key
  and `--force-recreate` ensures the guard re-mounts and re-decrypts (see
  [runner/wrappers/docker.js](../../runner/wrappers/docker.js)). A directory
  mount also makes in-place vs. atomic-replace key writes indistinguishable to
  the container, which a file mount does not.

## Touch points (implementation)

- [docker/compose.yaml](../../docker/compose.yaml): `volumes:` entry +
  `SECRETS_KEY_FILE` value.
- [runner/lib/secrets.js](../../runner/lib/secrets.js): `writeSecretsKey`
  path + directory creation (0700), header comment.
- [docker/guard/util/secrets.js](../../docker/guard/util/secrets.js):
  fail-closed unlink, header comment.
- [test/suites/dsh.js](../../test/suites/dsh.js): update the
  `secrets.key` path assertions to `.slopbox/secrets/secrets.key`; add a
  guard-side unit test for the fail-closed unlink; assert the key is absent
  after the guard has consumed it (integration or container-level test).
- Docs to sync: [docs/guard-services/README.md](README.md) § Secret handling,
  [README.md](../../README.md) § Secret handling,
  [docker/README.md](../../docker/README.md),
  [docs/workdir-mounts.md](../workdir-mounts.md) (state-dir layout).

## Non-goals

- No change to the AES-256-GCM seal scheme or the `SECRETS_ENCRYPTED` format.
- No change to the plaintext, read-only CA mount.
- No tmpfs / secrets-manager / post-start `docker cp` injection mechanisms —
  the directory mount fully fixes delete-on-use without them.

## Follow-up: runner-side backstop

A later change adds a second, host-side scrub layer on top of the guard's
delete-on-use ([`reapSecretsKey`](../../runner/lib/secrets.js), called at the
end of [`up`](../../runner/actions/up.js) once the agent has booted):

- The guard-side delete stays **primary**: it is synchronous with key
  consumption (`decryptSecrets` runs at guard module load, before any listener
  binds), giving the tightest on-disk window — container start → module
  evaluation.
- The runner-side reap is the **backstop**: host-side `rm` of the whole
  `secrets/` dir is immune to container mount-point semantics (EBUSY/EROFS),
  harvests the empty dir on the normal path, and — the important case —
  deletes a leftover key and **warns loudly**, because a key still on disk
  after the agent has booted means the guard never consumed it, i.e. the box
  is running without credentials. (Under fail-closed, a guard whose unlink
  failed also runs without credentials while leaving the raw key on disk —
  the backstop closes that residual leak.)

Why the runner can't be the *only* scrub: its "guard started" signals are
indirect (container created ≠ key read; the strongest available signal — the
agent's dsh URL — is only safe because guard startup ordering makes key
consumption precede it), while the guard's delete-on-use is exactly-once and
self-clocked. The two layers coexist because the runner reaps at a point where
the guard's own delete has already happened (or definitively failed).
