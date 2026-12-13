# `slopbox git` implementation specification

**Status:** proposed.

This document specifies the engineering behavior of `slopbox git` and the
`agent` remote it wires into the host repository. It exists to make the agent's
repository *legible from the host* — today the only way to answer "what is the
agent's clone doing?" is to `cd` into the store workdir and read it by hand.

`slopbox git` is deliberately **not** a re-implementation of git: it relocates
git's working directory to the box's workdir and forwards every argument
verbatim.

## 1. Command and boundaries

`slopbox git` runs the user's `git` with its working directory set to the box's
workdir. In repo mode that workdir is the writable clone at
`~/.slopbox/projects/<name>/workdir` (reachable through the `<box>/.slopbox`
symlink); in dir mode it is the copied source directory.

```text
slopbox git <git-args...>
  → resolve the box from cwd (honoring --path, like status/up)
  → run `git <git-args...>` with cwd = the box workdir
  → inherit stdin/stdout/stderr, exit with git's own status
```

The subcommand must:

- forward **all** git arguments and flags verbatim, with no allow/deny list,
  no rewriting, and no interpretation of the subcommand;
- set git's `cwd` to `box.host.workdir_path` (repo mode: the clone; dir mode:
  the writable or read-only copy);
- resolve the box the same way `status` and `up` do (`--path`, default `.`);
- inherit the parent process's stdio so `git log`, pagers, and `-C` behave
  exactly as an interactive git would; and
- exit with git's exit code, not an aggregate or deduced one.

`slopbox git` does **not** mount anything, start or stop anything, or write
into the host repository (`<box>/.git`). In particular, running `slopbox git`
never creates or mutates the `agent` remote — that is the responsibility of the
separate wiring described in [§3](#3-the-agent-remote).

## 2. Box resolution and failures

Resolution and its error cases are the bulk of the work; the happy path is a
`spawn`. The three failure shapes are:

| Case | Detection | Result |
|------|-----------|--------|
| Not in a box | no `.slopbox` symlink, no store, no workdir | same "not a box here" framing as `status`, exit 1 |
| Box resolvable, not provisioned | `.slopbox` absent **or** workdir path missing | "no workdir yet — run `slopbox up`" and exit 1, *without* invoking git |
| Box resolvable, provisioned | workdir exists on disk | run git; surface git's own errors untouched |

The critical requirement is the middle row: never fall through to running git
in the host working directory. That is precisely the class of mistake (`git -C`
against a nonexistent or wrong path silently operating on the wrong tree) this
command exists to remove. When the workdir is missing, `slopbox git` fails with
an actionable message and a non-zero exit before git is consulted.

Resolution never walks up the tree looking for a repository (the box boundary,
per the existing dir-mode/`--path` semantics, is the directory named on the
command line).

## 3. The `agent` remote

By default, `slopbox up` registers an `agent` remote in the **host** repository
(`<box>/.git/config`) so the agent's clone can be inspected from inside the host
repo (`git diff agent/main`, `git fetch agent`, `git log agent..HEAD`).

The remote URL is the in-repo symlink form:

```text
git remote add agent .slopbox/workdir
```

`./.slopbox/workdir` dereferences through the box's `.slopbox` symlink to the
canonical store workdir, so the remote stays correct across store relocations
and describes "the agent working on *this* repo". It is only valid after the
box is provisioned (the symlink is the store), so wiring happens after the
workdir exists.

Wiring is **idempotent** and never clobbers a user's own `agent` remote:

| Existing `agent` | Action |
|------------------|--------|
| absent | `git remote add agent ./.slopbox/workdir` |
| present and dereferencing to this box's workdir (compare `realpath`) | `git remote set-url agent ./.slopbox/workdir` (idempotent refresh) |
| present and pointing elsewhere | leave untouched; warn once that `agent` already exists and was not modified |

"Ours vs theirs" is decided by `realpath` comparison against
`box.host.workdir_path`, not by string equality, so a path-format change is not
mistaken for user intent.

### Opt-out

The default is documented and can be disabled per box:

```yaml
workdir:
  git_remote: false
```

When disabled, `up` neither adds nor refreshes the `agent` remote, and leaves an
existing `agent` remote exactly as-is. The wiring itself remains available as an
explicit command (see [§4](#4-cli-surface)) regardless of the default.

`slopbox down` and `slopbox reset` do **not** remove the `agent` remote: the
remote is a pointer into the store, and removing the store invalidates rather
than deletes it. Cleanup of the remote, if desired, is the user's explicit act.

## 4. CLI surface

The `slopbox git` command is passthrough; the remote wiring is an explicit,
idempotent sub-action of the same command so the two stay discoverable together
without forcing `up` to carry the wiring as an un-surfaced side effect.

```text
slopbox git <args...>            # run git in the box workdir (passthrough)
```

Resolution flags mirror the rest of the CLI (`--path`, default `.`). The
passthrough arm accepts arbitrary git arguments.

## 5. Relationship to the agent's own origin

This spec does **not** change what the agent sees. The repo-mode clone is
produced by `git clone src dest` followed by an author-identity carry (see
`runner/wrappers/git.js` `copyOriginIdentity`), which copies a small allowlist
of author/signing config from the origin repo's effective config into the
clone's local config: `user.name`, `user.email`, `user.signingkey`,
`commit.gpgsign`, `tag.gpgsign`, `core.autocrlf`, and `core.fileMode`. `git
clone` alone copies `origin` from the host source path
— a path the agent cannot reach, so its own `git push` will always fail — and
deliberately omits author identity, so without the carry the clone would commit
as the container default rather than the author. Stripping or redirecting the
clone's `origin` is a separate, orthogonal DX issue and is out of scope here.

`slopbox git` is therefore one-directional: it gives the *host* a window into
the agent's clone. It does not give the agent a reachable remote.

## 6. Non-goals

V1 does not:

- render any git state in the dsh UI relay (the CLI is the substrate any later
  relay consumes);
- introduce an allow/deny list over git subcommands or flags;
- make the `agent` remote read-only, or gate `slopbox git` against mutating the
  workdir — mutating the agent's clone through `slopbox git` is a feature;
- strip or repair the clone's `origin` remote (see [§5](#5-relationship-to-the-agents-own-origin)).
