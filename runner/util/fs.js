import {mkdir, lstat, readFile, readdir, readlink, realpath, symlink, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve, sep} from 'node:path'

/* Recursively copies a file tree (Node ships no cross-version `cp` here). Preserves
   permission bits; drops mtime and never follows symlinks.

   Symlink policy: carry a link only when it is BOTH relative and resolves inside the
   copied root — internal links (pnpm workspaces, node_modules/.bin shims) then keep
   working at container workdir coordinates. Drop everything else:
     - absolute links — target is a host path (leaks host layout) and dangles anyway
     - escaping relative links (.. chains) — chasing them pulls in unpointed content
     - dangling links — dead weight for the agent
   Dropped means dropped: nothing to leak, nothing to trip over. */

// Link target when carried (relative AND realpaths inside root), else null; shared with gate.js.
export async function readCarriedLink(root, linkPath) {
  const target = await readlink(linkPath)
  if (isAbsolute(target)) return null
  try {
    const resolved = await realpath(resolve(dirname(linkPath), target))
    return resolved === root || resolved.startsWith(root + sep) ? target : null
  } catch {
    return null
  }
}

export async function copyTree(src, dest, {ignore} = {}) {
  const root = await realpath(src)
  await copyEntry(src, dest, root, {ignore})
}

async function copyEntry(src, dest, root, {ignore} = {}) {
  const s = await lstat(src)
  if (s.isSymbolicLink()) {
    const target = await readCarriedLink(root, src)
    if (target === null) return
    await mkdir(dirname(dest), {recursive: true})
    await symlink(target, dest)
    return
  }
  if (s.isDirectory()) {
    await mkdir(dest, {recursive: true})
    const entries = await readdir(src)
    for (const entry of entries) {
      if (ignore && ignore(entry)) continue
      await copyEntry(join(src, entry), join(dest, entry), root, {ignore})
    }
  } else {
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, await readFile(src), {mode: s.mode & 0o777})
  }
}
