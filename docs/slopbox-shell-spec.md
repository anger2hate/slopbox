# `slopbox shell` and `slopbox logs` implementation specification

**Status:** proposed.

This document specifies the engineering behavior of `slopbox shell` and
`slopbox logs` — the two commands that reach *into the running containers*
rather than the host working tree. They exist because today the only lever into
the agent/guard is `slopbox clear docker` (destructive) and `slopbox up --logs`
(agent-only, follow-only): there is no first-class, non-destructive way to open
a shell in a container or to inspect either container's logs on demand.

Both commands are deliberately **thin**: like `slopbox git` (§
[slopbox-git-spec.md](slopbox-git-spec.md) §1), they do not re-implement docker.
They resolve the box, enforce a precondition, then delegate verbatim to
`docker compose exec` / `docker compose logs`, inheriting stdio and the docker
tool's own exit status.

## 1. Command and boundaries

`slopbox shell` opens an interactive shell inside a running container;
`slopbox logs` captures or follows a container's logs. Each takes one optional
positional naming the target service; when omitted the service defaults to the
**agent**.

```text
slopbox shell [service]       # service ∈ {agent (default), guard}
slopbox logs  [service] [-f]  # service ∈ {agent (default), guard}; -f follows
```

The subcommands must:

- resolve the box the same way `status`/`up`/`git` do (`--path`, default `.`);
- map the positional to a compose **service** name — `agent` or `guard` — with
  `agent` the default when the positional is omitted, and reject any other value
  with the same "unknown" framing `clear` uses for its scope;
- enforce a **running** precondition before delegating (§2), so a dead or
  never-provisioned stack fails with an actionable message rather than a raw
  docker error;
- inherit the parent process's stdio so `shell` is interactive and `logs -f`
  streams faithfully; and
- exit with the delegated docker process's own status.

`shell` and `logs` do **not** mount anything, start or stop anything, write into
the host repository, or attach to the agent's live dsh stdio (§5).

## 2. Box resolution and failures

Resolution mirrors `git` (§2 of the git spec) with one decisive difference: the
precondition is **running**, not **provisioned**. `git` gates on
`status.workdir_exists` because it runs against host files; `shell`/`logs` target
containers, so they gate on `box.runtime.running`.

| Case | Detection | Result |
|------|-----------|--------|
| Not in a box | no `.slopbox` symlink, no store | same "not a box here" framing as `status`, exit 1 |
| Box resolvable, not running | `box.runtime.running` is false | "the box isn't running — run `slopbox up`" and exit 1, *without* invoking docker |
| Box resolvable, running | compose stack is up | delegate; surface docker's own errors untouched |

The middle row is the load-bearing one, as with `git`: never fall through to a
`docker compose exec`/`logs` against a dead project, which would fail with an
unactionable transport error. When the stack is not up, both commands fail with a
single actionable message and a non-zero exit before docker is consulted.

Resolution never walks up the tree looking for a box (per existing dir-mode /
`--path` semantics).

## 3. Service mapping

The positional names a **service**, not a container id, so the command stays
portable across `docker compose` recreations (which reassign ids). Exactly two
values are admitted; `agent` is the default:

| Positional | Service (compose) | Notes |
|------------|-------------------|-------|
| *(omitted)* | `agent` | the default |
| `agent` | `agent` | explicit, for symmetry and scripts |
| `guard` | `guard` | the egress router |

Any other value is a usage error: `unknown service "<x>" (expected "agent" or
"guard")`, matching `clear`'s `unknown clear scope ...` framing.

## 4. CLI surface

Resolution flags mirror the rest of the CLI (`--path`, default `.`).

```text
slopbox shell [service]          # docker compose exec <service> <shell>
slopbox logs  [service] [-f]     # docker compose logs [--follow] <service>
```

