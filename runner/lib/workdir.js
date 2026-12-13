import {existsSync} from 'node:fs'
import {mkdir, rm} from 'node:fs/promises'
import {join} from 'node:path'

import {clone, copyOriginIdentity} from '#runner/wrappers/git.js'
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

// Skip .slopbox entries at any depth in a dir-mode copy — box store, not user content.
const SKIP_ENTRIES = new Set(['.slopbox'])

const ignoreSlopbox = (entry) => SKIP_ENTRIES.has(entry)

// Clone src into dest and carry over the origin's author identity (see copyOriginIdentity).
async function cloneRepo({src, dest}) {
  await clone(src, dest)
  await copyOriginIdentity(src, dest)
  return dest
}

// Ensure a persistent repo clone (resumed if present); read-only repos regenerate instead.
async function ensureRepoPersistent({src, dest}) {
  if (existsSync(join(dest, '.git'))) return dest
  if (existsSync(dest)) {
    throw new Error(
      `${dest} exists but is not a git repo. Remove it and re-run slopbox up.`
    )
  }

  return await cloneRepo({src, dest})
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
    return await cloneRepo({src, dest})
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

// Return the workdir target: src box.host.path, dest box.host.workdir_path.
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

// Ensure every declared extra mount materializes in order; returns the store paths.
export async function ensureMounts(box) {
  const paths = []
  for (const mount of box.mounts) {
    paths.push(await ensureMount(box, mount))
  }
  return paths
}
