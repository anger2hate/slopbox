import {lstat, readdir, realpath} from 'node:fs/promises'
import {join} from 'node:path'

import {formatBytes} from '#runner/util/format.js'
import {readCarriedLink} from '#runner/util/fs.js'

/*
 * The dir-mode declaration gate.
 *
 * Repo mode is an accidental allowlist: a `git clone` copies only committed bytes, so
 * auto-detecting a `.git` directory is safe. Dir mode is an implicit allow-everything — the
 * plain copy takes untracked files, `.env` files, keys, and the full working trees of nested
 * repos. So auto-detection may only ever *produce* `repo`; dir mode must be declared
 * explicitly (via `--mode=dir`, `workdir.mode: dir`, or a remembered runner-managed record).
 *
 * An undeclared dir-mode `up` is an error, and the error is the onboarding: it reports what
 * would be copied (file count, size, nested-repo count) and how to proceed, before any state
 * dir, store byte, or docker resource is created.
 *
 * This module is pure domain logic: it enumerates a directory and renders the message. The
 * classification (repo vs dir) and declaration check are resolver concerns — the caller
 * (runner/actions/up.js) computes `isRepo`/`declared` and passes them in, because a lib
 * module may not reach into resolvers.
 */

/* Advisory enumeration caps (see the design doc): past these, enumeration stops and reports
   lower bounds — fast and true, never exact-at-all-costs. */
export const FILE_CAP = 50_000
export const BYTE_CAP = 10 * 1024 ** 3 // 10 GB

/* Not redundant with the link policy: the modern `<box>/.slopbox` store-view symlink is
   already dropped by readCarriedLink, but a REAL `.slopbox` directory is box state material,
   not user content (pre-migration layout — ensureSymlink deliberately leaves real dirs in
   place, with the box CA inside — or a user pre-staging `.slopbox/config.yaml` before the
   first up). The dir-mode copy ignores such entries by name at ANY depth, so the walk skips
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

// Renders the onboarding error message for an undeclared dir-mode `up` (matching the design doc's example).
export function renderGateMessage(path, workdirPath, stats) {
  const files = stats.files.toLocaleString('en-US')
  const size = formatBytes(stats.bytes)
  const capped = stats.capped ? ' (enumeration stopped at the cap — at least)' : ''

  return [
    `slopbox: ${path} is not a git repository — dir mode must be declared explicitly.`,
    '',
    '  Unlike repo mode (which copies only committed files), dir mode copies the',
    '  ENTIRE directory — including untracked files, .env files, keys, and other',
    `  secrets — into ${workdirPath}, where the agent can read it. The copy is`,
    '  read-only to the agent and re-synced on each up.',
    '',
    `  what would be copied ....... ${files} files, ${size}${capped}`,
    `  nested git repositories .... ${stats.nestedGit} (their untracked files are included too)`,
    '',
    '  to proceed:',
    '    slopbox up --mode=dir        # declared once, remembered for this box',
    '    # or durably: workdir.mode: dir in .slopbox/config.yaml'
  ].join('\n')
}

/* The gate's decision. Given whether the path is a repo and whether a declaration exists,
   returns null when the `up` may proceed, or the onboarding message string when dir mode is
   undeclared (the caller prints it and exits before provisioning anything). */
export async function gateWorkdir({path, workdir, isRepo, declared}) {
  // Repo auto-detection needs no declaration; only a non-repo path is gated.
  if (isRepo) return null

  // Any declaration (flag → config → remembered state) lets the dir-mode `up` through.
  if (declared !== null && declared !== undefined) return null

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
  if (mount.declared_mode) return null

  const stats = await enumerate(mount.host)
  return renderGateMessage(mount.host, mount.store_path, stats)
}