- `shell` delegates to `docker compose exec` with an interactive shell
  (`bash`), landed in the container's workdir. The service image ships a
  `/root/.bashrc` that renders the prompt `<service>@<project> <cwd> $`, where
  `<service>`/`<project>` are injected as `SLOPBOX_PROMPT_SERVICE` and
  `SLOPBOX_PROMPT_PROJECT` (the latter is the box's host-directory basename)
  and `<cwd>` is the container's full working-directory path (`\w`). The
  `<service>` part is bold and the `@<project>` part is dimmed (faint), both
  colored orange for the agent and cyan for the guard. See §10.
- `logs` delegates to `docker compose logs`; `-f`/`--follow` turns on streaming.
  The default is one-shot ("current tail, then exit"), so bare `logs` is safe in
  scripts and non-TTY contexts. `up --logs` remains the "start and follow in one
  motion" convenience and is unchanged.

## 5. Relationship to the live agent

`slopbox shell` opens a **new** interactive process *alongside* the running dsh
agent — it does not attach to, pause, or steer the agent's own stdio. The agent
container runs `dsh --profile web` as PID 1 (`exec dsh ...` in
`docker/agent/bin/entrypoint.sh`); attaching to that stream
(`docker attach`) is a different, messier operation and is explicitly out of
scope. `shell` is for inspecting the workdir, git, node, and the container
filesystem without disturbing the running session.

Conversely, `logs` *does* surface the running process's output: `docker compose
logs` captures the container's stdout/stderr (PID 1 and its descendants), so
`logs guard` is expected to include the guard app (dns-server, tls-interceptor,
ui-relay) and its background children.

## 6. Guard-specific caveat

The guard's flow log is a background child: `egress-log.sh` tails
`conntrack -E` into `conn.log` rather than stdout. Whether `logs guard` streams
those flow records (versus only the app's stdout) must be verified against a live
container before this is considered done; it does not change the surface, only
confirms what the command surfaces.

## 7. Non-goals

V1 does not:

- add an `exec` verb for running arbitrary one-off commands (`docker compose
  exec <service> <cmd>` is reachable directly today; a first-class
  `slopbox exec` is a separate decision, not folded into `shell`);
- attach to the agent's live dsh stdio;
- add per-service log *filters* (e.g. dns-only, interceptor-only) beyond the
  service granularity;
- introduce an allow/deny list over the positional or over docker flags;
- change `up --logs` or `clear --scope docker`.

## 8. Relationship to `command-ideas.md`

This spec refines the sketches in `docs/ideas/command-ideas.md`: the `agent|guard`
positional becomes an *optional* positional defaulting to `agent`, and `logs`
gains an explicit `-f`/`--follow` split (one-shot default) rather than an
undifferentiated "like `docker compose logs`".

## 9. Change-by-change implementation checklist

- [ ] `runner/resolvers/agent.js` / `runner/resolvers/guard.js` — expose guard
      `SERVICE` alongside the existing agent `SERVICE` for symmetry.
- [ ] `runner/wrappers/docker.js` — add `compose exec` (interactive, inherited
      stdio) alongside `logs`/`followLogs` (already present).
- [ ] `runner/actions/shell.js` and `runner/actions/logs.js` — resolve box,
      validate service, gate on `box.runtime.running`, delegate; mirror
      `runner/actions/git.js`.
- [ ] `runner/actions/index.js` — export both new actions.
- [ ] `bin/slopbox.js` — register `shell [service]` and
      `logs [service] [-f]` with `--path`, mirroring `git`/`clear`.
- [ ] Tests — resolution/precondition failures and the service whitelist.
- [ ] Docs — update `command-ideas.md` to mark these two as specified here.

## 10. Interactive shell prompt

`slopbox shell` opens `bash` and the service image presents the prompt:

```text
<service>@<project> <cwd> $
```

- `<service>` is the compose service name — `agent` or `guard` — matching the
  positional (injected as `SLOPBOX_PROMPT_SERVICE` by `slopbox shell`).
- `<project>` is the basename of the box's host directory — the project name —
  known only to the host, so it is injected as `SLOPBOX_PROMPT_PROJECT`.
- `<cwd>` is the container's full working-directory path (bash's `\w`).
- The `<service>` part is bold and the `@<project>` part is dimmed (faint),
  both colored per service: orange (`38;5;208`) for the agent, cyan (`38;5;51`)
  for the guard. The `<cwd> $` suffix is the default color. The trailing `$` is
  literal (not root's `#`).

Each image ships a `/root/.bashrc` (copied in
`docker/{agent,guard}/Dockerfile`) that builds the prompt from
`SLOPBOX_PROMPT_SERVICE`/`SLOPBOX_PROMPT_PROJECT` (falling back to
`agent`/`slopbox` when unset, so a bare `docker compose exec` still gets a
sane prompt). Bash sources `~/.bashrc` last for an interactive non-login
shell, so it overrides any `/etc/bash.bashrc` default.

The shell action passes both variables via `docker compose exec -e`, keeping
the delegation thin and the host the single source of the project name.
