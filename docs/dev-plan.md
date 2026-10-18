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

## Next Steps

The current `<path>` parameter is not being used currently. Our goal for this session is to get that working.

* We need to make sure that `<path>` is mounted in the agent docker container and set as the `WORKDIR` (check `docker-compose.yml` and `agent/Dockerfile`)
* Need to make sure that the calls to `docker compose` target the proper directory.
* You also need to implement the `mode` parameter, where if `<path>` contains a `.git` folder it is treated as a repo and mounts `.slopbox/agent-repo`, otherwise it mounts all of `<path>`.
* Make sure you write the `mode` to the `.slopbox/config.yml` file (unless it already exists in which case respect the `mode` requested in the `.slopbox/config.yml`)
* If it makes sense, it would be nice to get some tests, but do not make major concessions on code setup to accomodate tests.

Now get started!