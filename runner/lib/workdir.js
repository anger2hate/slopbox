import {existsSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import {clone} from '#runner/wrappers/git.js'
import {copyTree} from '#runner/util/fs.js'

/*
 * Provisioning side effect for both modes: ensures the agent's `workdir/` directory exists
 * and holds the right bytes. It lives in lib alongside the other runtime-fact resolvers
 * (mode.js, ca.js, resolvers/guard.js), not in actions — actions are the entrypoints from
 * bin, not helper functions.
 *
 * Both modes land under `box.host.workdir_path` (repo mode: a `git clone`; dir mode: a one-way
 * synced copy). The *source* and *contract* differ by mode:
 *
 *   - repo mode — a `git clone` of the repository. The agent edits in place; you review and
 *     pull changes back.
 *   - dir mode — a plain recursive copy of the directory, synced one-way on each `up`,
 *     mounted read-only. No git. The agent reads docs and reports out; it never authors
 *     back into your originals.
 */

// The workdir lives at box.host.workdir_path; `box` is the box-facts object carrying its source `box.host.path` and destination `box.host.workdir_path`.
function workdirTarget(box) {
  return {src: box.host.path, dest: box.host.workdir_path}
}

// Ensures the agent workdir exists for a repo-mode box and returns its path; it persists across restart.
async function ensureRepoWorkdir(box) {
  const {src, dest} = workdirTarget(box)
  if (existsSync(join(dest, '.git'))) return dest
  if (existsSync(dest)) {
    throw new Error(
      `${dest} exists but is not a git repo. Remove it and re-run slopbox up.`
    )
  }

  await clone(src, dest)
  return dest
}

// One-way dir-mode sync. Read-only (the default) replaces `workdir/` with a fresh plain copy of the source directory each `up` (delete + recopy). Writable (`workdir.read_only: false`) makes it a persistent, divergent copy whose edits survive `up`, so it is only created when missing and never clobbered. `.slopbox` is skipped by name so the copy is the user's content only: as the modern store-view symlink it is already dropped by copyTree's link policy, but a REAL `.slopbox` directory is box state material, not content — a pre-migration layout (ensureSymlink deliberately leaves real dirs in place, with the box CA inside) or a user pre-staging `.slopbox/config.yaml` before the first up.
async function ensureDirSync(box) {
  const {src, dest} = workdirTarget(box)
  if (!box.config.read_only) {
    if (!existsSync(dest)) {
      await copyTree(src, dest, {ignore: (entry) => entry === '.slopbox'})
    }
    return dest
  }
  await rm(dest, {recursive: true, force: true})
  await copyTree(src, dest, {ignore: (entry) => entry === '.slopbox'})
  return dest
}

// Ensures the agent's workdir exists for whichever mode and returns its path; repo persists across restart, dir regenerates each `up`.
export async function ensureWorkdir(box) {
  if (box.config.mode === 'dir') {
    return await ensureDirSync(box)
  }
  if (box.config.mode === 'repo') {
    return await ensureRepoWorkdir(box)
  }
  return undefined
}