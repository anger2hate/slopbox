import {readFileSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

/* The two workdir modes. Auto-detection may only ever *produce* `repo`; `dir` mode must be
   declared explicitly (flag, config, or remembered runner-managed record) — see the dir-mode
   gate in lib/gate.js. */
export const MODES = ['dir', 'repo']

export function isMode(value) {
  return typeof value === 'string' && MODES.includes(value)
}

/* The runner-managed flag-mode record filename within the store dir. A `--mode=dir`
   declaration is recorded here so repeat ups are flag-free; `workdir.mode` in config.yaml is
   the durable/committed path. `clear` removes the store dir (and this record with it), so the
   next `up` re-gates. */
export const FLAG_MODE_FILE = 'declared-mode'

export function flagModePath(storeDir) {
  return join(storeDir, FLAG_MODE_FILE)
}

// The recorded flag mode ('dir' | 'repo') or null when absent/unreadable.
export function readFlagMode(storeDir) {
  try {
    const raw = readFileSync(flagModePath(storeDir), 'utf8').trim()
    return isMode(raw) ? raw : null
  } catch {
    return null
  }
}

/* Persists a flag-declared mode so the next `up` re-gates as declared. The parent store dir
   is created if missing (the store-dir provider runs before this on `up`, so it normally
   already exists). */
export async function writeFlagMode(storeDir, mode) {
  await mkdir(storeDir, {recursive: true, mode: 0o700})
  await writeFile(flagModePath(storeDir), `${mode}\n`)
}
