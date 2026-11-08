// Standalone duplicate-key linter for YAML. ESLint's YAML parser throws a fatal error on the first duplicate key, so duplicate detection runs outside of ESLint.
import {readdirSync, statSync} from 'node:fs'
import {join, resolve, relative} from 'node:path'

import {err, out} from '#runner/util/logger.js'
import {checkDuplicateKeys} from '#eslint/rules/duplicate-key.js'

const IGNORE_DIRS = new Set(['node_modules', '.git', '.slopbox', '.dsh', 'build', 'exp'])

function* walk(dir) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry)) continue
    const full = join(dir, entry)
    let st
    try {
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      yield* walk(full)
    } else if (/\.ya?ml$/.test(entry)) {
      yield full
    }
  }
}

const cwd = process.cwd()
const args = process.argv.slice(2)
const roots = args.length ? args : ['.']

let exitCode = 0

for (const root of roots) {
  const abs = resolve(cwd, root)
  const st = statSync(abs, {throwIfNoEntry: false})
  const files = st?.isDirectory() ? walk(abs) : (st && /\.ya?ml$/.test(abs) ? [abs] : [])

  for (const file of files) {
    const problems = checkDuplicateKeys(file)
    const rel = relative(cwd, file)
    for (const p of problems) {
      exitCode = 1
      err(`${rel}:${p.line}:${p.col}  duplicate key '${p.key}'`)
    }
  }
}

if (exitCode === 0) {
  out('No duplicate YAML keys found.')
}

process.exitCode = exitCode
