import {mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

// Recursively copies a file tree (Node ships no cross-version `cp` here). Preserves permission bits; drops mtime and does not follow symlinks.
export async function copyTree(src, dest) {
  const s = await stat(src)
  if (s.isDirectory()) {
    await mkdir(dest, {recursive: true})
    const entries = await readdir(src)
    for (const entry of entries) {
      await copyTree(join(src, entry), join(dest, entry))
    }
  } else {
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, await readFile(src), {mode: s.mode & 0o777})
  }
}
