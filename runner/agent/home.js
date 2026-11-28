import {mkdir, realpath} from 'node:fs/promises'
import {statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'

import {UserError} from '#runner/util/user-error.js'
import {masterHome} from '#runner/util/master-home.js'

/*
 * Auth's host-home surface: the shared resolver (re-exported from util for one source),
 * canonicalization + preparation, and the per-master container naming the setup flow needs.
 */

export {masterHome}

// The stable local image tag for the auth setup image (rebuilt/cached every run).
export const AUTH_IMAGE_TAG = 'slopbox-auth:setup'

// Label keys identifying an auth setup container (recovery/duplicate detection matches these).
export const AUTH_LABEL = 'slopbox.auth'
export const AUTH_HOME_LABEL = 'slopbox.auth.home'

// Container-name prefix shared by a run and the orphaned-recovery lookup.
const AUTH_NAME_PREFIX = 'slopbox-auth'

// Path → 12-hex digest, the stable identity suffix shared by name and label.
function pathDigest(home) {
  return createHash('sha256').update(home).digest('hex').slice(0, 12)
}

/* The deterministic per-master container name: a fixed prefix plus a path-derived hash,
   so one auth setup runs per canonical master-home path (and an orphan is findable). */
export function authContainerName(home) {
  return `${AUTH_NAME_PREFIX}-${pathDigest(home)}`
}

/* Identifying, non-secret labels for the auth setup container (name + a path-derived hash).
   Recovery/duplicate detection matches on these rather than human-unique names. */
export function authLabels(home) {
  return {
    [AUTH_LABEL]: 'true',
    [AUTH_HOME_LABEL]: pathDigest(home)
  }
}

/*
 * Prepare the canonical host master dsh home before any Docker invocation (spec §4.1/§6):
 *
 *   1. Resolve the master home and create it recursively with mode 0700 if absent.
 *   2. Verify it is an accessible directory (following symlinks) without recursively
 *      chmodding or changing ownership of an existing home.
 *   3. Resolve symlinks so the returned path is canonical, absolute, and stable for
 *      container naming and the `--volume` bind (Docker rejects relative host binds).
 *   4. Do not pre-create `.credentials.yaml` — dsh owns all credential writes.
 *
 * Returns the canonical (realpath) master home; every downstream use (name, labels, bind,
 * postflight) must use this value rather than the raw resolver output.
 */
export async function prepareMasterHome(home = masterHome()) {
  const abs = resolve(home)
  await mkdir(abs, {recursive: true, mode: 0o700})

  let canonical = null
  try {
    canonical = await realpath(abs)
    if (!statSync(canonical).isDirectory()) canonical = null
  } catch {
    // mkdir succeeded, so a race removed it; treat as inaccessible and fail.
  }
  if (!canonical) {
    throw new UserError(
      `slopbox: master dsh home ${abs} is not an accessible directory`
    )
  }
  return canonical
}
