import {existsSync} from 'node:fs'
import {join} from 'node:path'

import {clone} from '#runner/wrappers/git.js'
import {configDir, CLONE_DIR} from '#runner/util/layout.js'

/*
 * Provisioning side effect for repo mode: ensures the agent clone exists. It lives in
 * lib alongside the other runtime-fact resolvers (mode.js, ca.js, resolvers/services.js), not in
 * actions — actions are the entrypoints from bin, not helper functions.
 */

// The clone lives at <box>/.slopbox/agent-repo; `box` is a path string or the box-facts object (box.path source / box.clonePath dest).
function cloneTarget(box) {
  if (typeof box === 'string') return {src: box, dest: join(configDir(box), CLONE_DIR)}
  return {src: box.path, dest: box.clonePath ?? join(configDir(box), CLONE_DIR)}
}

// Ensures the agent clone exists for a repo-mode box and returns its path; it persists across restart.
export async function ensureRepoClone(box) {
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
