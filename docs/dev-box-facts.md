# Dev — unified `box` facts (resolvers as pure reads)

A short note capturing the refactor direction: **resolvers gather one complete,
read-only `box` facts object before any single-box action runs.**

Supersedes the resolver model in `docs/dev-resolver.md` where they conflict. The
big changes here: resolvers are read-only by definition, and the facts object is
monolithic.

## The model

Every verb falls into exactly one of three shapes:

| shape | verbs | resolution |
|---|---|---|
| single box | `up`, `down`, `status`, `clear` | one monolithic `box` facts object |
| many boxes | `list` | enumerate stacks → `boxes[]` |
| no box | `help` | none — static output, never touches env/state |

### 1. Resolvers are pure, read-only fact-gathering

A resolver never writes and never acts. No cloning, no writing `config.yml`, no
docker mutations. It only *reports* facts.

The two resolved violations:

- `ensureRepoClone` inside `resolve-box.js` becomes a **fact** instead: the resolver
  reports `repoExists` (does the clone exist) and leaves the actual clone to be a
  downstream `up` step. "Did we clone" is then just another fact, available to
  `status --verbose` and debugging like everything else.
- `resolveMode`'s `persist` write becomes read-only too: `resolveMode` only detects;
  `up` owns writing a missing `config.yml`.

Concrete untangle in `resolve-box.js`:

```js
// before — the resolver clones (a write) and resolveMode persists:
mount = mode === 'repo' ? (persist ? await ensureRepoClone(base.path) : mountSource(...)) : ...

// after — the resolver only reports facts (both reads):
repoExists = existsSync(repoClonePath(base.path))   // a read
mount      = mode === 'repo' ? repoClonePath(base.path) : mountSource(base.path, mode)
// the clone (and the config.yml write) moves into actions/up.js, after resolution
```

`up` then performs the clone and the config write (and seed + start) *after* it
receives the resolved `box`, because mutation belongs downstream, never during
resolution.

### 2. One monolithic `box` facts object

All four single-box verbs resolve the **same, fully-populated** `box` object. The
action can always assume every fact is present — no `if (box.mode)` defensiveness,
no wondering whether a field exists.

Why this beats per-verb subsets, despite some facts being unused by some verbs:

- **Cost is trivial.** Grabbing everything is a one-time ~100–200ms in a CLI that
  is about to print a line or boot a container (seconds–minutes). Wall-clock is
  not the constraint.
- **Simpler reasoning.** "Always have all the facts" beats "which verb needs which
  subset."
- **Verbose/debug falls out for free.** `status --verbose` just dumps the whole
  `box`; no second, fuller resolution path.

```js
const box = {
  path,              // absolute string
  name,              // basename
  workdir,           // container WORKDIR
  project,           // compose project name
  mode,              // 'dir' | 'repo'
  mount,             // host path mounted at workdir
  config,            // validated config.yml object (defaults filled), or null
  configExists,      // is config.yml on disk yet
  configPath,        // ~/.slopbox/projects/<name>/config.yml (string, even if not written yet)
  configDir,         // ~/.slopbox/projects/<name>/ (the box's canonical state dir; <box>/.slopbox is a symlink to it)
  clonePath,         // ~/.slopbox/projects/<name>/clone (== mount, both modes)
  workspacePath,     // ~/.slopbox/projects/<name>/workspace (mounted at /workspace)
  stateDir,          // ~/.slopbox/projects/<name>/ (alias carried for clarity)
  composeFile,       // the shared docker/compose.yml path
  composeVolumesFile,// the generated volumes override (~/.slopbox/projects/<name>/compose.volumes.yml)
  service,           // the agent service name ('agent')
  agentPort,         // the agent's internal port (3080)
  uiHostPort,        // the box's derived loopback UI port (deterministic from path; published on the guard)
  uiPublishService,  // the service that publishes the UI port ('guard')
  subnet,            // this box's unique proxy subnet (10.x.y.z/29)
  guardIp,           // the guard's stable address on that subnet
  agentIp,           // the agent's address on that subnet
  apiProxy,          // normalized api_proxy table
  repoExists,        // does the repo-mode clone already exist
  isRunning,         // is the agent stack up
  host,              // published host address (e.g. 127.0.0.1:52186), or null
}
```

A **box is the whole stack** — the guard container, the agent container, the shared
subnet, the compose project, the state dir. So every value that describes it
(`service`/`agentPort`/`uiPublishService`, the derived `subnet`/`guardIp`/`agentIp`,
the paths) is a box fact. Actions stop re-deriving or importing them from
`resolvers/name.js`/`resolvers/network.js`/`config.js` — they read them off `box`. Only the
resolver derives them.

`isRunning` / `host` being facts is what lets `status` (and everything else) read
them off `box` instead of importing `docker` inside the action — the original
motivation for this refactor.

### 3. Actions are output + the minimum mutation the resolver can't do

With all facts pre-resolved, the read verbs collapse to almost pure output:

- `status(box)` — print the facts.
- `list(boxes, opts)` — render rows.
- `help(...)` — print static text (no box at all).

The mutating verbs keep the *irreducibly* imperative parts, all downstream of the
read-only resolution:

- `up(box, opts)` — clone (if `repoExists` is false) → seed → start → print URL.
- `down(box)` — stop the stack.
- `clear(box, {scope})` — remove state.

`down`/`clear` still call docker `down`/`isRunning`/etc., but that is *action*,
not resolution — running/stopping a stack is the verb's job, not fact-gathering.

## Status note

`help` is already correctly the odd one out: in `runner/actions/index.js`,
`showHelp` is re-exported raw and never wrapped, where `up/down/status/clear/list`
run `resolve*(action)`. This doc just names that as the rule.

## TODO — CLI preflight (planned)

The three process wrappers (`docker`, `git`, `openssl` in `runner/wrappers/`) shell
out to well-known binaries by name, with **no preflight**. If any is missing (or too
old), the first invocation surfaces as a raw stack trace (an `ENOENT` / error from
`execFile`/`spawn`) — late, verbose, and unhelpful.

This belongs in the read-only facts, gathered up front like everything else:

- `docker` — available? `docker --version` (also drives `docker compose`, so an old
  Docker without the `compose` subcommand matters).
- `git` — available? `git --version`.
- `openssl` — available? `openssl version`.

Proposed shape: a read-only runtime-facts check (alongside `resolveBoxes`'s
machine-state read) that records per-tool `{path, version, ok}` facts, so a missing
prerequisite is a one-line "install docker" message instead of a crash, and so
`status --verbose` can show the detected toolchain. Not yet implemented.
