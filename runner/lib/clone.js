import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {clone} from '#runner/wrappers/git.js'
import {repoClonePath} from '#runner/config.js'

/*
 * Provisioning side effect for repo mode: ensures the agent clone exists. It lives in
 * lib alongside the other runtime-fact resolvers (mode.js, ca.js, resolvers/services.js), not in
 * actions — actions are the entrypoints from bin, not helper functions.
 */

// Ensures the agent clone exists for a repo-mode box and returns its path; it persists across restart.
export async function ensureRepoClone(box) {
  const clonePath = repoClonePath(box)
  if (existsSync(join(clonePath, '.git'))) return clonePath
  if (existsSync(clonePath)) {
    throw new Error(
      `${clonePath} exists but is not a git clone. Remove it and re-run slopbox up.`
    )
  }

  await clone(box, clonePath)
  return clonePath
}
