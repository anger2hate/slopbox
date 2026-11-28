import {lstatSync} from 'node:fs'
import {mkdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'

import {UserError} from '#runner/util/user-error.js'
import {masterHome} from '#runner/util/master-home.js'

/*
 * Auth's host-home surface: the shared resolver (re-exported from util for one source),
 * host preparation, and the per-master container naming the setup flow needs.
 */

export {masterHome}

// The stable local image tag for the auth setup image (rebuilt/cached every run).
export const AUTH_IMAGE_TAG = 'slopbox-auth:setup'

// Container-name prefix shared by a run and the orphaned-recovery lookup.
const AUTH_NAME_PREFIX = 'slopbox-auth'

/* The deterministic per-master container name: a fixed prefix plus a path-derived hash,
   so one auth setup runs per canonical master-home path (and an orphan is findable). */
export function authContainerName(home) {
  const digest = createHash('sha256').update(home).digest('hex').slice(0, 12)
  return `${AUTH_NAME_PREFIX}-${digest}`
}

/* Identifying, non-secret labels for the auth setup container (name + a path-derived hash).
   Recovery/duplicate detection matches on these rather than human-unique names. */
export function authLabels(home) {
  return {
    'slopbox.auth': 'true',
    'slopbox.auth.home': createHash('sha256').update(home).digest('hex').slice(0, 12)
  }
}

/*
 * Prepare the host master dsh home before any Docker invocation (spec §4.1):
 *
 *   1. Resolve the master home and create it recursively with mode 0700 if absent.
 *   2. Verify it is an accessible directory without recursively chmodding or changing
 *      ownership of an existing home.
 *   3. Do not pre-create `.credentials.yaml` — dsh owns all credential writes.
 */
export async function prepareMasterHome(home = masterHome()) {
  await mkdir(home, {recursive: true, mode: 0o700})

  let stat = null
  try {
    stat = lstatSync(home)
  } catch {
    // mkdir succeeded, so a race removed it; treat as inaccessible and fail.
  }
  if (!stat || !stat.isDirectory()) {
    throw new UserError(
      `slopbox: master dsh home ${home} is not an accessible directory`
    )
  }
  return home
}
