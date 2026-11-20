import {lstatSync} from 'node:fs'
import {mkdir, symlink} from 'node:fs/promises'
import {join} from 'node:path'

/*
 * Provisioning of the project-local symlink and the dir-mode workspace. Separate from
 * clone.js (input sync) and ca.js/secrets.js (runtime material) because it owns the
 * human-facing `<box>/.slopbox` view and the writable workspace mount.
 *
 * Contract:
 *   - The canonical bytes live under `box.host.state_dir` (~/.slopbox/projects/<name>/).
 *   - `<box>/.slopbox` is a symlink pointing at `box.host.state_dir`, so the files appear
 *     "next to the project" where README documents them. Direction is project -> store.
 *   - `box.host.workspace_path` is the writable output (mounted at /workspace in the agent).
 */

// Ensures `<box>/.slopbox` exists as a symlink to `box.host.state_dir`. Idempotent: a real directory already in place is left untouched (and treated as a pre-migration box).
export async function ensureSymlink(box) {
  const link = join(box.host.path, '.slopbox')
  const target = box.host.state_dir

  // Create the canonical state dir (and its `projects/` parent) so the symlink resolves.
  await mkdir(target, {recursive: true, mode: 0o700})

  let current = null
  try {
    current = lstatSync(link)
  } catch {
    // link does not exist — fall through to create it.
  }

  if (current !== null) {
    if (current.isSymbolicLink()) return // already the view we want
    return // a real .slopbox directory (pre-migration); up writes into stateDir instead
  }

  await symlink(target, link, 'dir')
}

// Ensures the writable workspace exists. Always present (mounted at /workspace in the agent); it is the dir-mode agent's primary output location, while repo mode works in the clone itself. Never cleared here — `clear` removes it with the rest of the box.
export async function ensureWorkspace(box) {
  await mkdir(box.host.workspace_path, {recursive: true, mode: 0o700})
}
