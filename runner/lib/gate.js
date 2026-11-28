import {lstat, readdir, realpath} from 'node:fs/promises'
import {join} from 'node:path'

import {formatBytes} from '#runner/util/format.js'
import {readCarriedLink} from '#runner/util/fs.js'
import {UserError} from '#runner/util/user-error.js'

/*
 * The dir-mode declaration gate.
 *
 * Repo mode is an accidental allowlist: a `git clone` copies only committed bytes, so
 * auto-detecting a `.git` directory is safe. Dir mode is an implicit allow-everything — the
 * plain copy takes untracked files, `.env` files, keys, and the full working trees of nested
 * repos. So auto-detection may only ever *produce* `repo`; dir mode must be declared
 * explicitly (`--mode=dir` or `workdir.mode: dir` in a config layer) — or consented to by
 * existence: a box whose store symlink already exists has been provisioned before (see the
 * consent-by-existence branch below).
 *
 * An undeclared dir-mode `up` is an error, and the error is the onboarding: it reports what
 * would be copied (file count, size, nested-repo count) and how to proceed, before any store
 * dir, store byte, or docker resource is created.
 *
 * This module owns gate enforcement and its domain logic: it consumes repo/declaration
 * facts already present on the resolved box, enumerates a rejected directory, and raises
 * the expected user-facing failure. Formatting and process exit status belong to the CLI.
 */

/* Advisory enumeration caps (see the design doc): past these, enumeration stops and reports
   lower bounds — fast and true, never exact-at-all-costs. */
export const FILE_CAP = 50_000
export const BYTE_CAP = 10 * 1024 ** 3 // 10 GB

/* Not redundant with the link policy: the modern `<box>/.slopbox` store-view symlink is
   already dropped by readCarriedLink, but a REAL `.slopbox` directory is box store material,
   not user content (pre-migration layout — ensureSymlink deliberately leaves real dirs in
   place, with the box CA inside — or a user pre-staging `.slopbox/config/local.yaml` before
   the first up). The dir-mode copy ignores such entries by name at ANY depth, so the walk skips
   exactly those too — enumerating what the copy would drop would overstate it. */
const SKIP_ENTRIES = new Set(['.slopbox'])

/* Walks a directory tree and reports a lower-bound summary of what a dir-mode copy would
   carry: file count, total byte size, and the number of nested git repositories. Enumeration
   mirrors the copy (util/fs.js copyTree) through the same predicates: `.slopbox` entries are
   skipped at any depth, and a symlink counts only when the copy would carry it (relative,
   resolving inside the root — readCarriedLink); it is never chased, so the walk cannot
   escape the tree. Enumeration is capped (files/size); past a cap it reports lower bounds. */
export async function enumerate(root, {fileCap = FILE_CAP, byteCap = BYTE_CAP} = {}) {
  const stats = {files: 0, bytes: 0, nestedGit: 0, capped: false}
  let stopped = false
  const treeRoot = await realpath(root)

  // Carries one entry (regular file or symlink) into the summary, stopping at a cap.
  async function carry(full) {
    stats.files += 1
    const s = await lstat(full)
    stats.bytes += s.size
    if (stats.files >= fileCap || stats.bytes >= byteCap) {
      stats.capped = true
      stopped = true
    }
  }

  async function walk(dir) {
    if (stopped) return
    const entries = await readdir(dir, {withFileTypes: true})
    for (const entry of entries) {
      if (stopped) return
      if (SKIP_ENTRIES.has(entry.name)) continue

      const full = join(dir, entry.name)
      // Counted exactly when the copy would carry it; never chased, never walked into.
      if (entry.isSymbolicLink()) {
        if (await readCarriedLink(treeRoot, full) !== null) await carry(full)
        continue
      }
      if (entry.isDirectory()) {
        // A nested repository — its untracked files would be copied too.
        if (entry.name === '.git') stats.nestedGit += 1
        await walk(full)
        continue
      }

      await carry(full)
    }
  }

  await walk(root)
  return stats
}

// Render the onboarding error for an undeclared dir-mode up (matches the design doc).
export function renderGateMessage(path, workdirPath, stats) {
  const files = stats.files.toLocaleString('en-US')
  const size = formatBytes(stats.bytes)
  const capped = stats.capped ? ' (enumeration stopped at the cap — at least)' : ''

  return [
    `warning: "${path}" is not a git repository`,
    '',
    'dir stats:',
    '',
    `  files to copy           .... ${files} files, ${size}${capped}`,
    `  nested git repositories .... ${stats.nestedGit} (their untracked files are included too)`,
    '',
    'declare dir mode with the `--mode=dir` flag, or add `workdir:` `mode: dir`',
    'to a slopbox.yaml config file:',
    '',
    '    slopbox up --mode=dir    # mounts a readonly copy of the dir',
    ''
  ].join('\n')
}

// Enforce every up gate before the action creates any store bytes or Docker resources.
export async function enforceUp(box) {
  const workdirMessage = await gateWorkdir(box)
  if (workdirMessage !== null) throw new UserError(workdirMessage)

  for (const mount of box.mounts) {
    const mountMessage = await gateMount(mount)
    if (mountMessage !== null) throw new UserError(mountMessage)
  }
}

/* The workdir gate's decision, using only resolved box facts. Returns null when `up` may
   proceed, or the onboarding message string when dir mode is undeclared. */
export async function gateWorkdir(box) {
  const {path, workdir_path: workdir, is_repo: isRepo} = box.host

  // Physical repo detection needs no declaration; the effective mode may be overridden.
  if (isRepo) return null

  // Any declaration (flag or `workdir.mode` in a config layer) lets the dir-mode `up` through.
  if (box.config.mode_declared) return null

  // Consent by existence: a provisioned box (store symlink) needs no re-declaration.
  if (box.status.provisioned) return null

  const stats = await enumerate(path)
  return renderGateMessage(path, workdir, stats)
}

/* The per-mount gate: the same declaration rule as the workdir, applied to an extra mount.
   A mount whose `host` has no `.git` (auto-detected `dir`) copies the ENTIRE source dir
   (untracked files, .env, keys), so it must be declared `mode: dir` on that mount — an
   undeclared mount is an error. Returns null to proceed, or the onboarding message. A scratch
   or repo mount is never gated. */
export async function gateMount(mount) {
  if (mount.scratch) return null
  if (mount.mode === 'repo') return null

  // A `mode: dir` was declared on the mount — proceed.
  if (mount.mode_declared) return null

  const stats = await enumerate(mount.host)
  return renderGateMessage(mount.host, mount.store_path, stats)
}
