# Dev Plan

Before you start:

* Check out the README.md so you can see what the project is supposed to do.
* Also, make sure that for any code changes `npm test` and `npm run lint` are passing.
* Always work on a different branch than  `main`, and commit after every turn.
* You are working in a Docker container on the users dev machine. And you have access to docker in docker from this container.

## Latest Developments

* Finished a quick refactor establishing `docker` for docker stuff and `runner` for the runner stuff.
* Continued filling out cli stubs (`list` and `clear` now complete)
* Now have cli commands for `status` and `help` working.

## Next Steps

You write the dumbest fucking comments and they are way too fucking long...

Go through `runner/actions/**.js` and consolidate all multi line comments down to a single line comment. Or if the comment is unnecessary remove it.

Then do the same thing for `runner/lib/**.js` and `runner/util/**.js`.

So that is task 1, just fix comments so dont touch any code for that.

Then I want you take a look at `runner/lib/index.js`. What the fuck is this thing doing? Looks like it's not being used let's fucking get rid of it.

So then we should have `bin/slopbox.js` only dependent on `runner/actions`, so we get that nice route / controller dynamic. Then `runner/actions` only depends on code in `runner`.

Yes, I know I am a fucking wise and benevolent slop master now get to fucking work.