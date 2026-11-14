import {mkdir, lstat, readFile, readdir, readlink, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

// Recursively copies a file tree (Node ships no cross-version `cp` here). Preserves permission bits; drops mtime and does NOT follow symlinks — a symlink is reproduced as a symlink (via lstat/readlink), never chased.
export async function copyTree(src, dest, {ignore} = {}) {
  const s = await lstat(src)
  if (s.isSymbolicLink()) {
    await mkdir(dirname(dest), {recursive: true})
    await symlink(await readlink(src), dest)
    return
  }
  if (s.isDirectory()) {
    await mkdir(dest, {recursive: true})
    const entries = await readdir(src)
    for (const entry of entries) {
      if (ignore && ignore(entry)) continue
      await copyTree(join(src, entry), join(dest, entry), {ignore})
    }
  } else {
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, await readFile(src), {mode: s.mode & 0o777})
  }
}
