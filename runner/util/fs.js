import {mkdir, lstat, readFile, readdir, readlink, realpath, symlink, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve, sep} from 'node:path'

/* Recursively copies a file tree (Node ships no cross-version `cp` here). Preserves permission bits; drops mtime and never follows symlinks.

   Symlink policy: a link is carried only when it is BOTH relative and resolves inside the copied root — internal links (pnpm workspaces, node_modules/.bin shims) are reproduced verbatim and keep working at the container's workdir coordinates. Everything else is dropped:
     - absolute links — the target string is a host path (leaks host layout into the container) and it dangles there anyway (host coordinates ≠ container coordinates)
     - relative links whose resolved target escapes the root (.. chains, possibly via symlinked intermediate dirs) — chasing them would pull in content the user never pointed at
     - dangling links — dead weight for the agent
   Dropped means dropped: nothing to leak, nothing for the agent to trip over. */

/* Reads a symlink and returns the target string the copy should carry — i.e. the link is relative AND its fully-resolved target stays inside the already-realpath'd tree root — or null when the copy drops it (absolute, escaping, dangling, or unresolvable). `realpath` (not lexical path math) decides containment, so symlinked intermediate directories on the target path cannot smuggle the resolution outside. This is the single copy predicate shared by the copy itself and gate.js's enumeration, so the gate's count cannot diverge from what the copy carries. */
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
