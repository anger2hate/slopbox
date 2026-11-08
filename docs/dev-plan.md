# Dev Plan

It's refactoring season boys!

Remember to always run your `npm test` and `npm run lint` before comitting and remember to commit after every turn. Use conventioanl commits and don't be a twat.

## `runner/wrappers`

Can we move some code around?

1. Move all docker releated code into `runner/wrappers/docker.js`. So actions shoudl be calling function from the docker wrapper like `up` etc.
2. Move all git related code into `runner/wrappers/git.js`. So that clone call and any git status shit should be there.

Vamos!