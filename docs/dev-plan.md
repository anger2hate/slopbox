# Dev Plan

Before you start:

* Check out the README.md so you can see what the project is supposed to do.
* Also, make sure that for any code changes `npm test` and `npm run lint` are passing.
* Always work on a different branch than  `main`, and commit after every turn.
* You are working in a Docker container on the users dev machine. And you have access to docker in docker from this container.

## Latest Developments

* Recently implemented the following cli commands for `slopbox`:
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

It's refactor time! I'd like to make the following adjustments so that project structure is cleaner.

This is the new structure:
* `docker/`
    * `compose.yml` - from `docker-compose.yml` at root.
    * `agent` - moved from the project root
    * `guard` - moved from the project root 
* `runner/`
    * `actions/` - move from `lib/actions`
    * `lib/` - should contain the js files in `lib` (but not sub dirs)
    * `util/` - move from `lib/util`

Also, I fucking hate your naming convention for the Docker `stack`. Can we go ahead and switch that to something like:

* `slopbox_<base_dirname>-<full_dir_hash_prefix>`


Before you get started, I want you to think about these name changes and give me your feedback if they sound fucking awesome. Or if there are some alternatives you would suggest.