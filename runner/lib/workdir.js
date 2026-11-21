import {existsSync} from 'node:fs'
import {mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'

import {clone} from '#runner/wrappers/git.js'
import {copyTree} from '#runner/util/fs.js'

/*
 * Provisioning side effect for the workdir AND every extra mount: ensures each exposed
 * directory exists in the store and holds the right bytes. It lives in lib alongside the
 * other runtime-fact resolvers (mode.js, ca.js, resolvers/guard.js), not in actions.
 *
 * Mechanism follows mode; freshness follows read_only (see docs/workdir-mounts.md):
 *
 *   mode=repo  → a `git clone` (committed bytes only)
 *   mode=dir   → a plain recursive copy of the source directory
 *   read_only  → regenerate on each `up` (delete + re-provision from source)
 *   !read_only → persist (resume/keep; agent edits survive `up`)
 *   scratch    → an empty, writable, persistent store dir (no source at all)
 *
 * The workdir lands under `box.host.workdir_path`; each extra mount lands under its own
 * `mounts/<basename(agent)>/` store dir (`mount.store_path`).
 */

// The primary store-dir node name. `.slopbox` entries are skipped by name at ANY depth in a
// dir-mode copy so the bytes are the user's content only: as the modern store-view symlink it
// is already dropped by copyTree's link policy, but a REAL `.slopbox` directory is box state
// material, not content — a pre-migration layout (ensureSymlink deliberately leaves real dirs
// in place, with the box CA inside) or a user pre-staging `.slopbox/config.yaml` before the
// first up.
const SKIP_ENTRIES = new Set(['.slopbox'])

const ignoreSlopbox = (entry) => SKIP_ENTRIES.has(entry)

// Ensures a persistent repo-mode workdir (a clone the agent edits in place); it resumes an
// existing clone. `readOnly` read-only repo mounts instead fall through to ensureContentFresh
// (delete + re-clone each `up`).
async function ensureRepoPersistent({src, dest}) {
  if (existsSync(join(dest, '.git'))) return dest
  if (existsSync(dest)) {
    throw new Error(
      `${dest} exists but is not a git repo. Remove it and re-run slopbox up.`
    )
  }

  await clone(src, dest)
  return dest
}

/* The generic per-mount provisioner. Given a resolved target it returns the provisioned path:
   - repo + read_only  → delete, then clone (regenerate)
   - repo + writable   → resume/persist the clone
   - dir  + read_only  → delete, then copy (regenerate)
   - dir  + writable   → copy only when missing (persistent, divergent copy)
   For a scratch target (no src) it just ensures the empty store dir exists. */
export async function ensureContent({src, dest, mode, readOnly}) {
  // Scratch mount: no source — an empty, writable, persistent store dir.
  if (src === undefined) {
    await mkdir(dest, {recursive: true, mode: 0o700})
    return dest
  }

  if (mode === 'repo') {
    if (!readOnly) return await ensureRepoPersistent({src, dest})
    // read-only repo: fresh snapshot on each up.
    await rm(dest, {recursive: true, force: true})
    await clone(src, dest)
    return dest
  }

  // dir mode.
  if (!readOnly) {
    // writable: persistent, divergent copy — only created when missing, never clobbered.
    if (!existsSync(dest)) {
      await copyTree(src, dest, {ignore: ignoreSlopbox})
    }
    return dest
  }

  // read-only dir: fresh plain copy on each up.
  await rm(dest, {recursive: true, force: true})
  await copyTree(src, dest, {ignore: ignoreSlopbox})
  return dest
}

// Ensures the agent's workdir exists for whichever mode and returns its path.
export async function ensureWorkdir(box) {
  const {src, dest} = workdirTarget(box)
  return await ensureContent({src, dest, mode: box.config.mode, readOnly: box.config.read_only})
}

// The workdir lives at box.host.workdir_path; `box` is the box-facts object carrying its source `box.host.path` and destination `box.host.workdir_path`.
function workdirTarget(box) {
  return {src: box.host.path, dest: box.host.workdir_path}
}

// Materializes one resolved extra mount under its store dir and returns the store path.
export async function ensureMount(box, mount) {
  return await ensureContent({
    src: mount.scratch ? undefined : mount.host,
    dest: mount.store_path,
    mode: mount.mode,
    readOnly: mount.read_only
  })
}

// Ensures EVERY declared extra mount materializes (in declaration order) and returns their store paths.
export async function ensureMounts(box) {
  const paths = []
  for (const mount of box.mounts) {
    paths.push(await ensureMount(box, mount))
  }
  return paths
}
