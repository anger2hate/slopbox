# Dev Plan

Before you start:

* Check out the README.md so you can see what the project is supposed to do.
* Also, make sure that for any code changes `npm test` and `npm run lint` are passing.
* Always work on a different branch than  `main`, and commit after every turn.
* You are working in a Docker container on the users dev machine. And you have access to docker in docker from this container.

## Latest Developments

* Project-layout refactor (branch `refactor/project-structure`):
    * `docker/compose.yml` — moved from root `docker-compose.yml`; every
      `docker compose` call now passes `-f` explicitly (exported as
      `COMPOSE_FILE` from `runner/lib/compose.js`), and the printed
      copy-paste hints include it, so they work from any directory.
    * `docker/agent/` and `docker/guard/` — moved from the project root.
    * `runner/actions/`, `runner/lib/`, `runner/util/` — moved from
      `lib/actions`, `lib/*.js`, `lib/util`. The single `#lib/*` import
      alias became `#runner/*` (eslint forbids `../**` imports, so all
      cross-directory imports go through the alias).
    * `./build/.dsh:/root/.dsh` volume pinned to `../build/.dsh` — compose
      resolves relative host paths against the compose file's directory,
      and the shared dsh home stays at the repo root.
    * Fixed `slopbox stop` (and any non-`up` compose call) failing on the
      compose file's `:?` interpolation guards whenever SLOPBOX_* wasn't
      exported in the current shell: `runner/lib/compose.js` now fills in
      placeholder SLOPBOX_* values that the caller's real env always
      overrides — `ps`/`down` find the stack by project labels and never
      read those values.
* Docker stack naming: `slopbox-<full-path-slug>-<hash>` →
  `slopbox_<base_dirname>-<hash>`.
    * Human part: the box's sanitized base directory name (lowercased,
      invalid chars collapsed to `-`, capped at 30 chars, `box` fallback).
    * Uniqueness part: unchanged — first 8 hex of sha256 over the full
      normalized path, so same-named boxes in different parents stay
      distinct.
    * Compose project names allow `[a-z0-9_-]+`; verified against the
      installed compose (v5.6.0) and end to end with docker-in-docker on
      a box literally named `My Box!` → `slopbox_my-box-<hash>`.
    * Tests in `test/suites/mode.js` cover basename extraction, same-name
      disambiguation, sanitization, the length cap, and the fallback.

### Previously

* Implemented the following cli commands for `slopbox`:
    * `slopbox start <path>`
    * `slopbox stop <path>`
* `<path>` now drives the whole session (branch `feat/path-mounts`):
    * **dir/repo mode**: literal `.git` detection in `<path>` (`lib/mode.js`).
      Repo mode clones the box into `<path>/.slopbox/agent-repo` and mounts
      the clone; dir mode mounts `<path>` itself. The mode is written to
      `<path>/.slopbox/config.yml` when absent; an existing config's `mode`
      is respected.
    * **Mount + WORKDIR**: `docker-compose.yml` mounts `${SLOPBOX_MOUNT}` at
      the box's own directory name and `agent/Dockerfile` takes a `WORKDIR`
      build arg, so the agent works at `/<dirname>` (e.g. `/my-new-repo`).
      `slopbox start` resolves both from `containerWorkdir(box)`.
    * **One path → one agent**: every `docker compose` call targets the box's
      own project (`slopbox-<slug>-<hash>` from the normalized path), so
      multiple boxes can run at once and `stop` only touches its own box.
      The clone persists across stop/start, so agents resume their work.
    * Tests for detection, config precedence, clone/resume, and project
      names in `test/suites/mode.js`; verified end to end with real
      docker-in-docker (both modes, two boxes at once, stop isolation).
    * Also fixed `npm run lint` (eslint config pointed at the wrong
      `.gitignore` path and had style violations; `node_modules` was stale
      and re-synced from the lockfile).

## Next Steps

I'd like to get the `list` command working. I think the implementation should use `docker compose ls` to look for names that match our project name structure. I don't think it needs to be any more complicated than that.

So I'd like two versions, one where it just lists one name for each line. Then another version that mimics `docker compose ls` and shows `NAME`, `STATUS` and then these would be nice to haves `DISK` (how much space on disk), `MEMORY (GB)` memory used in GB.

I'm thinking the one with more info sholud be the default and the plain name list should be available via a flag for programmatic access. We are not going to provide in bulk start or stop functionality. I think that gets kind of confusing. If they need something like that they can create use a simple script off of `list`.