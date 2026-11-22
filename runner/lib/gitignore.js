import {appendFileSync, existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

import {out} from '#runner/util/logger.js'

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
export function ensureStoreIgnored(boxPath) {
  // Repo boxes only: a `.git` directly in the box path (detectMode), never walking up.
  if (!existsSync(join(boxPath, '.git'))) return

  const gitignore = join(boxPath, '.gitignore')

  if (!existsSync(gitignore)) {
    out(`note: add "${ENTRY}" to .gitignore (or .git/info/exclude, or a global core.excludesFile) so the store symlink is not committed`)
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
  out(`added '${ENTRY}' to .gitignore`)
}