import {lstatSync} from 'node:fs'
import {mkdir, symlink} from 'node:fs/promises'
import {join} from 'node:path'

/*
 * Provisioning of the project-local symlink. Separate from workdir.js (input sync) and
 * ca.js/secrets.js (runtime material) because it owns the human-facing `<box>/.slopbox`
 * view.
 *
 * Contract:
 *   - The canonical bytes live under `box.host.store_path` (~/.slopbox/projects/<name>/).
 *   - `<box>/.slopbox` is a symlink pointing at `box.host.store_path`, so the files appear
 *     "next to the project" where README documents them. Direction is project -> store.
 *   - The symlink must never be committed: it points into the host-private store, so a
 *     committed blob leaks an absolute path. Its uncommittability is guaranteed by
 *     `up`'s git-ignore hygiene step (lib/gitignore.js: `ensureStoreIgnored`), not here.
 */

// Ensure <box>/.slopbox symlinks to the store dir; a pre-existing real dir is left untouched.
export async function ensureSymlink(box) {
  const link = join(box.host.path, '.slopbox')
  const target = box.host.store_path

  // Create the canonical store dir (and its `projects/` parent) so the symlink resolves.
  await mkdir(target, {recursive: true, mode: 0o700})

  let current = null
  try {
    current = lstatSync(link)
  } catch {
    // link does not exist — fall through to create it.
  }

  if (current !== null) {
    if (current.isSymbolicLink()) return // already the view we want
    return // a real .slopbox directory (pre-migration); up writes into storeDir instead
  }

  await symlink(target, link, 'dir')
}
