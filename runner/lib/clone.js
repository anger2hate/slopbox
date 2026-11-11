import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {clone} from '#runner/wrappers/git.js'

/*
 * Provisioning side effect for repo mode: ensures the agent clone exists. It lives in
 * lib alongside the other runtime-fact resolvers (mode.js, ca.js, resolvers/services.js), not in
 * actions — actions are the entrypoints from bin, not helper functions.
 */

// The clone lives at box.clonePath (which the box facts compute as `<box>/.slopbox/agent-repo` in repo mode); `box` is the resolved box-facts object carrying its source `box.path` and destination `box.clonePath`.
function cloneTarget(box) {
  return {src: box.path, dest: box.clonePath}
}

// Ensures the agent clone exists for a repo-mode box and returns its path; it persists across restart.
export async function ensureRepoClone(box) {
  if (box.mode !== 'repo') return
  const {src, dest} = cloneTarget(box)
  if (existsSync(join(dest, '.git'))) return dest
  if (existsSync(dest)) {
    throw new Error(
      `${dest} exists but is not a git clone. Remove it and re-run slopbox up.`
    )
  }

  await clone(src, dest)
  return dest
}
