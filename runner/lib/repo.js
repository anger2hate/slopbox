import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import {realpath} from 'node:fs/promises'
import {join, isAbsolute} from 'node:path'

import * as git from '#runner/wrappers/git.js'
import * as renderer from '#runner/util/renderer.js'

/*
 * Git-ignore hygiene for the one in-tree artifact the runner writes: the `<box>/.slopbox`
 * store symlink. It points into the host-private `~/.slopbox` store, so committing it leaks
 * an absolute host path and clones to nothing usable elsewhere — it must never land in a
 * repo. This step runs on every `up`, only for repo boxes (a `.git` directly in the box
 * path — the detectMode rule; never walking up).
 *
 * Rules (docs/config-layering.md § "up keeps the store symlink uncommittable"):
 *   - `.gitignore` exists and lacks the entry → append the exact `.slopbox` line and log it.
 *   - `.gitignore` absent → never create files in the user's tree; print a note naming the
 *     line to add (and the `.git/info/exclude` and global `core.excludesFile` homes).
 *   - A `!.slopbox` negation → user intent; leave it alone, silently.
 *   - The pattern is exactly `.slopbox` (no trailing slash): a slash-suffixed pattern
 *     matches directories only, the modern `.slopbox` is a symlink, and git ignores are not
 *     followed — so `.slopbox/` does not actually ignore it.
 */

const ENTRY = '.slopbox'

// Ensure the store symlink is ignored in a repo box; a no-op (and no output) for dir boxes.
export function ensureStoreIgnored(box) {
  if (!box.host.is_repo) return

  const boxPath = box.host.path
  const gitignore = join(boxPath, '.gitignore')

  if (!existsSync(gitignore)) {
    renderer.log.info(`note: add "${ENTRY}" to .gitignore (or .git/info/exclude, or a global core.excludesFile) so the store symlink is not committed`)
    return
  }

  const contents = readFileSync(gitignore, 'utf8')
  const lines = contents.split(/\r?\n/)

  // A `!.slopbox` negation is explicit user intent — leave it alone, silently.
  if (lines.some((line) => line.trim() === `!${ENTRY}`)) return

  // Only the bare entry matches a symlink; `.slopbox/` covers directories and is not enough.
  if (lines.some((line) => line.trim() === ENTRY)) return

  // Do not corrupt a final unterminated line when appending a new one.
  const separator = contents !== '' && !contents.endsWith('\n') ? '\n' : ''
  appendFileSync(gitignore, `${separator}${ENTRY}\n`)
  renderer.log.info(`added '${ENTRY}' to .gitignore`)
}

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

  const existing = await git.gitRemoteUrl(box.host.path, AGENT_REMOTE)

  if (existing === null) {
    await git.gitRemoteCommand(box.host.path, ['add', AGENT_REMOTE, AGENT_REMOTE_URL])
    return REMOTE_ADDED
  }

  if (await isOurs(existing, box)) {
    await git.gitRemoteCommand(box.host.path, ['set-url', AGENT_REMOTE, AGENT_REMOTE_URL])
    return REMOTE_REFRESHED
  }

  renderer.log.warn(`${AGENT_REMOTE} remote already exists and does not point at this box's workdir; left untouched`)
  return REMOTE_UNTOUCHED
}
