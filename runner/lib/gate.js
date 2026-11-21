import {lstat, readdir} from 'node:fs/promises'
import {join} from 'node:path'

import {formatBytes} from '#runner/util/format.js'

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

// The box's own runner-managed view is never part of the copy, so it is excluded from the walk.
const SKIP_ENTRIES = new Set(['.slopbox'])

/* Walks a directory tree and reports a lower-bound summary of what a dir-mode copy would
   carry: file count, total byte size, and the number of nested git repositories. Enumeration
   is capped (files/size) and never follows symlinks — a symlink is neither counted nor
   chased, so the walk cannot escape the tree. */
export async function enumerate(root, {fileCap = FILE_CAP, byteCap = BYTE_CAP} = {}) {
  const stats = {files: 0, bytes: 0, nestedGit: 0, capped: false}
  let stopped = false

  async function walk(dir, depth) {
    if (stopped) return
    const entries = await readdir(dir, {withFileTypes: true})
    for (const entry of entries) {
      if (stopped) return
      if (entry.isSymbolicLink()) continue
      if (depth === 0 && SKIP_ENTRIES.has(entry.name)) continue

      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        // A nested repository — its untracked files would be copied too.
        if (entry.name === '.git') stats.nestedGit += 1
        await walk(full, depth + 1)
        continue
      }

      stats.files += 1
      const s = await lstat(full)
      stats.bytes += s.size
      if (stats.files >= fileCap || stats.bytes >= byteCap) {
        stats.capped = true
        stopped = true
        return
      }
    }
  }

  await walk(root, 0)
  return stats
}

// Renders the onboarding error message for an undeclared dir-mode `up`.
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
