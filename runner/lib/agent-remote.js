import {realpath} from 'node:fs/promises'
import {join, isAbsolute} from 'node:path'

import {gitRemoteCommand, gitRemoteUrl} from '#runner/wrappers/git.js'
import {warn} from '#runner/util/logger.js'

/*
 * The `agent` remote wiring — `up`'s default side effect (spec §3). Registers an in-repo
 * remote `agent` → `./.slopbox/workdir` in the host repository so the agent's clone can be
 * inspected from inside the host repo (`git diff agent/main`, etc.).
 *
 * The URL is the in-repo symlink form (not a raw store path): `./.slopbox/workdir`
 * dereferences through the box's `.slopbox` symlink to the canonical store workdir, so the
 * remote stays correct across store relocations and always means "the agent working on this
 * repo". It is only valid once the box is provisioned (the symlink exists), which is why `up`
 * wires after the workdir materializes.
 *
 * Idempotency contract (spec §3): never clobber a user's own `agent` remote. "Ours vs
 * theirs" is decided by `realpath` comparison against `box.host.workdir_path`, not string
 * equality, so a path-format change is not mistaken for user intent.
 */

// The remote name and its in-repo symlink URL form.
export const AGENT_REMOTE = 'agent'
export const AGENT_REMOTE_URL = './.slopbox/workdir'

// Outcome of a wiring operation, surfaced to the caller for reporting/tests.
export const REMOTE_ADDED = 'added'
export const REMOTE_REFRESHED = 'refreshed'
export const REMOTE_UNTOUCHED = 'theirs'
export const REMOTE_SKIP = 'skip' // dir box: no host repo to wire

// Resolve a remote URL against the host repo root (git stores it verbatim, possibly relative).
function resolveRemoteUrl(repoPath, url) {
  return isAbsolute(url) ? url : join(repoPath, url)
}

// Whether a resolved remote URL belongs to this box's workdir (realpath-compared).
async function isOurs(url, box) {
  if (typeof url !== 'string') return false
  try {
    return await realpath(resolveRemoteUrl(box.host.path, url)) === await realpath(box.host.workdir_path)
  } catch {
    return false
  }
}

/* Add-or-refresh the `agent` remote to point at this box's workdir (idempotent; never
   touches a user's own `agent`). A no-op for dir boxes. Returns the outcome code. */
export async function ensureAgentRemote(box) {
  if (!box.host.is_repo) return REMOTE_SKIP

  const existing = await gitRemoteUrl(box.host.path, AGENT_REMOTE)

  if (existing === null) {
    await gitRemoteCommand(box.host.path, ['add', AGENT_REMOTE, AGENT_REMOTE_URL])
    return REMOTE_ADDED
  }

  if (await isOurs(existing, box)) {
    await gitRemoteCommand(box.host.path, ['set-url', AGENT_REMOTE, AGENT_REMOTE_URL])
    return REMOTE_REFRESHED
  }

  warn(`slopbox: ${AGENT_REMOTE} remote already exists and does not point at this box's workdir; left untouched`)
  return REMOTE_UNTOUCHED
}
